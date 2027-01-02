/**
 * UI components for fork-and-replay recovery actions in ChatBubbleMenu and Edit & fork sheet.
 */

import React, { useEffect, useRef } from 'react'
import { Sheet } from '../../components/Ui.jsx'
import { recoveryActionsForMenu } from '../../lib/chatFork.js'
import { haptic } from '../../lib/haptic.js'
import { t } from '../../i18n/lang.js'

/**
 * Recovery action buttons rendered inside `ChatBubbleMenu`.
 *
 * - Writable + user bubble: Edit and fork, Fork from here
 * - Writable + assistant bubble: Regenerate (if preceded by a user prompt), Fork from here
 * - Read-only session: hides Edit and fork / Regenerate, shows Fork from here when a valid profile exists
 */
export function ChatBubbleRecoveryActions({
  menu,
  blocks,
  readonly,
  profile,
  pilotDefault,
  profiles,
  forkBusy,
  onClose,
  onEditFork,
  onRegenerate,
  onForkHere,
}) {
  const actions = recoveryActionsForMenu({ menu, blocks, readonly, profile, pilotDefault, profiles })
  if (!actions.showEditFork && !actions.showRegenerate && !actions.showForkHere) return null

  return (
    <>
      <div className="list-head" style={{ marginTop: 12 }}>
        {t('chat.bubbleRecoverHead')}
      </div>
      <div className="pick-list">
        {actions.showEditFork ? (
          <button
            type="button"
            className="pick-item"
            disabled={forkBusy}
            onClick={() => {
              haptic('tap')
              onClose()
              onEditFork?.(menu)
            }}
          >
            <span className="pick-main">
              <span className="pick-title">{t('chat.bubbleEditFork')}</span>
              <span className="pick-sub">{t('chat.bubbleEditForkSub')}</span>
            </span>
          </button>
        ) : null}
        {actions.showRegenerate ? (
          <button
            type="button"
            className="pick-item"
            disabled={forkBusy}
            onClick={() => {
              haptic('tap')
              onClose()
              onRegenerate?.(menu)
            }}
          >
            <span className="pick-main">
              <span className="pick-title">{t('chat.bubbleRegenerate')}</span>
              <span className="pick-sub">{t('chat.bubbleRegenerateSub')}</span>
            </span>
          </button>
        ) : null}
        {actions.showForkHere ? (
          <button
            type="button"
            className="pick-item"
            disabled={forkBusy}
            onClick={() => {
              haptic('tap')
              onClose()
              onForkHere?.(menu)
            }}
          >
            <span className="pick-main">
              <span className="pick-title">{t('chat.bubbleForkHere')}</span>
              <span className="pick-sub">
                {readonly ? t('chat.bubbleForkHereReadonlySub') : t('chat.bubbleForkHereSub')}
              </span>
            </span>
          </button>
        ) : null}
      </div>
      <div className="fork-note">{t('chat.forkHistoryOnlyHint')}</div>
    </>
  )
}

/**
 * Sheet for editing a prior user prompt and submitting it into a forked session.
 * Preserves the user's edited draft text and displays an error notice if fork/submit fails.
 */
export function ChatEditForkSheet({ draft, onChange, onSubmit, onClose }) {
  const taRef = useRef(null)

  useEffect(() => {
    const el = taRef.current
    if (!el) return
    el.focus()
    try {
      const len = el.value.length
      el.setSelectionRange(len, len)
    } catch {
      /* noop */
    }
  }, [])

  if (!draft) return null
  const canSubmit = !draft.busy && String(draft.draftText ?? '').trim().length > 0

  return (
    <Sheet title={t('chat.editForkTitle')} onClose={onClose}>
      <div className="edit-fork-sheet">
        <div className="fork-note">{t('chat.forkHistoryOnlyHint')}</div>
        <textarea
          ref={taRef}
          className="edit-fork-ta"
          rows={5}
          value={draft.draftText}
          disabled={draft.busy}
          aria-label={t('chat.editForkAria')}
          placeholder={t('chat.editForkPlaceholder')}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && canSubmit) {
              e.preventDefault()
              onSubmit()
            }
          }}
        />
        {draft.error ? (
          <div className="edit-fork-err" role="alert">
            {draft.error}
          </div>
        ) : null}
        <div className="edit-fork-actions">
          <button type="button" className="btn" disabled={draft.busy} onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={!canSubmit}
            onClick={() => {
              haptic('tap')
              onSubmit()
            }}
          >
            {draft.busy ? t('chat.forking') : t('chat.bubbleEditFork')}
          </button>
        </div>
      </div>
    </Sheet>
  )
}
