/**
 * Shared motion preference layer & global reduced-motion stylesheet verification.
 *
 * Covers WCAG 2.2 SC 2.2.2 (Pause, Stop, Hide) and SC 2.3.3 (Animation from Interactions):
 *  - `data-motion` initialization (`full` | `reduced`)
 *  - OS `prefers-reduced-motion: reduce` default and live change tracking when unset
 *  - localStorage persistence (`hm.motion`) and explicit override priority
 *  - Subscriber notifications (`onMotionChange`) and `toggleMotion`
 *  - Global CSS suppression for both `@media (prefers-reduced-motion: reduce)` and `html[data-motion='reduced']`
 *  - Static visual cues (`.working-shimmer` solid color fallback, `.pill-warn-pulse`, `.working-dot`)
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

import {
  DEFAULT_MOTION,
  MOTION_KEY,
  applyMotion,
  getActiveMotion,
  getMotion,
  initMotion,
  isMotionReduced,
  normalizeMotion,
  onMotionChange,
  setMotion,
  toggleMotion,
} from '../src/lib/motion.js'
import { HM_STORAGE } from '../src/contracts/storage.js'

const here = import.meta.dirname
const STYLES_DIR = path.join(here, '..', 'src', 'styles')

function fakeStorage(init = {}) {
  const map = new Map(Object.entries(init))
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    map,
  }
}

function fakeDom() {
  const el = { dataset: {} }
  return {
    doc: { documentElement: el },
    el,
  }
}

const media = (matches) => () => ({ matches })

test('MOTION_KEY is re-exported from HM_STORAGE.MOTION', () => {
  assert.equal(MOTION_KEY, HM_STORAGE.MOTION)
  assert.equal(MOTION_KEY, 'hm.motion')
  assert.equal(DEFAULT_MOTION, 'full')
})

test('normalizeMotion: accepts known aliases and rejects unknown values', () => {
  assert.equal(normalizeMotion('full'), 'full')
  assert.equal(normalizeMotion('NORMAL'), 'full')
  assert.equal(normalizeMotion('reduced'), 'reduced')
  assert.equal(normalizeMotion('  reduce '), 'reduced')
  assert.equal(normalizeMotion('paused'), 'reduced')
  assert.equal(normalizeMotion('bogus'), null)
  assert.equal(normalizeMotion(null), null)
})

test('getMotion: persisted preference wins; unset follows OS prefers-reduced-motion', () => {
  assert.equal(getMotion(fakeStorage(), media(false)), 'full')
  assert.equal(getMotion(fakeStorage(), media(true)), 'reduced')
  assert.equal(getMotion(fakeStorage({ [MOTION_KEY]: 'full' }), media(true)), 'full')
  assert.equal(getMotion(fakeStorage({ [MOTION_KEY]: 'reduced' }), media(false)), 'reduced')
  assert.equal(getMotion(fakeStorage({ [MOTION_KEY]: 'invalid' }), media(true)), 'reduced')
  assert.equal(getMotion(null, media(false)), 'full')
})

test('applyMotion: sets html[data-motion] safely even without DOM', () => {
  const { doc, el } = fakeDom()
  assert.equal(applyMotion('reduced', doc), 'reduced')
  assert.equal(el.dataset.motion, 'reduced')
  assert.equal(applyMotion('full', doc), 'full')
  assert.equal(el.dataset.motion, 'full')
  assert.equal(applyMotion('reduced', null), 'reduced')
})

test('setMotion and toggleMotion: persist, update html[data-motion], and notify subscribers', () => {
  const s = fakeStorage()
  const { doc, el } = fakeDom()
  const seen = []
  const off = onMotionChange((m) => seen.push(m))

  assert.equal(setMotion('reduced', s, doc), 'reduced')
  assert.equal(s.getItem(MOTION_KEY), 'reduced')
  assert.equal(el.dataset.motion, 'reduced')
  assert.equal(getActiveMotion(), 'reduced')
  assert.equal(isMotionReduced(), true)

  assert.equal(toggleMotion(s, doc), 'full')
  assert.equal(s.getItem(MOTION_KEY), 'full')
  assert.equal(el.dataset.motion, 'full')
  assert.equal(isMotionReduced(), false)

  assert.equal(toggleMotion(s, doc), 'reduced')
  assert.deepEqual(seen, ['reduced', 'full', 'reduced'])

  off()
  setMotion('full', s, doc)
  assert.deepEqual(seen, ['reduced', 'full', 'reduced'], 'unsubscribed listener is not called')
})

test('initMotion: initializes data-motion and tracks OS preference changes until saved', () => {
  const s = fakeStorage()
  const { doc, el } = fakeDom()
  let changeHandler = null
  const mql = {
    matches: true,
    addEventListener: (type, fn) => {
      if (type === 'change') changeHandler = fn
    },
  }
  const win = { matchMedia: () => mql }
  const seen = []
  const off = onMotionChange((m) => seen.push(m))

  try {
    assert.equal(initMotion({ storage: s, doc, win, matchMedia: mql }), 'reduced')
    assert.equal(el.dataset.motion, 'reduced')
    assert.equal(typeof changeHandler, 'function')

    // OS changes to no-preference while user has not saved a preference
    mql.matches = false
    changeHandler()
    assert.equal(el.dataset.motion, 'full')
    assert.deepEqual(seen, ['full'])

    // User saves explicit preference -> OS changes no longer override it
    setMotion('reduced', s, doc)
    mql.matches = false
    changeHandler()
    assert.equal(el.dataset.motion, 'reduced')
  } finally {
    off()
    setMotion('full', fakeStorage(), fakeDom().doc)
  }
})

test('styles/motion.css is loaded last in styles.css and covers all required infinite animations', () => {
  const stylesEntry = fs.readFileSync(path.join(here, '..', 'src', 'styles.css'), 'utf8')
  const imports = [...stylesEntry.matchAll(/@import\s+['"]([^'"]+)['"]/g)].map((m) => m[1])
  assert.equal(imports.at(-1), './styles/motion.css', 'motion.css must be last in the cascade')

  const motionCss = fs.readFileSync(path.join(STYLES_DIR, 'motion.css'), 'utf8')
  const [reducedAttrSection, mediaSection] = motionCss.split('\n@media (prefers-reduced-motion: reduce) {')
  assert.ok(reducedAttrSection && mediaSection, 'both html[data-motion="reduced"] and @media blocks must exist')

  const requiredSelectors = [
    '.pill-warn-pulse',
    '.live-dot',
    '.t-dot.live',
    '.working-dot',
    '.working-shimmer',
    '.hm-spin',
    '.tool-spin',
    '.ap-live-dot',
    '.ap-lens-live-dot',
    '.thinking-card',
    '.chat-live-card.running',
    '.btn.fast-track',
    '.topbar',
    '.brand b',
  ]
  for (const sel of requiredSelectors) {
    assert.ok(reducedAttrSection.includes(sel), `html[data-motion='reduced'] missing ${sel}`)
    assert.ok(mediaSection.includes(sel), `@media (prefers-reduced-motion: reduce) missing ${sel}`)
  }

  // .working-shimmer must revert transparent text fill to solid var(--accent-2)
  assert.match(reducedAttrSection, /\.working-shimmer\s*\{[^}]*-webkit-text-fill-color:\s*var\(--accent-2\)/)
  assert.match(mediaSection, /\.working-shimmer\s*\{[^}]*-webkit-text-fill-color:\s*var\(--accent-2\)/)
})
