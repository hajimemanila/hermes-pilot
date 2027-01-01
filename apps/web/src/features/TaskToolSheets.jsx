import React, { useCallback, useEffect, useId, useRef, useState } from 'react'
import { api } from '../api.js'
import { CheckItem, FormField, InlineError, Sheet, ToggleChip, ToggleChipGroup, useRovingGroup } from '../components/Ui.jsx'
import { useI18n } from '../i18n/index.js'
import { celebrate } from '../lib/vibe.js'
import {
  DEFAULT_SWEEP,
  SWEEP_PRESETS,
  ackForRepo,
  acknowledgeSignal,
  adviceKeyForRule,
  buildSweepPayload,
  formatSignalDetail,
  normalizePreset,
  normalizeReport,
  partitionSoftSignals,
  parseCoherenceAck,
  presetForRule,
  recommendSweep,
  restoreSignal,
  signalKeyOf,
  sweepCounts,
} from '../lib/coherenceSweep.js'
import { buildSeedPayload } from '../lib/specSeed.js'
import { BRAINSTORM_ANGLES, buildBrainstormChatPrompt, buildBrainstormItems } from '../lib/brainstorm.js'
import { HM_EVENTS, emitHmEvent } from '../contracts/events.js'
import { HM_STORAGE } from '../contracts/storage.js'

export function BrainstormSheet({ initialSeed = '', board = '', repo = null, onClose, notify }) {
  const { t } = useI18n()
  const anglesLabelId = useId()
  const [seed, setSeed] = useState(initialSeed)
  const [angles, setAngles] = useState(['feature', 'ux'])
  const [items, setItems] = useState(() =>
    initialSeed ? buildBrainstormItems(initialSeed, ['feature', 'ux'], t) : [],
  )
  const [busy, setBusy] = useState(false)

  const toggleAngle = (id) => {
    setAngles((prev) => (prev.includes(id) ? (prev.length > 1 ? prev.filter((x) => x !== id) : prev) : [...prev, id]))
  }

  const expand = () => {
    if (!seed.trim()) return
    setItems(buildBrainstormItems(seed, angles, t))
    celebrate('approve')
  }

  const saveToMemos = async () => {
    if (!seed.trim() && !items.length) return
    setBusy(true)
    try {
      const checklist = items.length ? items : buildBrainstormItems(seed, angles, t)
      await api('/api/memos', {
        method: 'POST',
        body: {
          title: seed.trim().split('\n')[0].slice(0, 60) || t('brainstorm.title'),
          body: seed.trim(),
          tags: ['brainstorm', ...angles],
          kind: 'note',
          color: 'violet',
          checklist,
          source: { board: board || undefined, repo: repo || undefined },
        },
      })
      emitHmEvent(HM_EVENTS.MEMOS_CHANGED)
      celebrate('launch')
      notify?.(t('brainstorm.saved'))
      onClose?.()
    } catch (e) {
      notify?.(e?.message || t('common.error'))
    } finally {
      setBusy(false)
    }
  }

  const sendToChat = () => {
    const prompt = buildBrainstormChatPrompt({ seed, angles, items, t })
    window.dispatchEvent(
      new CustomEvent(HM_EVENTS.DISCUSS_PIPELINE, {
        detail: { prompt, board: board || undefined, repoPath: repo || undefined },
      }),
    )
    onClose?.()
  }

  return (
    <Sheet title={`🧠 ${t('brainstorm.title')}`} onClose={onClose}>
      <p className="seed-lead">{t('brainstorm.lead')}</p>
      <FormField label={t('brainstorm.seedLabel')}>
        <textarea
          rows={3}
          className="seed-input"
          value={seed}
          placeholder={t('brainstorm.placeholder')}
          onChange={(e) => setSeed(e.target.value)}
        />
      </FormField>
      <div id={anglesLabelId} className="list-head" style={{ marginTop: 10 }}>
        {t('brainstorm.angles')}
      </div>
      <ToggleChipGroup labelledBy={anglesLabelId} style={{ padding: 0, flexWrap: 'wrap' }}>
        {BRAINSTORM_ANGLES.map((a) => (
          <ToggleChip
            key={a.id}
            pressed={angles.includes(a.id)}
            onClick={() => toggleAngle(a.id)}
          >
            {t(a.key)}
          </ToggleChip>
        ))}
      </ToggleChipGroup>
      <button type="button" className="btn" style={{ width: '100%', marginTop: 10 }} disabled={!seed.trim()} onClick={expand}>
        {t('brainstorm.generate')}
      </button>
      {items.length ? (
        <div className="memo-checklist" style={{ marginTop: 10 }}>
          {items.map((c) => (
            <CheckItem
              key={c.id}
              checked={c.done}
              onClick={() => setItems((cur) => cur.map((x) => (x.id === c.id ? { ...x, done: !x.done } : x)))}
            >
              {c.text}
            </CheckItem>
          ))}
        </div>
      ) : null}
      <div className="memo-editor-actions" style={{ marginTop: 12 }}>
        <button type="button" className="btn primary" disabled={busy || (!seed.trim() && !items.length)} onClick={saveToMemos}>
          {t('brainstorm.saveMemo')}
        </button>
        <button type="button" className="btn" disabled={!seed.trim() && !items.length} onClick={sendToChat}>
          {t('brainstorm.sendChat')}
        </button>
      </div>
    </Sheet>
  )
}

/**
 * `🛠 Refactor & audit` — generic coherence sweeps (SPEC-COHERENCE §3.6 / D82).
 *
 * The old sheet filed three lines of this repository's own vocabulary (`SOUL.md`, `OAuth boundary`,
 * `i18n`, `390px responsive`). Any other repository got nonsense. Now:
 *
 * - six language-agnostic presets (`state-flow` / `contracts` / `hotspots` / `docs-specs` /
 *   `bug-hunt` / `custom`)
 * - `bug-hunt` additionally offers one opt-in checkbox (default off): reproduce-first auto-fix.
 *   Off means the filed task is a read-only report; on means "write the failing test first, then
 *   fix only what it proves". The flag resets whenever the preset changes or the sheet reopens.
 * - the live `GET /api/coherence/report` result on open: counts per preset, recommended preset
 *   pre-selected (never overriding a preset the person picked, or the `initialPreset` C7 passes in)
 * - two ways to start it: one kanban task, or a multi-batch SPEC through the Spec Architect
 *   (`runner: 'hermes'`, `executionPolicy: 'zero-stop'`)
 *
 * Verification instructions stay abstract — they are delegated to the target repository's own
 * memory / rule docs / SPEC `Verify` section (D85). The endpoint may be missing (older bridge) or
 * offline: the sheet then shows the unavailable state and still files the sweep.
 *
 * @param {{board?: string, repo?: string|null, initialPreset?: string,
 *          onClose?: Function, notify?: Function}} props sheet props
 * @returns {any} sheet
 */
export function RefactorSheet({ board = '', repo = null, initialPreset = '', onClose, notify }) {
  const { t, lang } = useI18n()
  const [preset, setPreset] = useState(() => normalizePreset(initialPreset || DEFAULT_SWEEP))
  const [target, setTarget] = useState('')
  const [report, setReport] = useState(null)
  const [reportState, setReportState] = useState('loading') // loading | ready | error
  const [busy, setBusy] = useState(null) // 'single' | 'spec' | null
  const [approvingChecker, setApprovingChecker] = useState(false)
  const [error, setError] = useState(null)
  // bug-hunt の再現先行オプトイン（既定 OFF＝調査レポート専念・プリセット変更で戻す）
  const [autoFix, setAutoFix] = useState(false)
  // ソフトシグナルの内訳アコーディオン内の「退避済み」開閉
  const [showArchivedSignals, setShowArchivedSignals] = useState(false)
  // 対応しないソフトシグナルの退避状態（localStorage の HM_STORAGE.COHERENCE_ACK）
  const [ackStore, setAckStore] = useState(() => {
    try {
      return parseCoherenceAck(globalThis.localStorage?.getItem(HM_STORAGE.COHERENCE_ACK))
    } catch {
      return {}
    }
  })
  // 人が選び直したら診断結果の推奨で上書きしない（`initialPreset` での起動も同じ扱い）
  const touched = useRef(Boolean(String(initialPreset ?? '').trim()))
  const detailsRef = useRef(null)
  const targetRef = useRef(null)
  const errorId = useId()
  const repoId = typeof repo === 'string' ? repo : ''

  useEffect(() => {
    try {
      if (Object.keys(ackStore).length) {
        globalThis.localStorage?.setItem(HM_STORAGE.COHERENCE_ACK, JSON.stringify(ackStore))
      } else {
        globalThis.localStorage?.removeItem(HM_STORAGE.COHERENCE_ACK)
      }
    } catch {
      /* noop */
    }
  }, [ackStore])

  const loadReport = useCallback(
    async (fresh = false) => {
      const params = new URLSearchParams()
      if (board) params.set('board', board)
      if (repoId) params.set('repo', repoId)
      if (fresh) params.set('fresh', '1')
      const qs = params.toString()
      setReportState('loading')
      try {
        const data = await api(`/api/coherence/report${qs ? `?${qs}` : ''}`)
        const next = normalizeReport(data)
        setReport(next)
        setReportState('ready')
        if (!touched.current) setPreset(recommendSweep(next))
      } catch {
        // ルート未実装・オフラインでもスイープは起動できる（診断は飾りにしない）
        setReport(null)
        setReportState('error')
      }
    },
    [board, repoId],
  )

  useEffect(() => {
    loadReport(false)
  }, [loadReport])

  const approveRepoChecker = async () => {
    if (approvingChecker) return
    setApprovingChecker(true)
    setError(null)
    try {
      const data = await api('/api/coherence/approve', {
        method: 'POST',
        body: { board, repo: repoId || null },
      })
      const next = normalizeReport(data)
      setReport(next)
      setReportState('ready')
      if (!touched.current) setPreset(recommendSweep(next))
      notify?.(t('coherence.checkerApproved'))
      emitHmEvent(HM_EVENTS.WAKE_SYNC)
    } catch (e) {
      setError(e?.message || t('coherence.checkerApproveFailed'))
    } finally {
      setApprovingChecker(false)
    }
  }

  const repoKey = report?.repoRoot || board || '_default'
  const repoAck = ackForRepo(ackStore, repoKey)
  const { active: activeSoft, archived: archivedSoft } = partitionSoftSignals(report?.softSignals ?? [], repoAck)
  const counts = sweepCounts(report, repoAck)
  const recommendedId = report ? recommendSweep(report) : ''
  const recommended = report && (report.recommendedSweep || counts[recommendedId] > 0) ? recommendedId : ''

  const pick = (id) => {
    touched.current = true
    setPreset(id)
    // 別プリセットへ移ったら再現先行は必ず OFF に戻す（前回の選択を持ち越さない）
    if (id !== 'bug-hunt') setAutoFix(false)
  }

  const applySignalTarget = (item) => {
    pick(presetForRule(item?.rule))
    setTarget(String(item?.file || item?.rule || ''))
    if (detailsRef.current) detailsRef.current.open = false
    const scrollToTarget = () => {
      targetRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'center' })
    }
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(scrollToTarget)
    else scrollToTarget()
  }

  const adviceText = (item) => {
    const key = adviceKeyForRule(item?.rule)
    if (key === 'coherence.advice.preset') {
      return t(key, { preset: t(`coherence.preset.${presetForRule(item?.rule)}`) })
    }
    return t(key)
  }

  const submit = async (mode) => {
    if (busy) return
    if (!board) {
      setError(t('coherence.noBoard'))
      return
    }
    setBusy(mode)
    setError(null)
    const payload = buildSweepPayload({ preset, report, target, mode, board, lang, autoFix, ackMap: repoAck })
    try {
      if (mode === 'spec') {
        await api('/api/architect/seed', {
          method: 'POST',
          body: buildSeedPayload({
            seedText: payload.seedText,
            // 複数バッチ化は仕様書を人が確認してから起動する（既定の承認フローを飛ばさない）
            autoStart: false,
            executionPolicy: 'zero-stop',
            board,
            repo: repoId || null,
            lang,
          }),
        })
        notify?.(t('coherence.launchedSpec'))
      } else {
        await api(`/api/boards/${encodeURIComponent(board)}/tasks`, {
          method: 'POST',
          body: { title: payload.title, body: payload.body, priority: 1 },
        })
        notify?.(t('coherence.launched'))
      }
      emitHmEvent(HM_EVENTS.WAKE_SYNC)
      celebrate('launch')
      onClose?.()
    } catch (e) {
      setError(e?.message || t('coherence.failed'))
      setBusy(null)
    }
  }

  const repoName = report?.repoRoot ? String(report.repoRoot).split('/').filter(Boolean).pop() : ''
  const hardList = report?.hardFails ?? []
  const shownSoftCount = archivedSoft.length ? activeSoft.length : (report?.counts?.softSignalCount ?? 0)
  const activeSignalCount = hardList.length + activeSoft.length
  const hasSignals = activeSignalCount + archivedSoft.length > 0
  const presetGroup = useRovingGroup({
    items: SWEEP_PRESETS,
    activeId: preset,
    orientation: 'both',
    onSelect: (id) => pick(id),
  })

  return (
    <Sheet title={`🛠 ${t('refactor.title')}`} onClose={() => !busy && onClose?.()}>
      <p className="seed-lead">{t('coherence.lead')}</p>

      <div className={`coh-report${reportState === 'error' ? ' is-muted' : ''}`} role="status" aria-live="polite">
        <span className="coh-report-text">
          {reportState === 'loading'
            ? t('coherence.reportLoading')
            : reportState === 'error'
              ? t('coherence.reportUnavailable')
              : t('coherence.reportSummary', {
                  hard: report.counts.hardFailCount,
                  soft: shownSoftCount,
                  hotspots: report.counts.hotspotCount,
                })}
        </span>
        {reportState === 'ready' && (repoName || archivedSoft.length > 0) ? (
          <span className="coh-report-meta">
            {repoName ? t('coherence.reportRepo', { repo: repoName }) : ''}
            {repoName && archivedSoft.length > 0 ? ' · ' : ''}
            {archivedSoft.length > 0 ? (
              <span className="coh-report-archived">{t('coherence.reportArchived', { n: archivedSoft.length })}</span>
            ) : null}
          </span>
        ) : null}
        <button
          type="button"
          className="coh-refresh"
          onClick={() => loadReport(true)}
          disabled={reportState === 'loading'}
          aria-label={t('coherence.refreshAria')}
        >
          ↻ {t('coherence.refresh')}
        </button>
      </div>

      {reportState === 'ready' && report?.checkerApproval?.required && !report.checkerApproval.approved ? (
        <div className="coh-signal" role="status">
          <div className="coh-signal-msg">
            {t('coherence.checkerPending', {
              checker: report.checkerApproval.checker || '',
              hash: String(report.checkerApproval.sha256 || '').slice(0, 12),
            })}
          </div>
          <div className="coh-signal-actions">
            <button
              type="button"
              className="btn primary"
              disabled={approvingChecker}
              aria-busy={approvingChecker}
              onClick={approveRepoChecker}
            >
              {approvingChecker ? t('coherence.checkerApproving') : t('coherence.checkerApprove')}
            </button>
          </div>
        </div>
      ) : null}

      {reportState === 'ready' && hasSignals ? (
        <details className="coh-details" ref={detailsRef}>
          <summary className="coh-details-summary">
            {activeSignalCount > 0
              ? t('coherence.detailsToggle', { n: activeSignalCount })
              : t('coherence.detailsToggleArchivedOnly', { n: archivedSoft.length })}
          </summary>
          <div className="coh-signal-list">
            {hardList.map((item, i) => {
              const detail = formatSignalDetail(item, lang)
              return (
                <div className="coh-signal is-hard" key={`hard:${i}:${signalKeyOf(item)}`}>
                  <div className="coh-signal-head">
                    <span className="coh-signal-kind is-hard">{t('coherence.detailsHard')}</span>
                    {item.rule ? <span className="coh-signal-rule">{item.rule}</span> : null}
                  </div>
                  {item.file ? <div className="coh-signal-file mono">{item.file}</div> : null}
                  {detail ? <div className="coh-signal-msg">{detail}</div> : null}
                  <div className="coh-signal-advice">{adviceText(item)}</div>
                  <div className="coh-signal-actions">
                    <button type="button" className="coh-signal-btn" onClick={() => applySignalTarget(item)}>
                      {t('coherence.detailsApply')}
                    </button>
                  </div>
                </div>
              )
            })}
            {activeSoft.map((item, i) => {
              const detail = formatSignalDetail(item, lang)
              return (
                <div className="coh-signal" key={`soft:${i}:${signalKeyOf(item)}`}>
                  <div className="coh-signal-head">
                    <span className="coh-signal-kind">{t('coherence.detailsSoft')}</span>
                    {item.rule ? <span className="coh-signal-rule">{item.rule}</span> : null}
                  </div>
                  {item.file ? <div className="coh-signal-file mono">{item.file}</div> : null}
                  {detail ? <div className="coh-signal-msg">{detail}</div> : null}
                  <div className="coh-signal-advice">{adviceText(item)}</div>
                  <div className="coh-signal-actions">
                    <button type="button" className="coh-signal-btn" onClick={() => applySignalTarget(item)}>
                      {t('coherence.detailsApply')}
                    </button>
                    <button
                      type="button"
                      className="coh-signal-btn ghost"
                      onClick={() => setAckStore((cur) => acknowledgeSignal(cur, repoKey, item))}
                    >
                      {t('coherence.detailsArchive')}
                    </button>
                  </div>
                </div>
              )
            })}
            {archivedSoft.length > 0 ? (
              <button
                type="button"
                className="coh-archived-toggle"
                aria-expanded={showArchivedSignals}
                onClick={() => setShowArchivedSignals((v) => !v)}
              >
                {showArchivedSignals
                  ? t('coherence.detailsHideArchived')
                  : t('coherence.detailsArchivedToggle', { n: archivedSoft.length })}
              </button>
            ) : null}
            {showArchivedSignals && archivedSoft.length > 0 ? (
              <>
                <div className="coh-archived-note">{t('coherence.detailsAutoResurface')}</div>
                {archivedSoft.map((item, i) => {
                  const detail = formatSignalDetail(item, lang)
                  return (
                    <div className="coh-signal is-archived" key={`arch:${i}:${signalKeyOf(item)}`}>
                      <div className="coh-signal-head">
                        <span className="coh-signal-kind">{t('coherence.detailsSoft')}</span>
                        {item.rule ? <span className="coh-signal-rule">{item.rule}</span> : null}
                      </div>
                      {item.file ? <div className="coh-signal-file mono">{item.file}</div> : null}
                      {detail ? <div className="coh-signal-msg">{detail}</div> : null}
                      <div className="coh-signal-actions">
                        <button
                          type="button"
                          className="coh-signal-btn"
                          onClick={() => setAckStore((cur) => restoreSignal(cur, repoKey, item))}
                        >
                          {t('coherence.detailsRestore')}
                        </button>
                      </div>
                    </div>
                  )
                })}
              </>
            ) : null}
          </div>
        </details>
      ) : null}

      <div className="list-head">{t('coherence.preset')}</div>
      <div className="coh-presets" role="radiogroup" aria-label={t('coherence.preset')}>
        {SWEEP_PRESETS.map((id, idx) => {
          const on = preset === id
          return (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={on}
              className={`coh-preset${on ? ' on' : ''}`}
              {...presetGroup.getItemProps(id, idx)}
              onClick={() => pick(id)}
            >
              <span className="coh-preset-head">
                <span className="coh-preset-name">{t(`coherence.preset.${id}`)}</span>
                {counts[id] ? <span className="coh-count">{counts[id]}</span> : null}
              </span>
              <span className="coh-preset-desc">{t(`coherence.preset.${id}.desc`)}</span>
              {recommended === id ? <span className="coh-rec">{t('coherence.recommended')}</span> : null}
            </button>
          )
        })}
      </div>

      <FormField label={t('coherence.targetLabel')} className="coh-target-field">
        <input
          ref={targetRef}
          type="text"
          className="memo-input coh-target"
          value={target}
          placeholder={t('coherence.targetPh')}
          aria-invalid={error ? 'true' : undefined}
          aria-describedby={error ? errorId : undefined}
          enterKeyHint="done"
          onChange={(e) => setTarget(e.target.value)}
        />
      </FormField>

      {preset === 'bug-hunt' ? (
        <label className="seed-toggle coh-toggle">
          <input
            type="checkbox"
            checked={autoFix}
            onChange={(e) => setAutoFix(e.target.checked)}
          />
          <span>{t('coherence.preset.bug-hunt.autoFix')}</span>
        </label>
      ) : null}

      <InlineError id={errorId} message={error} className="seed-error" style={{ marginTop: 8 }} />

      <div className="coh-actions">
        <button
          type="button"
          className="coh-action primary"
          disabled={Boolean(busy) || !board}
          onClick={() => submit('single')}
        >
          <span className="coh-action-name">
            {busy === 'single' ? t('coherence.working') : t('coherence.launchSingle')}
          </span>
          <span className="coh-action-desc">{t('coherence.launchSingleHint')}</span>
        </button>
        <button
          type="button"
          className="coh-action"
          disabled={Boolean(busy) || !board}
          onClick={() => submit('spec')}
        >
          <span className="coh-action-name">
            {busy === 'spec' ? t('coherence.working') : t('coherence.launchSpec')}
          </span>
          <span className="coh-action-desc">{t('coherence.launchSpecHint')}</span>
        </button>
      </div>
    </Sheet>
  )
}
