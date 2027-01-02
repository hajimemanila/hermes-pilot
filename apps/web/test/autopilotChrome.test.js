/**
 * Regression guards for hiding Cockpit chrome in Autopilot mode,
 * cross-lens navigation guards, lens persistence, and safe-area spacing.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { HM_STORAGE } from '../src/contracts/storage.js'
import { DEFAULT_LENS, LENSES, LENS_KEY, parseLens, readLens, rememberLens, resolveInitialLens } from '../src/lib/lens.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

test('lens helper normalizes valid values and safely falls back to cockpit', () => {
  assert.equal(LENS_KEY, HM_STORAGE.LENS)
  assert.equal(LENS_KEY, 'hm.lens')
  assert.deepEqual([...LENSES], ['autopilot', 'cockpit'])
  assert.equal(DEFAULT_LENS, 'cockpit')

  assert.equal(parseLens('autopilot'), 'autopilot')
  assert.equal(parseLens('cockpit'), 'cockpit')
  assert.equal(parseLens('  autopilot  '), 'autopilot')
  assert.equal(parseLens('unknown'), 'cockpit')
  assert.equal(parseLens(''), 'cockpit')
  assert.equal(parseLens(null), 'cockpit')
  assert.equal(parseLens(undefined), 'cockpit')
  assert.equal(parseLens(123), 'cockpit')
})

test('readLens and rememberLens persist valid values and handle unavailable or throwing storage', () => {
  const map = new Map()
  const storage = {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
  }

  assert.equal(readLens(storage), 'cockpit')
  assert.equal(rememberLens(storage, 'autopilot'), true)
  assert.equal(map.get(HM_STORAGE.LENS), 'autopilot')
  assert.equal(readLens(storage), 'autopilot')

  assert.equal(rememberLens(storage, 'cockpit'), true)
  assert.equal(readLens(storage), 'cockpit')

  // Rejects invalid lens values without overwriting storage
  assert.equal(rememberLens(storage, 'invalid'), false)
  assert.equal(map.get(HM_STORAGE.LENS), 'cockpit')

  // Unrecognized stored value falls back to cockpit
  map.set(HM_STORAGE.LENS, 'legacy-mode')
  assert.equal(readLens(storage), 'cockpit')

  // Null / throwing storage never throws
  assert.equal(readLens(null), 'cockpit')
  assert.equal(rememberLens(null, 'autopilot'), false)
  const throwingStorage = {
    getItem: () => {
      throw new Error('blocked')
    },
    setItem: () => {
      throw new Error('quota')
    },
  }
  assert.equal(readLens(throwingStorage), 'cockpit')
  assert.equal(rememberLens(throwingStorage, 'autopilot'), false)
})

test('App.jsx hides .telemetry and .nav in Autopilot while keeping .topbar and .banner', () => {
  const app = read('apps/web/src/App.jsx')

  // Restores initial lens with deeplink override and persists changes
  assert.match(app, /useState\(\(\) => resolveInitialLens\(deepLink\)\)/)
  assert.match(app, /rememberLens\(globalThis\.localStorage,\s*v\)/)

  // Conditionally renders telemetry and bottom nav only outside Autopilot
  assert.match(app, /\{lens !== 'autopilot' \?\s*\(\s*<div className="telemetry">/)
  assert.match(app, /\{lens !== 'autopilot' \?\s*\(\s*<nav className="nav" ref=\{navRef\} aria-label=\{t\('app\.primaryNav'\)\}>/)

  // Keeps topbar and offline banner outside the lens guard
  assert.match(app, /<header className="topbar">/)
  assert.match(
    app,
    /<AlertBanner[\s\S]*?message=\{shouldShowBanner\(httpConn\) \? t\('app\.bridgeOffline'\) : null\}[\s\S]*?className="banner"/,
  )
})

test('App.jsx guards jumpToWaiting, onOpenChat, SearchSheet.onOpenSession, and window events with switchLens', () => {
  const app = read('apps/web/src/App.jsx')

  // No raw setLens('cockpit') calls remain in event listeners
  assert.doesNotMatch(app, /setLens\('cockpit'\)/)

  // jumpToWaiting guards with switchLens('cockpit')
  const jumpMatch = /const jumpToWaiting = useCallback\(\(\) => \{[\s\S]*?\}, \[/.exec(app)
  assert.ok(jumpMatch, 'jumpToWaiting should exist')
  assert.match(jumpMatch[0], /if \(lensRef\.current !== 'cockpit'\) switchLens\('cockpit'\)/)

  // onOpenChat guards with switchLens('cockpit')
  const openChatMatch = /const onOpenChat = useCallback\(\(chatId\) => \{[\s\S]*?\}, \[/.exec(app)
  assert.ok(openChatMatch, 'onOpenChat should exist')
  assert.match(openChatMatch[0], /if \(lensRef\.current !== 'cockpit'\) switchLens\('cockpit'\)/)

  // SearchSheet.onOpenSession guards with switchLens('cockpit')
  const searchOpenMatch = /onOpenSession=\{\(hit\) => \{[\s\S]*?\}\}/.exec(app)
  assert.ok(searchOpenMatch, 'SearchSheet.onOpenSession should exist')
  assert.match(searchOpenMatch[0], /if \(lensRef\.current !== 'cockpit'\) switchLens\('cockpit'\)/)

  // Window event listeners use switchLens('cockpit')
  for (const handler of [
    'onOpenBrainstorm',
    'onOpenSeed',
    'onOpenReview',
    'onOpenSession',
    'onDiscussPipeline',
    'onOpenBoard',
    'onOpenTask',
  ]) {
    const re = new RegExp(`const ${handler} = \\(e\\) => \\{[\\s\\S]*?\\n    \\}`)
    const m = re.exec(app)
    assert.ok(m, `${handler} should exist`)
    assert.match(m[0], /if \(lensRef\.current !== 'cockpit'\) switchLens\('cockpit'\)/)
  }
})

test('CSS adjusts toast and Autopilot action bar bottom spacing for safe area when nav is hidden', () => {
  const navCss = read('apps/web/src/styles/nav.css')
  assert.match(navCss, /\.toast\.autopilot\s*\{[^}]*bottom:\s*calc\(var\(--safe-b\)\s*\+\s*88px\)/)

  const deckCss = read('apps/web/src/styles/autopilot-deck.css')
  assert.match(deckCss, /\.ap-action-bar\s*\{[^}]*padding:\s*10px 8px calc\(14px \+ var\(--safe-b\)\)/)
})

test('resolveInitialLens forces cockpit for cockpit deeplinks even when autopilot is persisted', () => {
  const map = new Map([[HM_STORAGE.LENS, 'autopilot']])
  const storage = {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
  }

  assert.equal(resolveInitialLens({ open: 'inbox' }, storage), 'cockpit')
  assert.equal(resolveInitialLens({ open: 'tasks' }, storage), 'cockpit')
  assert.equal(resolveInitialLens({ open: 'chat' }, storage), 'cockpit')
  assert.equal(resolveInitialLens(null, storage), 'autopilot')
  assert.equal(resolveInitialLens(undefined, storage), 'autopilot')
  assert.equal(resolveInitialLens({}, storage), 'autopilot')
})

test('App.jsx switches lens to cockpit on deeplink init and #inbox hashchange navigation', () => {
  const app = read('apps/web/src/App.jsx')

  // Syncs persisted lens to cockpit when a cockpit deeplink opens the app
  assert.match(app, /useState\(\(\) => resolveInitialLens\(deepLink\)\)/)
  assert.match(app, /rememberLens\(globalThis\.localStorage,\s*'cockpit'\)/)

  // Both initial inbox deeplink effect and #inbox hashchange listener switch to cockpit before requestInboxOpen
  const inboxEffectMatch = /if \(booting \|\| deepLink\?\.open !== 'inbox'\) return[\s\S]*?requestInboxOpen\(deepLink\.task \?\? null\)/.exec(app)
  assert.ok(inboxEffectMatch, 'initial inbox deeplink effect should exist')
  assert.match(inboxEffectMatch[0], /if \(lensRef\.current !== 'cockpit'\) switchLens\('cockpit'\)/)

  const hashMatch = /const onHash = \(\) => \{[\s\S]*?\n    \}/.exec(app)
  assert.ok(hashMatch, 'onHash handler should exist')
  assert.match(hashMatch[0], /if \(lensRef\.current !== 'cockpit'\) switchLens\('cockpit'\)/)
  assert.match(hashMatch[0], /requestInboxOpen\(task\)/)
})
