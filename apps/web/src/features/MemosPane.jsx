import React, { useCallback, useEffect, useId, useMemo, useState } from 'react'
import { api } from '../api.js'
import { AlertBanner, CardPrimaryAction, CheckItem, FormField, Icon, Loader, RefreshButton, Sheet, ToggleChip, ToggleChipGroup } from '../components/Ui.jsx'
import { useI18n } from '../i18n/index.js'
import { haptic } from '../lib/haptic.js'
import { draftSnapshot, hasDraftContent, isDraftDirty } from '../lib/memoDraft.js'
import { memoMenuRows, showsCardButtons, showsListMenu } from '../lib/memoListMenu.js'
import { checklistPreview, readMemosView, rememberMemosView } from '../lib/memoView.js'
import { celebrate } from '../lib/vibe.js'
import { useInlineFocusHandoff } from '../lib/useModalDialog.js'
import { HM_EVENTS, emitHmEvent } from '../contracts/events.js'
import { useWakeSync } from '../lib/useWakeSync.js'

const COLORS = ['default', 'teal', 'amber', 'violet']

/** 表示切替セグメント（glyph は記号なので翻訳しない・読み上げは i18n）。 */
const VIEW_OPTIONS = [
  { view: 'one', glyph: '1', labelKey: 'notes.viewOne' },
  { view: 'two', glyph: '2', labelKey: 'notes.viewTwo' },
  { view: 'list', glyph: '☰', labelKey: 'notes.viewList' },
]

function parseTagsInput(raw) {
  return String(raw ?? '')
    .split(/[,、\s]+/)
    .map((s) => s.trim().replace(/^#+/, ''))
    .filter(Boolean)
}

export function MemosPane({ notify, onOpenChat, active = true }) {
  const { t } = useI18n()
  const colorLabelId = useId()
  const unsavedTitleId = useId()
  const unsavedDescId = useId()
  const [memos, setMemos] = useState([])
  const [reports, setReports] = useState([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(null)
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState('all') // 'all' | 'pinned' | 'report' | `tag:${name}`
  const [quickText, setQuickText] = useState('')
  const [editing, setEditing] = useState(null) // null | memo draft
  const [checkDraft, setCheckDraft] = useState('')
  const [saving, setSaving] = useState(false)
  // 表示モードは端末保存（既定=二列・SPEC §2.2 / Q2=A）
  const [view, setView] = useState(() => readMemosView(typeof localStorage === 'undefined' ? null : localStorage))
  // リスト表示の `⋯` メニューを開いているメモ（null なら閉じている）
  const [menuFor, setMenuFor] = useState(null)
  // 開いた時点の下書きスナップショット（新規は null）と、閉じる前の 3 択の状態
  const [baseline, setBaseline] = useState(null)
  const [confirming, setConfirming] = useState(false)
  // 「戻る」でシートの履歴を積み直すための番号（Sheet の historyKey）
  const [sheetArm, setSheetArm] = useState(0)

  const loadAll = useCallback(async () => {
    try {
      // COH-2: 完了報告の実エンドポイントは `/api/review/chat-reports`（`{ items: [...] }`）。
      // 以前は存在しない `/api/chat-reports` を叩いていて、未読報告が常に 0 件だった。
      const [mRes, rRes] = await Promise.allSettled([api('/api/memos'), api('/api/review/chat-reports?limit=20')])
      let ok = true
      if (mRes.status === 'fulfilled' && Array.isArray(mRes.value?.memos)) {
        setMemos(mRes.value.memos)
        setLoadError(null)
      } else {
        ok = false
        const reason = mRes.status === 'rejected' ? mRes.reason?.message : null
        setLoadError(reason || t('notes.loadFailed'))
      }
      if (rRes.status === 'fulfilled' && Array.isArray(rRes.value?.items)) {
        // カルテ側の形（`{ at, sessionId, taskId, label, text }`）をメモ化 UI の形へ寄せる
        setReports(
          rRes.value.items.map((r) => ({
            key: `${r.taskId || r.sessionId || ''}|${r.at || ''}`,
            title: r.label || r.taskId || 'Report',
            summary: r.text || '',
            at: r.at,
            report: r,
          })),
        )
      }
      return ok
    } catch (e) {
      setLoadError(e?.message || t('notes.loadFailed'))
      return false
    } finally {
      setLoading(false)
    }
  }, [t])

  useEffect(() => {
    loadAll()
    const onChanged = () => loadAll()
    window.addEventListener(HM_EVENTS.MEMOS_CHANGED, onChanged)
    return () => window.removeEventListener(HM_EVENTS.MEMOS_CHANGED, onChanged)
  }, [loadAll])

  useWakeSync(() => loadAll(), { active })

  const allTags = useMemo(() => {
    const set = new Set()
    for (const m of memos) {
      for (const tg of m.tags || []) set.add(tg)
    }
    return [...set].slice(0, 12)
  }, [memos])

  const savedReportKeys = useMemo(() => {
    const s = new Set()
    for (const m of memos) {
      if (m.source?.reportKey) s.add(m.source.reportKey)
    }
    return s
  }, [memos])

  const filteredMemos = useMemo(() => {
    const q = query.trim().toLowerCase()
    return memos.filter((m) => {
      if (filter === 'pinned' && !m.pinned) return false
      if (filter === 'report' && m.kind !== 'report') return false
      if (filter.startsWith('tag:')) {
        const tag = filter.slice(4).toLowerCase()
        if (!(m.tags || []).some((x) => x.toLowerCase() === tag)) return false
      }
      if (!q) return true
      const hay = [
        m.title,
        m.body,
        ...(m.tags || []),
        ...(m.checklist || []).map((c) => c.text),
      ]
        .join('\n')
        .toLowerCase()
      return hay.includes(q)
    })
  }, [memos, filter, query])

  const quickCreate = useCallback(async () => {
    const text = quickText.trim()
    if (!text || saving) return
    setSaving(true)
    try {
      const res = await api('/api/memos', {
        method: 'POST',
        body: { title: '', body: text, tags: ['idea'], kind: 'note', color: 'default' },
      })
      if (res?.memo) setMemos((prev) => [res.memo, ...prev])
      setQuickText('')
      celebrate('approve')
      notify?.(t('notes.saved'))
    } catch (e) {
      notify?.(e?.message || t('common.error'))
    } finally {
      setSaving(false)
    }
  }, [quickText, saving, notify, t])

  const togglePin = useCallback(async (memo, e) => {
    e?.stopPropagation?.()
    haptic('tap')
    const prevPinned = Boolean(memo.pinned)
    const nextPinned = !prevPinned
    setMemos((prev) => prev.map((m) => (m.id === memo.id ? { ...m, pinned: nextPinned } : m)))
    try {
      const res = await api(`/api/memos/${encodeURIComponent(memo.id)}`, {
        method: 'PATCH',
        body: { pinned: nextPinned },
      })
      if (res?.memo) loadAll()
    } catch (err) {
      setMemos((prev) => prev.map((m) => (m.id === memo.id ? { ...m, pinned: prevPinned } : m)))
      haptic('error')
      notify?.(err?.message || t('common.error'))
    }
  }, [loadAll, notify, t])

  const toggleChecklistItem = useCallback(async (memo, itemId, e) => {
    e?.stopPropagation?.()
    haptic('tap')
    const prevList = (memo.checklist || []).map((c) => ({ ...c }))
    const targetItem = prevList.find((c) => c.id === itemId)
    if (targetItem && !targetItem.done) {
      celebrate('spark', { x: e?.clientX, y: e?.clientY, sound: false })
    }
    const nextList = prevList.map((c) => (c.id === itemId ? { ...c, done: !c.done } : c))
    setMemos((prev) => prev.map((m) => (m.id === memo.id ? { ...m, checklist: nextList } : m)))
    try {
      await api(`/api/memos/${encodeURIComponent(memo.id)}`, {
        method: 'PATCH',
        body: { checklist: nextList },
      })
    } catch (err) {
      setMemos((prev) => prev.map((m) => (m.id === memo.id ? { ...m, checklist: prevList } : m)))
      haptic('error')
      notify?.(err?.message || t('common.error'))
    }
  }, [notify, t])

  const saveReportAsMemo = useCallback(async (r) => {
    const key = r.key || `${r.at || ''}:${r.title || ''}`
    if (savedReportKeys.has(key)) return
    try {
      const res = await api('/api/memos', {
        method: 'POST',
        body: {
          title: r.title || r.specTitle || 'Report',
          body: r.summary || r.body || '',
          tags: ['report'],
          kind: 'report',
          color: 'amber',
          source: {
            chatId: r.chat || undefined,
            board: r.board || undefined,
            reportKey: key,
          },
        },
      })
      if (res?.memo) {
        setMemos((prev) => [res.memo, ...prev])
        celebrate('approve')
        notify?.(t('notes.inboxSaved'))
      }
    } catch (e) {
      notify?.(e?.message || 'Error')
    }
  }, [savedReportKeys, notify, t])

  const openEditor = (memo = null) => {
    haptic('tap')
    setCheckDraft('')
    setConfirming(false)
    if (memo) {
      const draft = {
        id: memo.id,
        title: memo.title || '',
        body: memo.body || '',
        tagsText: (memo.tags || []).join(', '),
        pinned: Boolean(memo.pinned),
        color: memo.color || 'default',
        kind: memo.kind || 'note',
        checklist: [...(memo.checklist || [])],
      }
      setEditing(draft)
      setBaseline(draftSnapshot(draft))
    } else {
      setEditing({
        id: null,
        title: '',
        body: '',
        tagsText: 'idea',
        pinned: false,
        color: 'default',
        kind: 'note',
        checklist: [],
      })
      // 新規は保存済みの基準が無い（中身が 1 つでも入ったら未保存の変更とみなす）
      setBaseline(null)
    }
  }

  const submitEditor = async () => {
    if (!editing || saving) return false
    const tags = parseTagsInput(editing.tagsText)
    // 新規は中身が空なら保存しない（既存は本文を空にできる＝変更を保存できる）
    if (!editing.id && !hasDraftContent(editing)) return false
    setSaving(true)
    try {
      let saved = false
      if (editing.id) {
        const res = await api(`/api/memos/${encodeURIComponent(editing.id)}`, {
          method: 'PATCH',
          body: {
            title: editing.title,
            body: editing.body,
            tags,
            pinned: editing.pinned,
            color: editing.color,
            checklist: editing.checklist,
          },
        })
        if (res?.memo) {
          loadAll()
          celebrate('approve')
          notify?.(t('notes.saved'))
          saved = true
        }
      } else {
        const res = await api('/api/memos', {
          method: 'POST',
          body: {
            title: editing.title,
            body: editing.body,
            tags,
            pinned: editing.pinned,
            color: editing.color,
            kind: 'note',
            checklist: editing.checklist,
          },
        })
        if (res?.memo) {
          loadAll()
          celebrate('approve')
          notify?.(t('notes.saved'))
          saved = true
        }
      }
      if (saved) {
        setConfirming(false)
        setBaseline(null)
        setEditing(null)
      }
      return saved
    } catch (e) {
      notify?.(e?.message || 'Error')
      return false
    } finally {
      setSaving(false)
    }
  }

  /** シートを閉じる唯一の入口（背景タップ・✕・端末の戻る）。未保存のときだけ 3 択。 */
  const requestClose = useCallback(() => {
    if (saving) return
    if (!isDraftDirty(editing, baseline)) {
      setConfirming(false)
      setEditing(null)
      return
    }
    haptic('tap')
    setConfirming(true)
  }, [editing, baseline, saving])

  /** 「保存する」— 保存できたら閉じる。失敗時は入力を持ったまま編集へ戻す。 */
  const saveAndClose = async () => {
    setConfirming(false)
    await submitEditor()
  }

  /** 「破棄する」— 下書きを捨てて閉じる（カードは保存済みの内容に戻る）。 */
  const discardAndClose = () => {
    haptic('tap')
    setConfirming(false)
    setCheckDraft('')
    setBaseline(null)
    setEditing(null)
  }

  /** 「戻る」— 入力を持ったまま編集画面へ戻る。戻るキーで消費した履歴を積み直す。 */
  const keepEditing = () => {
    haptic('tap')
    setConfirming(false)
    setSheetArm((n) => n + 1)
  }

  const { containerRef: unsavedRef } = useInlineFocusHandoff({
    active: Boolean(editing && confirming),
    onEscape: keepEditing,
  })

  const deleteEditing = async () => {
    if (!editing?.id || saving) return
    setSaving(true)
    try {
      await api(`/api/memos/${encodeURIComponent(editing.id)}`, { method: 'DELETE' })
      setMemos((prev) => prev.filter((m) => m.id !== editing.id))
      setConfirming(false)
      setBaseline(null)
      setEditing(null)
      notify?.(t('notes.deleted'))
    } catch (e) {
      notify?.(e?.message || t('common.error'))
    } finally {
      setSaving(false)
    }
  }

  const sendToBrainstorm = (memo, e) => {
    e?.stopPropagation?.()
    haptic('tap')
    const seed = [memo.title, memo.body].filter(Boolean).join('\n').trim()
    emitHmEvent(HM_EVENTS.OPEN_BRAINSTORM, { seed, memoId: memo.id })
  }

  const sendToSeed = (memo, e) => {
    e?.stopPropagation?.()
    haptic('tap')
    const seed = [
      memo.title,
      memo.body,
      ...(memo.checklist || []).map((c) => `- [${c.done ? 'x' : ' '}] ${c.text}`),
    ]
      .filter(Boolean)
      .join('\n')
      .trim()
    emitHmEvent(HM_EVENTS.OPEN_SEED, { seed, repo: memo.source?.repo, board: memo.source?.board })
  }

  /**
   * リスト表示の `⋯` メニューから 1 行を実行する（シートは先に閉じる）。
   * @param {string} action `pin` / `brainstorm` / `seed` / `chat`
   * @param {object} memo
   */
  const runMenuAction = (action, memo) => {
    setMenuFor(null)
    if (!memo) return
    if (action === 'pin') togglePin(memo)
    else if (action === 'brainstorm') sendToBrainstorm(memo)
    else if (action === 'seed') sendToSeed(memo)
    else if (action === 'chat' && memo.source?.chatId) {
      haptic('tap')
      onOpenChat?.(memo.source.chatId)
    }
  }

  /** 表示モードを切り替えて端末へ保存する。 */
  const changeView = (next) => {
    haptic('tap')
    setView(next)
    try {
      rememberMemosView(window.localStorage, next)
    } catch {
      // 端末保存が使えない環境ではその場の表示だけ切り替える
    }
  }

  const unreadReports = useMemo(
    () =>
      reports.filter((r) => {
        const key = r.key || `${r.at || ''}:${r.title || ''}`
        return !savedReportKeys.has(key)
      }),
    [reports, savedReportKeys],
  )

  return (
    <div className="pane memos-pane">
      <div className="memos-header">
        <div className="memos-header-titles">
          <div className="memos-header-title">💡 {t('notes.title')}</div>
          <div className="memos-header-sub">{t('notes.subtitle')}</div>
        </div>
        <div className="memos-header-actions">
          <button type="button" className="btn primary memos-new-btn" onClick={() => openEditor(null)}>
            {t('notes.newBtn')}
          </button>
          <RefreshButton variant="icon" onRefresh={loadAll} />
        </div>
      </div>

      {/* Keep 風クイック入力バー */}
      <div className="memos-quick-bar">
        <FormField label={t('notes.quickLabel')} visuallyHiddenLabel>
          <input
            type="text"
            className="memos-quick-input"
            value={quickText}
            placeholder={t('notes.quickPlaceholder')}
            onChange={(e) => setQuickText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent?.isComposing) {
                e.preventDefault()
                quickCreate()
              }
            }}
          />
        </FormField>
        <button type="button" className="btn" disabled={!quickText.trim() || saving} onClick={quickCreate}>
          {t('notes.addChecklistBtn')}
        </button>
      </div>

      {/* 検索バー（右端に 1 / 2 / ☰ の表示切替・Q2=A） */}
      <div className="memos-search-row">
        <FormField label={t('notes.searchLabel')} visuallyHiddenLabel>
          <input type="search" className="memos-search-input" value={query} placeholder={t('notes.searchPlaceholder')} onChange={(e) => setQuery(e.target.value)} />
        </FormField>
        <div className="memos-view-seg" role="group" aria-label={t('notes.viewGroupAria')}>
          {VIEW_OPTIONS.map((opt) => (
            <button
              key={opt.view}
              type="button"
              className={`memos-view-btn${view === opt.view ? ' on' : ''}`}
              aria-pressed={view === opt.view}
              aria-label={t(opt.labelKey)}
              title={t(opt.labelKey)}
              onClick={() => changeView(opt.view)}
            >
              <span aria-hidden="true">{opt.glyph}</span>
            </button>
          ))}
        </div>
      </div>

      {/* タグ・種別フィルタ */}
      <ToggleChipGroup className="chips memos-filter-chips" label={t('notes.filterGroupAria')}>
        <ToggleChip pressed={filter === 'all'} onClick={() => setFilter('all')}>
          {t('notes.filterAll')}
        </ToggleChip>
        <ToggleChip pressed={filter === 'pinned'} onClick={() => setFilter('pinned')}>
          {t('notes.filterPinned')}
        </ToggleChip>
        <ToggleChip pressed={filter === 'report'} onClick={() => setFilter('report')}>
          {t('notes.filterReports')}
        </ToggleChip>
        {allTags.map((tg) => (
          <ToggleChip
            key={tg}
            pressed={filter === `tag:${tg}`}
            onClick={() => setFilter(filter === `tag:${tg}` ? 'all' : `tag:${tg}`)}
          >
            #{tg}
          </ToggleChip>
        ))}
      </ToggleChipGroup>

      {/* 定期・完了レポート受信箱（未保存分） */}
      {unreadReports.length ? (
        <details className="memos-inbox-box">
          <summary className="memos-inbox-summary">
            <span>📬 {t('notes.inboxHead', { n: unreadReports.length })}</span>
            <Icon name="chevron" size={14} />
          </summary>
          <div className="memos-inbox-list">
            {unreadReports.slice(0, 6).map((r, idx) => (
              <div key={r.key || idx} className="memos-inbox-row">
                <div className="memos-inbox-main">
                  <div className="row-title">{r.title || r.specTitle || 'Report'}</div>
                  {r.summary ? <div className="row-sub">{r.summary}</div> : null}
                </div>
                <button type="button" className="btn" onClick={() => saveReportAsMemo(r)}>
                  {t('notes.inboxSave')}
                </button>
              </div>
            ))}
          </div>
        </details>
      ) : null}

      <Loader active={loading} label={t('common.loading')} />

      <AlertBanner
        message={!loading ? loadError : null}
        className="memos-load-error"
        textClassName="memos-load-error-text"
        onRetry={loadAll}
      />

      {!loading && !loadError && !filteredMemos.length ? (
        !memos.length && !query.trim() && filter === 'all' ? (
          <div className="memos-empty-card">
            <div className="memos-empty-title">{t('notes.emptyFirstTitle')}</div>
            <p className="memos-empty-body">{t('notes.emptyFirstBody')}</p>
            <button
              type="button"
              className="memos-empty-btn"
              onClick={() => {
                haptic('tap')
                openEditor(null)
              }}
            >
              {t('notes.newBtn')}
            </button>
          </div>
        ) : (
          <div className="empty">{t('notes.empty')}</div>
        )
      ) : null}

      {/* Keep 風カードグリッド（view-one / view-two / view-list） */}
      <div className={`memos-grid view-${view}`}>
        {filteredMemos.map((m) => {
          const meta = [m.source?.chatTitle, m.source?.repo, m.source?.board].filter(Boolean).join(' · ')
          // 二列は高さ 220px 固定なので、チェックリストは先頭 3 件＋「+N」に畳む（Q4=A）
          const check = checklistPreview(m.checklist, view)
          return (
            <article
              key={m.id}
              // `has-body` はリスト表示の幅配分だけに使う（本文あり = タイトル 46% /
              // 本文なし = タイトル全幅）。D69
              className={`card memo-card color-${m.color || 'default'}${m.pinned ? ' is-pinned' : ''}${
                m.body ? ' has-body' : ''
              }`}
            >
              <div className="memo-card-head">
                <CardPrimaryAction
                  className="memo-card-title"
                  aria-label={!m.title && m.kind !== 'report' ? t('notes.editTitle') : undefined}
                  onClick={() => openEditor(m)}
                >
                  {m.title || (m.kind === 'report' ? '📬 Report' : '💡')}
                </CardPrimaryAction>
                {showsCardButtons(view) ? (
                  <button
                    type="button"
                    className={`memo-pin-btn${m.pinned ? ' on' : ''}`}
                    aria-label={m.pinned ? t('notes.unpin') : t('notes.pin')}
                    onClick={(e) => togglePin(m, e)}
                  >
                    📌
                  </button>
                ) : null}
              </div>
              {m.body ? <div className="memo-card-body">{m.body}</div> : null}
              {m.checklist?.length ? (
                <div className="memo-checklist">
                  {check.visible.map((c) =>
                    view === 'two' ? (
                      // 二列カード（高さ 220px 固定）では行は表示専用にする。1 行 17px の
                      // 付け外しは誤タップで別の項目を反転させるため、44px を確保できない
                      // ここではボタンにしない（付け外しはカード全体タップ→編集シート）。
                      <CheckItem key={c.id} checked={c.done} readOnly>
                        {c.text}
                      </CheckItem>
                    ) : (
                      <CheckItem key={c.id} checked={c.done} onClick={(e) => toggleChecklistItem(m, c.id, e)}>
                        {c.text}
                      </CheckItem>
                    ),
                  )}
                  {/* 二列は高さ 220px に収めるため残りを「+N」に畳む（タップはカード全体＝編集シート） */}
                  {check.hidden ? (
                    <span className="memo-check-more">
                      {t('notes.moreItems', { n: check.hidden })}
                    </span>
                  ) : null}
                </div>
              ) : null}
              {m.tags?.length ? (
                <div className="memo-tags">
                  {m.tags.map((tg) => (
                    <span key={tg} className="memo-tag">
                      #{tg}
                    </span>
                  ))}
                </div>
              ) : null}
              {meta ? <div className="memo-source-meta">{t('notes.sourceMeta', { meta })}</div> : null}
              {showsCardButtons(view) ? (
                <div className="memo-card-actions">
                  <button type="button" className="report-card-btn" onClick={(e) => sendToBrainstorm(m, e)}>
                    {t('notes.brainstorm')}
                  </button>
                  <button type="button" className="report-card-btn primary" onClick={(e) => sendToSeed(m, e)}>
                    {t('notes.toSeed')}
                  </button>
                  {m.source?.chatId && onOpenChat ? (
                    <button
                      type="button"
                      className="report-card-btn"
                      onClick={(e) => {
                        e.stopPropagation()
                        haptic('tap')
                        onOpenChat(m.source.chatId)
                      }}
                    >
                      {t('notes.openChat')}
                    </button>
                  ) : null}
                </div>
              ) : null}
              {/* リスト表示の `⋯` はカード末尾（本文の後）＝右端固定。本文あり・なしの
                  どちらでも同じ位置に来るよう、ヘッダの外へ出している（D69）。 */}
              {showsListMenu(view) ? (
                <button
                  type="button"
                  className="memo-more-btn"
                  aria-label={t('notes.more')}
                  aria-haspopup="dialog"
                  onClick={(e) => {
                    e.stopPropagation()
                    haptic('tap')
                    setMenuFor(m)
                  }}
                >
                  ⋯
                </button>
              ) : null}
            </article>
          )
        })}
      </div>

      {/* リスト表示の `⋯` メニュー（タイトル = メモ名・行は §2.2 の 4 つ） */}
      {menuFor ? (
        <Sheet
          title={menuFor.title || t('notes.menuTitle')}
          onClose={() => setMenuFor(null)}
        >
          <div className="memo-menu">
            {memoMenuRows(menuFor, { canOpenChat: Boolean(onOpenChat) }).map((row) => (
              <button
                key={row.action}
                type="button"
                className="memo-menu-row"
                onClick={() => runMenuAction(row.action, menuFor)}
              >
                {t(row.labelKey)}
              </button>
            ))}
          </div>
        </Sheet>
      ) : null}

      {/* 編集・作成シート */}
      {editing ? (
        <Sheet
          title={editing.id ? t('notes.editTitle') : t('notes.createTitle')}
          onClose={requestClose}
          historyKey={sheetArm}
        >
          {/* 未保存のときだけ出す 3 択（シートを重ねず本文へインラインで置く） */}
          {confirming ? (
            <div
              ref={unsavedRef}
              className="memo-unsaved"
              role="alertdialog"
              tabIndex={-1}
              aria-labelledby={unsavedTitleId}
              aria-describedby={unsavedDescId}
            >
              <div id={unsavedTitleId} className="memo-unsaved-title">{t('notes.unsavedTitle')}</div>
              <div id={unsavedDescId} className="memo-unsaved-sub">{t('notes.unsavedSub')}</div>
              <div className="memo-unsaved-actions">
                <button type="button" className="btn primary" disabled={saving} onClick={saveAndClose}>
                  {t('notes.saveAndClose')}
                </button>
                <button type="button" className="btn ghost" disabled={saving} onClick={discardAndClose}>
                  {t('notes.discard')}
                </button>
                <button type="button" className="btn" onClick={keepEditing}>
                  {t('notes.keepEditing')}
                </button>
              </div>
            </div>
          ) : null}
          {/* 3 択のあいだは入力欄を隠す（下書きは state に残るので「戻る」で戻せる） */}
          <div className="memo-editor" style={confirming ? { display: 'none' } : undefined}>
            <label className="memo-field-label">
              <span>{t('notes.fieldTitle')}</span>
              <input
                type="text"
                className="memo-input"
                value={editing.title}
                placeholder={t('notes.fieldTitlePh')}
                onChange={(e) => setEditing((cur) => ({ ...cur, title: e.target.value }))}
              />
            </label>
            <label className="memo-field-label">
              <span>{t('notes.fieldBody')}</span>
              <textarea
                rows={4}
                className="memo-textarea"
                value={editing.body}
                placeholder={t('notes.fieldBodyPh')}
                onChange={(e) => setEditing((cur) => ({ ...cur, body: e.target.value }))}
              />
            </label>
            <div className="memo-field-label">
              <span>{t('notes.fieldChecklist')}</span>
              <div className="memo-editor-checks">
                {editing.checklist.map((c) => (
                  <div key={c.id} className="memo-editor-check-item">
                    <label className="memo-editor-check-label">
                      <input
                        type="checkbox"
                        checked={c.done}
                        onChange={() =>
                          setEditing((cur) => ({ ...cur, checklist: cur.checklist.map((x) => (x.id === c.id ? { ...x, done: !x.done } : x)) }))
                        }
                      />
                      <span className={c.done ? 'done' : ''}>{c.text}</span>
                    </label>
                    <button
                      type="button"
                      className="link"
                      aria-label={t('notes.removeChecklistItem', { text: c.text })}
                      onClick={() => setEditing((cur) => ({ ...cur, checklist: cur.checklist.filter((x) => x.id !== c.id) }))}
                    >
                      <span aria-hidden="true">✕</span>
                    </button>
                  </div>
                ))}
                <div className="memo-check-add-row">
                  <FormField label={t('notes.addChecklistLabel')}>
                    <input
                      type="text"
                      className="memo-input"
                      value={checkDraft}
                      placeholder={t('notes.addChecklistPh')}
                      onChange={(e) => setCheckDraft(e.target.value)}
                    />
                  </FormField>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      const txt = checkDraft.trim()
                      if (!txt) return
                      setEditing((cur) => ({
                        ...cur,
                        checklist: [...cur.checklist, { id: `c_${Date.now()}`, text: txt, done: false }],
                      }))
                      setCheckDraft('')
                    }}
                  >
                    {t('notes.addChecklistBtn')}
                  </button>
                </div>
              </div>
            </div>
            <label className="memo-field-label">
              <span>{t('notes.fieldTags')}</span>
              <input
                type="text"
                className="memo-input"
                value={editing.tagsText}
                placeholder={t('notes.fieldTagsPh')}
                onChange={(e) => setEditing((cur) => ({ ...cur, tagsText: e.target.value }))}
              />
            </label>
            <div className="memo-color-row">
              <span id={colorLabelId}>{t('notes.colorLabel')}</span>
              <ToggleChipGroup labelledBy={colorLabelId} style={{ padding: 0 }}>
                {COLORS.map((c) => (
                  <ToggleChip
                    key={c}
                    pressed={editing.color === c}
                    onClick={() => setEditing((cur) => ({ ...cur, color: c }))}
                  >
                    {c}
                  </ToggleChip>
                ))}
              </ToggleChipGroup>
            </div>
            <div className="memo-editor-actions">
              <button
                type="button"
                className="btn primary"
                disabled={saving || (!editing.id && !hasDraftContent(editing))}
                onClick={submitEditor}
              >
                {t('notes.save')}
              </button>
              {editing.id ? (
                <button type="button" className="btn ghost" disabled={saving} onClick={deleteEditing}>
                  {t('notes.delete')}
                </button>
              ) : null}
            </div>
          </div>
        </Sheet>
      ) : null}
    </div>
  )
}
