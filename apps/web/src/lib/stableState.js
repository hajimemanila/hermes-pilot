/**
 * Pure structural equality helper for React state setters receiving fresh
 * polled JSON payloads. Returns `prev` when `next` is deeply equal so React
 * bails out via `Object.is(prev, next)` and skips unnecessary re-renders.
 */

function deepEqual(a, b) {
  if (a === b) return true
  if (Number.isNaN(a) && Number.isNaN(b)) return true
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false

  const aIsArray = Array.isArray(a)
  if (aIsArray !== Array.isArray(b)) return false
  if (aIsArray) {
    if (a.length !== b.length) return false
    for (let i = 0; i < a.length; i += 1) {
      if (!deepEqual(a[i], b[i])) return false
    }
    return true
  }

  if (a instanceof Date || b instanceof Date) {
    return a instanceof Date && b instanceof Date && Object.is(a.getTime(), b.getTime())
  }

  if (Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return false

  const aKeys = Object.keys(a)
  const bKeys = Object.keys(b)
  if (aKeys.length !== bKeys.length) return false

  for (let i = 0; i < aKeys.length; i += 1) {
    const key = aKeys[i]
    if (!Object.prototype.hasOwnProperty.call(b, key)) return false
    if (!deepEqual(a[key], b[key])) return false
  }
  return true
}

/**
 * Return `prev` if `prev` and `next` are structurally equal; otherwise `next`.
 * Never mutates either argument.
 *
 * @template T
 * @param {T} prev
 * @param {T} next
 * @returns {T}
 */
export function stableState(prev, next) {
  return deepEqual(prev, next) ? prev : next
}
