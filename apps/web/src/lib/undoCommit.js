/**
 * Deferred undo-commit queue, toast normalization, and snippet reset scope helpers.
 *
 * Used by App.jsx (actionable undo toasts) and SettingsPane.jsx (5-second deferred
 * commits for custom snippet deletion, repository hide, and scan folder deletion).
 */

export const DEFAULT_TOAST_MS = 2600
export const UNDO_TOAST_MS = 5000

/**
 * Normalizes `notify(msg, opts)` into a consistent toast state object.
 * Preserves backward compatibility for string-only `notify(msg)` calls (2600ms, no action).
 *
 * @param {string} msg
 * @param {{ action?: { label: string, onClick: () => void }, durationMs?: number }} [opts]
 * @returns {{ msg: string, action: { label: string, onClick: () => void } | null, durationMs: number, at: number }}
 */
export function normalizeToast(msg, opts = {}) {
  const hasAction = Boolean(opts?.action && typeof opts.action.onClick === 'function' && opts.action.label)
  const action = hasAction ? { label: String(opts.action.label), onClick: opts.action.onClick } : null
  const fallbackMs = action ? UNDO_TOAST_MS : DEFAULT_TOAST_MS
  const durationMs =
    typeof opts?.durationMs === 'number' && Number.isFinite(opts.durationMs) && opts.durationMs > 0
      ? opts.durationMs
      : fallbackMs
  return {
    msg: String(msg ?? ''),
    action,
    durationMs,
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

/**
 * Creates a deferred-commit queue with a 5-second undo window.
 *
 * Guarantees:
 * - Cancelling within the window clears the timer, runs `rollback()`, and sends no API call.
 * - Scheduling a new entry or calling `flush()` immediately commits any pending entry.
 * - Commits execute sequentially via an internal promise chain so out-of-order writes cannot race.
 * - If a commit throws, `rollback()` and `onError(err)` run to restore UI state and notify the user.
 *
 * @param {{ delayMs?: number }} [options]
 */
export function createUndoQueue({ delayMs = UNDO_TOAST_MS } = {}) {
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

  const flush = () => {
    if (!pending) return chain
    const entry = pending
    pending = null
    clearTimeout(entry.timer)
    return runCommit(entry)
  }

  const schedule = ({ commit, rollback, onSuccess, onError }) => {
    if (pending) {
      flush()
    }
    const id = ++seq
    const entry = {
      id,
      commit,
      rollback,
      onSuccess,
      onError,
      timer: null,
    }
    entry.timer = setTimeout(() => {
      if (pending?.id !== id) return
      pending = null
      runCommit(entry)
    }, delayMs)
    pending = entry
    return {
      id,
      cancel: () => {
        if (pending?.id !== id) return false
        clearTimeout(entry.timer)
        pending = null
        entry.rollback?.()
        return true
      },
    }
  }

  const hasPending = () => pending !== null

  return { schedule, flush, hasPending }
}
