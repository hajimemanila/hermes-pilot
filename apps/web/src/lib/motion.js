/**
 * Shared motion preference layer (`full` ⇄ `reduced`, React-independent).
 *
 * - Decouples motion accessibility from visual Vibe mode (`dopamine` / `serotonin`).
 * - Storage key: `HM_STORAGE.MOTION` (`contracts/storage.js`).
 * - Applies `<html data-motion="full|reduced">` on the document root.
 * - Defaults to `reduced` when `prefers-reduced-motion: reduce` matches and no
 *   explicit user choice is saved, tracking OS changes until the user overrides it.
 * - Safe to import in Node tests without DOM globals.
 */

import { safeStorage } from './safeStorage.js'
import { REDUCED_MOTION_QUERY, prefersReducedMotion } from './vibe.js'
import { HM_STORAGE } from '../contracts/storage.js'

/** `localStorage` key for persisted motion preference. */
export const MOTION_KEY = HM_STORAGE.MOTION
/** Default motion mode when OS reduced-motion is not enabled. */
export const DEFAULT_MOTION = 'full'

function safeDoc(doc) {
  if (doc) return doc
  try {
    return globalThis.document ?? null
  } catch {
    return null
  }
}

function safeWin(win) {
  if (win) return win
  try {
    return globalThis.window ?? null
  } catch {
    return null
  }
}

/**
 * Normalize a motion preference value to `'full'` or `'reduced'` (unknown -> `null`).
 * @param {unknown} value
 * @returns {'full'|'reduced'|null}
 */
export function normalizeMotion(value) {
  if (value == null) return null
  const s = String(value).trim().toLowerCase()
  if (s === 'full' || s === 'normal' || s === 'on') return 'full'
  if (s === 'reduced' || s === 'reduce' || s === 'paused' || s === 'pause' || s === 'off') return 'reduced'
  return null
}

/**
 * Resolve motion mode: persisted user preference wins, else OS `prefers-reduced-motion`.
 * @param {{getItem: Function}|null} [storage]
 * @param {Function|{matches?: boolean}|null} [matchMedia]
 * @returns {'full'|'reduced'}
 */
export function getMotion(storage = safeStorage(), matchMedia) {
  let saved = null
  try {
    saved = normalizeMotion(storage?.getItem(MOTION_KEY))
  } catch {
    saved = null
  }
  if (saved) return saved
  return prefersReducedMotion(matchMedia) ? 'reduced' : DEFAULT_MOTION
}

/**
 * Apply `<html data-motion="full|reduced">` (no-op if DOM is unavailable).
 * @param {'full'|'reduced'} mode
 * @param {object} [doc]
 * @returns {'full'|'reduced'}
 */
export function applyMotion(mode, doc) {
  const next = normalizeMotion(mode) ?? DEFAULT_MOTION
  const d = safeDoc(doc)
  try {
    const el = d?.documentElement
    if (el && el.dataset && el.dataset.motion !== next) el.dataset.motion = next
  } catch {
    /* DOM failure is non-fatal */
  }
  return next
}

let active = null
const listeners = new Set()
let motionMql = null

function notify(mode) {
  for (const fn of [...listeners]) {
    try {
      fn(mode)
    } catch {
      /* subscriber error must not break motion toggle */
    }
  }
}

/**
 * Subscribe to motion preference changes.
 * @param {(mode: 'full'|'reduced') => void} fn
 * @returns {() => void} unsubscribe
 */
export function onMotionChange(fn) {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

/**
 * Return current active motion mode (`'full'` or `'reduced'`).
 * @returns {'full'|'reduced'}
 */
export function getActiveMotion() {
  if (!active) active = getMotion()
  return active
}

/**
 * Convenience predicate for reduced/paused motion.
 * @returns {boolean}
 */
export function isMotionReduced() {
  return getActiveMotion() === 'reduced'
}

/**
 * Persist, apply to `<html data-motion>`, and notify subscribers.
 * @param {unknown} mode
 * @param {{setItem: Function}|null} [storage]
 * @param {object} [doc]
 * @returns {'full'|'reduced'}
 */
export function setMotion(mode, storage = safeStorage(), doc) {
  const next = normalizeMotion(mode) ?? DEFAULT_MOTION
  applyMotion(next, doc)
  active = next
  try {
    storage?.setItem(MOTION_KEY, next)
  } catch {
    /* still apply even when storage is unavailable */
  }
  notify(next)
  return next
}

/**
 * Toggle between `'reduced'` and `'full'`.
 * @param {{setItem: Function}|null} [storage]
 * @param {object} [doc]
 * @returns {'full'|'reduced'}
 */
export function toggleMotion(storage = safeStorage(), doc) {
  return setMotion(getActiveMotion() === 'reduced' ? 'full' : 'reduced', storage, doc)
}

/**
 * Initialize motion preference on boot (idempotent).
 * Follows OS `prefers-reduced-motion` changes while no explicit preference is saved.
 * @param {{storage?: object, doc?: object, win?: object, matchMedia?: Function|object}} [opts]
 * @returns {'full'|'reduced'}
 */
export function initMotion(opts = {}) {
  const storage = opts.storage ?? safeStorage()
  let saved = null
  try {
    saved = normalizeMotion(storage?.getItem(MOTION_KEY))
  } catch {
    saved = null
  }
  const mode = saved ?? (prefersReducedMotion(opts.matchMedia) ? 'reduced' : DEFAULT_MOTION)
  applyMotion(mode, opts.doc)
  active = mode

  if (saved) return mode
  if (motionMql && !opts.win) return mode
  const w = safeWin(opts.win)
  if (typeof w?.matchMedia !== 'function') return mode
  try {
    const mql = w.matchMedia(REDUCED_MOTION_QUERY)
    if (!opts.win) motionMql = mql
    const onChange = () => {
      if (normalizeMotion(storage?.getItem(MOTION_KEY))) return
      const next = applyMotion(mql.matches ? 'reduced' : DEFAULT_MOTION, opts.doc)
      active = next
      notify(next)
    }
    if (typeof mql.addEventListener === 'function') mql.addEventListener('change', onChange)
    else if (typeof mql.addListener === 'function') mql.addListener(onChange)
  } catch {
    if (!opts.win) motionMql = null
  }
  return mode
}
