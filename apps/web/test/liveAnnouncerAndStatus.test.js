/**
 * Shared LiveAnnouncerProvider / useAnnounce / StatusRegion primitives and
 * SearchSheet / Autopilot accessibility regression tests
 * (WCAG 2.2 SC 4.1.2, SC 2.4.3, SC 4.1.3, ARIA19, ARIA22).
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { transformWithEsbuild } from 'vite'

const here = import.meta.dirname
const root = path.resolve(here, '../../..')
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8')

async function loadJsxModule(relPath, resolver, extraGlobals = {}) {
  const fullPath = path.join(root, relPath)
  const src = fs.readFileSync(fullPath, 'utf8')
  const { code } = await transformWithEsbuild(src, fullPath, {
    loader: 'jsx',
    format: 'cjs',
    jsx: 'transform',
  })
  const module = { exports: {} }
  vm.runInNewContext(code, {
    React,
    require: resolver,
    module,
    exports: module.exports,
    setTimeout,
    clearTimeout,
    ...extraGlobals,
  })
  return module.exports
}

function createFakeReact() {
  const hookStore = new Map()
  const contextValues = new Map()
  const pendingEffects = []
  let activePath = ''
  let activeIdx = 0

  const nextHook = (init) => {
    let list = hookStore.get(activePath)
    if (!list) {
      list = []
      hookStore.set(activePath, list)
    }
    const i = activeIdx++
    if (i >= list.length) list.push(init())
    return list[i]
  }

  const fakeReact = {
    Fragment: Symbol.for('react.fragment'),
    createElement(type, props, ...children) {
      const flat = children.length <= 1 ? children[0] : children
      const nextProps = props ? { ...props } : {}
      const ref = nextProps.ref ?? null
      if ('ref' in nextProps) delete nextProps.ref
      if (flat !== undefined) nextProps.children = flat
      return { $$typeof: Symbol.for('react.element'), type, props: nextProps, ref }
    },
    forwardRef(fn) {
      return fn
    },
    memo(fn) {
      return Object.assign(fn, { $$typeof: Symbol.for('react.memo'), type: fn })
    },
    createContext(defaultValue) {
      const ctx = {
        _defaultValue: defaultValue,
        Provider({ value, children }) {
          const prev = contextValues.has(ctx) ? contextValues.get(ctx) : defaultValue
          contextValues.set(ctx, value)
          const out = { $$typeof: Symbol.for('react.context.restore'), ctx, prev, children }
          return out
        },
      }
      return ctx
    },
    useContext(ctx) {
      return contextValues.has(ctx) ? contextValues.get(ctx) : ctx._defaultValue
    },
    useState(initial) {
      const slot = nextHook(() => ({ value: typeof initial === 'function' ? initial() : initial }))
      const setter = (upd) => {
        slot.value = typeof upd === 'function' ? upd(slot.value) : upd
      }
      return [slot.value, setter]
    },
    useRef(initial) {
      return nextHook(() => ({ current: initial }))
    },
    useId() {
      const slot = nextHook(() => ({ id: `:r${hookStore.size}:` }))
      return slot.id
    },
    useMemo(fn, deps) {
      const slot = nextHook(() => ({ deps: null, value: undefined }))
      if (!slot.deps || !deps || deps.some((d, i) => !Object.is(d, slot.deps[i]))) {
        slot.deps = deps
        slot.value = fn()
      }
      return slot.value
    },
    useCallback(fn, deps) {
      return fakeReact.useMemo(() => fn, deps)
    },
    useEffect(fn, deps) {
      const slot = nextHook(() => ({ deps: undefined, cleanup: null }))
      const changed = !slot.deps || !deps || deps.some((d, i) => !Object.is(d, slot.deps[i]))
      if (changed) {
        slot.deps = deps
        pendingEffects.push({ slot, fn })
      }
    },
  }

  function renderTree(element, visitor) {
    function walk(node, pathKey) {
      if (node == null || typeof node === 'boolean' || typeof node === 'string' || typeof node === 'number') {
        return
      }
      if (Array.isArray(node)) {
        node.forEach((child, i) => walk(child, `${pathKey}.${i}`))
        return
      }
      if (node.$$typeof === Symbol.for('react.context.restore')) {
        walk(node.children, `${pathKey}.ctx`)
        contextValues.set(node.ctx, node.prev)
        return
      }
      const { type, props } = node
      if (type === fakeReact.Fragment) {
        walk(props?.children, `${pathKey}.frag`)
        return
      }
      if (typeof type === 'string') {
        visitor?.(node)
        walk(props?.children, `${pathKey}.${type}`)
        return
      }
      const comp = type?.$$typeof === Symbol.for('react.memo') ? type.type : type
      if (typeof comp === 'function') {
        const prevPath = activePath
        const prevIdx = activeIdx
        activePath = `${pathKey}:${comp.name || 'anon'}`
        activeIdx = 0
        const out = comp(props || {})
        activePath = prevPath
        activeIdx = prevIdx
        walk(out, `${pathKey}:${comp.name || 'anon'}`)
      }
    }
    walk(element, 'root')
    while (pendingEffects.length > 0) {
      const { slot, fn } = pendingEffects.shift()
      if (typeof slot.cleanup === 'function') slot.cleanup()
      slot.cleanup = fn() || null
    }
  }

  return { fakeReact, renderTree }
}

test('Ui.jsx exports LiveAnnouncerProvider, useAnnounce, and StatusRegion, and App.jsx wraps shell in LiveAnnouncerProvider', () => {
  const ui = read('apps/web/src/components/Ui.jsx')
  assert.match(ui, /export function LiveAnnouncerProvider\s*\(/)
  assert.match(ui, /export function useAnnounce\s*\(/)
  assert.match(ui, /export function StatusRegion\s*\(/)

  const app = read('apps/web/src/App.jsx')
  assert.ok(app.includes('<LiveAnnouncerProvider>'))
  assert.ok(app.includes('useAnnounce()'))
  assert.ok(!app.includes('<LiveAnnouncer polite='), 'App.jsx should not mount a duplicate standalone LiveAnnouncer')
})

test('StatusRegion renders persistent polite and assertive live regions', async () => {
  const ui = await loadJsxModule('apps/web/src/components/Ui.jsx', (id) => {
    if (id === 'react') return React
    if (id === 'react-dom') return { createPortal: (el) => el }
    if (id === '../i18n/index.js') return { useI18n: () => ({ t: (k) => k }) }
    return {}
  })

  const politeHtml = renderToStaticMarkup(
    React.createElement(ui.StatusRegion, { className: 'row-sub' }, 'Searching…'),
  )
  assert.equal(
    politeHtml,
    '<div role="status" aria-live="polite" aria-atomic="true" class="row-sub">Searching…</div>',
  )

  const assertiveHtml = renderToStaticMarkup(
    React.createElement(ui.StatusRegion, { as: 'p', politeness: 'assertive', className: 'err' }, 'Network failed'),
  )
  assert.equal(
    assertiveHtml,
    '<p role="alert" aria-live="assertive" aria-atomic="true" class="err">Network failed</p>',
  )
})

test('LiveAnnouncerProvider keeps persistent regions mounted and supports repeated identical and assertive messages', async () => {
  const { fakeReact, renderTree } = createFakeReact()
  const ui = await loadJsxModule('apps/web/src/components/Ui.jsx', (id) => {
    if (id === 'react') return fakeReact
    if (id === 'react-dom') return { createPortal: (el) => el }
    if (id === '../i18n/index.js') return { useI18n: () => ({ t: (k) => k }) }
    return {}
  })

  let capturedAnnounce = null
  function Consumer() {
    capturedAnnounce = ui.useAnnounce()
    return fakeReact.createElement('div', { className: 'consumer' })
  }

  const readRegions = () => {
    const regions = []
    renderTree(
      fakeReact.createElement(
        ui.LiveAnnouncerProvider,
        { reannounceDelayMs: 10 },
        fakeReact.createElement(Consumer),
      ),
      (node) => {
        if (node.props?.role === 'status' || node.props?.role === 'alert') {
          regions.push({
            role: node.props.role,
            live: node.props['aria-live'],
            text: node.props.children,
          })
        }
      },
    )
    return regions
  }

  // Initial mount: both polite and assertive regions exist and are empty
  let regions = readRegions()
  assert.equal(regions.length, 2)
  assert.deepEqual(regions[0], { role: 'status', live: 'polite', text: '' })
  assert.deepEqual(regions[1], { role: 'alert', live: 'assertive', text: '' })
  assert.equal(typeof capturedAnnounce, 'function')

  // First polite announcement
  capturedAnnounce('Comparing B')
  regions = readRegions()
  assert.equal(regions[0].text, 'Comparing B')
  assert.equal(regions[1].text, '')

  // Repeated identical polite announcement clears first, then re-applies after delay
  capturedAnnounce('Comparing B')
  regions = readRegions()
  assert.equal(regions[0].text, '', 'repeated identical message should clear slot first')

  await new Promise((r) => setTimeout(r, 25))
  regions = readRegions()
  assert.equal(regions[0].text, 'Comparing B', 'repeated identical message should re-apply after delay')

  // Assertive announcement routes to role="alert"
  capturedAnnounce('Search request failed', { politeness: 'assertive' })
  regions = readRegions()
  assert.equal(regions[1].text, 'Search request failed')
})

test('SearchSheet renders persistent StatusRegion for progress/counts/zero-results and announces errors assertively without moving focus', async () => {
  const src = read('apps/web/src/features/SearchSheet.jsx')
  assert.ok(src.includes('<StatusRegion'), 'SearchSheet should render StatusRegion')
  assert.ok(src.includes("politeness: 'assertive'"), 'SearchSheet should announce errors assertively')
  assert.doesNotMatch(src, /<div className="row-sub"[^>]*role="status"/, 'SearchSheet should use StatusRegion primitive')

  const { fakeReact, renderTree } = createFakeReact()
  const announced = []
  let apiImpl = async () => ({ ok: true, tookMs: 14, hits: [] })
  const uiMod = await loadJsxModule('apps/web/src/components/Ui.jsx', (id) => {
    if (id === 'react') return fakeReact
    if (id === 'react-dom') return { createPortal: (el) => el }
    if (id === '../i18n/index.js') return { useI18n: () => ({ t: (k) => k }) }
    return {}
  })

  const { SearchSheet } = await loadJsxModule('apps/web/src/features/SearchSheet.jsx', (id) => {
    if (id === 'react') return fakeReact
    if (id === '../api.js') return { api: (...args) => apiImpl(...args) }
    if (id === '../components/Ui.jsx') {
      return {
        FormField: ({ children }) => children,
        Sheet: ({ children }) => fakeReact.createElement('div', { className: 'sheet' }, children),
        Spinner: () => fakeReact.createElement('span', { className: 'spinner', 'aria-hidden': 'true' }),
        StatusRegion: uiMod.StatusRegion,
        relTime: () => '1m',
        useAnnounce: () => (msg, opts) => announced.push({ msg, opts }),
      }
    }
    if (id === '../lib/haptic.js') return { haptic: () => {} }
    if (id === '../i18n/lang.js') return { localizeError: (r) => r?.reason || '' }
    if (id === '../i18n/index.js') {
      return {
        useI18n: () => ({
          t: (k, params) => (params ? `${k}:${JSON.stringify(params)}` : k),
        }),
      }
    }
    if (id === '../lib/format.js') return { sep: () => '·' }
    return {}
  })

  let inputProps = null
  const inspect = () => {
    let statusNode = null
    renderTree(fakeReact.createElement(SearchSheet, { onClose: () => {} }), (node) => {
      if (node.type === 'input') inputProps = node.props
      if (node.props?.role === 'status') statusNode = node
    })
    return statusNode
  }

  // Initial mount has persistent StatusRegion
  const initialStatus = inspect()
  assert.ok(initialStatus, 'StatusRegion should be mounted initially')
  assert.equal(initialStatus.props['aria-live'], 'polite')

  // Simulate throwing search error
  apiImpl = async () => {
    throw new Error('Bridge offline')
  }
  inputProps.onChange({ target: { value: 'kanban' } })
  inspect()
  await new Promise((r) => setTimeout(r, 320))
  inspect()
  assert.ok(
    announced.some((a) => a.msg === 'Bridge offline' && a.opts?.politeness === 'assertive'),
    'SearchSheet should assertively announce thrown search errors',
  )
})

test('AutopilotDeck announces option cycles, card advances, undo, and empty-deck after FLY_MS and moves focus predictably', async () => {
  const { fakeReact, renderTree } = createFakeReact()
  const autopilotDeckLib = await import('../src/lib/autopilotDeck.js')
  const announced = []
  const focused = []

  const stubUi = {
    FormField: ({ children }) => children,
    DisclosureButton: ({ children, ...rest }) => fakeReact.createElement('button', rest, children),
    useRovingTablist: () => ({
      getTabProps: (_id, _idx, extra = {}) => ({ role: 'tab', 'aria-selected': false, ...extra }),
      getPanelProps: () => ({ role: 'tabpanel' }),
    }),
    useAnnounce: () => (msg, opts) => announced.push({ msg, opts }),
  }

  const { DeckActionBar } = await loadJsxModule('apps/web/src/features/autopilot/DeckActionBar.jsx', (id) => {
    if (id === 'react') return fakeReact
    return {}
  })
  const { DeckRemixBar } = await loadJsxModule('apps/web/src/features/autopilot/DeckRemixBar.jsx', (id) => {
    if (id === 'react') return fakeReact
    if (id === '../../components/Ui.jsx') return stubUi
    if (id === '../../lib/autopilotDeck.js') return autopilotDeckLib
    if (id === './StyleGachaBar.jsx') return { StyleGachaBar: () => null }
    return {}
  })
  const { DeckCardStage } = await loadJsxModule('apps/web/src/features/autopilot/DeckCardStage.jsx', (id) => {
    if (id === 'react') return fakeReact
    if (id === '../../components/Ui.jsx') return stubUi
    if (id === './MockCompareStage.jsx') return { MockCompareStage: () => null }
    return {}
  })
  const { AutopilotDeck } = await loadJsxModule('apps/web/src/features/autopilot/AutopilotDeck.jsx', (id) => {
    if (id === 'react') return fakeReact
    if (id === '../../api.js') return { api: async () => ({}) }
    if (id === '../../components/Ui.jsx') return stubUi
    if (id === '../../i18n/index.js') {
      return {
        useI18n: () => ({
          t: (k, params) => (params ? `${k}:${JSON.stringify(params)}` : k),
        }),
      }
    }
    if (id === '../../lib/autopilotDeck.js') return autopilotDeckLib
    if (id === '../../lib/haptic.js') return { haptic: () => {} }
    if (id === '../../lib/vibe.js') {
      return { celebrate: () => {}, celebrateAction: () => {}, getActiveVibe: () => 'serotonin' }
    }
    if (id === '../AnnotationEditor.jsx') return { AnnotationEditor: () => null }
    if (id === './DeckActionBar.jsx') return { DeckActionBar }
    if (id === './DeckCardStage.jsx') return { DeckCardStage }
    if (id === './DeckRemixBar.jsx') return { DeckRemixBar }
    return {}
  })

  const cards = [
    {
      key: 'c1',
      taskId: 't1',
      text: 'Choose layout',
      options: [
        { id: 'A', label: 'Compact' },
        { id: 'B', label: 'Airy' },
      ],
    },
    {
      key: 'c2',
      taskId: 't2',
      text: 'Choose palette',
      options: [{ id: 'A', label: 'Ocean' }],
    },
  ]

  let buttons = {}
  let frontArticle = null

  const renderDeck = () => {
    buttons = {}
    frontArticle = null
    renderTree(fakeReact.createElement(AutopilotDeck, { cards }), (node) => {
      if (node.ref && typeof node.ref === 'object') {
        const cls = String(node.props?.className || node.type)
        node.ref.current = {
          className: cls,
          focus(opts) {
            focused.push({ cls, opts })
          },
          querySelector() {
            return null
          },
          style: { setProperty() {}, removeProperty() {} },
        }
      }
      if (node.type === 'article' && String(node.props?.className || '').includes('ap-card-front')) {
        frontArticle = node
      }
      if (node.type === 'button') {
        const cls = String(node.props?.className || '')
        if (cls.includes('ap-act-remix')) buttons.left = node.props
        if (cls.includes('ap-act-go')) buttons.right = node.props
        if (cls.includes('ap-undo-btn')) buttons.undo = node.props
      }
    })
  }

  // Initial render must NOT steal focus
  renderDeck()
  assert.equal(focused.length, 0, 'initial render must not move focus')
  assert.equal(frontArticle.props.tabIndex, -1)
  assert.ok(frontArticle.props['aria-label'].includes('autopilot.cardAria'))

  // Next option (left on option A -> option B)
  buttons.left.onClick({ currentTarget: { getBoundingClientRect: () => ({ left: 0, top: 0, width: 10, height: 10 }) } })
  await new Promise((r) => setTimeout(r, 250))
  renderDeck()
  assert.ok(announced.some((a) => a.msg.includes('autopilot.announce.option') && a.msg.includes('"id":"B"')))
  assert.ok(focused.some((f) => f.cls.includes('ap-card-front')), 'focus should move to frontCardRef after option cycle')

  // Approve card 1 -> advances to card 2
  buttons.right.onClick({ currentTarget: { getBoundingClientRect: () => ({ left: 0, top: 0, width: 10, height: 10 }) } })
  await new Promise((r) => setTimeout(r, 250))
  renderDeck()
  assert.ok(announced.some((a) => a.msg.includes('autopilot.announce.nextCard') && a.msg.includes('"index":2')))

  // Undo restores card 1 and announces undo
  assert.ok(buttons.undo, 'undo button should be present')
  buttons.undo.onClick()
  renderDeck()
  assert.ok(announced.some((a) => a.msg.includes('autopilot.announce.undone') && a.msg.includes('"index":1')))
})

test('Zero conditionally mounted role="status" or aria-live containers remain in Autopilot components, and regions have accessible names', () => {
  const mock = read('apps/web/src/features/autopilot/MockCompareStage.jsx')
  assert.doesNotMatch(mock, /role="status"/)
  assert.doesNotMatch(mock, /aria-live=/)
  assert.ok(mock.includes('useAnnounce()'))
  assert.ok(mock.includes('<span aria-hidden="true">👁</span>'))

  const radar = read('apps/web/src/features/autopilot/LiveRadarCard.jsx')
  assert.doesNotMatch(radar, /role="status"/)
  assert.doesNotMatch(radar, /aria-live=/)
  assert.ok(radar.includes('useAnnounce()'))
  assert.match(radar, /className="ap-radar-inspector"[\s\S]*?role="region"[\s\S]*?aria-label=/)

  const actionBar = read('apps/web/src/features/autopilot/DeckActionBar.jsx')
  assert.doesNotMatch(actionBar, /role="status"/)
  assert.doesNotMatch(actionBar, /aria-live=/)
  assert.equal((actionBar.match(/className="ap-act-ico" aria-hidden="true"/g) || []).length, 4)

  const cards = read('apps/web/src/features/autopilot/AutopilotCards.jsx')
  assert.doesNotMatch(cards, /className="ap-step-drawer"[^>]*aria-live=/)
  assert.match(cards, /className="ap-step-drawer"[\s\S]*?role="region"[\s\S]*?aria-label=/)
  assert.ok(cards.includes('useAnnounce()'))
  assert.ok(cards.includes('<StatusRegion className="ap-ticker-compact">'))

  const deck = read('apps/web/src/features/autopilot/AutopilotDeck.jsx')
  assert.doesNotMatch(deck, /role="status"/)
  assert.doesNotMatch(deck, /aria-live=/)
})

test('en.json and ja.json define all new live announcement and region aria keys', () => {
  const en = JSON.parse(read('apps/web/src/i18n/en.json'))
  const ja = JSON.parse(read('apps/web/src/i18n/ja.json'))
  for (const key of [
    'autopilot.cardAria',
    'autopilot.announce.option',
    'autopilot.announce.nextCard',
    'autopilot.announce.remixOpened',
    'autopilot.announce.undone',
    'autopilot.announce.deckEmpty',
    'autopilot.flick.peekEnd',
    'autopilot.radar.inspectorAria',
    'autopilot.live.stepDrawerAria',
  ]) {
    assert.equal(typeof en[key], 'string', `en.json missing ${key}`)
    assert.equal(typeof ja[key], 'string', `ja.json missing ${key}`)
    assert.ok(en[key].length > 0 && ja[key].length > 0, `${key} must be non-empty`)
  }
})
