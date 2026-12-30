import React from 'react'
import { useRovingTablist } from './Ui.jsx'
import { HM_EVENTS, emitHmEvent } from '../contracts/events.js'
import { useI18n } from '../i18n/index.js'
import { haptic } from '../lib/haptic.js'

const LENS_TABS = ['autopilot', 'cockpit']

export function AutopilotLensToggle({ lens, onChange, waitingCount = 0, runningCount = 0, idPrefix = 'ap-lens' }) {
  const { t } = useI18n()
  const { getTabProps } = useRovingTablist({
    items: LENS_TABS,
    activeId: lens,
    idPrefix,
    onSelect: (nextLens, _idx, e) => {
      haptic('tap')
      onChange?.(nextLens, e)
    },
  })
  return (
    <div className="ap-lens-toggle" role="tablist" aria-label={t('autopilot.lens.aria')}>
      <button
        type="button"
        {...getTabProps('autopilot', 0)}
        className={`ap-lens-btn${lens === 'autopilot' ? ' active' : ''}`}
        onClick={(e) => {
          haptic('tap')
          onChange('autopilot', e)
        }}
      >
        <span>✨ {t('autopilot.lens.autopilot')}</span>
        {lens !== 'autopilot' && runningCount > 0 && <span className="ap-lens-live-dot" aria-hidden="true" />}
        {waitingCount > 0 && <span className="ap-lens-badge">{waitingCount}</span>}
      </button>
      <button
        type="button"
        {...getTabProps('cockpit', 1)}
        className={`ap-lens-btn${lens === 'cockpit' ? ' active' : ''}`}
        onClick={(e) => {
          haptic('tap')
          onChange('cockpit', e)
        }}
      >
        <span>🎛 {t('autopilot.lens.cockpit')}</span>
      </button>
    </div>
  )
}

export function AutopilotSwipeLink({ count = 0 }) {
  const { t } = useI18n()
  return (
    <button
      type="button"
      className="ap-swipe-link"
      onClick={() => {
        haptic('tap')
        emitHmEvent(HM_EVENTS.OPEN_AUTOPILOT)
      }}
    >
      <span>✨ {t('autopilot.swipeLink', { n: count })}</span>
      <span aria-hidden="true">→</span>
    </button>
  )
}
