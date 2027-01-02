/**
 * Deferred undo-commit queue, persisted undo timing preference, toast normalization,
 * and snippet reset scope helpers.
 *
 * Supports WCAG 2.2 SC 2.2.1 (Timing Adjustable: G180 10x extended, G198 turn off,
 * SCR16/SCR1 pause & extend +20s up to 10x).
 *
 * Used by App.jsx (actionable undo toasts) and SettingsPane.jsx (deferred commits
 * for custom snippet deletion, repository hide, and scan folder deletion).
 */

import { HM_STORAGE } from '../contracts/storage.js'
import { safeStorage } from './safeStorage.js'

export const DEFAULT_TOAST_MS = 2600
export const UNDO_TOAST_MS = 5000
/** 10x extended undo window per WCAG 2.2 Technique G180 (50 seconds). */
export const UNDO_EXTENDED_MS = 50000
/** Extension increment per user activation per WCAG 2.2 Techniques SCR16 / SCR1 (>= 20s). */
export const UNDO_EXTEND_MS = 20000
/** Maximum number of extensions allowed per pending undo entry (WCAG 2.2 SC 2.2.1: at least 10). */
export const UNDO_MAX_EXTENSIONS = 10

/** `localStorage` key for persisted undo timing preference. */
export const UNDO_TIMING_KEY = HM_STORAGE.UNDO_TIMING
const DEFAULT_UNDO_TIMING = 'default'

/**
 * Normalizes an undo timing preference value (`'default' | 'extended' | 'manual'`, unknown -> `null`).
 * @param {unknown} value
 * @returns {'default' | 'extended' | 'manual' | null}
 */
export function normalizeUndoTiming(value) {
  if (value == null) return null
  const s = String(value).trim().toLowerCase()
  if (s === 'default' || s === 'standard' || s === '5s') return 'default'
  if (s === 'extended' || s === '10x' || s === '50s') return 'extended'
  if (s === 'manual' || s === 'off' || s === 'none' || s === 'unlimited') return 'manual'
  return null
}

/**
 * Resolves the commit delay in milliseconds for a given undo timing mode.
 * Returns `null` when timers are turned off (`'manual'`).
 * @param {unknown} mode
 * @returns {number | null}
 */
export function resolveUndoDelayMs(mode) {
  const normalized = normalizeUndoTiming(mode) ?? DEFAULT_UNDO_TIMING
  if (normalized === 'manual') return null
  if (normalized === 'extended') return UNDO_EXTENDED_MS
  return UNDO_TOAST_MS
}

const undoTimingListeners = new Set()

function notifyUndoTiming(mode) {
  for (const fn of [...undoTimingListeners]) {
    try {
      fn(mode)
    } catch {
      /* subscriber error must not break preference updates */
    }
  }
}

/**
 * Reads persisted undo timing preference (`'default' | 'extended' | 'manual'`).
 * @param {{ getItem: Function } | null} [storage]
 * @returns {'default' | 'extended' | 'manual'}
 */
export function getUndoTiming(storage = safeStorage()) {
  try {
    return normalizeUndoTiming(storage?.getItem(UNDO_TIMING_KEY)) ?? DEFAULT_UNDO_TIMING
  } catch {
    return DEFAULT_UNDO_TIMING
  }
}

/**
 * Persists undo timing preference and notifies subscribers.
 * @param {unknown} mode
 * @param {{ setItem: Function } | null} [storage]
 * @returns {'default' | 'extended' | 'manual'}
 */
export function setUndoTiming(mode, storage = safeStorage()) {
  const next = normalizeUndoTiming(mode) ?? DEFAULT_UNDO_TIMING
  try {
    storage?.setItem(UNDO_TIMING_KEY, next)
  } catch {
    /* non-fatal if storage is unavailable */
  }
  notifyUndoTiming(next)
  return next
}

/**
 * Subscribes to undo timing preference changes.
 * @param {(mode: 'default' | 'extended' | 'manual') => void} fn
 * @returns {() => void} unsubscribe
 */
export function onUndoTimingChange(fn) {
  undoTimingListeners.add(fn)
  return () => undoTimingListeners.delete(fn)
}

/**
 * Normalizes `notify(msg, opts)` into a consistent toast state object.
 * Preserves backward compatibility for string-only `notify(msg)` calls (2600ms, no action).
 * Supports `durationMs: null` for manual (non-expiring) actionable toasts.
 *
 * @param {string} msg
 * @param {{
 *   action?: { label: string, onClick: () => void },
 *   durationMs?: number | null,
 *   announcement?: string | null,
 *   timerControl?: { pause?: () => boolean, resume?: () => boolean, extend?: (ms?: number) => object, flush?: () => Promise<any>, getState?: () => object, id?: number } | null,
 *   onDismiss?: (() => void) | null,
 *   onExpire?: (() => void) | null,
 *   autoFocus?: boolean,
 *   extendLabel?: string | null,
 *   commitLabel?: string | null,
 * }} [opts]
 */
export function normalizeToast(msg, opts = {}) {
  const hasAction = Boolean(opts?.action && typeof opts.action.onClick === 'function' && opts.action.label)
  const action = hasAction ? { label: String(opts.action.label), onClick: opts.action.onClick } : null
  const fallbackMs = action ? UNDO_TOAST_MS : DEFAULT_TOAST_MS
  const isManual = action !== null && opts?.durationMs === null
  const durationMs = isManual
    ? null
    : typeof opts?.durationMs === 'number' && Number.isFinite(opts.durationMs) && opts.durationMs > 0
      ? opts.durationMs
      : fallbackMs
  return {
    msg: String(msg ?? ''),
    action,
    durationMs,
    announcement: typeof opts?.announcement === 'string' && opts.announcement.trim() ? opts.announcement.trim() : null,
    timerControl: action && opts?.timerControl ? opts.timerControl : null,
    onDismiss: typeof opts?.onDismiss === 'function' ? opts.onDismiss : null,
    onExpire: typeof opts?.onExpire === 'function' ? opts.onExpire : null,
    autoFocus: opts?.autoFocus !== false,
    extendLabel: typeof opts?.extendLabel === 'string' && opts.extendLabel.trim() ? opts.extendLabel.trim() : null,
    commitLabel: typeof opts?.commitLabel === 'string' && opts.commitLabel.trim() ? opts.commitLabel.trim() : null,
    at: Date.now(),
  }
}

/**
 * Resolves which snippet endpoints and refresh events should be invoked for a reset scope.
 *
 * @param {'chat' | 'term' | 'both'} scope
 * @returns {{ scope: 'chat' | 'term' | 'both', resetChat: boolean, resetTerm: boolean, endpoints: string[] }}
 */
export function resolveResetTargets(scope) {
  const normalized = scope === 'chat' || scope === 'term' || scope === 'both' ? scope : 'both'
  const resetChat = normalized === 'chat' || normalized === 'both'
  const resetTerm = normalized === 'term' || normalized === 'both'
  const endpoints = []
  if (resetChat) endpoints.push('/api/snippets')
  if (resetTerm) endpoints.push('/api/snippets/term')
  return { scope: normalized, resetChat, resetTerm, endpoints }
}

/**
 * Re-inserts a removed item at its original index if it is not already present.
 *
 * @template T
 * @param {T[]} list
 * @param {T} item
 * @param {number} index
 * @param {(candidate: T) => boolean} isSame
 * @returns {T[]}
 */
export function restoreAtIndex(list, item, index, isSame) {
  const arr = Array.isArray(list) ? list : []
  if (arr.some(isSame)) return arr
  const next = arr.slice()
  const pos = Math.max(0, Math.min(index, next.length))
  next.splice(pos, 0, item)
  return next
}

function normalizeQueueDelay(value, fallback) {
  if (value === null) return null
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value
  return fallback
}

/**
 * Creates a deferred-commit queue with adjustable timing (pause, resume, extend, manual mode).
 *
 * Guarantees:
 * - Cancelling within the window clears the timer, runs `rollback()`, and sends no API call.
 * - Scheduling a new entry or calling `flush()` immediately commits any pending entry.
 * - Commits execute sequentially via an internal promise chain so out-of-order writes cannot race.
 * - If a commit throws, `rollback()` and `onError(err)` run to restore UI state and notify the user.
 * - `pause()` / `resume()` freeze and continue the remaining countdown without drift.
 * - `extend(extraMs)` adds time (default 20s) up to `maxExtensions` (default 10).
 * - `delayMs: null` runs in manual mode with no automatic timeout until `cancel()` or `flush()`.
 *
 * @param {{ delayMs?: number | null, maxExtensions?: number }} [options]
 */
export function createUndoQueue({
  delayMs: initialDelayMs = UNDO_TOAST_MS,
  maxExtensions = UNDO_MAX_EXTENSIONS,
} = {}) {
  let defaultDelayMs = normalizeQueueDelay(initialDelayMs, UNDO_TOAST_MS)
  const extensionCap =
    typeof maxExtensions === 'number' && Number.isFinite(maxExtensions) && maxExtensions >= 0
      ? Math.floor(maxExtensions)
      : UNDO_MAX_EXTENSIONS
  let seq = 0
  let pending = null
  let chain = Promise.resolve()

  const runCommit = (entry) => {
    const task = chain.then(async () => {
      try {
        const result = await entry.commit()
        // Only apply server response to UI if no newer optimistic deletion superseded it.
        const isLatest = !pending && entry.id === seq
        entry.onSuccess?.(result, { isLatest })
      } catch (err) {
        entry.rollback?.()
        entry.onError?.(err)
      }
    })
    chain = task.catch(() => {})
    return task
  }

  const startTimer = (entry) => {
    if (entry.remainingMs === null) return
    clearTimeout(entry.timer)
    entry.startedAt = Date.now()
    entry.paused = false
    const waitMs = Math.max(0, entry.remainingMs)
    entry.timer = setTimeout(() => {
      if (pending?.id !== entry.id) return
      pending = null
      entry.timer = null
      entry.remainingMs = 0
      entry.onExpire?.()
      runCommit(entry)
    }, waitMs)
  }

  const computeRemaining = (entry) => {
    if (!entry) return null
    if (entry.remainingMs === null) return null
    if (entry.paused || entry.startedAt === null) return Math.max(0, entry.remainingMs)
    const elapsed = Math.max(0, Date.now() - entry.startedAt)
    return Math.max(0, entry.remainingMs - elapsed)
  }

  const getEntryState = (entry) => {
    if (!entry || pending?.id !== entry.id) {
      return {
        pending: false,
        paused: false,
        manual: false,
        remainingMs: 0,
        extensionsUsed: 0,
        maxExtensions: extensionCap,
        canExtend: false,
      }
    }
    const manual = entry.remainingMs === null
    return {
      pending: true,
      paused: entry.paused,
      manual,
      remainingMs: computeRemaining(entry),
      extensionsUsed: entry.extensionsUsed,
      maxExtensions: extensionCap,
      canExtend: !manual && entry.extensionsUsed < extensionCap,
    }
  }

  const pauseEntry = (entry) => {
    if (!entry || pending?.id !== entry.id) return false
    if (entry.remainingMs === null || entry.paused) return false
    entry.remainingMs = computeRemaining(entry)
    clearTimeout(entry.timer)
    entry.timer = null
    entry.startedAt = null
    entry.paused = true
    return true
  }

  const resumeEntry = (entry) => {
    if (!entry || pending?.id !== entry.id) return false
    if (entry.remainingMs === null || !entry.paused) return false
    startTimer(entry)
    return true
  }

  const extendEntry = (entry, extraMs = UNDO_EXTEND_MS) => {
    const addMs =
      typeof extraMs === 'number' && Number.isFinite(extraMs) && extraMs > 0 ? extraMs : UNDO_EXTEND_MS
    if (!entry || pending?.id !== entry.id) {
      return { extended: false, remainingMs: 0, extensionsUsed: 0, maxExtensions: extensionCap }
    }
    if (entry.remainingMs === null || entry.extensionsUsed >= extensionCap) {
      return {
        extended: false,
        remainingMs: computeRemaining(entry),
        extensionsUsed: entry.extensionsUsed,
        maxExtensions: extensionCap,
      }
    }
    const currentRemaining = computeRemaining(entry)
    entry.remainingMs = currentRemaining + addMs
    entry.extensionsUsed += 1
    if (!entry.paused) {
      startTimer(entry)
    }
    return {
      extended: true,
      remainingMs: entry.remainingMs,
      extensionsUsed: entry.extensionsUsed,
      maxExtensions: extensionCap,
    }
  }

  const flush = () => {
    if (!pending) return chain
    const entry = pending
    pending = null
    clearTimeout(entry.timer)
    entry.timer = null
    entry.onFlush?.()
    return runCommit(entry)
  }

  const schedule = ({ commit, rollback, onSuccess, onError, onExpire, onFlush, delayMs } = {}) => {
    if (pending) {
      flush()
    }
    const id = ++seq
    const resolvedDelay = delayMs === undefined ? defaultDelayMs : normalizeQueueDelay(delayMs, defaultDelayMs)
    const entry = {
      id,
      commit,
      rollback,
      onSuccess,
      onError,
      onExpire,
      onFlush,
      timer: null,
      remainingMs: resolvedDelay,
      startedAt: null,
      paused: false,
      extensionsUsed: 0,
    }
    pending = entry
    if (resolvedDelay !== null) {
      startTimer(entry)
    }
    return {
      id,
      cancel: () => {
        if (pending?.id !== id) return false
        clearTimeout(entry.timer)
        entry.timer = null
        pending = null
        entry.rollback?.()
        return true
      },
      pause: () => pauseEntry(entry),
      resume: () => resumeEntry(entry),
      extend: (extraMs = UNDO_EXTEND_MS) => extendEntry(entry, extraMs),
      flush: () => (pending?.id === id ? flush() : chain),
      getState: () => getEntryState(entry),
    }
  }

  const pause = () => pauseEntry(pending)
  const resume = () => resumeEntry(pending)
  const extend = (extraMs = UNDO_EXTEND_MS) => extendEntry(pending, extraMs)
  const getState = () => getEntryState(pending)
  const setDelayMs = (nextDelayMs) => {
    defaultDelayMs = normalizeQueueDelay(nextDelayMs, defaultDelayMs)
    return defaultDelayMs
  }
  const hasPending = () => pending !== null

  return { schedule, flush, hasPending, pause, resume, extend, getState, setDelayMs }
}
