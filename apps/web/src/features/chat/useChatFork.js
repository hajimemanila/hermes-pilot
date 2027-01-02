/**
 * Fork-and-replay recovery orchestration hook (Edit & fork, Regenerate, Fork from here).
 *
 * Works on existing Hermes gateways using `session.interrupt`, `session.create`,
 * and `prompt.submit`. Persists parent-child lineage via `POST /api/sessions/forks`
 * (bridge plugin data directory only; never touches `state.db`).
 */

import { useCallback, useRef, useState } from 'react'
import { api } from '../../api.js'
import { bindSessionProfile, newSubmissionId } from '../../lib/chatRpcScope.js'
import { nextClientBlockId } from '../../lib/streamBatch.js'
import {
  DEFAULT_REPLAY_CHAR_BUDGET,
  buildForkReplayPrompt,
  buildForkTitle,
  findBlockIndex,
  resolveForkTargetProfile,
  sliceRetainedBlocks,
} from '../../lib/chatFork.js'
import { haptic } from '../../lib/haptic.js'
import { celebrate } from '../../lib/vibe.js'
import { t } from '../../i18n/lang.js'

const INTERRUPT_TIMEOUT_MS = 4_000

/**
 * Bound `session.interrupt` with a short timeout and always clear the timer so
 * unresponsive gateways never wedge `forkBusy` or leave dangling timers.
 *
 * @param {Function} rpc
 * @param {string} sessionId
 * @param {number} timeoutMs
 * @returns {Promise<{ timedOut: boolean, value?: unknown, err?: unknown }>}
 */
async function interruptWithTimeout(rpc, sessionId, timeoutMs) {
  let timer = null
  let req
  try {
    req = Promise.resolve(rpc('session.interrupt', { session_id: sessionId }))
      .then((value) => ({ timedOut: false, value }))
      .catch((err) => ({ timedOut: false, err }))
  } catch (err) {
    return { timedOut: false, err }
  }
  try {
    const timeoutPromise = new Promise((resolve) => {
      timer = setTimeout(() => resolve({ timedOut: true }), timeoutMs)
    })
    return await Promise.race([req, timeoutPromise])
  } finally {
    if (timer !== null && typeof clearTimeout === 'function') {
      clearTimeout(timer)
    }
  }
}

/**
 * @param {object} args
 */
export function useChatFork({
  notify,
  rpc,
  sid,
  storedSid,
  title,
  blocks,
  readonly,
  profile,
  pilotDefault,
  profiles,
  streaming,
  isWorking,
  repoRef,
  taRef,
  setSid,
  setStoredSid,
  setTitle,
  setBlocks,
  setTranscriptMeta,
  setUsage,
  setReadonly,
  setProfile,
  setStoredProfile,
  setStreaming,
  setThinking,
  setProgress,
  loadSessions,
  flushPendingDeltas,
  maxChars = DEFAULT_REPLAY_CHAR_BUDGET,
  interruptTimeoutMs = INTERRUPT_TIMEOUT_MS,
}) {
  const [editForkDraft, setEditForkDraft] = useState(null)
  const [forkBusy, setForkBusy] = useState(false)
  const pendingSeedRef = useRef(new Map())
  const failedEditRetryRef = useRef(null)

  const consumePendingSeed = useCallback(
    (sessionId, userPrompt) => {
      if (!sessionId || !pendingSeedRef.current.has(sessionId)) return null
      const retained = pendingSeedRef.current.get(sessionId)
      pendingSeedRef.current.delete(sessionId)
      if (!Array.isArray(retained) || !retained.length) return null
      return buildForkReplayPrompt({
        retainedBlocks: retained,
        nextPrompt: userPrompt,
        maxChars,
      })
    },
    [maxChars],
  )

  const openEditFork = useCallback(
    (menu) => {
      if (!menu) return
      failedEditRetryRef.current = null
      const blockIndex = findBlockIndex(blocks, menu)
      setEditForkDraft({
        menu: { ...menu, blockIndex },
        originalText: String(menu.text ?? ''),
        draftText: String(menu.text ?? ''),
        busy: false,
        error: '',
      })
    },
    [blocks],
  )

  const closeEditFork = useCallback(() => {
    failedEditRetryRef.current = null
    setEditForkDraft(null)
  }, [])

  const updateEditForkText = useCallback((value) => {
    setEditForkDraft((prev) => (prev ? { ...prev, draftText: String(value ?? ''), error: '' } : prev))
  }, [])

  const executeFork = useCallback(
    async ({ mode, menu, editedText }) => {
      if (forkBusy) return { ok: false, reason: 'busy' }

      // Retry path: if `session.create` already succeeded for this edit-fork draft and only
      // `prompt.submit` failed, reuse the created session and pre-switch retained snapshot
      // instead of re-slicing mutated blocks or spawning a duplicate orphan session.
      const pendingRetry =
        mode === 'edit' && failedEditRetryRef.current && failedEditRetryRef.current.sid === sid
          ? failedEditRetryRef.current
          : null
      if (!pendingRetry) {
        failedEditRetryRef.current = null
      }

      if (pendingRetry) {
        const promptToSend = String(editedText ?? '').trim()
        if (!promptToSend) {
          const msg = t('chat.forkPromptEmpty')
          notify(msg)
          return { ok: false, error: msg }
        }
        setForkBusy(true)
        setEditForkDraft((prev) => (prev ? { ...prev, busy: true, error: '' } : prev))
        const sentAt = Date.now()
        const assistantCid = nextClientBlockId()
        const replayText = buildForkReplayPrompt({
          retainedBlocks: pendingRetry.retained,
          nextPrompt: promptToSend,
          maxChars,
        })
        try {
          setStreaming(true)
          setBlocks([
            ...pendingRetry.retained,
            { _cid: nextClientBlockId(), role: 'user', text: promptToSend, at: sentAt },
            { _cid: assistantCid, role: 'assistant', text: '', open: true, at: sentAt + 1 },
          ])
          const submitted = await rpc('prompt.submit', {
            session_id: pendingRetry.sid,
            text: replayText,
            submission_id: newSubmissionId(),
          })
          if (submitted?.error) {
            const msg = t('chat.sendFailed', { message: submitted.error.message ?? '' })
            setStreaming(false)
            setBlocks((prev) => [
              ...prev.filter((b) => !(b._cid === assistantCid && b.role === 'assistant' && b.open && !b.text)),
              { _cid: nextClientBlockId(), role: 'notice', text: msg, at: Date.now() },
            ])
            notify(msg)
            setEditForkDraft((prev) => (prev ? { ...prev, busy: false, error: msg } : prev))
            loadSessions?.(rpc)
            return { ok: false, sid: pendingRetry.sid, error: msg }
          }
          failedEditRetryRef.current = null
          setEditForkDraft(null)
          haptic('action')
          celebrate('send', { sfx: t('fx.sfx.send') })
          loadSessions?.(rpc)
          return { ok: true, sid: pendingRetry.sid }
        } catch (e) {
          const msg = e?.message || t('chat.sendFailed', { message: '' })
          setStreaming(false)
          notify(msg)
          setEditForkDraft((prev) => (prev ? { ...prev, busy: false, error: msg } : prev))
          return { ok: false, sid: pendingRetry.sid, error: msg }
        } finally {
          setForkBusy(false)
        }
      }

      const blockIndex = findBlockIndex(blocks, menu)
      const sliced = sliceRetainedBlocks(blocks, blockIndex, mode)
      if (!sliced.ok) {
        const msg = t('chat.forkTargetMissing')
        notify(msg)
        return { ok: false, error: msg }
      }

      const { canFork, targetProfile } = resolveForkTargetProfile({
        readonly,
        profile,
        pilotDefault,
        profiles,
      })
      if (!canFork || !targetProfile) {
        const msg = t('chat.forkNoProfile')
        notify(msg)
        return { ok: false, error: msg }
      }

      const promptToSend =
        mode === 'edit' ? String(editedText ?? '').trim() : mode === 'regenerate' ? sliced.promptText.trim() : ''
      if ((mode === 'edit' || mode === 'regenerate') && !promptToSend) {
        const msg = t('chat.forkPromptEmpty')
        notify(msg)
        return { ok: false, error: msg }
      }

      setForkBusy(true)
      if (mode === 'edit') {
        setEditForkDraft((prev) => (prev ? { ...prev, busy: true, error: '' } : prev))
      }

      const sourceSessionId = readonly?.sessionId || storedSid || sid || null
      const sourceProfile = readonly?.profile || profile || pilotDefault || 'default'
      const sourceTitle = title || readonly?.title || ''

      try {
        // Requirement 3: Interrupt active stream before creating the forked session.
        // Bound with a short timeout so an unresponsive gateway cannot wedge `forkBusy`.
        if ((streaming || isWorking) && sid) {
          await interruptWithTimeout(rpc, sid, interruptTimeoutMs)
          flushPendingDeltas?.()
          setStreaming(false)
          setThinking('')
          setProgress?.([])
        }

        // Requirement 4: Create a new session with the same profile and working directory.
        const forkTitle = buildForkTitle(sourceTitle, promptToSend || menu?.text || '')
        const createParams = {
          title: forkTitle,
          ...(targetProfile !== 'default' ? { profile: targetProfile } : {}),
          ...(repoRef?.current?.path ? { cwd: repoRef.current.path } : {}),
        }
        const created = await rpc('session.create', createParams)
        const newSid = created?.result?.session_id
        if (!newSid || created?.error) {
          const msg = created?.error?.message
            ? t('chat.forkCreateFailedDetail', { message: created.error.message })
            : t('chat.sessionCreateFailed')
          notify(msg)
          if (mode === 'edit') {
            setEditForkDraft((prev) => (prev ? { ...prev, busy: false, error: msg } : prev))
          }
          return { ok: false, error: msg }
        }

        const newStoredSid = created?.result?.stored_session_id ?? newSid
        bindSessionProfile(newSid, targetProfile)

        // Persist parent-child fork lineage in bridge plugin data directory (best-effort).
        if (sourceSessionId) {
          try {
            await api('/api/sessions/forks', {
              method: 'POST',
              body: {
                sessionId: newStoredSid,
                profile: targetProfile,
                parentSessionId: sourceSessionId,
                parentProfile: sourceProfile,
                parentTitle: sourceTitle,
                kind: mode,
                turnCount: sliced.retained.length,
              },
            })
          } catch {
            /* Lineage recording failure must not block the forked session */
          }
        }

        // Switch UI into the new writable forked session.
        flushPendingDeltas?.()
        setReadonly(null)
        setTranscriptMeta(null)
        setUsage(null)
        setProfile(targetProfile)
        setStoredProfile(targetProfile)
        setSid(newSid)
        setStoredSid(newStoredSid)
        setTitle(forkTitle)

        if (mode === 'fork') {
          pendingSeedRef.current.set(newSid, sliced.retained)
          const noticeText = t('chat.forkedHistoryOnlyNotice', {
            parent: sourceTitle || sourceSessionId || t('chat.title'),
          })
          setBlocks([
            ...sliced.retained,
            { _cid: nextClientBlockId(), role: 'notice', text: noticeText, at: Date.now() },
          ])
          haptic('action')
          notify(t('chat.forkCreated'))
          loadSessions?.(rpc)
          setTimeout(() => taRef?.current?.focus?.(), 60)
          return { ok: true, sid: newSid }
        }

        // Edit & fork or Regenerate: seed retained context and submit the prompt immediately.
        const sentAt = Date.now()
        const assistantCid = nextClientBlockId()
        const replayText = buildForkReplayPrompt({
          retainedBlocks: sliced.retained,
          nextPrompt: promptToSend,
          maxChars,
        })

        if (mode === 'edit') {
          failedEditRetryRef.current = { sid: newSid, retained: sliced.retained }
        }

        setStreaming(true)
        setBlocks([
          ...sliced.retained,
          { _cid: nextClientBlockId(), role: 'user', text: promptToSend, at: sentAt },
          { _cid: assistantCid, role: 'assistant', text: '', open: true, at: sentAt + 1 },
        ])

        const submitted = await rpc('prompt.submit', {
          session_id: newSid,
          text: replayText,
          submission_id: newSubmissionId(),
        })
        if (submitted?.error) {
          const msg = t('chat.sendFailed', { message: submitted.error.message ?? '' })
          setStreaming(false)
          setBlocks((prev) => [
            ...prev.filter((b) => !(b._cid === assistantCid && b.role === 'assistant' && b.open && !b.text)),
            { _cid: nextClientBlockId(), role: 'notice', text: msg, at: Date.now() },
          ])
          notify(msg)
          if (mode === 'edit') {
            setEditForkDraft((prev) => (prev ? { ...prev, busy: false, error: msg } : prev))
          }
          loadSessions?.(rpc)
          return { ok: false, sid: newSid, error: msg }
        }

        if (mode === 'edit') {
          failedEditRetryRef.current = null
          setEditForkDraft(null)
        }
        haptic('action')
        celebrate('send', { sfx: t('fx.sfx.send') })
        loadSessions?.(rpc)
        return { ok: true, sid: newSid }
      } catch (e) {
        const msg = e?.message || t('chat.sessionCreateFailed')
        setStreaming(false)
        notify(msg)
        if (mode === 'edit') {
          setEditForkDraft((prev) => (prev ? { ...prev, busy: false, error: msg } : prev))
        }
        return { ok: false, error: msg }
      } finally {
        setForkBusy(false)
      }
    },
    [
      forkBusy,
      blocks,
      readonly,
      profile,
      pilotDefault,
      profiles,
      storedSid,
      sid,
      title,
      streaming,
      isWorking,
      rpc,
      flushPendingDeltas,
      repoRef,
      notify,
      loadSessions,
      taRef,
      maxChars,
      interruptTimeoutMs,
    ],
  )

  const submitEditFork = useCallback(async () => {
    if (!editForkDraft) return { ok: false }
    return executeFork({
      mode: 'edit',
      menu: editForkDraft.menu,
      editedText: editForkDraft.draftText,
    })
  }, [editForkDraft, executeFork])

  const regenerateFromMenu = useCallback(
    async (menu) => executeFork({ mode: 'regenerate', menu }),
    [executeFork],
  )

  const forkFromMenu = useCallback(
    async (menu) => executeFork({ mode: 'fork', menu }),
    [executeFork],
  )

  return {
    editForkDraft,
    forkBusy,
    openEditFork,
    closeEditFork,
    updateEditForkText,
    submitEditFork,
    regenerateFromMenu,
    forkFromMenu,
    consumePendingSeed,
  }
}
