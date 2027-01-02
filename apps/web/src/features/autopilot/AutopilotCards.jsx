import React, { useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../../api.js'
import { DescribedButton, FormField, PickListItem, Sheet, StatusRegion, useAnnounce } from '../../components/Ui.jsx'
import { useI18n } from '../../i18n/index.js'
import { haptic } from '../../lib/haptic.js'
import { formatElapsedClock } from '../../lib/autopilot/studio.js'
import { repoLabel } from '../../lib/repoPicker.js'
import { SEED_MAX, canSubmit } from '../../lib/specSeed.js'
import { celebrateAction } from '../../lib/vibe.js'
import { BeforeAfterTimelapse } from './BeforeAfterTimelapse.jsx'
import { LiveRadarCard } from './LiveRadarCard.jsx'

/**
 * Autopilot 上部常設のプロジェクト切替＋同一オリジン成果物プレビューバー。
 */
export function AutopilotProjectBar({ boards = [], board = null, preview = null, onOpenPicker }) {
  const { t } = useI18n()
  const active = boards.find((b) => b.slug === board) || null
  const label = active?.name || active?.label || board || t('autopilot.project.select')
  return (
    <div className="ap-project-bar">
      <DescribedButton
        type="button"
        className="ap-project-btn"
        onClick={() => {
          haptic('tap')
          onOpenPicker?.()
        }}
        description={t('autopilot.project.switchAria')}
      >
        <span aria-hidden="true">{active?.icon || '📁'}</span>
        <span className="ap-project-name">{label}</span>
        <span className="ap-project-caret" aria-hidden="true">▾</span>
      </DescribedButton>
      {preview?.url && (
        <a
          href={preview.url}
          target="_blank"
          rel="noopener noreferrer"
          className="ap-preview-chip"
          onClick={() => haptic('action')}
        >
          🌐 {t('autopilot.project.openPreview')} ↗
        </a>
      )}
    </div>
  )
}

/**
 * Autopilot 内のプロジェクト新規作成＋過去プロジェクト／リポジトリ切替シート。
 */
export function AutopilotProjectSheet({
  boards = [],
  board = null,
  onSelectBoard,
  onCreatedProject,
  onClose,
  notify,
}) {
  const { t } = useI18n()
  const [name, setName] = useState('')
  const [creating, setCreating] = useState(false)
  const [unboarded, setUnboarded] = useState([])
  const [busyRepoId, setBusyRepoId] = useState('')

  useEffect(() => {
    let alive = true
    api('/api/repos?fresh=1')
      .then((d) => {
        if (!alive) return
        const list = Array.isArray(d?.repos) ? d.repos : []
        setUnboarded(list.filter((r) => !(r.boards?.length)))
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [])

  const createNew = async (e) => {
    e?.preventDefault?.()
    const clean = String(name || '').trim()
    if (!clean || creating) return
    setCreating(true)
    try {
      const res = await api('/api/repos/new', { method: 'POST', body: { name: clean } })
      if (!res?.ok || !res.board?.slug) {
        notify?.(res?.error || t('autopilot.project.createFailed'))
        return
      }
      notify?.(t('autopilot.project.created', { name: res.board.slug }))
      await onCreatedProject?.(res.board.slug)
      onClose?.()
    } catch (err) {
      notify?.(err?.message || t('autopilot.project.createFailed'))
    } finally {
      setCreating(false)
    }
  }

  const attachRepo = async (repo) => {
    if (!repo?.id || busyRepoId) return
    setBusyRepoId(repo.id)
    try {
      const res = await api(`/api/repos/${encodeURIComponent(repo.id)}/board`, { method: 'POST', body: {} })
      if (!res?.ok || !res.board?.slug) {
        notify?.(res?.error || t('chat.boardCreateFailed'))
        return
      }
      await onCreatedProject?.(res.board.slug)
      onClose?.()
    } catch (err) {
      notify?.(err?.message || t('chat.boardCreateFailed'))
    } finally {
      setBusyRepoId('')
    }
  }

  return (
    <Sheet title={`📁 ${t('autopilot.project.sheetTitle')}`} onClose={onClose}>
      <form className="ap-new-proj-card" onSubmit={createNew}>
        <div className="ap-new-proj-title">✨ {t('autopilot.project.newTitle')}</div>
        <div className="ap-launcher-bar">
          <FormField label={t('autopilot.project.newLabel')}>
            <input
              type="text"
              className="ap-launcher-input"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t('autopilot.project.newPlaceholder')}
            />
          </FormField>
          <button type="submit" className="ap-launcher-submit" disabled={creating || !name.trim()}>
            {creating ? t('chat.creating') : t('autopilot.project.newBtn')}
          </button>
        </div>
      </form>

      <div className="pick-list">
        {boards.map((b) => (
          <PickListItem
            key={b.slug}
            selected={board === b.slug}
            onClick={() => {
              haptic('tap')
              onSelectBoard?.(b.slug)
              onClose?.()
            }}
          >
            <span aria-hidden="true">{b.icon || '📁'}</span>
            <span className="pick-main">
              <span className="pick-title">{b.name || b.label || b.slug}</span>
              <span className="pick-sub">{b.slug}</span>
            </span>
          </PickListItem>
        ))}

        {unboarded.length > 0 && <div className="sec">{t('tasks.unboardedRepos')}</div>}
        {unboarded.map((r) => (
          <button
            key={r.id}
            type="button"
            className="pick-item"
            disabled={Boolean(busyRepoId)}
            onClick={() => attachRepo(r)}
          >
            <span aria-hidden="true">📂</span>
            <span className="pick-main">
              <span className="pick-title">{repoLabel(r)}</span>
              <span className="pick-sub">{r.path}</span>
            </span>
            <span className="pick-meta">{busyRepoId === r.id ? t('chat.creating') : t('tasks.createBoardAction')}</span>
          </button>
        ))}
      </div>
    </Sheet>
  )
}

/**
 * 選択肢ごとのビジュアルモック描画（実スクショ優先、無ければ案ごとの差別化プレビュー）。
 */
export function OptionMockPreview({ option, question, shotUrl, layoutVariant, theme, t }) {
  const [imgFailed, setImgFailed] = useState(false)
  if (shotUrl && !imgFailed) {
    return (
      <div className={`ap-mock-frame ap-theme-${theme || 'cyan'}`}>
        <img
          src={shotUrl}
          alt={option?.label || question?.text || t('autopilot.mockLabel')}
          className="ap-card-shot"
          onError={() => setImgFailed(true)}
        />
      </div>
    )
  }

  const variant = String(layoutVariant || option?.id || 'A').toUpperCase()
  return (
    <div className={`ap-template-preview ap-variant-${variant} ap-theme-${theme || 'cyan'}`} aria-hidden="true">
      <div className="ap-tpl-bar">
        <span className="ap-tpl-dot" />
        <span className="ap-tpl-badge">{variant}</span>
        <span className="ap-tpl-title">{option?.label || question?.title || t('autopilot.mockLabel')}</span>
      </div>
      {variant === 'B' ? (
        <div className="ap-tpl-split">
          <div className="ap-tpl-tile" />
          <div className="ap-tpl-tile" />
          <div className="ap-tpl-tile wide" />
        </div>
      ) : variant === 'C' ? (
        <div className="ap-tpl-compact">
          <div className="ap-tpl-row" />
          <div className="ap-tpl-row" />
          <div className="ap-tpl-row short" />
        </div>
      ) : (
        <div className="ap-tpl-body">
          <div className="ap-tpl-ring" />
          <div className="ap-tpl-lines">
            <span />
            <span />
          </div>
          <div className="ap-tpl-cta" />
        </div>
      )}
    </div>
  )
}

/**
 * 第1幕: ライト層向けのビジュアル・スターターカード＋1行入力ランチャー。
 */
export function StarterStage({ recipes = [], onStartSeed, onOpenPicker, onSwitchCockpit, notify }) {
  const { t } = useI18n()
  const [seedText, setSeedText] = useState('')
  const [busy, setBusy] = useState(false)

  const launch = async (text, e) => {
    if (busy || !canSubmit(text) || !onStartSeed) return
    setBusy(true)
    try {
      const rect = e?.currentTarget?.getBoundingClientRect?.()
      celebrateAction('launch', {
        x: rect ? Math.round(rect.left + rect.width / 2) : null,
        y: rect ? Math.round(rect.top + rect.height / 2) : null,
        sfx: true,
      })
      await onStartSeed(text)
      setSeedText('')
    } catch (err) {
      notify?.(err?.message || t('seed.failed'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="ap-stage-panel ap-starter-panel">
      <div className="ap-starter-hero">
        <span className="ap-starter-kicker">✨ {t('autopilot.startKicker')}</span>
        <h2 className="ap-starter-title">{t('autopilot.startTitle')}</h2>
        <p className="ap-starter-sub">{t('autopilot.startSub')}</p>
      </div>

      <div className="ap-recipe-rail" role="list" aria-label={t('autopilot.recipesAria')}>
        {recipes.map((r) => (
          <div key={r.id} role="listitem" className="ap-recipe-item">
            <button
              type="button"
              disabled={busy}
              className={`ap-recipe-card ap-theme-${r.accent}`}
              onClick={(e) => {
                haptic('action')
                launch(t(r.seedKey), e)
              }}
            >
              <span className="ap-recipe-icon" aria-hidden="true">{r.icon}</span>
              <span className="ap-recipe-title">{t(r.titleKey)}</span>
              <span className="ap-recipe-sub">{t(r.subKey)}</span>
              <span className="ap-recipe-go">{t('autopilot.recipeStart')} →</span>
            </button>
          </div>
        ))}
      </div>

      <form
        className="ap-launcher-form"
        onSubmit={(e) => {
          e.preventDefault()
          launch(seedText, e)
        }}
      >
        <div className="ap-launcher-bar">
          <FormField label={t('autopilot.startLabel')}>
            <input
              type="text"
              className="ap-launcher-input"
              maxLength={SEED_MAX}
              value={seedText}
              onChange={(e) => setSeedText(e.target.value)}
              placeholder={t('autopilot.startPlaceholder')}
            />
          </FormField>
          <button
            type="submit"
            className="ap-launcher-submit"
            disabled={busy || !canSubmit(seedText)}
          >
            {busy ? t('seed.submitting') : `✨ ${t('autopilot.startBtn')}`}
          </button>
        </div>
      </form>

      {onOpenPicker && (
        <button
          type="button"
          className="btn ap-pill-ghost"
          onClick={() => {
            haptic('tap')
            onOpenPicker()
          }}
        >
          + {t('autopilot.project.newOrSwitch')}
        </button>
      )}
      {onSwitchCockpit && (
        <button type="button" className="btn ap-pill-ghost" onClick={onSwitchCockpit}>
          🎛 {t('autopilot.openCockpit')}
        </button>
      )}
    </div>
  )
}

const LIVE_STEPS = [
  'autopilot.live.stepDesign',
  'autopilot.live.stepBuild',
  'autopilot.live.stepVerify',
  'autopilot.live.stepFinish',
]

const EMPTY_TASKS = []

/**
 * 1秒ごとに経過時間だけを更新するリーフコンポーネント（親カードやレーダーの再描画を防ぐ）。
 */
function ElapsedClockPill({ startedAt, ariaLabel }) {
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [])

  const elapsedMs = Math.max(0, now - (Number(startedAt) || now))
  return (
    <span className="ap-elapsed-pill" aria-label={ariaLabel}>
      ⏱ {formatElapsedClock(elapsedMs)}
    </span>
  )
}

/**
 * 第3幕: 自走実装中のライブ制作スタジオカード（開始からの稼働時間＋4段階ゲージ＋レーダー）。
 */
export function LiveStudioCard({
  stage,
  runStartedAt = null,
  runId = '',
  persistedMaxTokens = 0,
  nudges = [],
  reviewItems = [],
  onObservedTokens = null,
  onSendNudge = null,
  onFocusReview = null,
  onSwitchCockpit,
  onSaveMemo,
}) {
  const { t } = useI18n()
  const announce = useAnnounce()
  const [memoOpen, setMemoOpen] = useState(false)
  const [memoText, setMemoText] = useState('')
  const [inspectedStep, setInspectedStep] = useState(null)
  const isDemoSequence = Boolean(stage?.live?.demo && stage?.live?.telemetry?.demoSequence)
  const [demoNow, setDemoNow] = useState(() => Date.now())
  const highWaterRef = useRef({ key: '', maxPct: 0, maxStep: 0, fallbackStart: 0 })

  useEffect(() => {
    if (!isDemoSequence) return undefined
    let timerId = null
    const tick = () => {
      setDemoNow(Date.now())
      timerId = setTimeout(tick, 1500)
    }
    setDemoNow(Date.now())
    timerId = setTimeout(tick, 1500)
    return () => clearTimeout(timerId)
  }, [isDemoSequence])

  const runKey = String(runId || stage?.runKey || stage?.activeJob?.id || stage?.activeTask?.id || 'live')
  if (highWaterRef.current.key !== runKey) {
    highWaterRef.current = { key: runKey, maxPct: 0, maxStep: 0, fallbackStart: Date.now() }
  }
  const effectiveStart = Number(runStartedAt || stage?.runStartedAt || highWaterRef.current.fallbackStart) || Date.now()
  const radarTasks = useMemo(
    () => stage?.activeTasks || (stage?.activeTask ? [stage.activeTask] : EMPTY_TASKS),
    [stage?.activeTasks, stage?.activeTask],
  )

  const rawStep = Math.max(0, Math.min(3, Number(stage?.stepIndex) || 0))
  const total = Number(stage?.totalCount) || 0
  const done = Number(stage?.doneCount) || 0
  const rawPct =
    typeof stage?.progressPct === 'number'
      ? stage.progressPct
      : total > 0
        ? Math.min(100, Math.round((done / total) * 100))
        : Math.round(((rawStep + 1) / 4) * 20)

  highWaterRef.current.maxStep = Math.max(highWaterRef.current.maxStep, rawStep)
  highWaterRef.current.maxPct = Math.max(highWaterRef.current.maxPct, rawPct)
  const stepIdx = highWaterRef.current.maxStep
  const pct = highWaterRef.current.maxPct

  const compare = stage?.compareItem
  const afterSrc = compare ? `/api/review/${encodeURIComponent(compare.id)}/image` : null
  const queuedCount = (Array.isArray(nudges) ? nudges : []).filter((n) => n && n.status === 'queued').length
  const fileChanges = stage?.live?.telemetry?.fileChanges || null
  const answeredReviews = (Array.isArray(reviewItems) ? reviewItems : []).filter(
    (r) => String(r?.status || '').toLowerCase() === 'done',
  ).length

  const renderStepDrawerText = (idx) => {
    if (idx === 0) {
      const goal = String(stage?.activeJob?.seed || stage?.activeTask?.title || t('autopilot.live.building')).slice(0, 64)
      return t('autopilot.live.reviewDesign', { goal, n: answeredReviews })
    }
    if (idx === 1) {
      if (fileChanges && fileChanges.fileCount > 0) {
        return t('autopilot.live.reviewBuild', {
          files: fileChanges.fileCount,
          added: fileChanges.totalAdded || 0,
          removed: fileChanges.totalRemoved || 0,
        })
      }
      return t('autopilot.live.reviewBuildEmpty')
    }
    if (idx === 2) {
      const tools = Number(stage?.live?.telemetry?.toolCount ?? 0) || 0
      const hasFail = Array.isArray(stage?.live?.telemetry?.failedTools) && stage.live.telemetry.failedTools.length > 0
      const status = hasFail ? t('autopilot.radar.xrayFail') : t('autopilot.radar.xrayPass')
      return t('autopilot.live.reviewVerify', { tools, status })
    }
    return t('autopilot.live.reviewFinish')
  }

  return (
    <section className="ap-stage-panel ap-live-studio" aria-label={t('autopilot.live.aria')}>
      <div className="ap-studio-card">
        <header className="ap-studio-head">
          <span className="ap-live-pill">
            <span className="ap-live-dot" aria-hidden="true" />
            {t('autopilot.live.badge')}
          </span>
          <ElapsedClockPill startedAt={effectiveStart} ariaLabel={t('autopilot.live.elapsedAria')} />
        </header>

        <h2 className="ap-studio-title">
          {stage?.activeTask?.title || stage?.activeJob?.seed || t('autopilot.live.building')}
        </h2>

        <ol className="ap-step-track">
          {LIVE_STEPS.map((key, idx) => {
            const unlocked = idx <= stepIdx
            return (
              <li
                key={key}
                className={`ap-step-node${idx < stepIdx ? ' done' : idx === stepIdx ? ' current' : ''}${inspectedStep === idx ? ' inspected' : ''}`}
              >
                <button
                  type="button"
                  className="ap-step-btn"
                  disabled={!unlocked}
                  aria-expanded={inspectedStep === idx}
                  onClick={() => {
                    haptic('tap')
                    const nextStep = inspectedStep === idx ? null : idx
                    setInspectedStep(nextStep)
                    if (nextStep !== null) {
                      announce(renderStepDrawerText(nextStep))
                    }
                  }}
                >
                  <span className="ap-step-dot" aria-hidden="true" />
                  <span className="ap-step-label">{t(key)}</span>
                </button>
              </li>
            )
          })}
        </ol>

        <div className="ap-progress-rail" aria-hidden="true">
          <div className="ap-progress-fill" style={{ width: `${Math.max(8, pct)}%` }} />
        </div>

        {inspectedStep !== null && (
          <div
            className="ap-step-drawer"
            role="region"
            aria-label={t('autopilot.live.stepDrawerAria', { step: t(LIVE_STEPS[inspectedStep]) })}
          >
            <span className="ap-step-drawer-text">{renderStepDrawerText(inspectedStep)}</span>
            {inspectedStep === 1 && fileChanges?.items?.length > 0 && (
              <div className="ap-step-file-chips">
                {fileChanges.items.slice(0, 3).map((fc) => (
                  <span key={fc.file} className="ap-step-file-chip">
                    {fc.file} +{fc.added}/-{fc.removed}
                  </span>
                ))}
              </div>
            )}
          </div>
        )}

        <StatusRegion className="ap-ticker-compact">
          <span className="ap-ticker-text">{t(stage?.activityKey || 'autopilot.live.actWorking')}</span>
        </StatusRegion>

        <LiveRadarCard
          initialLive={stage?.live || null}
          tasks={radarTasks}
          activeJob={stage?.activeJob || null}
          runStartedAt={effectiveStart}
          runId={runKey}
          persistedMaxTokens={persistedMaxTokens}
          onObservedTokens={onObservedTokens}
          clockNow={isDemoSequence ? demoNow : null}
          previewShotUrl={afterSrc}
          onFocusReview={onFocusReview}
          nudges={nudges}
          onSendNudge={onSendNudge}
        />

        {memoOpen ? (
          <form
            className="ap-remix-note-row"
            onSubmit={async (e) => {
              e.preventDefault()
              const clean = memoText.trim()
              if (!clean) return
              if (onSendNudge) {
                onSendNudge(clean)
                setMemoText('')
                setMemoOpen(false)
              } else if (onSaveMemo) {
                const ok = await onSaveMemo(clean)
                if (ok !== false) {
                  setMemoText('')
                  setMemoOpen(false)
                }
              }
            }}
          >
            <FormField label={onSendNudge ? t('autopilot.nudge.label') : t('autopilot.live.memoLabel')}>
              <input
                type="text"
                className="ap-remix-input"
                value={memoText}
                onChange={(e) => setMemoText(e.target.value)}
                placeholder={onSendNudge ? t('autopilot.nudge.placeholder') : t('autopilot.live.memoPlaceholder')}
                aria-label={onSendNudge ? t('autopilot.nudge.label') : t('autopilot.live.memoLabel')}
              />
            </FormField>
            <button type="submit" className="ap-remix-send">
              {onSendNudge ? t('autopilot.nudge.send') : t('autopilot.live.memoSend')}
            </button>
          </form>
        ) : (
          <footer className="ap-studio-foot">
            <button
              type="button"
              className="btn ap-pill-ghost ap-nudge-trigger"
              onClick={() => {
                haptic('tap')
                setMemoOpen(true)
              }}
            >
              <span>⚡ {onSendNudge ? t('autopilot.nudge.btn') : t('autopilot.live.addMemo')}</span>
              {queuedCount > 0 && <span className="ap-nudge-badge">{queuedCount}</span>}
            </button>
            {onSwitchCockpit && (
              <button type="button" className="btn ap-pill-ghost" onClick={onSwitchCockpit}>
                🎛 {t('autopilot.live.inspect')}
              </button>
            )}
          </footer>
        )}
      </div>
    </section>
  )
}

/**
 * 第4幕: 完成＆成果物ランチカード（URLリンク / 起動コマンド1タップコピー / 完了レシート）。
 */
export function CompletionCard({ deliverable, onOpenReceipt, onStartNew, onSwitchCockpit, notify }) {
  const { t } = useI18n()
  const [copied, setCopied] = useState(false)

  const copyCmd = async () => {
    if (!deliverable?.launchCmd) return
    try {
      await globalThis.navigator?.clipboard?.writeText?.(deliverable.launchCmd)
      haptic('success')
      setCopied(true)
      notify?.(t('autopilot.complete.copied'))
      setTimeout(() => setCopied(false), 2000)
    } catch {
      notify?.(deliverable.launchCmd)
    }
  }

  return (
    <section className="ap-stage-panel ap-complete-panel" aria-label={t('autopilot.complete.aria')}>
      <div className="ap-complete-card">
        <div className="ap-complete-ribbon">🏆 {t('autopilot.complete.badge')}</div>
        <h2 className="ap-complete-title">{deliverable?.title || t('autopilot.complete.title')}</h2>
        {deliverable?.summary && <p className="ap-complete-summary">{deliverable.summary}</p>}

        {deliverable?.shotUrl && (
          <BeforeAfterTimelapse
            beforeUrl={deliverable.beforeShotUrl}
            afterUrl={deliverable.shotUrl}
            title={deliverable.title}
            t={t}
          />
        )}

        <div className="ap-deliverable-actions">
          {deliverable?.previewUrl && (
            <a
              href={deliverable.previewUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="ap-deliverable-btn primary"
              onClick={() => haptic('action')}
            >
              🌐 {t('autopilot.complete.openPreview')} ↗
            </a>
          )}
          {deliverable?.launchCmd && (
            <button type="button" className="ap-deliverable-btn cmd" onClick={copyCmd}>
              <code>{deliverable.launchCmd}</code>
              <span>{copied ? '✓' : '📋'}</span>
            </button>
          )}
          {!deliverable?.previewUrl && !deliverable?.launchCmd && deliverable?.entryPath && (
            <div className="ap-deliverable-path">{deliverable.entryPath}</div>
          )}
        </div>

        <div className="ap-complete-row">
          {onOpenReceipt && (
            <button
              type="button"
              className="btn ap-pill-ghost"
              onClick={() => {
                haptic('tap')
                onOpenReceipt()
              }}
            >
              🧾 {t('autopilot.complete.receipt')}
            </button>
          )}
          {onSwitchCockpit && (
            <button type="button" className="btn ap-pill-ghost" onClick={onSwitchCockpit}>
              🎛 {t('autopilot.openCockpit')}
            </button>
          )}
        </div>

        {onStartNew && (
          <button
            type="button"
            className="ap-launcher-submit"
            onClick={() => {
              haptic('action')
              onStartNew()
            }}
          >
            ✨ {t('autopilot.complete.startNext')}
          </button>
        )}
      </div>
    </section>
  )
}
