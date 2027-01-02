/**
 * Regression tests for accessible labels, status text, and disclosure state
 * (WCAG 2.2 SC 1.4.1 Use of Color, SC 2.4.6 Headings and Labels,
 * SC 2.5.3 Label in Name, SC 4.1.2 Name, Role, Value).
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { transformWithEsbuild } from 'vite'
import { formatMessage, placeholders } from '../src/i18n/lang.js'
import { buildRadarSummary } from '../src/lib/liveRadar.js'

const here = import.meta.dirname
const ROOT = path.resolve(here, '../../..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const en = JSON.parse(read('apps/web/src/i18n/en.json'))
const ja = JSON.parse(read('apps/web/src/i18n/ja.json'))

function makeT(dict) {
  return (key, params) => formatMessage(dict[key] ?? key, params)
}

function createHookRunner() {
  const states = []
  const refs = []
  let idx = 0
  let refIdx = 0
  let currentRender = null
  const inst = { tree: null }

  const rerender = () => {
    idx = 0
    refIdx = 0
    inst.tree = currentRender()
  }

  const ReactStub = {
    createElement(type, props, ...children) {
      return {
        type,
        props: {
          ...(props || {}),
          children: children.length === 1 ? children[0] : children,
        },
      }
    },
    Fragment: Symbol.for('react.fragment'),
    forwardRef(render) {
      return (props) => render(props, null)
    },
    memo(comp) {
      return comp
    },
    createContext(defaultValue) {
      return {
        _defaultValue: defaultValue,
        Provider: ({ children }) => children,
      }
    },
    useContext(ctx) {
      return ctx?._defaultValue
    },
    isValidElement(el) {
      return Boolean(el && typeof el === 'object' && 'type' in el && 'props' in el)
    },
    cloneElement(el, extraProps) {
      return {
        ...el,
        props: { ...(el.props || {}), ...(extraProps || {}) },
      }
    },
    useState(init) {
      const i = idx++
      if (!(i in states)) states[i] = typeof init === 'function' ? init() : init
      const set = (v) => {
        states[i] = typeof v === 'function' ? v(states[i]) : v
        rerender()
      }
      return [states[i], set]
    },
    useEffect() {},
    useLayoutEffect() {},
    useCallback(fn) {
      return fn
    },
    useMemo(fn) {
      return fn()
    },
    useRef(init) {
      const i = refIdx++
      if (!(i in refs)) refs[i] = { current: init }
      return refs[i]
    },
    useId() {
      return 'test-id'
    },
  }

  const mount = (renderFn) => {
    currentRender = renderFn
    rerender()
    return inst
  }

  return { ReactStub, mount, rerender }
}

function expandElement(node) {
  if (!node || typeof node !== 'object') return node
  if (Array.isArray(node)) return node.map(expandElement)
  if (typeof node.type === 'function') {
    return expandElement(node.type(node.props || {}))
  }
  if (node.props && 'children' in node.props) {
    return {
      ...node,
      props: {
        ...node.props,
        children: expandElement(node.props.children),
      },
    }
  }
  return node
}

function findElements(node, pred, acc = []) {
  if (!node || typeof node !== 'object') return acc
  if (Array.isArray(node)) {
    for (const c of node) findElements(c, pred, acc)
    return acc
  }
  if (pred(node)) acc.push(node)
  const ch = node.props?.children
  if (ch) findElements(ch, pred, acc)
  return acc
}

function textContent(node) {
  if (node == null || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textContent).join('')
  return textContent(node.props?.children)
}

async function compileJsx(relPath) {
  const abs = path.join(ROOT, relPath)
  const { code } = await transformWithEsbuild(fs.readFileSync(abs, 'utf8'), abs, {
    loader: 'jsx',
    format: 'cjs',
    jsx: 'transform',
  })
  return code
}

async function loadUiComponents(ReactImpl = React) {
  const code = await compileJsx('apps/web/src/components/Ui.jsx')
  const mod = { exports: {} }
  const fakeRequire = (id) => {
    if (id === 'react') return ReactImpl
    if (id === 'react-dom') return { createPortal: (el) => el }
    if (id === '../i18n/index.js') return { useI18n: () => ({ t: makeT(en), lang: 'en' }) }
    if (id === '../lib/haptic.js') return { haptic: () => {} }
    if (id === '../lib/useModalDialog.js') return { useModalDialog: () => ({ dialogRef: { current: null } }) }
    if (id === '../lib/format.js') {
      return {
        fmtBytes: (v) => String(v ?? ''),
        fmtDateTime: (v) => String(v ?? ''),
        relTime: (v) => String(v ?? '—'),
      }
    }
    return {}
  }
  vm.runInNewContext(code, {
    React: ReactImpl,
    require: fakeRequire,
    module: mod,
    exports: mod.exports,
  })
  return mod.exports
}

test('en.json and ja.json define status and item-scoped aria-label keys with Label in Name (SC 2.5.3)', () => {
  const keys = [
    'settings.sessionActive',
    'settings.sessionInactive',
    'settings.hideRepoAria',
    'settings.deleteScanDirAria',
    'autopilot.nudge.retryAria',
  ]
  for (const key of keys) {
    assert.ok(typeof en[key] === 'string' && en[key].trim().length > 0, `Missing en.${key}`)
    assert.ok(typeof ja[key] === 'string' && ja[key].trim().length > 0, `Missing ja.${key}`)
    assert.notEqual(en[key], ja[key], `Expected distinct en/ja translation for ${key}`)
    assert.deepEqual(placeholders(en[key]), placeholders(ja[key]), `Placeholder mismatch for ${key}`)
  }

  assert.equal(en['settings.sessionActive'], 'Active')
  assert.equal(ja['settings.sessionActive'], '稼働中')
  assert.equal(en['settings.sessionInactive'], 'Inactive')
  assert.equal(ja['settings.sessionInactive'], '終了')

  // WCAG 2.2 SC 2.5.3 Label in Name (G208): each aria-label must include the visible button text
  assert.ok(en['settings.hideRepoAria'].includes(en['settings.hide']))
  assert.ok(ja['settings.hideRepoAria'].includes(ja['settings.hide']))
  assert.ok(en['settings.deleteScanDirAria'].includes(en['settings.delete']))
  assert.ok(ja['settings.deleteScanDirAria'].includes(ja['settings.delete']))
  assert.ok(en['autopilot.nudge.retryAria'].includes(en['autopilot.nudge.retry']))
  assert.ok(ja['autopilot.nudge.retryAria'].includes(ja['autopilot.nudge.retry']))
})

test('SettingsPane marks session .dot aria-hidden, renders .pill status text, and sets item-scoped aria-labels', async () => {
  const src = read('apps/web/src/features/SettingsPane.jsx')
  assert.match(src, /className=\{`dot \$\{s\.active \? 'running' : 'done'\}`\}\s+aria-hidden="true"/)
  assert.ok(src.includes("s.active ? t('settings.sessionActive') : t('settings.sessionInactive')"))
  assert.ok(src.includes("t('settings.hideRepoAria', { name: repoLabel })"))
  assert.ok(src.includes("t('settings.deleteScanDirAria', { path: scanPath })"))

  const code = await compileJsx('apps/web/src/features/SettingsPane.jsx')
  const { ReactStub, mount } = createHookRunner()
  const ui = await loadUiComponents(ReactStub)

  const reposData = {
    repos: [
      { id: 'r1', label: '  hermes-pilot  ', path: '~/work/hermes-pilot', source: 'scan', boards: ['b1'] },
      { id: 'r2', label: '   ', path: '~/work/empty', source: 'custom', boards: [] },
    ],
    scanDirs: ['  ~/Projects  ', '   '],
  }
  const sessionsData = [
    { id: 's1', title: 'Active session', active: true, source: 'cli', messages: 4, lastActivity: '1m' },
    { id: 's2', title: 'Done session', active: false, source: 'web', messages: 2, lastActivity: '1h' },
  ]

  const apiMap = {
    '/api/repos': { ok: true, ...reposData },
    '/api/sessions?limit=5': { ok: true, sessions: sessionsData },
    '/api/audit?lines=80': { ok: true, lines: [] },
    '/api/logs': { ok: true, files: [] },
    '/api/overview': { ok: true },
  }

  const fakeRequire = (id) => {
    if (id === 'react') return ReactStub
    if (id === '../api.js') {
      return {
        api: (url) => Promise.resolve(apiMap[url] ?? {}),
      }
    }
    if (id === '../lib/useInstallState.js') {
      return {
        useInstallState: () => ({ available: false, installed: false, prompt: async () => 'dismissed' }),
        swState: () => 'none',
      }
    }
    if (id === '../lib/pwaDiagnose.js') return { diagnosePwa: async () => [] }
    if (id === '../components/Ui.jsx') return ui
    if (id === '../lib/haptic.js') return { haptic: () => {}, isHapticEnabled: () => false, setHapticEnabled: () => {} }
    if (id === '../lib/vibe.js') return { getActiveVibe: () => 'dopamine', onVibeChange: () => () => {} }
    if (id === '../lib/motion.js') return { getActiveMotion: () => 'auto', onMotionChange: () => () => {}, setMotion: () => {} }
    if (id === '../lib/soundFx.js') return { isSoundEnabled: () => false, playSound: () => {}, setSoundEnabled: () => {} }
    if (id === '../lib/modeTransition.js') {
      return { switchThemeWithTransition: () => {}, switchVibeWithTransition: () => {} }
    }
    if (id === '../lib/auditFold.js') return { foldAudit: () => ({ visible: [], hidden: [] }) }
    if (id === '../lib/snippetBars.js') return { readSnippetBars: () => ({}), setSnippetBar: () => ({}) }
    if (id === '../i18n/index.js') return { useI18n: () => ({ t: makeT(en), lang: 'en', langChoice: 'en', setLang: () => {} }) }
    if (id === '../i18n/lang.js') return { LANGS: ['en', 'ja'], localizeError: () => 'err' }
    if (id === '../lib/useTheme.js') return { useTheme: () => ({ choice: 'dark', theme: 'dark', setChoice: () => {} }) }
    if (id === './PipelinePanel.jsx') return { PipelinePanel: () => null }
    if (id === '../lib/repoPicker.js') return { BOARD_KEY: 'b' }
    if (id === '../lib/format.js') return { sep: () => '·' }
    if (id === '../contracts/events.js') return { HM_EVENTS: {}, emitHmEvent: () => {} }
    if (id === '../lib/useWakeSync.js') return { useWakeSync: () => {} }
    if (id === '../lib/undoCommit.js') {
      return {
        UNDO_TOAST_MS: 5000,
        createUndoQueue: () => ({ schedule: () => {}, cancel: () => {}, flush: () => {} }),
        getUndoTiming: () => 'normal',
        onUndoTimingChange: () => () => {},
        resolveResetTargets: () => [],
        resolveUndoDelayMs: () => 5000,
        restoreAtIndex: (xs) => xs,
        setUndoTiming: () => {},
      }
    }
    if (id === './SnippetsResetPanel.jsx') return { SnippetsResetPanel: () => null }
    return {}
  }

  const effectCallbacks = []
  const origUseEffect = ReactStub.useEffect
  ReactStub.useEffect = (fn) => {
    effectCallbacks.push(fn)
  }

  const mod = { exports: {} }
  vm.runInNewContext(code, {
    React: ReactStub,
    require: fakeRequire,
    module: mod,
    exports: mod.exports,
    window: { innerWidth: 390, location: { href: 'http://localhost/' }, matchMedia: () => ({ matches: false }) },
    location: { href: 'http://localhost/' },
    navigator: {},
    document: { referrer: '' },
    matchMedia: () => ({ matches: false }),
    localStorage: { getItem: () => '', setItem: () => {} },
    setTimeout,
    clearTimeout,
  })

  const inst = mount(() => mod.exports.SettingsPane({ active: true }))
  const initialEffects = effectCallbacks.splice(0)
  for (const fn of initialEffects) fn()
  await new Promise((r) => setTimeout(r, 10))
  ReactStub.useEffect = origUseEffect

  const expanded = expandElement(inst.tree)

  // 1. Repository Hide buttons
  const hideBtns = findElements(expanded, (el) => el.type === 'button' && textContent(el) === en['settings.hide'])
  assert.equal(hideBtns.length, 2)
  assert.equal(hideBtns[0].props['aria-label'], 'Hide hermes-pilot')
  assert.equal(hideBtns[1].props['aria-label'], undefined, 'empty/whitespace repo label should fall back cleanly')

  // 2. Scan folder Delete buttons
  const deleteBtns = findElements(expanded, (el) => el.type === 'button' && textContent(el) === en['settings.delete'])
  assert.equal(deleteBtns.length, 2)
  assert.equal(deleteBtns[0].props['aria-label'], 'Delete ~/Projects')
  assert.equal(deleteBtns[1].props['aria-label'], undefined, 'empty/whitespace scan path should fall back cleanly')

  // 3. Recent Sessions dot & status pills
  const dots = findElements(expanded, (el) => el.type === 'span' && /\bdot\s+(running|done)\b/.test(String(el.props?.className || '')))
  assert.equal(dots.length, 2)
  for (const dot of dots) {
    assert.equal(dot.props['aria-hidden'], 'true')
  }

  const pills = findElements(expanded, (el) => el.type === 'span' && el.props?.className === 'pill')
  const pillTexts = pills.map((p) => textContent(p))
  assert.ok(pillTexts.includes('Active'), 'expected Active status pill in Recent Sessions')
  assert.ok(pillTexts.includes('Inactive'), 'expected Inactive status pill in Recent Sessions')
})

test('LiveRadarCard adds trimmed item-scoped aria-label to failed nudge Retry buttons', async () => {
  const code = await compileJsx('apps/web/src/features/autopilot/LiveRadarCard.jsx')
  const { ReactStub, mount } = createHookRunner()
  const mod = { exports: {} }
  const fakeRequire = (id) => {
    if (id === 'react') return ReactStub
    if (id === '../../components/Ui.jsx') return { useAnnounce: () => () => {} }
    if (id === '../../i18n/index.js') return { useI18n: () => ({ t: makeT(en) }) }
    if (id === '../../lib/liveRadar.js') {
      return {
        RADAR_CENTER: 110,
        RADAR_SIZE: 220,
        buildEyeAriaLabel: () => 'eye',
        buildRadarSummary,
        buildStationAriaLabel: () => 'station',
      }
    }
    if (id === '../../lib/haptic.js') return { haptic: () => {} }
    if (id === '../../lib/stableState.js') return { stableState: (_p, n) => n }
    if (id === '../../lib/syncSources.js') return { subscribeSync: () => () => {}, tickSync: () => {} }
    if (id === '../../styles/autopilot-radar.css') return {}
    return {}
  }

  vm.runInNewContext(code, {
    React: ReactStub,
    require: fakeRequire,
    module: mod,
    exports: mod.exports,
  })

  const { LiveRadarCard } = mod.exports
  const inst = mount(() =>
    LiveRadarCard({
      nudges: [
        { id: 'n1', text: '  Make header larger  ', status: 'failed', at: 1000 },
        { id: 'n2', text: '   ', status: 'failed', at: 1100 },
      ],
      onSendNudge: () => {},
    }),
  )

  const youBtn = findElements(inst.tree, (el) => el.type === 'button' && el.props?.['data-station'] === 'you')[0]
  assert.ok(youBtn)
  youBtn.props.onClick()

  const retryBtns = findElements(inst.tree, (el) => el.props?.className === 'ap-xray-retry')
  assert.equal(retryBtns.length, 2)
  // Rendered in reverse order (.slice(-3).reverse())
  assert.equal(retryBtns[0].props['aria-label'], undefined, 'whitespace-only nudge text should fall back cleanly')
  assert.equal(retryBtns[1].props['aria-label'], 'Retry Make header larger')
  assert.equal(textContent(retryBtns[1]), 'Retry')
})

test('InboxSheet uses DisclosureButton with aria-expanded for answered-items toggle', async () => {
  const src = read('apps/web/src/features/InboxSheet.jsx')
  assert.match(src, /import\s+\{[^}]*\bDisclosureButton\b[^}]*\}\s+from\s+'\.\.\/components\/Ui\.jsx'/)
  assert.match(src, /<DisclosureButton[\s\S]*?expanded=\{answeredVisible\}[\s\S]*?className="btn"/)

  const code = await compileJsx('apps/web/src/features/InboxSheet.jsx')
  const { ReactStub, mount } = createHookRunner()
  const ui = await loadUiComponents(ReactStub)

  const inboxPayload = {
    ok: true,
    items: [
      { id: 't1', board: 'main', title: 'Pending task', blockKind: 'needs_input', answered: false, notes: [] },
      { id: 't2', board: 'main', title: 'Answered task', blockKind: 'needs_input', answered: true, notes: [] },
    ],
  }

  let syncCb = null
  const mod = { exports: {} }
  const fakeRequire = (id) => {
    if (id === 'react') return ReactStub
    if (id === '../api.js') return { api: () => Promise.resolve({ ok: true }) }
    if (id === '../components/CloseActions.jsx') return { CloseActions: () => null }
    if (id === '../components/Ui.jsx') return ui
    if (id === '../lib/haptic.js') return { haptic: () => {} }
    if (id === '../lib/reviewView.js') return { isAnswered: (it) => Boolean(it.answered) }
    if (id === '../i18n/lang.js') return { localizeError: () => '' }
    if (id === '../i18n/index.js') return { useI18n: () => ({ t: makeT(en) }) }
    if (id === '../lib/format.js') return { sep: () => '·' }
    if (id === '../lib/syncSources.js') {
      return {
        refreshSync: () => Promise.resolve({}),
        subscribeSync: (_key, cb) => {
          syncCb = cb
          return () => {}
        },
        tickSync: () => {},
      }
    }
    return {}
  }

  const effects = []
  ReactStub.useEffect = (fn) => effects.push(fn)

  vm.runInNewContext(code, {
    React: ReactStub,
    require: fakeRequire,
    module: mod,
    exports: mod.exports,
  })

  const inst = mount(() => mod.exports.InboxSheet({ onClose: () => {} }))
  for (const fn of effects.splice(0)) fn()
  assert.ok(syncCb, 'expected InboxSheet to subscribe to inbox sync')
  syncCb(inboxPayload, {})

  const getToggleBtn = () => {
    const expanded = expandElement(inst.tree)
    return findElements(expanded, (el) => el.type === 'button' && el.props?.className === 'btn' && 'aria-expanded' in (el.props || {}))[0]
  }

  const collapsedBtn = getToggleBtn()
  assert.ok(collapsedBtn, 'expected DisclosureButton to render button with aria-expanded')
  assert.equal(collapsedBtn.props.type, 'button')
  assert.equal(collapsedBtn.props['aria-expanded'], false)

  // Click to expand answered items
  collapsedBtn.props.onClick()
  const expandedBtn = getToggleBtn()
  assert.ok(expandedBtn)
  assert.equal(expandedBtn.props['aria-expanded'], true)

  // Also verify real React SSR output of DisclosureButton
  const realUi = await loadUiComponents(React)
  const ssrHtml = renderToStaticMarkup(
    React.createElement(realUi.DisclosureButton, { expanded: false, className: 'btn' }, 'Show answered (1)'),
  )
  assert.match(ssrHtml, /^<button type="button" aria-expanded="false" class="btn">Show answered \(1\)<\/button>$/)
})
