import React from 'react'
import { FormField } from '../../components/Ui.jsx'
import { REMIX_CHIPS } from '../../lib/autopilotDeck.js'
import { StyleGachaBar } from './StyleGachaBar.jsx'

/**
 * Remix バー（提示専用の葉）。状態・副作用は持たず、親の pending / note と
 * コールバックだけで描画する。DOM は旧 AutopilotDeck.jsx と同一。
 */
export const DeckRemixBar = React.memo(function DeckRemixBar({
  id,
  barRef = null,
  pending = null,
  noteMode = false,
  noteText = '',
  onNoteText,
  onBackToFirst,
  onChip,
  onSubmitNote,
  onRollStyle,
  gachaCount = 0,
  t,
}) {
  if (!pending) return null
  return (
    <div
      id={id}
      className="ap-remix-bar"
      ref={barRef}
      tabIndex={-1}
      role="region"
      aria-label={t('autopilot.btn.remix')}
    >
      {noteMode ? (
        <form
          className="ap-remix-note-row"
          onSubmit={(e) => {
            e.preventDefault()
            onSubmitNote(noteText)
          }}
        >
          <FormField label={t('autopilot.remix.noteLabel')} visuallyHiddenLabel>
            <input
              type="text"
              className="ap-remix-input"
              value={noteText}
              onChange={(e) => onNoteText(e.target.value)}
              placeholder={t('autopilot.remix.note')}
              aria-label={t('autopilot.remix.noteLabel')}
            />
          </FormField>
          <button type="submit" className="ap-remix-send">{t('autopilot.btn.go')}</button>
        </form>
      ) : (
        <>
          <div className="ap-remix-chips">
            <button type="button" className="ap-remix-chip" onClick={onBackToFirst}>
              ↺ {t('autopilot.remix.backToFirst')}
            </button>
            <button
              type="button"
              className="ap-remix-chip ap-remix-chip-primary"
              onClick={() => onChip?.('alternative')}
            >
              <span aria-hidden="true">✨</span>
              <span>{t('autopilot.remix.alternative')}</span>
            </button>
            {REMIX_CHIPS.map((chip) => (
              <button
                key={chip.id}
                type="button"
                className="ap-remix-chip"
                onClick={() => onChip?.(chip.id)}
              >
                <span>{chip.icon}</span>
                <span>{t(chip.labelKey)}</span>
              </button>
            ))}
          </div>
          <StyleGachaBar usedCount={gachaCount} onRollStyle={onRollStyle} t={t} />
        </>
      )}
    </div>
  )
})
