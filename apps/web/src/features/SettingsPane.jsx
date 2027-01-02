import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../api.js'
import { useInstallState, swState } from '../lib/useInstallState.js'
import { diagnosePwa } from '../lib/pwaDiagnose.js'
import { AsyncState, FormField, RefreshButton, Sheet, Spinner, ToggleChip, ToggleChipGroup, fmtBytes, fmtDateTime, relTime, resolveRemovalFocusTarget, useListRemovalFocus } from '../components/Ui.jsx'
import { haptic, isHapticEnabled, setHapticEnabled } from '../lib/haptic.js'
import { getActiveVibe, onVibeChange } from '../lib/vibe.js'
import { getActiveMotion, onMotionChange, setMotion } from '../lib/motion.js'
import { isSoundEnabled, playSound, setSoundEnabled } from '../lib/soundFx.js'
import { switchThemeWithTransition, switchVibeWithTransition } from '../lib/modeTransition.js'
import { foldAudit } from '../lib/auditFold.js'
import { readSnippetBars, setSnippetBar } from '../lib/snippetBars.js'
import { useI18n } from '../i18n/index.js'
import { LANGS, localizeError } from '../i18n/lang.js'
import { useTheme } from '../lib/useTheme.js'
import { PipelinePanel } from './PipelinePanel.jsx'
import { PairingRemediation } from '../components/PairingRemediation.jsx'
import { BOARD_KEY } from '../lib/repoPicker.js'
import { sep } from '../lib/format.js'
import { HM_EVENTS, emitHmEvent } from '../contracts/events.js'
import { useWakeSync } from '../lib/useWakeSync.js'
import {
  UNDO_TOAST_MS,
  createUndoQueue,
  getUndoTiming,
  onUndoTimingChange,
  resolveResetTargets,
  resolveUndoDelayMs,
  restoreAtIndex,
  setUndoTiming,
} from '../lib/undoCommit.js'
import { SnippetsResetPanel } from './SnippetsResetPanel.jsx'
import { PushAlertsSection } from './PushAlertsSection.jsx'

/** 設定タブ（状態参照・ログ・監査・表示設定・SPEC §6.1）。破壊的操作はタスクタブに集約。 */

/** インストール形態の判定（WebAPK は referrer が android-app://…）。表示名は呼び出し側で訳す。 */
function launchSourceKind() {
  try {
    const ref = document.referrer || ''
    if (ref.startsWith('android-app://')) return 'webapk'
    const standalone = window.matchMedia?.('(display-mode: standalone)')?.matches
    return standalone ? 'standalone' : 'browser'
  } catch {
    return 'unknown'
  }
}

/** 言語セレクタの選択肢（`Auto` は端末の言語に従う）。 */
const LANG_CHOICES = [
  { value: 'auto', key: 'settings.languageAuto' },
  ...LANGS.map((l) => ({ value: l, key: l === 'ja' ? 'settings.languageJa' : 'settings.languageEn' })),
]

/** テーマの選択肢（SPEC §7.1。`System` は端末の明暗に従う）。 */
const THEME_CHOICES = [
  { value: 'dark', key: 'settings.themeDark' },
  { value: 'light', key: 'settings.themeLight' },
  { value: 'system', key: 'settings.themeSystem' },
]

/** Vibe Mode の選択肢（SPEC-PILOT-V5 §3.1 / D24）。Serotonin でもハプティックは残る。 */
const VIBE_CHOICES = [
  { value: 'dopamine', key: 'settings.vibeDopamine' },
  { value: 'serotonin', key: 'settings.vibeSerotonin' },
]

/** Undo タイマーの選択肢（WCAG 2.2 SC 2.2.1 / G180 / G198）。 */
const UNDO_TIMING_CHOICES = [
  { value: 'default', key: 'settings.undoTimingDefault' },
  { value: 'extended', key: 'settings.undoTimingExtended' },
  { value: 'manual', key: 'settings.undoTimingManual' },
]

/**
 * 帯の表示トグル（SPEC-PILOT-V7 §3.4 / V7-4）。
 * チャット / 赤入れ / ターミナルの 3 箇所を個別に隠せる（既定は全 ON）。
 */
const BAR_CHOICES = [
  { id: 'chat', key: 'settings.barChat' },
  { id: 'annotation', key: 'settings.barAnnotation' },
  { id: 'term', key: 'settings.barTerm' },
]

/** ペアリング QR を整数ピクセル単位で canvas に描く（縮小ぼけによる読取不良対策）。 */
function PairQr({ rows, margin = 4, size = 300 }) {
  const ref = React.useRef(null)
  useEffect(() => {
    const c = ref.current
    if (!c || !rows?.length) return
    const n = rows.length + margin * 2
    const scale = Math.max(2, Math.floor(size / n))
    const dpr = Math.min(3, window.devicePixelRatio || 1)
    const px = n * scale
    const unit = Math.round(scale * dpr)
    c.width = px * dpr
    c.height = px * dpr
    c.style.width = `${px}px`
    c.style.height = `${px}px`
    const g = c.getContext('2d')
    g.imageSmoothingEnabled = false
    g.fillStyle = '#ffffff'
    g.fillRect(0, 0, c.width, c.height)
    g.fillStyle = '#000000'
    for (let y = 0; y < rows.length; y += 1) {
      for (let x = 0; x < rows[y].length; x += 1) {
        if (rows[y][x] !== '1') continue
        g.fillRect((x + margin) * unit, (y + margin) * unit, unit, unit)
      }
    }
  }, [rows, margin, size])
  return <canvas ref={ref} className="pair-qr-canvas" role="img" aria-label="Pairing QR" />
}

/** スニペット設定（チャット / 端末の共通モデル・SPEC §3.4 / D13）。 */
function SnippetsSection({ notify, lang, active = true }) {
  const { t } = useI18n()
  const [kind, setKind] = useState('chat')
  const [data, setData] = useState({ chat: null, term: null })
  const [loadingByKind, setLoadingByKind] = useState({ chat: true, term: true })
  const [errorByKind, setErrorByKind] = useState({ chat: null, term: null })
  const [draft, setDraft] = useState({ label: '', text: '', hot: false, run: true })
  const [edit, setEdit] = useState(null)
  const [busy, setBusy] = useState(false)
  const [resetOpen, setResetOpen] = useState(false)
  const [resetScope, setResetScope] = useState('chat')
  const customFocus = useListRemovalFocus()
  const snippetQueueRef = useRef(null)
  if (!snippetQueueRef.current) {
    snippetQueueRef.current = createUndoQueue({ delayMs: UNDO_TOAST_MS })
  }
  const prevActiveRef = useRef(active)

  const path = kind === 'term' ? '/api/snippets/term' : '/api/snippets'
  const eventName = kind === 'term' ? HM_EVENTS.TERM_SNIPPETS : HM_EVENTS.SNIPPETS
  const cur = data[kind]
  const overrides = cur?.overrides ?? {}
  const custom = cur?.custom ?? []
  const customMax = cur?.customMax ?? 16
  const builtin = (cur?.allSnippets ?? []).filter((s) => !s.custom)
  const mine = (cur?.allSnippets ?? []).filter((s) => s.custom)

  const load = useCallback(
    async ({ silent = false } = {}) => {
      if (!silent) {
        setLoadingByKind((prev) => ({ ...prev, [kind]: true }))
        setErrorByKind((prev) => ({ ...prev, [kind]: null }))
      }
      try {
        const d = await api(`${path}?lang=${encodeURIComponent(lang)}`)
        setData((prev) => ({ ...prev, [kind]: d }))
        setErrorByKind((prev) => ({ ...prev, [kind]: null }))
      } catch (e) {
        setErrorByKind((prev) => ({
          ...prev,
          [kind]: localizeError(e) || e?.message || t('common.error'),
        }))
        if (!silent) notify(e.message)
      } finally {
        setLoadingByKind((prev) => ({ ...prev, [kind]: false }))
      }
    },
    [path, kind, lang, notify, t],
  )

  useEffect(() => {
    load()
  }, [load])

  useWakeSync(() => {
    if (!snippetQueueRef.current.hasPending()) load({ silent: true })
  }, { active })

  useEffect(() => {
    if (prevActiveRef.current && !active) {
      snippetQueueRef.current.flush()
    }
    prevActiveRef.current = active
  }, [active])

  useEffect(() => () => {
    snippetQueueRef.current.flush()
  }, [])

  const save = useCallback(
    async (body, done) => {
      setBusy(true)
      try {
        await snippetQueueRef.current.flush()
        const d = await api(path, { method: 'PUT', body })
        setData((prev) => ({ ...prev, [kind]: d }))
        emitHmEvent(eventName)
        if (done) notify(done)
        return true
      } catch (e) {
        notify(e.message)
        return false
      } finally {
        setBusy(false)
      }
    },
    [path, kind, eventName, notify],
  )

  /** 組み込みの Hot を切り替える（override を書く）。 */
  const toggleHot = (s) =>
    save({ overrides: { ...overrides, [s.id]: { ...(overrides[s.id] ?? {}), hot: !s.hot } } })

  /** 組み込みの表示 / 非表示を切り替える。 */
  const toggleHidden = (s) =>
    save({ overrides: { ...overrides, [s.id]: { ...(overrides[s.id] ?? {}), hidden: !s.hidden } } })

  /** ユーザー定義を丸ごと保存する（追加・編集・削除の共通経路）。 */
  const saveCustom = (list, done) => save({ custom: list }, done)

  const toggleCustomHot = (s) =>
    saveCustom(custom.map((x) => (x.id === s.id ? { ...x, hot: !x.hot } : x)))

  const addDraft = async () => {
    const label = draft.label.trim()
    const text = draft.text.trim()
    if (!label || !text) return notify(t('settings.needNameAndText'))
    if (custom.length >= customMax) return notify(t('settings.snippetLimit', { max: customMax }))
    const item = { label, text, hot: draft.hot }
    if (kind === 'term') item.run = draft.run
    const ok = await saveCustom([...custom, item], t('settings.saved'))
    if (ok) setDraft({ label: '', text: '', hot: false, run: true })
  }

  const saveEdit = async () => {
    if (!edit) return
    const label = edit.label.trim()
    const text = edit.text.trim()
    if (!label || !text) return notify(t('settings.needNameAndText'))
    const next = custom.map((x) =>
      x.id === edit.id ? { ...x, label, text, hot: edit.hot, ...(kind === 'term' ? { run: edit.run } : {}) } : x,
    )
    const ok = await saveCustom(next, t('settings.saved'))
    if (ok) setEdit(null)
  }

  /** ユーザー定義を削除（楽観的削除＋調整可能 Undo トースト後に確定）。 */
  const removeCustom = (s) => {
    const targetKind = kind
    const targetPath = path
    const targetEvent = eventName
    const curData = data[targetKind]
    if (!curData) return
    const prevCustom = curData.custom ?? []
    const prevAll = curData.allSnippets ?? []
    const customIdx = prevCustom.findIndex((x) => x.id === s.id)
    const allIdx = prevAll.findIndex((x) => x.id === s.id)
    if (customIdx < 0) return
    const mineIds = mine.map((x) => x.id)
    const nextFocusKey = resolveRemovalFocusTarget(mineIds, mineIds.indexOf(s.id))
    const removedCustom = prevCustom[customIdx]
    const removedAll = allIdx >= 0 ? prevAll[allIdx] : null
    const nextCustom = prevCustom.filter((x) => x.id !== s.id)
    const nextAll = prevAll.filter((x) => x.id !== s.id)
    const delayMs = resolveUndoDelayMs(getUndoTiming())

    haptic('tap')
    if (edit?.id === s.id) setEdit(null)
    setData((prev) => {
      const entry = prev[targetKind]
      if (!entry) return prev
      return { ...prev, [targetKind]: { ...entry, custom: nextCustom, allSnippets: nextAll } }
    })

    const rollback = () => {
      setData((prev) => {
        const entry = prev[targetKind]
        if (!entry) return prev
        return {
          ...prev,
          [targetKind]: {
            ...entry,
            custom: restoreAtIndex(entry.custom, removedCustom, customIdx, (x) => x.id === removedCustom.id),
            allSnippets: removedAll
              ? restoreAtIndex(entry.allSnippets, removedAll, allIdx, (x) => x.id === removedAll.id)
              : entry.allSnippets,
          },
        }
      })
    }

    const handle = snippetQueueRef.current.schedule({
      delayMs,
      commit: () => api(targetPath, { method: 'PUT', body: { custom: nextCustom } }),
      rollback,
      onSuccess: (d, { isLatest }) => {
        if (isLatest) setData((prev) => ({ ...prev, [targetKind]: d }))
        emitHmEvent(targetEvent)
      },
      onError: (e) => notify(e.message),
    })

    notify(t('settings.snippetRemoved'), {
      durationMs: delayMs,
      timerControl: handle,
      onDismiss: () => customFocus.focusItemOrFallback(nextFocusKey),
      onExpire: () => customFocus.focusItemOrFallback(nextFocusKey),
      action: {
        label: t('common.undo'),
        onClick: () => {
          haptic('tap')
          if (handle.cancel()) {
            customFocus.focusItemOrFallback(s.id)
          }
        },
      },
    })
  }

  /** 既定に戻す（選択したスコープだけを初期化し、該当する画面に通知する・SPEC §3.4）。 */
  const resetDefaults = async (scope) => {
    setBusy(true)
    try {
      await snippetQueueRef.current.flush()
      const targets = resolveResetTargets(scope)
      const [chat, term] = await Promise.all([
        targets.resetChat ? api('/api/snippets', { method: 'PUT', body: { reset: true } }) : Promise.resolve(null),
        targets.resetTerm ? api('/api/snippets/term', { method: 'PUT', body: { reset: true } }) : Promise.resolve(null),
      ])
      setData((prev) => ({
        chat: targets.resetChat ? chat : prev.chat,
        term: targets.resetTerm ? term : prev.term,
      }))
      if ((kind === 'chat' && targets.resetChat) || (kind === 'term' && targets.resetTerm)) {
        setEdit(null)
        setDraft({ label: '', text: '', hot: false, run: true })
      }
      if (targets.resetChat) emitHmEvent(HM_EVENTS.SNIPPETS)
      if (targets.resetTerm) emitHmEvent(HM_EVENTS.TERM_SNIPPETS)
      setResetOpen(false)
      const doneKey =
        targets.scope === 'chat'
          ? 'settings.snippetResetChatDone'
          : targets.scope === 'term'
            ? 'settings.snippetResetTermDone'
            : 'settings.snippetResetDone'
      notify(t(doneKey))
    } catch (e) {
      notify(e.message)
    } finally {
      setBusy(false)
    }
  }

  const toggleResetPanel = () => {
    haptic('tap')
    setResetOpen((open) => {
      if (!open) setResetScope(kind)
      return !open
    })
  }

  const switchKind = (nextKind) => {
    if (nextKind === kind) return
    snippetQueueRef.current.flush()
    setKind(nextKind)
  }

  return (
    <>
      {/* 見出しはカード共通の枠（SPEC §3.4-2）。右端に「既定に戻す」開示トグル */}
      <div className="settings-card-head">
        <span className="settings-card-icon" aria-hidden="true">
          ⚡
        </span>
        <span className="settings-card-title">{t('settings.snippets')}</span>
        <span className="settings-card-action">
          <button
            type="button"
            className="link"
            disabled={busy}
            aria-expanded={resetOpen}
            onClick={toggleResetPanel}
          >
            {resetOpen ? t('common.close') : t('settings.snippetReset')}
          </button>
        </span>
      </div>

      {resetOpen ? (
        <SnippetsResetPanel
          scope={resetScope}
          onScopeChange={setResetScope}
          busy={busy}
          onConfirm={resetDefaults}
        />
      ) : null}

      <ToggleChipGroup label={t('settings.snippets')} style={{ marginTop: resetOpen ? 0 : 10, marginBottom: 10 }}>
        <ToggleChip pressed={kind === 'chat'} onClick={() => switchKind('chat')}>
          {t('settings.snippetChat')}
        </ToggleChip>
        <ToggleChip pressed={kind === 'term'} onClick={() => switchKind('term')}>
          {t('settings.snippetTerm')}
        </ToggleChip>
      </ToggleChipGroup>

      <AsyncState
        loading={!cur && Boolean(loadingByKind[kind])}
        error={!cur ? errorByKind[kind] : null}
        onRetry={() => load()}
      >
      <div className="list-head">
        <span>{t('settings.snippetBuiltin')}</span>
      </div>
      <div className="list">
        {builtin.map((s) => (
          <div key={s.id} className="row static">
            <span className="row-main" style={{ minWidth: 0 }}>
              <span className="row-title" style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {s.label}
              </span>
              <span className="row-sub" style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {s.text.replace(/\n/g, ' ')}
              </span>
            </span>
            <ToggleChip
              pressed={Boolean(s.hot)}
              disabled={busy}
              onClick={() => toggleHot(s)}
              aria-label={`${t('settings.snippetHot')} ${s.label || ''}`.trim()}
            >
              {t('settings.snippetHot')}
            </ToggleChip>
            <ToggleChip
              pressed={!s.hidden}
              disabled={busy}
              onClick={() => toggleHidden(s)}
              aria-label={`${t('settings.snippetShow')} ${s.label || ''}`.trim()}
            >
              {t('settings.snippetShow')}
            </ToggleChip>
          </div>
        ))}
        {!builtin.length ? <div className="empty">{t('settings.snippetsEmpty')}</div> : null}
      </div>

      <div className="list-head" ref={customFocus.fallbackRef} tabIndex={-1}>
        <span>{t('settings.customSnippets', { count: custom.length, max: customMax })}</span>
      </div>
      <div className="list">
        {mine.map((s) => (
          <div key={s.id} className="row static">
            <span className="row-main" style={{ minWidth: 0 }}>
              <span className="row-title">
                {s.label}
                {s.hot ? <span className="pill" style={{ marginLeft: 8 }}>{t('settings.bar')}</span> : null}
                {kind === 'term' && s.run ? <span className="pill" style={{ marginLeft: 6 }}>{t('term.run')}</span> : null}
                {s.hidden ? <span className="pill" style={{ marginLeft: 6 }}>{t('settings.snippetHiddenPill')}</span> : null}
              </span>
              <span className="row-sub" style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {s.text.replace(/\n/g, ' ')}
              </span>
            </span>
            <ToggleChip
              pressed={Boolean(s.hot)}
              disabled={busy}
              onClick={() => toggleCustomHot(s)}
              aria-label={`${t('settings.snippetHot')} ${s.label || ''}`.trim()}
            >
              {t('settings.snippetHot')}
            </ToggleChip>
            <button
              type="button"
              className="link"
              disabled={busy}
              aria-label={`${t('settings.snippetEdit')} ${s.label || ''}`.trim()}
              onClick={() => setEdit({ id: s.id, label: s.label, text: s.text, hot: s.hot, run: s.run !== false })}
            >
              {t('settings.snippetEdit')}
            </button>
            <button
              ref={customFocus.registerItem(s.id)}
              type="button"
              className="link"
              disabled={busy}
              aria-label={`${t('settings.delete')} ${s.label || ''}`.trim()}
              onClick={() => removeCustom(s)}
            >
              {t('settings.delete')}
            </button>
          </div>
        ))}
        {!mine.length ? <div className="empty">{t('settings.snippetsEmpty')}</div> : null}
      </div>

      {edit ? (
        <div className="card" style={{ marginTop: 10 }}>
          <div className="row-sub" style={{ marginBottom: 8 }}>{t('settings.snippetEditTitle')}</div>
          <FormField label={t('settings.snippetNameLabel')}>
            <input
              className="inp"
              placeholder={t('settings.snippetNamePlaceholder')}
              maxLength={20}
              value={edit.label}
              onChange={(e) => setEdit({ ...edit, label: e.target.value })}
            />
          </FormField>
          <FormField
            label={kind === 'term' ? t('settings.snippetCommandLabel') : t('settings.snippetTextLabel')}
            style={{ marginTop: 8 }}
          >
            <textarea
              className="inp"
              placeholder={kind === 'term' ? t('settings.snippetCommandPlaceholder') : t('settings.snippetTextPlaceholder')}
              rows={3}
              maxLength={400}
              value={edit.text}
              onChange={(e) => setEdit({ ...edit, text: e.target.value })}
              style={{ resize: 'vertical', fontFamily: 'inherit' }}
            />
          </FormField>
          <label className="row-sub" style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 10 }}>
            <input type="checkbox" checked={edit.hot} onChange={(e) => setEdit({ ...edit, hot: e.target.checked })} />
            {t('settings.showInBar')}
          </label>
          {kind === 'term' ? (
            <label className="row-sub" style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 8 }}>
              <input type="checkbox" checked={edit.run} onChange={(e) => setEdit({ ...edit, run: e.target.checked })} />
              {t('settings.snippetRun')}
            </label>
          ) : null}
          <div className="row" style={{ marginTop: 10 }}>
            <button className="btn" disabled={busy} onClick={saveEdit}>
              {t('settings.snippetSave')}
            </button>
            <button className="link" style={{ marginLeft: 10 }} onClick={() => setEdit(null)}>
              {t('settings.snippetCancel')}
            </button>
          </div>
        </div>
      ) : null}

      <div className="card" style={{ marginTop: 10 }}>
        <div className="row-sub" style={{ marginBottom: 8 }}>{t('settings.snippetAddTitle')}</div>
        <FormField label={t('settings.snippetNameLabel')}>
          <input
            className="inp"
            placeholder={t('settings.snippetNamePlaceholder')}
            maxLength={20}
            value={draft.label}
            onChange={(e) => setDraft({ ...draft, label: e.target.value })}
          />
        </FormField>
        <FormField
          label={kind === 'term' ? t('settings.snippetCommandLabel') : t('settings.snippetTextLabel')}
          style={{ marginTop: 8 }}
        >
          <textarea
            className="inp"
            placeholder={kind === 'term' ? t('settings.snippetCommandPlaceholder') : t('settings.snippetTextPlaceholder')}
            rows={3}
            maxLength={400}
            value={draft.text}
            onChange={(e) => setDraft({ ...draft, text: e.target.value })}
            style={{ resize: 'vertical', fontFamily: 'inherit' }}
          />
        </FormField>
        <label className="row-sub" style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 10 }}>
          <input type="checkbox" checked={draft.hot} onChange={(e) => setDraft({ ...draft, hot: e.target.checked })} />
          {t('settings.showInBar')}
        </label>
        {kind === 'term' ? (
          <label className="row-sub" style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 8 }}>
            <input type="checkbox" checked={draft.run} onChange={(e) => setDraft({ ...draft, run: e.target.checked })} />
            {t('settings.snippetRun')}
          </label>
        ) : null}
        <button
          className="btn"
          onClick={addDraft}
          disabled={busy || custom.length >= customMax}
          style={{ marginTop: 10 }}
        >
          {busy ? t('settings.saving') : t('settings.snippetAdd')}
        </button>
      </div>
      </AsyncState>

      <div className="row-sub" style={{ padding: '10px 6px 0', lineHeight: 1.7 }}>
        {t('settings.snippetHint')}
      </div>
    </>
  )
}

/** 設定タブのショートカットナビ（SPEC-PILOT-V3 §3.4）。並び順がカードの並び順。 */
const SECTIONS = [
  { id: 'sec-appearance', icon: '🎨', key: 'settings.secAppearance' },
  { id: 'sec-push', icon: '🔔', key: 'settings.secPush' },
  { id: 'sec-pairing', icon: '📱', key: 'settings.secPairing' },
  { id: 'sec-snippets', icon: '⚡', key: 'settings.secSnippets' },
  { id: 'sec-pipeline', icon: '🏗️', key: 'settings.secPipeline' },
  { id: 'sec-repos', icon: '📁', key: 'settings.secRepos' },
  { id: 'sec-audit', icon: '🛡️', key: 'settings.secAudit' },
  { id: 'sec-status', icon: '🩺', key: 'settings.secStatus' },
]

/** カード見出し（アイコン＋見出し＋右端の操作）。6 カードで共通の枠。 */
function CardHead({ icon, title, action }) {
  return (
    <div className="settings-card-head">
      <span className="settings-card-icon" aria-hidden="true">
        {icon}
      </span>
      <h2 className="settings-card-title">{title}</h2>
      {action ? <span className="settings-card-action">{action}</span> : null}
    </div>
  )
}

export function SettingsPane({ overview, notify, refresh, active = true }) {
  const { lang, t, pref, setPref } = useI18n()
  const { pref: themePref, setPref: setThemePref } = useTheme()
  const install = useInstallState()
  const [diag, setDiag] = useState(null)
  const [diagBusy, setDiagBusy] = useState(false)
  const [audit, setAudit] = useState(null)
  /** 監査ログ 9 件目以降の展開状態（SPEC §3.4）。 */
  const [auditExpanded, setAuditExpanded] = useState(false)
  const [log, setLog] = useState(null)
  const [loadingLogs, setLoadingLogs] = useState({})
  const [sessions, setSessions] = useState(null)
  const [sessionsLoading, setSessionsLoading] = useState(true)
  const [sessionsError, setSessionsError] = useState(null)
  const [hapticOn, setHapticOn] = useState(() => isHapticEnabled())
  // Vibe Mode と効果音（SPEC-PILOT-V5 §3.1 / D24）。切替はその場で `<html data-vibe>` に効く
  const [vibeMode, setVibeMode] = useState(() => getActiveVibe())
  const [motionMode, setMotionMode] = useState(() => getActiveMotion())
  const [undoTiming, setUndoTimingState] = useState(() => getUndoTiming())
  const [soundOn, setSoundOn] = useState(() => isSoundEnabled())
  // 帯の表示トグル（SPEC-PILOT-V7 §3.4 / V7-4）。既定は全 ON、切替は保存＋即時反映
  const [bars, setBars] = useState(() => readSnippetBars())
  useEffect(() => onVibeChange(setVibeMode), [])
  useEffect(() => onMotionChange(setMotionMode), [])
  useEffect(() => onUndoTimingChange(setUndoTimingState), [])
  const motionReduced = motionMode === 'reduced'

  // リポジトリ（自動スキャン先・追加・非表示）。SPEC §5.1
  const [repoList, setRepoList] = useState([])
  const [scanDirs, setScanDirs] = useState([])
  const [scanDraft, setScanDraft] = useState('')
  const [pathDraft, setPathDraft] = useState('')
  const [repoBusy, setRepoBusy] = useState(false)
  const repoFocus = useListRemovalFocus()
  const scanDirFocus = useListRemovalFocus()
  const repoQueueRef = useRef(null)
  if (!repoQueueRef.current) {
    repoQueueRef.current = createUndoQueue({ delayMs: UNDO_TOAST_MS })
  }
  const scanDirQueueRef = useRef(null)
  if (!scanDirQueueRef.current) {
    scanDirQueueRef.current = createUndoQueue({ delayMs: UNDO_TOAST_MS })
  }
  const prevSettingsActiveRef = useRef(active)

  // ペアリング QR（SPEC §8.2）。認証済みセッションから 2 台目を迎える。
  const [pairing, setPairing] = useState(null)
  const [pairBusy, setPairBusy] = useState(false)
  const [pairNow, setPairNow] = useState(() => Date.now())

  const pairExpiresAt = pairing?.expiresAt ? Number(pairing.expiresAt) : 0
  useEffect(() => {
    if (!pairExpiresAt) return undefined
    setPairNow(Date.now())
    const id = setInterval(() => setPairNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [pairExpiresAt])

  const pairMinutes = pairExpiresAt ? Math.max(0, Math.ceil((pairExpiresAt - pairNow) / 60000)) : 0
  const pairExpired = Boolean(pairExpiresAt) && pairMinutes === 0

  const openPairing = useCallback(async () => {
    haptic('tap')
    setPairBusy(true)
    try {
      const d = await api('/api/auth/pairing')
      setPairing(d)
      setPairNow(Date.now())
    } catch (e) {
      notify?.(e.message)
    } finally {
      setPairBusy(false)
    }
  }, [notify])

  const copyPairUrl = useCallback(
    async (url) => {
      try {
        await navigator.clipboard.writeText(url)
        notify?.(t('settings.pairingCopied'))
      } catch {
        notify?.(url)
      }
    },
    [notify, t],
  )

  const copyPairCode = useCallback(
    async (code) => {
      try {
        await navigator.clipboard.writeText(code)
        notify?.(t('settings.pairingCodeCopied'))
      } catch {
        notify?.(code)
      }
    },
    [notify, t],
  )

  const loadRepos = useCallback(
    async ({ silent = false } = {}) => {
      try {
        const d = await api('/api/repos')
        setRepoList(Array.isArray(d?.repos) ? d.repos : [])
        setScanDirs(Array.isArray(d?.scanDirs) ? d.scanDirs : [])
        return true
      } catch (e) {
        if (!silent) notify(e.message)
        return false
      }
    },
    [notify],
  )

  /** リポジトリ設定の書き込み（追加・走査先の更新・再スキャン）。 */
  const saveRepos = useCallback(
    async ({ method = 'POST', path = '/api/repos', body, done }) => {
      setRepoBusy(true)
      try {
        await Promise.all([repoQueueRef.current.flush(), scanDirQueueRef.current.flush()])
        const d = await api(path, { method, body })
        setRepoList(Array.isArray(d?.repos) ? d.repos : [])
        if (Array.isArray(d?.scanDirs)) setScanDirs(d.scanDirs)
        notify(done)
        return true
      } catch (e) {
        notify(e.message)
        return false
      } finally {
        setRepoBusy(false)
      }
    },
    [notify],
  )

  /** リポジトリ非表示（楽観的削除＋調整可能 Undo トースト後に DELETE を確定）。 */
  const hideRepo = useCallback(
    (repo) => {
      const idx = repoList.findIndex((x) => x.id === repo.id)
      if (idx < 0) return
      const nextFocusKey = resolveRemovalFocusTarget(repoList.map((x) => x.id), idx)
      const delayMs = resolveUndoDelayMs(getUndoTiming())
      haptic('tap')
      setRepoList((prev) => prev.filter((x) => x.id !== repo.id))
      const handle = repoQueueRef.current.schedule({
        delayMs,
        commit: () => api(`/api/repos/${encodeURIComponent(repo.id)}`, { method: 'DELETE' }),
        rollback: () => setRepoList((prev) => restoreAtIndex(prev, repo, idx, (x) => x.id === repo.id)),
        onSuccess: (d, { isLatest }) => {
          if (isLatest && Array.isArray(d?.repos)) setRepoList(d.repos)
          if (isLatest && !scanDirQueueRef.current.hasPending() && Array.isArray(d?.scanDirs)) {
            setScanDirs(d.scanDirs)
          }
        },
        onError: (e) => notify(e.message),
      })
      notify(t('settings.repoHidden'), {
        durationMs: delayMs,
        timerControl: handle,
        onDismiss: () => repoFocus.focusItemOrFallback(nextFocusKey),
        onExpire: () => repoFocus.focusItemOrFallback(nextFocusKey),
        action: {
          label: t('common.undo'),
          onClick: () => {
            haptic('tap')
            if (handle.cancel()) {
              repoFocus.focusItemOrFallback(repo.id)
            }
          },
        },
      })
    },
    [repoList, notify, t, repoFocus],
  )

  /** 走査先フォルダの削除（楽観的削除＋調整可能 Undo トースト後に確定）。 */
  const removeScanDir = useCallback(
    (dir) => {
      const idx = scanDirs.findIndex((x) => x === dir)
      if (idx < 0) return
      const nextFocusKey = resolveRemovalFocusTarget(scanDirs, idx)
      const nextScanDirs = scanDirs.filter((x) => x !== dir)
      const delayMs = resolveUndoDelayMs(getUndoTiming())
      haptic('tap')
      setScanDirs(nextScanDirs)
      const handle = scanDirQueueRef.current.schedule({
        delayMs,
        commit: () => api('/api/repos', { method: 'POST', body: { scanDirs: nextScanDirs } }),
        rollback: () => setScanDirs((prev) => restoreAtIndex(prev, dir, idx, (x) => x === dir)),
        onSuccess: (d, { isLatest }) => {
          if (isLatest && Array.isArray(d?.scanDirs)) setScanDirs(d.scanDirs)
          if (isLatest && !repoQueueRef.current.hasPending() && Array.isArray(d?.repos)) {
            setRepoList(d.repos)
          }
        },
        onError: (e) => notify(e.message),
      })
      notify(t('settings.scanDirRemoved'), {
        durationMs: delayMs,
        timerControl: handle,
        onDismiss: () => scanDirFocus.focusItemOrFallback(nextFocusKey),
        onExpire: () => scanDirFocus.focusItemOrFallback(nextFocusKey),
        action: {
          label: t('common.undo'),
          onClick: () => {
            haptic('tap')
            if (handle.cancel()) {
              scanDirFocus.focusItemOrFallback(dir)
            }
          },
        },
      })
    },
    [scanDirs, notify, t, scanDirFocus],
  )

  const loadAudit = useCallback(
    async ({ silent = false } = {}) => {
      try {
        const d = await api('/api/audit?lines=80')
        setAudit(d.lines ?? [])
        return true
      } catch (e) {
        if (!silent) notify(e.message)
        return false
      }
    },
    [notify],
  )

  const loadSessions = useCallback(
    async ({ silent = false } = {}) => {
      if (!silent) {
        setSessionsLoading(true)
        setSessionsError(null)
      }
      try {
        const d = await api('/api/sessions?limit=5')
        setSessions(d.sessions ?? [])
        setSessionsError(null)
      } catch (e) {
        setSessionsError(localizeError(e) || e?.message || t('common.error'))
      } finally {
        setSessionsLoading(false)
      }
    },
    [t],
  )
  useEffect(() => {
    loadAudit()
    loadRepos()
    loadSessions()
  }, [loadAudit, loadRepos, loadSessions])
  useWakeSync(() => {
    loadAudit({ silent: true })
    if (!repoQueueRef.current.hasPending() && !scanDirQueueRef.current.hasPending()) {
      loadRepos({ silent: true })
    }
    loadSessions({ silent: true })
  }, { active })

  useEffect(() => {
    if (prevSettingsActiveRef.current && !active) {
      repoQueueRef.current.flush()
      scanDirQueueRef.current.flush()
    }
    prevSettingsActiveRef.current = active
  }, [active])

  useEffect(() => () => {
    repoQueueRef.current.flush()
    scanDirQueueRef.current.flush()
  }, [])

  const openLog = async (name) => {
    if (loadingLogs[name]) return
    setLoadingLogs((prev) => ({ ...prev, [name]: true }))
    try {
      const d = await api(`/api/logs?file=${encodeURIComponent(name)}&lines=200`)
      setLog({ name: d.file, text: d.text })
    } catch (e) {
      notify(e.message)
    } finally {
      setLoadingLogs((prev) => {
        const next = { ...prev }
        delete next[name]
        return next
      })
    }
  }

  /** ショートカットチップ → 対象カードへスムーズスクロール（粘着バー分は scroll-margin で逃がす）。 */
  const scrollToSection = useCallback((id) => {
    haptic('tap')
    const el = typeof document !== 'undefined' ? document.getElementById(id) : null
    el?.scrollIntoView?.({ behavior: 'smooth', block: 'start' })
  }, [])

  const mem = overview?.system?.memory
  const disk = overview?.system?.disk
  const bridge = overview?.bridge
  const kanbanStats = overview?.kanban

  // 監査ログは API が古い順で返すので、新しい順に直してから 8 件に折りたたむ（SPEC §3.4）
  const auditNewestFirst = useMemo(
    () => (Array.isArray(audit) ? audit.slice().reverse() : []),
    [audit],
  )
  const auditFold = useMemo(
    () => foldAudit(auditNewestFirst, { expanded: auditExpanded }),
    [auditNewestFirst, auditExpanded],
  )

  const sourceKind = launchSourceKind()
  const sourceLabel =
    sourceKind === 'standalone'
      ? t('settings.standalone')
      : sourceKind === 'browser'
        ? t('settings.browser')
        : sourceKind === 'webapk'
          ? 'WebAPK'
          : '—'

  return (
    <div className="pane center-readable">
      {/* 粘着ショートカットナビ（SPEC §3.4-1）。タップで各カードへ移動する */}
      <nav className="settings-nav" aria-label={t('settings.sections')}>
        {SECTIONS.map((s) => (
          <button key={s.id} type="button" className="settings-nav-chip" onClick={() => scrollToSection(s.id)}>
            <span aria-hidden="true">{s.icon}</span>
            <span>{t(s.key)}</span>
          </button>
        ))}
      </nav>

      {/* 1. 外観・端末 */}
      <section id="sec-appearance" className="card settings-card">
        <CardHead icon="🎨" title={t('settings.secAppearance')} />

        <div className="list-head">
          <span>{t('settings.language')}</span>
        </div>
        <div className="chips" style={{ marginBottom: 10 }} role="group" aria-label={t('settings.language')}>
          {LANG_CHOICES.map((o) => (
            <button
              key={o.value}
              type="button"
              className={`chip${pref === o.value ? ' on' : ''}`}
              aria-pressed={pref === o.value}
              lang={o.value === 'auto' ? undefined : o.value}
              onClick={() => {
                haptic('tap')
                setPref(o.value)
              }}
            >
              {t(o.key)}
            </button>
          ))}
        </div>

        {/* テーマ（SPEC §7.1）。Dark が既定、System は端末の明暗に追従する */}
        <div className="list-head">
          <span>{t('settings.theme')}</span>
        </div>
        <div className="chips" style={{ marginBottom: 10 }} role="group" aria-label={t('settings.theme')}>
          {THEME_CHOICES.map((o) => (
            <button
              key={o.value}
              type="button"
              className={`chip${themePref === o.value ? ' on' : ''}`}
              aria-pressed={themePref === o.value}
              onClick={(e) => {
                haptic('tap')
                switchThemeWithTransition(o.value, setThemePref, e)
              }}
            >
              {t(o.key)}
            </button>
          ))}
        </div>

        {/* Vibe Mode（SPEC-PILOT-V5 §3.1 / D24）。画面切替なしで 1 タップ */}
        <div className="list-head">
          <span>{t('settings.vibe')}</span>
        </div>
        <div className="chips" style={{ marginBottom: 6 }} role="group" aria-label={t('settings.vibe')}>
          {VIBE_CHOICES.map((o) => (
            <button
              key={o.value}
              type="button"
              className={`chip vibe-chip${vibeMode === o.value ? ' on' : ''}`}
              aria-pressed={vibeMode === o.value}
              onClick={(e) => {
                haptic('tap')
                const applied = switchVibeWithTransition(o.value, e)
                setVibeMode(applied)
                notify?.(t('settings.vibeSwitched', { mode: t(o.key) }))
              }}
            >
              {t(o.key)}
            </button>
          ))}
        </div>
        <p className="row-sub" style={{ marginBottom: 8, lineHeight: 1.6 }}>
          {t('settings.vibeHint')}
        </p>

        <div className="kv" style={{ alignItems: 'center', marginBottom: 8 }}>
          <span>
            {t('settings.reduceMotion')}
            <span className="row-sub" style={{ display: 'block', lineHeight: 1.5, marginTop: 2 }}>
              {t('settings.reduceMotionHint')}
            </span>
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={motionReduced}
            aria-label={t('settings.reduceMotion')}
            className={`hm-switch${motionReduced ? ' on' : ''}`}
            onClick={() => {
              haptic('tap')
              setMotion(motionReduced ? 'full' : 'reduced')
            }}
          >
            <span className="hm-switch-knob" />
          </button>
        </div>

        {/* Undo タイマー設定（WCAG 2.2 SC 2.2.1 / G180 / G198） */}
        <div className="list-head">
          <span>{t('settings.undoTiming')}</span>
        </div>
        <ToggleChipGroup label={t('settings.undoTiming')} style={{ marginBottom: 6 }}>
          {UNDO_TIMING_CHOICES.map((o) => (
            <ToggleChip
              key={o.value}
              pressed={undoTiming === o.value}
              onClick={() => {
                haptic('tap')
                setUndoTiming(o.value)
              }}
            >
              {t(o.key)}
            </ToggleChip>
          ))}
        </ToggleChipGroup>
        <p className="row-sub" style={{ marginBottom: 8, lineHeight: 1.6 }}>
          {t('settings.undoTimingHint')}
        </p>

        <div className="kv" style={{ alignItems: 'center' }}>
          <span>{t('settings.haptics')}</span>
          <button
            type="button"
            role="switch"
            aria-checked={hapticOn}
            aria-label={t('settings.haptics')}
            className={`hm-switch${hapticOn ? ' on' : ''}`}
            onClick={() => {
              const next = setHapticEnabled(!hapticOn)
              setHapticOn(next)
              if (next) haptic('tap')
            }}
          >
            <span className="hm-switch-knob" />
          </button>
        </div>

        {/* 効果音（Web Audio 合成・外部ファイルなし）。Dopamine のときだけ意味を持つ */}
        <div className="kv" style={{ alignItems: 'center', marginTop: 8 }}>
          <span>
            {t('settings.sound')}
            <span className="row-sub" style={{ display: 'block', lineHeight: 1.5, marginTop: 2 }}>
              {t('settings.soundHint')}
            </span>
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={soundOn}
            aria-label={t('settings.sound')}
            className={`hm-switch${soundOn ? ' on' : ''}`}
            onClick={() => {
              const next = setSoundEnabled(!soundOn)
              setSoundOn(next)
              haptic('tap')
              // ON にした瞬間に 1 音鳴らして確かめられるようにする（ユーザー操作内なので iOS でも鳴る）
              if (next) playSound('approve')
            }}
          >
            <span className="hm-switch-knob" />
          </button>
        </div>

        {/* 帯の表示（SPEC-PILOT-V7 §3.4 / V7-4）。隠しても機能は各画面の入口から使える */}
        <div className="list-head">
          <span>{t('settings.bars')}</span>
        </div>
        {BAR_CHOICES.map((b) => (
          <div key={b.id} className="kv" style={{ alignItems: 'center', marginTop: 8 }}>
            <span>{t(b.key)}</span>
            <button
              type="button"
              role="switch"
              aria-checked={bars[b.id] !== false}
              aria-label={t(b.key)}
              data-bar={b.id}
              className={`hm-switch${bars[b.id] !== false ? ' on' : ''}`}
              onClick={() => {
                haptic('tap')
                setBars(setSnippetBar(b.id, bars[b.id] === false))
              }}
            >
              <span className="hm-switch-knob" />
            </button>
          </div>
        ))}
        <p className="row-sub" style={{ marginTop: 8, marginBottom: 0, lineHeight: 1.6 }}>
          {t('settings.barsHint')}
        </p>
      </section>

      {/* Push alerts */}
      <PushAlertsSection notify={notify} lang={lang} active={active} />

      {/* 2. ペアリング */}
      <section id="sec-pairing" className="card settings-card">
        <CardHead icon="📱" title={t('settings.secPairing')} />
        <div className="row-sub" style={{ marginTop: 8, lineHeight: 1.6 }}>
          {t('settings.pairingHint')}
        </div>
        <button className="btn hm-btn-inner" style={{ marginTop: 10 }} disabled={pairBusy} onClick={openPairing}>
          {pairBusy ? <Spinner size={14} /> : null}
          <span>{pairBusy ? t('settings.pairingLoading') : t('settings.showPairingQr')}</span>
        </button>
      </section>

      {/* 3. スニペット（見出しは SnippetsSection 側が描く） */}
      <section id="sec-snippets" className="card settings-card">
        <SnippetsSection notify={notify} lang={lang} active={active} />
      </section>

      {/* 4. パイプライン＆Architect（SPEC V5 §3.2・§3.3 / D25・D26①）
          Architect のランナー（Hermes Native のみ）と 1 タップ環境最適化。 */}
      <section id="sec-pipeline" className="card settings-card">
        <CardHead icon="🏗️" title={t('settings.secPipeline')} />
        <PipelinePanel
          notify={notify}
          active={active}
          board={
            (() => {
              try {
                return localStorage.getItem(BOARD_KEY) ?? ''
              } catch {
                return ''
              }
            })()
          }
        />
      </section>

      {/* 4. リポジトリ管理 */}
      <section id="sec-repos" className="card settings-card" ref={repoFocus.fallbackRef} tabIndex={-1}>
        <CardHead
          icon="📁"
          title={t('settings.repos', { count: repoList.length })}
          action={
            <button
              className="link"
              disabled={repoBusy}
              onClick={async () => {
                haptic('tap')
                await saveRepos({ path: '/api/repos/scan', done: t('settings.rescanned') })
              }}
            >
              {t('settings.rescan')}
            </button>
          }
        />
        <div className="list">
          {repoList.map((r) => {
            const repoLabel = String(r.label ?? '').trim()
            return (
              <div key={r.id} className="row static">
                <span className="row-main" style={{ minWidth: 0 }}>
                  <span className="row-title">
                    {r.label}
                    {r.source === 'custom' ? (
                      <span className="pill" style={{ marginLeft: 8 }}>
                        {t('settings.manual')}
                      </span>
                    ) : null}
                  </span>
                  <span className="row-sub" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {t('settings.repoLine', { path: r.path, source: r.source, count: r.boards?.length ?? 0 })}
                  </span>
                </span>
                <button
                  ref={repoFocus.registerItem(r.id)}
                  type="button"
                  className="link"
                  aria-label={repoLabel ? t('settings.hideRepoAria', { name: repoLabel }) : undefined}
                  disabled={repoBusy}
                  onClick={() => hideRepo(r)}
                >
                  {t('settings.hide')}
                </button>
              </div>
            )
          })}
          {!repoList.length ? <div className="empty">{t('settings.reposEmpty')}</div> : null}
        </div>

        <div className="list-head" ref={scanDirFocus.fallbackRef} tabIndex={-1}>
          <span>{t('settings.scanDirs')}</span>
        </div>
        <div className="list">
          {scanDirs.map((d) => {
            const scanPath = String(d ?? '').trim()
            return (
              <div key={d} className="row static">
                <span className="row-main" style={{ minWidth: 0 }}>
                  <span className="row-title mono">{d}</span>
                </span>
                <button
                  ref={scanDirFocus.registerItem(d)}
                  type="button"
                  className="link"
                  aria-label={scanPath ? t('settings.deleteScanDirAria', { path: scanPath }) : undefined}
                  disabled={repoBusy}
                  onClick={() => removeScanDir(d)}
                >
                  {t('settings.delete')}
                </button>
              </div>
            )
          })}
          {!scanDirs.length ? <div className="empty">{t('settings.scanDirsEmpty')}</div> : null}
        </div>

        <FormField label={t('settings.scanDirLabel')} style={{ marginTop: 10 }}>
          <input
            className="inp"
            placeholder={t('settings.scanDirPlaceholder')}
            maxLength={200}
            value={scanDraft}
            onChange={(e) => setScanDraft(e.target.value)}
          />
        </FormField>
        <button
          className="btn"
          disabled={repoBusy || !scanDraft.trim()}
          style={{ marginTop: 8 }}
          onClick={async () => {
            const next = [...scanDirs, scanDraft.trim()]
            if (await saveRepos({ body: { scanDirs: next }, done: t('settings.scanDirAdded') })) setScanDraft('')
          }}
        >
          {t('settings.addScanDir')}
        </button>
        <FormField label={t('settings.repoPathLabel')} style={{ marginTop: 10 }}>
          <input
            className="inp"
            placeholder={t('settings.repoPathPlaceholder')}
            maxLength={300}
            value={pathDraft}
            onChange={(e) => setPathDraft(e.target.value)}
          />
        </FormField>
        <button
          className="btn"
          disabled={repoBusy || !pathDraft.trim()}
          style={{ marginTop: 8 }}
          onClick={async () => {
            if (await saveRepos({ body: { path: pathDraft.trim() }, done: t('settings.repoAdded') })) setPathDraft('')
          }}
        >
          {t('settings.addRepo')}
        </button>
      </section>

      {/* 5. 監査＆ログ（監査ログは最新 8 件＋アコーディオン） */}
      <section id="sec-audit" className="card settings-card">
        <CardHead
          icon="🛡️"
          title={t('settings.secAudit')}
          action={<RefreshButton variant="link" onRefresh={loadAudit} />}
        />

        <div className="list-head">
          <span>{t('settings.logs')}</span>
        </div>
        <div className="row">
          {['gateway', 'errors', 'agent'].map((n) => {
            const isBusy = Boolean(loadingLogs[n])
            return (
              <button
                key={n}
                type="button"
                className="chip hm-btn-inner"
                disabled={isBusy}
                aria-busy={isBusy}
                onClick={() => {
                  haptic('tap')
                  openLog(n)
                }}
                style={{ marginRight: 6 }}
              >
                {isBusy ? <Spinner size={12} /> : null}
                <span>{n}.log</span>
              </button>
            )
          })}
        </div>

        <div className="list-head">
          <span>{t('settings.audit')}</span>
        </div>
        <div className="list">
          {auditFold.visible.map((a, i) => (
            <div key={`${a.at ?? 'x'}-${a.kind ?? ''}-${i}`} className="row static">
              <span className="row-main">
                <span className="row-title">{a.kind}</span>
                <span className="row-sub">
                  {fmtDateTime(a.at)}
                  {a.task ? ` ${sep()} ${a.task}` : ''}
                  {a.action ? ` ${sep()} ${a.action}` : ''}
                  {a.ok === false ? ` ${sep()} ${t('settings.auditFailed')}` : ''}
                </span>
              </span>
            </div>
          ))}
          {!auditFold.visible.length ? <div className="empty">{t('settings.auditEmpty')}</div> : null}
        </div>
        {auditFold.canExpand ? (
          <button
            type="button"
            className="btn settings-audit-more"
            aria-expanded={auditFold.expanded}
            style={{ marginTop: 8 }}
            onClick={() => {
              haptic('tap')
              setAuditExpanded((v) => !v)
            }}
          >
            {auditFold.expanded
              ? t('settings.auditCollapse')
              : t('settings.auditShowMore', { count: auditFold.hiddenCount })}
          </button>
        ) : null}
      </section>

      {/* 6. システム状態・診断 */}
      <section id="sec-status" className="card settings-card">
        <CardHead icon="🩺" title={t('settings.secStatus')} />
        <div className="kv"><span>Hermes</span><b>{overview?.hermes?.version ?? '—'}</b></div>
        <div className="kv"><span>{t('settings.pilotVersion')}</span><b className="mono">{bridge?.version ? String(bridge.version) : '—'}</b></div>
        <div className="kv"><span>{t('settings.bridgePort')}</span><b className="mono">{bridge?.port ? String(bridge.port) : '—'}</b></div>
        <div className="kv"><span>{t('settings.model')}</span><b>{overview?.hermes?.model ?? '—'}</b></div>
        <div className="kv">
          <span>{t('settings.memory')}</span>
          <b>
            {mem
              ? t('settings.memoryValue', { used: fmtBytes(mem.used), total: fmtBytes(mem.total), percent: mem.percent })
              : '—'}
          </b>
        </div>
        <div className="kv"><span>{t('settings.disk')}</span><b>{disk ? t('settings.diskValue', { free: fmtBytes(disk.free), percent: disk.percent }) : '—'}</b></div>
        <div className="kv">
          <span>{t('settings.bridge')}</span>
          <b className={bridge?.ok === false ? 'bad-text' : ''}>
            {bridge ? (bridge.ok ? t('settings.bridgeOk', { uptime: bridge.uptimeSec }) : t('settings.disconnected')) : '—'}
          </b>
        </div>
        <div className="kv">
          <span>{t('settings.reviewWaiting')}</span>
          <b>
            {kanbanStats
              ? t('settings.kanbanValue', { waiting: kanbanStats.reviewWaiting, running: kanbanStats.running })
              : '—'}
          </b>
        </div>
        <div className="kv"><span>{t('settings.lastChecked')}</span><b>{relTime(overview?.checkedAt)}</b></div>
        <div className="kv"><span>{t('settings.launchSource')}</span><b>{sourceLabel}</b></div>
        <div className="kv">
          <span>{t('settings.installability')}</span>
          <b>
            {install.available
              ? t('settings.installPossible')
              : install.installed
                ? t('settings.installDone')
                : t('settings.installNo')}
          </b>
        </div>
        <div className="kv"><span>Service Worker</span><b>{swState()}</b></div>
        <button
          className="btn hm-btn-inner"
          style={{ marginTop: 8 }}
          disabled={diagBusy}
          aria-busy={diagBusy}
          onClick={async () => {
            haptic('tap')
            setDiagBusy(true)
            try {
              const rows = await diagnosePwa()
              setDiag(rows)
              // 端末の状態をホスト側でも読めるように送る（設定タブをスクショしなくて済む）
              api('/api/client-error', {
                method: 'POST',
                body: {
                  kind: 'pwa-diag',
                  href: location.href,
                  referrer: document.referrer || '',
                  displayMode: ['standalone', 'minimal-ui', 'fullscreen', 'browser']
                    .filter((m) => matchMedia(`(display-mode: ${m})`).matches)
                    .join(','),
                  rows,
                },
              }).catch(() => {})
            } finally {
              setDiagBusy(false)
            }
          }}
        >
          {diagBusy ? <Spinner size={14} /> : null}
          <span>{diagBusy ? t('settings.diagRunning') : t('settings.diagRun')}</span>
        </button>
        {diag && (
          <div className="diag" style={{ marginTop: 10, fontSize: 12, lineHeight: 1.5 }}>
            {diag.map((r) => (
              <div key={r.label} style={{ display: 'flex', gap: 8, padding: '2px 0' }}>
                {/* 色はトークン経由（直書きだと Light の白カード上で読めない） */}
                <span style={{ color: r.ok ? 'var(--good)' : 'var(--bad)', flex: '0 0 auto' }}>{r.ok ? '✓' : '✗'}</span>
                <span style={{ flex: '1 1 auto', color: r.ok ? 'var(--text)' : 'var(--danger-fg)' }}>{r.label}</span>
                <span style={{ flex: '1 1 50%', color: 'var(--muted)', wordBreak: 'break-all', textAlign: 'right' }}>
                  {r.detail}
                </span>
              </div>
            ))}
          </div>
        )}
        {install.available && (
          <button
            className="btn primary"
            style={{ marginTop: 8 }}
            onClick={async () => {
              const r = await install.prompt()
              notify?.(
                r === 'accepted' ? t('settings.installPromptAccepted') : t('settings.installPromptCancelled'),
              )
            }}
          >
            {t('settings.installApp')}
          </button>
        )}
        <RefreshButton
          label={t('settings.refresh')}
          ariaLabel={t('settings.refreshAria')}
          className="hm-btn-inner"
          onRefresh={async () => Boolean(await refresh?.())}
        />

        <div className="list-head">
          <span>{t('settings.recentSessions')}</span>
        </div>
        <AsyncState
          loading={sessions === null && sessionsLoading}
          error={sessions === null ? sessionsError : null}
          onRetry={() => loadSessions()}
          empty={Array.isArray(sessions) && !sessions.length}
          emptyLabel={t('settings.none')}
        >
          <div className="list">
            {(sessions ?? []).map((s) => (
              <div key={s.id} className="row static">
                <span className={`dot ${s.active ? 'running' : 'done'}`} aria-hidden="true" />
                <span className="row-main">
                  <span
                    className="row-title"
                    style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '4px 8px', overflow: 'visible' }}
                  >
                    <span style={{ overflowWrap: 'anywhere' }}>{s.title ?? s.id}</span>
                    <span className="pill">{s.active ? t('settings.sessionActive') : t('settings.sessionInactive')}</span>
                  </span>
                  <span className="row-sub">
                    {s.source} {sep()} {s.messages} msg {sep()} {s.lastActivity ?? ''}
                  </span>
                </span>
              </div>
            ))}
          </div>
        </AsyncState>

        <div className="row-sub" style={{ padding: '10px 0 0', lineHeight: 1.7 }}>
          {t('settings.about', { version: '0.3.2' })}{' '}
          <span className="mono">~/.hermes/plugin-data/hermes-pilot/token</span>
        </div>
      </section>

      {log ? (
        <Sheet title={log.name} onClose={() => setLog(null)}>
          <pre className="logbox">{log.text}</pre>
        </Sheet>
      ) : null}

      {pairing ? (
        <Sheet title={t('settings.pairingTitle')} onClose={() => setPairing(null)}>
          <div className="row-sub" style={{ lineHeight: 1.6 }}>
            {t('settings.pairingScanHint')}
          </div>
          {pairing.qrPng ? (
            <div className="pair-qr">
              <img className="pair-qr-img" src={pairing.qrPng} width={287} height={287} alt="Pairing QR" />
            </div>
          ) : pairing.qrRows ? (
            <div className="pair-qr">
              <PairQr
                rows={pairing.qrRows}
                margin={pairing.qrMargin ?? 4}
                size={Math.min(320, Math.max(220, (typeof window !== 'undefined' ? window.innerWidth : 390) - 70))}
              />
            </div>
          ) : pairing.qrSvg ? (
            <div className="pair-qr" dangerouslySetInnerHTML={{ __html: pairing.qrSvg }} />
          ) : (
            <PairingRemediation pairing={pairing} t={t} onCopy={copyPairUrl} />
          )}
          {pairing.code ? (
            <div className="pair-code-box">
              <div className="pair-code-main">
                <span className="row-sub">{t('settings.pairingCodeLabel')}</span>
                <span className="pair-code-value mono">
                  {pairing.code.length === 8 ? `${pairing.code.slice(0, 4)} ${pairing.code.slice(4)}` : pairing.code}
                </span>
              </div>
              <button type="button" className="link" onClick={() => copyPairCode(pairing.code)}>
                {t('settings.pairingCopy')}
              </button>
            </div>
          ) : null}
          <div className="pair-meta-row">
            {pairExpiresAt ? (
              <span className={`pair-expiry${pairExpired ? ' expired' : ''}`} role={pairExpired ? 'alert' : 'status'}>
                {pairExpired
                  ? t('settings.pairingExpired')
                  : t('settings.pairingExpiresIn', { n: pairMinutes })}
              </span>
            ) : (
              <span />
            )}
            <button type="button" className="btn ghost" onClick={openPairing} disabled={pairBusy}>
              {pairBusy ? t('settings.pairingLoading') : t('settings.pairingNewCode')}
            </button>
          </div>
          <div className="list" style={{ marginTop: 10 }}>
            {(pairing.targets ?? []).map((target) => (
              <div key={target.url} className="row static">
                <span className="row-main" style={{ minWidth: 0 }}>
                  <span className="row-title" style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <span>{target.label}</span>
                    {target.kind === 'local' ? (
                      <span className="pill">{t('settings.pairingLocalOnly')}</span>
                    ) : typeof target.reachable === 'boolean' ? (
                      <span className="pill">{t(target.reachable ? 'settings.pairingReachable' : 'settings.pairingUnreachable')}</span>
                    ) : null}
                  </span>
                  <span
                    className="row-sub mono"
                    style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                  >
                    {target.url}
                  </span>
                </span>
                <button className="link" onClick={() => copyPairUrl(target.url)}>
                  {t('settings.pairingCopy')}
                </button>
              </div>
            ))}
          </div>
          <div className="row-sub" style={{ marginTop: 10, lineHeight: 1.6 }}>
            {t('settings.pairingNote')}
          </div>
        </Sheet>
      ) : null}
    </div>
  )
}
