import React, { useCallback, useEffect, useState } from 'react'
import { api } from '../../api.js'
import { Icon } from '../../components/Ui.jsx'
import { HM_EVENTS, emitHmEvent } from '../../contracts/events.js'
import { useI18n } from '../../i18n/index.js'
import { AUTOPILOT_RECIPES } from '../../lib/autopilotDeck.js'
import { haptic } from '../../lib/haptic.js'
import { isOfflineError } from '../../lib/netRecovery.js'

/**
 * Guided Cockpit Tasks empty state shown only when zero tasks exist.
 * Provides project setup (when no board is active) or new-task CTA,
 * compact pipeline readiness status/optimize row, one-tap starter prompts
 * reusing AUTOPILOT_RECIPES, and a link to Autopilot Starter.
 */
export function TaskEmptyState({
  hasBoard = false,
  onOpenBoardPicker,
  onOpenNewTask,
  onPickRecipe,
  notify,
}) {
  const { t } = useI18n()
  const [status, setStatus] = useState(null)
  const [statusMissing, setStatusMissing] = useState(false)
  const [optimizing, setOptimizing] = useState(false)

  const loadReadiness = useCallback(async () => {
    try {
      const s = await api('/api/pipeline/status')
      if (s?.ok) {
        setStatus(s)
        setStatusMissing(false)
      } else {
        setStatusMissing(true)
      }
    } catch (e) {
      if (!isOfflineError(e)) setStatusMissing(true)
    }
  }, [])

  useEffect(() => {
    let alive = true
    api('/api/pipeline/status')
      .then((s) => {
        if (!alive) return
        if (s?.ok) {
          setStatus(s)
          setStatusMissing(false)
        } else {
          setStatusMissing(true)
        }
      })
      .catch((e) => {
        if (!alive) return
        if (!isOfflineError(e)) setStatusMissing(true)
      })
    return () => {
      alive = false
    }
  }, [])

  const optimizePipeline = async () => {
    if (optimizing) return
    setOptimizing(true)
    haptic('action')
    try {
      const r = await api('/api/pipeline/optimize', { method: 'POST', body: {} })
      if (r?.ok) {
        setStatus(r.status ?? status)
        notify?.(t('settings.pipelineOptimized'))
      } else {
        notify?.(r?.error ?? t('settings.pipelineUnavailable'))
      }
    } catch (e) {
      notify?.(e?.code === 'UNKNOWN_ENDPOINT' ? t('settings.pipelineUnavailable') : e?.message ?? '')
    } finally {
      setOptimizing(false)
      loadReadiness()
    }
  }

  const soulApplied = Boolean(status?.soul?.applied)
  const skillNames = Array.isArray(status?.hermes?.present) ? status.hermes.present.length : 0
  const skillTotal = Array.isArray(status?.bundled?.names) ? status.bundled.names.length : 0
  const skillsReady = skillTotal === 0 || skillNames >= skillTotal
  const pipelineReady = Boolean(status && soulApplied && skillsReady)
  const showReadiness = !statusMissing && Boolean(status)

  return (
    <section className="task-empty-card" aria-label={t('tasks.emptyTitle')}>
      <div className="task-empty-head">
        <div className="task-empty-title-row">
          <h2 className="task-empty-title">{t('tasks.emptyTitle')}</h2>
          <span className="task-empty-badge">
            <span className="task-empty-badge-dot" aria-hidden="true" />
            {t('tasks.emptyBadge')}
          </span>
        </div>
        <p className="task-empty-sub">
          {hasBoard ? t('tasks.emptySubHasBoard') : t('tasks.emptySubNoBoard')}
        </p>
      </div>

      {hasBoard ? (
        <button
          type="button"
          className="task-empty-primary"
          onClick={() => {
            haptic('tap')
            onOpenNewTask?.()
          }}
        >
          <span aria-hidden="true">+</span>
          <span>{t('tasks.emptyCreateTask')}</span>
        </button>
      ) : (
        <button
          type="button"
          className="task-empty-primary"
          onClick={() => {
            haptic('tap')
            onOpenBoardPicker?.()
          }}
        >
          <span aria-hidden="true">+</span>
          <span>{t('tasks.emptyCreateProject')}</span>
        </button>
      )}

      {showReadiness ? (
        <div className={`task-empty-readiness${pipelineReady ? ' is-ready' : ''}`}>
          <div className="task-empty-readiness-main">
            <span className={`task-empty-readiness-dot${pipelineReady ? ' ready' : ''}`} aria-hidden="true" />
            <span className="task-empty-readiness-text">
              <strong className="task-empty-readiness-label">{t('tasks.emptyReadinessLabel')}</strong>
              {' · '}
              {pipelineReady ? t('tasks.emptyReadinessReady') : t('tasks.emptyReadinessMissing')}
            </span>
          </div>
          {!pipelineReady ? (
            <button
              type="button"
              className="task-empty-optimize"
              disabled={optimizing}
              onClick={optimizePipeline}
            >
              {optimizing ? t('settings.pipelineOptimizing') : t('tasks.emptyReadinessOptimize')}
            </button>
          ) : null}
        </div>
      ) : null}

      <div className="task-empty-starters">
        <div className="task-empty-starters-head">{t('tasks.emptyStartersHeading')}</div>
        <div className="task-empty-starter-list">
          {AUTOPILOT_RECIPES.slice(0, 3).map((recipe) => (
            <button
              key={recipe.id}
              type="button"
              className="task-empty-starter-card"
              onClick={() => {
                haptic('tap')
                onPickRecipe?.(t(recipe.seedKey))
              }}
            >
              <span className="task-empty-starter-icon" aria-hidden="true">{recipe.icon}</span>
              <span className="task-empty-starter-main">
                <span className="task-empty-starter-title">{t(recipe.titleKey)}</span>
                <span className="task-empty-starter-sub">{t(recipe.subKey)}</span>
              </span>
              <Icon name="chevron" size={16} />
            </button>
          ))}
        </div>
      </div>

      <div className="task-empty-foot">
        <button
          type="button"
          className="task-empty-autopilot-link"
          onClick={() => {
            haptic('tap')
            emitHmEvent(HM_EVENTS.OPEN_AUTOPILOT)
          }}
        >
          {t('tasks.emptyOpenAutopilot')}
        </button>
      </div>
    </section>
  )
}
