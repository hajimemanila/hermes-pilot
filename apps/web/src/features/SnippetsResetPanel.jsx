import React from 'react'
import { HoldButton, ToggleChip, ToggleChipGroup } from '../components/Ui.jsx'
import { useI18n } from '../i18n/index.js'

const RESET_SCOPES = [
  { value: 'chat', labelKey: 'settings.snippetChat', holdKey: 'settings.snippetResetHoldChat' },
  { value: 'term', labelKey: 'settings.snippetTerm', holdKey: 'settings.snippetResetHoldTerm' },
  { value: 'both', labelKey: 'settings.snippetResetScopeBoth', holdKey: 'settings.snippetResetHoldBoth' },
]

/**
 * Inline disclosure panel for resetting Snippets to defaults.
 * Requires choosing a scope (Chat, Terminal, or Both) and confirming via HoldButton
 * (1.5s pointer hold or two-step keyboard confirm with Escape to cancel).
 *
 * @param {{
 *   scope: 'chat' | 'term' | 'both',
 *   onScopeChange: (scope: 'chat' | 'term' | 'both') => void,
 *   busy?: boolean,
 *   onConfirm: (scope: 'chat' | 'term' | 'both') => void,
 * }} props
 */
export function SnippetsResetPanel({ scope, onScopeChange, busy = false, onConfirm }) {
  const { t } = useI18n()
  const active = RESET_SCOPES.find((item) => item.value === scope) ?? RESET_SCOPES[2]

  return (
    <div className="settings-reset-panel" role="region" aria-label={t('settings.snippetReset')}>
      <div className="settings-reset-heading">{t('settings.snippetResetScope')}</div>
      <ToggleChipGroup label={t('settings.snippetResetScope')} className="chips settings-reset-scopes">
        {RESET_SCOPES.map((item) => (
          <ToggleChip
            key={item.value}
            className="chip settings-reset-chip"
            pressed={scope === item.value}
            disabled={busy}
            onClick={() => onScopeChange(item.value)}
          >
            {t(item.labelKey)}
          </ToggleChip>
        ))}
      </ToggleChipGroup>
      <HoldButton
        key={scope}
        tone="danger"
        ms={1500}
        label={t(active.holdKey)}
        sub={t('settings.snippetResetHoldSub')}
        disabled={busy}
        onFire={() => onConfirm(scope)}
      />
    </div>
  )
}
