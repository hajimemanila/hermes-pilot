import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import React from 'react'
import { transformWithEsbuild } from 'vite'
import { demoFetch, resetDemoState } from '../src/demo/mockApi.js'
import * as autopilotDeckLib from '../src/lib/autopilotDeck.js'
import {
  AUTOPILOT_RECIPES,
  EDGE_DEAD_ZONE_PX,
  SWIPE_THRESHOLD_PX,
  buildAnswerPayload,
  buildDeckFromSheet,
  buildRemixPayload,
  classifySwipe,
  createRemixPending,
  createUndoEntry,
  currentOptionCard,
  extractDeliverable,
  isInEdgeDeadZone,
  isReachablePublicUrl,
  isSameOriginPreviewUrl,
  isUndoActive,
  projectStudioStage,
  resolveHoldOutcome,
  resolveOptionSwipe,
  translateActivity,
} from '../src/lib/autopilotDeck.js'

const ROOT = path.resolve(import.meta.dirname, '../../..')

test('AP-3: isInEdgeDeadZone は左右端 24px をブロックし中央を許可する', () => {
  assert.equal(EDGE_DEAD_ZONE_PX, 24)
  assert.equal(isInEdgeDeadZone(10, 390), true)
  assert.equal(isInEdgeDeadZone(24, 390), true)
  assert.equal(isInEdgeDeadZone(370, 390), true)
  assert.equal(isInEdgeDeadZone(195, 390), false)
})

test('AP-3: classifySwipe は 90px 閾値と 4 方向ゴーストスタンプを判定する', () => {
  assert.equal(SWIPE_THRESHOLD_PX, 90)
  assert.deepEqual(classifySwipe(5, 3), { direction: null, stamp: null, progress: 0, committed: false })
  const partialRight = classifySwipe(45, 5)
  assert.equal(partialRight.direction, 'right')
  assert.equal(partialRight.stamp, 'GO')
  assert.equal(partialRight.progress, 0.5)
  assert.equal(partialRight.committed, false)
  assert.equal(classifySwipe(95, 10).committed, true)
  assert.equal(classifySwipe(-92, 0).stamp, 'NEXT')
  assert.equal(classifySwipe(0, -96).stamp, 'ANNOTATE')
  assert.equal(classifySwipe(0, 91).stamp, 'HOLD')
})

test('AP-v2: 1選択肢=1カードの Option-Cycle (A → 左で B → 右で B 採用 / 最後なら REMIX)', () => {
  const cards = buildDeckFromSheet(
    { id: 't_ap1', title: 'FocusFlow' },
    {
      data: {
        title: 'FocusFlow Deck',
        deck: true,
        questions: [
          {
            id: 'q1',
            text: 'Main layout',
            options: [
              { id: 'A', label: 'Ring Timer', recommended: true, visualMock: { shot: 'shots/a.png', layoutVariant: 'A', theme: 'cyan' } },
              { id: 'B', label: 'Compact Card', visualMock: { shot: 'shots/b.png', layoutVariant: 'B', theme: 'amber' } },
            ],
          },
        ],
      },
    },
  )
  const cardA = currentOptionCard(cards[0], 0)
  assert.equal(cardA.option.id, 'A')
  assert.equal(cardA.shot, 'shots/a.png')
  assert.equal(cardA.isLastOption, false)

  // A で左スワイプ -> B へ即切り替え
  const leftA = resolveOptionSwipe(cards[0], 0, 'left')
  assert.deepEqual(leftA, { type: 'next-option', nextOptionIndex: 1, advanceQuestion: false })

  const cardB = currentOptionCard(cards[0], 1)
  assert.equal(cardB.option.id, 'B')
  assert.equal(cardB.shot, 'shots/b.png')
  assert.equal(cardB.isLastOption, true)

  // B で右スワイプ -> B を確定採用
  const rightB = resolveOptionSwipe(cards[0], 1, 'right')
  assert.deepEqual(rightB, { type: 'adopt', choice: 'B', advanceQuestion: true })

  // 最後の選択肢で左スワイプ -> REMIX チップへ
  const leftB = resolveOptionSwipe(cards[0], 1, 'left')
  assert.deepEqual(leftB, { type: 'remix-chips', advanceQuestion: false })

  const payload = buildAnswerPayload(cards, {
    [cards[0].key]: { action: 'go', choice: 'B' },
  })
  assert.deepEqual(payload.answers, [{ id: 'q1', choice: 'B', note: '' }])
})

test('AP-v2: projectStudioStage は 4 幕 (deck / live / complete / start) を判定する', () => {
  assert.equal(AUTOPILOT_RECIPES.length, 4)
  assert.equal(projectStudioStage({}).act, 'start')
  assert.equal(projectStudioStage({ cards: [{ key: 'k1' }] }).act, 'deck')

  const liveStage = projectStudioStage({
    jobs: [{ id: 'j1', status: 'running', phase: 'round2_spec', seed: 'Timer' }],
    tasks: [{ id: 't1', status: 'done' }, { id: 't2', status: 'running', title: 'Write UI tests' }],
    live: { turns: [{ id: 'turn1', lastTool: { name: 'run_command' } }] },
  })
  assert.equal(liveStage.act, 'live')
  assert.equal(liveStage.doneCount, 1)
  assert.equal(liveStage.totalCount, 2)
  assert.equal(translateActivity('write_file'), 'autopilot.live.actWrite')

  const completeStage = projectStudioStage({
    tasks: [{
      id: 't_done',
      status: 'done',
      title: 'Finish app',
      result: 'Done\nPreview: https://example.com/demo\nLaunch: `npm run dev`',
    }],
  })
  assert.equal(completeStage.act, 'complete')
  assert.equal(completeStage.deliverable.previewUrl, 'https://example.com/demo')
  assert.equal(completeStage.deliverable.launchCmd, 'npm run dev')
})

test('AP-v2: extractDeliverable は安全でない URL (javascript:) を拒否する', () => {
  const d = extractDeliverable({
    tasks: [{
      id: 't_xss',
      status: 'done',
      title: 'Test',
      result: 'Preview: javascript:alert(1)\nLaunch: node app.js',
    }],
  })
  assert.equal(d.previewUrl, null)
  assert.equal(d.launchCmd, 'node app.js')
})

test('AP-v2: 127.0.0.1 や 192.168.x.x を除外し同一オリジンプレビューを優先する', () => {
  assert.equal(isReachablePublicUrl('http://127.0.0.1:4173'), false)
  assert.equal(isReachablePublicUrl('http://localhost:3000'), false)
  assert.equal(isReachablePublicUrl('http://192.168.100.148:4173'), false)
  assert.equal(isReachablePublicUrl('https://example.ts.net/app'), true)
  assert.equal(isSameOriginPreviewUrl('/api/boards/b-news/preview-files/'), true)

  const fromLocalOnly = extractDeliverable({
    tasks: [{
      id: 't_local',
      status: 'done',
      title: 'B News',
      result: 'Preview: http://192.168.100.148:4173/\nLaunch: npm run preview',
    }],
    preview: {
      ok: true,
      kind: 'static',
      board: 'b-news',
      url: '/api/boards/b-news/preview-files/',
      entry: 'dist/index.html',
      launchCmd: 'npm run dev',
    },
  })
  assert.equal(fromLocalOnly.previewUrl, '/api/boards/b-news/preview-files/')
  assert.equal(fromLocalOnly.launchCmd, 'npm run preview')

  const strippedNoStatic = extractDeliverable({
    tasks: [{
      id: 't_stripped',
      status: 'done',
      title: 'B News',
      result: 'Preview: http://127.0.0.1:4173/',
    }],
  })
  assert.equal(strippedNoStatic.previewUrl, null)
})

test('AP-3/4: createUndoEntry / resolveHoldOutcome / createRemixPending', () => {
  const entry = createUndoEntry({ key: 't1:q1', text: 'Layout' }, 'go', 1000)
  assert.equal(isUndoActive(entry, 2500), true)
  assert.equal(isUndoActive(entry, 4000), false)

  assert.deepEqual(resolveHoldOutcome({ kind: 'question', text: 'Layout' }), {
    kind: 'delegate',
    action: 'hold',
    choice: null,
  })
  assert.deepEqual(resolveHoldOutcome({ kind: 'brainstorm', text: 'Try dark glass card' }), {
    kind: 'memo',
    action: 'hold',
    choice: null,
    memoText: 'Try dark glass card',
  })

  const card = { key: 't1:q1', taskId: 't1', questionId: 'q1' }
  assert.equal(createRemixPending(card, 1000).expiresAt, 3000)
  assert.deepEqual(buildRemixPayload(card, 'simpler', '  Less text '), {
    questionId: 'q1',
    reason: 'simpler',
    hint: 'Less text',
  })
})

test('AP-6: デモモードで Autopilot デッキ（visualMock / remix / annotations 付き answer）が完結する', async () => {
  resetDemoState()
  const sheet = await demoFetch('/api/review/t_demo_review/data')
  assert.equal(sheet.data.deck, true)
  assert.equal(sheet.data.questions.length, 3)
  assert.equal(sheet.data.questions[0].visualMock.shot, 'shots/demo-q1.png')

  const remix = await demoFetch('/api/review/t_demo_review/remix', {
    method: 'POST',
    body: { questionId: 'q1', reason: 'simpler', hint: 'Larger CTA' },
  })
  assert.equal(remix.ok, true)
  assert.equal(remix.record.questionId, 'q1')
  assert.equal(remix.record.reason, 'simpler')

  const answered = await demoFetch('/api/review/t_demo_review/answer', {
    method: 'POST',
    body: {
      answers: [{ id: 'q1', choice: 'A' }, { id: 'q2', choice: 'A' }, { id: 'q3', choice: null }],
      annotations: [{ questionId: 'q1', shot: 'shots/demo-q1.png', marks: [{ type: 'rect' }], note: 'Keep bold' }],
    },
  })
  assert.equal(answered.ok, true)
})

test('DECK-SPLIT: バレルは 27 名の公開契約を維持する', async () => {
  const barrel = await import('../src/lib/autopilotDeck.js')
  assert.deepEqual(Object.keys(barrel).sort(), [
    'AUTOPILOT_RECIPES',
    'EDGE_DEAD_ZONE_PX',
    'MAX_STYLE_GACHA',
    'REMIX_CHIPS',
    'REMIX_CHIP_WINDOW_MS',
    'STYLE_GACHA_PRESETS',
    'SWIPE_STAMPS',
    'SWIPE_THRESHOLD_PX',
    'UNDO_WINDOW_MS',
    'buildAnswerPayload',
    'buildDeckFromSheet',
    'buildRemixPayload',
    'classifySwipe',
    'createRemixPending',
    'createUndoEntry',
    'currentOptionCard',
    'extractDeliverable',
    'isInEdgeDeadZone',
    'isReachablePublicUrl',
    'isSameOriginPreviewUrl',
    'isUndoActive',
    'nextOptionIndex',
    'projectStudioStage',
    'resolveHoldOutcome',
    'resolveOptionSwipe',
    'resolveStoryTapZone',
    'translateActivity',
  ])
})

function createMockElement(tag) {
  const customProps = new Map()
  const style = {
    transform: '',
    opacity: '',
    setProperty(name, value) {
      customProps.set(name, String(value))
    },
    removeProperty(name) {
      customProps.delete(name)
    },
    getPropertyValue(name) {
      return customProps.get(name) || ''
    },
  }
  return { tag, style, customProps, setPointerCapture() {}, getBoundingClientRect: () => ({ left: 0, right: 360, top: 40, height: 500, width: 360 }) }
}

function shallowEqual(a, b) {
  if (Object.is(a, b)) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false
  const keysA = Object.keys(a)
  const keysB = Object.keys(b)
  if (keysA.length !== keysB.length) return false
  for (const k of keysA) {
    if (!Object.prototype.hasOwnProperty.call(b, k) || !Object.is(a[k], b[k])) return false
  }
  return true
}

function depsChanged(prev, next) {
  if (!prev || !next || prev.length !== next.length) return true
  for (let i = 0; i < prev.length; i += 1) {
    if (!Object.is(prev[i], next[i])) return true
  }
  return false
}

async function createDeckTestHarness() {
  const rafQueue = []
  const canceledRafIds = []
  let nextRafId = 1

  const fakeWindow = { innerWidth: 390 }
  const fakeRaf = (cb) => {
    const id = nextRafId++
    rafQueue.push({ id, cb, canceled: false })
    return id
  }
  const fakeCancelRaf = (id) => {
    canceledRafIds.push(id)
    const entry = rafQueue.find((f) => f.id === id)
    if (entry) entry.canceled = true
  }

  let currentInstance = null
  let hookCursor = 0
  let batchDepth = 0
  let dirty = false
  const instances = new Map()
  const renderCounts = { AutopilotDeck: 0, DeckCardStage: 0, DeckRemixBar: 0, DeckActionBar: 0 }
  const refNodes = new Map()
  const activeRefs = new Set()

  const scheduleRerender = () => {
    dirty = true
  }

  const fakeReact = {
    Fragment: React.Fragment,
    createElement: React.createElement,
    memo(Component, compare = null) {
      return { $$typeof: Symbol.for('react.memo'), type: Component, compare }
    },
    useState(initial) {
      const inst = currentInstance
      const idx = hookCursor++
      if (inst.hooks.length <= idx) {
        const value = typeof initial === 'function' ? initial() : initial
        const setter = (next) => {
          const prev = inst.hooks[idx].value
          const resolved = typeof next === 'function' ? next(prev) : next
          if (!Object.is(prev, resolved)) {
            inst.hooks[idx].value = resolved
            scheduleRerender()
          }
        }
        inst.hooks.push({ value, setter })
      }
      return [inst.hooks[idx].value, inst.hooks[idx].setter]
    },
    useRef(initial) {
      const inst = currentInstance
      const idx = hookCursor++
      if (inst.hooks.length <= idx) {
        inst.hooks.push({ current: initial })
      }
      return inst.hooks[idx]
    },
    useId() {
      const inst = currentInstance
      const idx = hookCursor++
      if (inst.hooks.length <= idx) {
        inst.hooks.push({ value: `:r${inst.pathKey}:${idx}:` })
      }
      return inst.hooks[idx].value
    },
    useMemo(factory, deps) {
      const inst = currentInstance
      const idx = hookCursor++
      if (inst.hooks.length <= idx || depsChanged(inst.hooks[idx].deps, deps)) {
        inst.hooks[idx] = { value: factory(), deps }
      }
      return inst.hooks[idx].value
    },
    useCallback(fn, deps) {
      const inst = currentInstance
      const idx = hookCursor++
      if (inst.hooks.length <= idx || depsChanged(inst.hooks[idx].deps, deps)) {
        inst.hooks[idx] = { value: fn, deps }
      }
      return inst.hooks[idx].value
    },
    useEffect(effect, deps) {
      const inst = currentInstance
      const idx = hookCursor++
      const prev = inst.hooks[idx]
      if (!prev || depsChanged(prev.deps, deps)) {
        inst.pendingEffects.push({ idx, effect, deps, prevCleanup: prev?.cleanup })
      }
      if (!prev) inst.hooks[idx] = { deps, cleanup: null }
    },
  }

  const compileModule = async (relPath, resolveRequire) => {
    const absPath = path.join(ROOT, relPath)
    const src = fs.readFileSync(absPath, 'utf8')
    const { code } = await transformWithEsbuild(src, absPath, {
      loader: 'jsx',
      format: 'cjs',
      jsx: 'transform',
    })
    const module = { exports: {} }
    vm.runInNewContext(code, {
      React: fakeReact,
      require: resolveRequire,
      module,
      exports: module.exports,
      window: fakeWindow,
      requestAnimationFrame: fakeRaf,
      cancelAnimationFrame: fakeCancelRaf,
      setTimeout,
      clearTimeout,
      Date,
      Math,
      Object,
      Array,
      Set,
      Map,
      Number,
      String,
      Boolean,
      encodeURIComponent,
    })
    return module.exports
  }

  const stableT = (k) => k
  const stubUi = {
    FormField: ({ children }) => children,
    DisclosureButton: ({ expanded = false, controls, 'aria-controls': ariaControls, children, ...rest }) =>
      fakeReact.createElement(
        'button',
        {
          type: 'button',
          'aria-expanded': Boolean(expanded),
          'aria-controls': controls || ariaControls || undefined,
          ...rest,
        },
        children,
      ),
    useRovingTablist: () => ({
      getTabProps: (id, _idx, extra = {}) => ({ role: 'tab', 'aria-selected': false, ...extra }),
      getPanelProps: () => ({ role: 'tabpanel' }),
    }),
  }

  const { DeckActionBar } = await compileModule('apps/web/src/features/autopilot/DeckActionBar.jsx', (id) => {
    if (id === 'react') return fakeReact
    return {}
  })
  const { DeckRemixBar } = await compileModule('apps/web/src/features/autopilot/DeckRemixBar.jsx', (id) => {
    if (id === 'react') return fakeReact
    if (id === '../../components/Ui.jsx') return stubUi
    if (id === '../../lib/autopilotDeck.js') return autopilotDeckLib
    if (id === './StyleGachaBar.jsx') return { StyleGachaBar: () => null }
    return {}
  })
  const { DeckCardStage } = await compileModule('apps/web/src/features/autopilot/DeckCardStage.jsx', (id) => {
    if (id === 'react') return fakeReact
    if (id === '../../components/Ui.jsx') return stubUi
    if (id === './MockCompareStage.jsx') return { MockCompareStage: () => null }
    return {}
  })
  const { AutopilotDeck } = await compileModule('apps/web/src/features/autopilot/AutopilotDeck.jsx', (id) => {
    if (id === 'react') return fakeReact
    if (id === '../../api.js') return { api: async () => ({}) }
    if (id === '../../components/Ui.jsx') return { useAnnounce: () => () => {} }
    if (id === '../../i18n/index.js') return { useI18n: () => ({ t: stableT }) }
    if (id === '../../lib/autopilotDeck.js') return autopilotDeckLib
    if (id === '../../lib/haptic.js') return { haptic: () => {} }
    if (id === '../../lib/vibe.js') return { celebrate: () => {}, celebrateAction: () => {}, getActiveVibe: () => 'serotonin' }
    if (id === '../AnnotationEditor.jsx') return { AnnotationEditor: () => null }
    if (id === './DeckActionBar.jsx') return { DeckActionBar }
    if (id === './DeckCardStage.jsx') return { DeckCardStage }
    if (id === './DeckRemixBar.jsx') return { DeckRemixBar }
    return {}
  })

  let frontProps = null
  let stampElementProps = null
  const trackedRefs = { front: null, stackBack: null, stamp: null }

  function renderNode(node, pathKey) {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) {
      node.forEach((child, i) => renderNode(child, `${pathKey}.${i}`))
      return
    }
    const { type, props } = node
    if (type === fakeReact.Fragment) {
      renderNode(props?.children, `${pathKey}.frag`)
      return
    }
    if (typeof type === 'string') {
      if (node.ref && typeof node.ref === 'object') {
        activeRefs.add(node.ref)
        if (!refNodes.has(node.ref)) {
          refNodes.set(node.ref, createMockElement(type))
        }
        node.ref.current = refNodes.get(node.ref)
      }
      if (type === 'article' && typeof props?.className === 'string' && props.className.includes('ap-card-front')) {
        frontProps = props
        trackedRefs.front = node.ref || null
      }
      if (type === 'div' && typeof props?.className === 'string' && props.className.includes('ap-stack-2')) {
        trackedRefs.stackBack = node.ref || null
      }
      if (type === 'div' && typeof props?.className === 'string' && props.className.includes('ap-stamp')) {
        stampElementProps = props
        trackedRefs.stamp = node.ref || null
      }
      renderNode(props?.children, `${pathKey}.${type}`)
      return
    }
    const isMemo = type && typeof type === 'object' && type.$$typeof === Symbol.for('react.memo')
    const fn = isMemo ? type.type : type
    if (typeof fn !== 'function') return

    const instKey = `${pathKey}:${fn.name || 'Anon'}`
    let inst = instances.get(instKey)
    if (!inst) {
      inst = { hooks: [], pendingEffects: [], prevProps: null, lastTree: null }
      instances.set(instKey, inst)
    }
    if (isMemo && inst.prevProps && (type.compare ? type.compare(inst.prevProps, props) : shallowEqual(inst.prevProps, props))) {
      renderNode(inst.lastTree, `${instKey}.cached`)
      return
    }
    inst.prevProps = props
    if (Object.prototype.hasOwnProperty.call(renderCounts, fn.name)) {
      renderCounts[fn.name] += 1
    }
    const prevInstance = currentInstance
    const prevCursor = hookCursor
    currentInstance = inst
    hookCursor = 0
    const tree = fn(props)
    currentInstance = prevInstance
    hookCursor = prevCursor
    inst.lastTree = tree
    renderNode(tree, instKey)
  }

  function flushEffects() {
    for (const inst of instances.values()) {
      const pending = inst.pendingEffects.splice(0)
      for (const eff of pending) {
        if (typeof eff.prevCleanup === 'function') eff.prevCleanup()
        const cleanup = eff.effect()
        inst.hooks[eff.idx] = { deps: eff.deps, cleanup: typeof cleanup === 'function' ? cleanup : null }
      }
    }
  }

  let rootProps = null
  function commit() {
    let guard = 0
    do {
      dirty = false
      activeRefs.clear()
      stampElementProps = null
      renderNode(fakeReact.createElement(AutopilotDeck, rootProps), 'root')
      for (const refObj of refNodes.keys()) {
        if (!activeRefs.has(refObj)) {
          refObj.current = null
        }
      }
      flushEffects()
      guard += 1
    } while (dirty && guard < 10)
  }

  function act(fn) {
    batchDepth += 1
    try {
      fn()
    } finally {
      batchDepth -= 1
      if (batchDepth === 0 && dirty) commit()
    }
  }

  function flushNextRaf() {
    while (rafQueue.length > 0) {
      const frame = rafQueue.shift()
      if (!frame.canceled) {
        act(() => frame.cb())
        return true
      }
    }
    return false
  }

  function unmount() {
    for (const inst of instances.values()) {
      for (const h of inst.hooks) {
        if (typeof h?.cleanup === 'function') h.cleanup()
      }
    }
  }

  return {
    mount(props) {
      rootProps = props
      commit()
    },
    act,
    flushNextRaf,
    unmount,
    get frontProps() { return frontProps },
    get stampProps() { return stampElementProps },
    get frontNode() { return trackedRefs.front?.current || null },
    get stackBackNode() { return trackedRefs.stackBack?.current || null },
    get stampNode() { return trackedRefs.stamp?.current || null },
    renderCounts,
    rafQueue,
    canceledRafIds,
    DeckCardStage,
    DeckRemixBar,
    DeckActionBar,
  }
}

test('PERF-DRAG: 60-event horizontal swipe coalesces style writes in rAF, drops deck renders to <= 3, and triggers 0 sibling bar renders', async () => {
  const harness = await createDeckTestHarness()
  const cards = buildDeckFromSheet(
    { id: 't_perf', title: 'Perf Deck' },
    {
      data: {
        title: 'Perf Deck',
        deck: true,
        questions: [
          {
            id: 'q1',
            text: 'Choose layout',
            options: [
              { id: 'A', label: 'Hero', visualMock: { layoutVariant: 'A', theme: 'cyan' } },
              { id: 'B', label: 'Split', visualMock: { layoutVariant: 'B', theme: 'amber' } },
            ],
          },
        ],
      },
    },
  )

  harness.mount({ cards })
  while (harness.flushNextRaf()) {}
  assert.equal(harness.DeckCardStage.$$typeof, Symbol.for('react.memo'))
  assert.equal(harness.DeckRemixBar.$$typeof, Symbol.for('react.memo'))
  assert.equal(harness.DeckActionBar.$$typeof, Symbol.for('react.memo'))

  const initialDeckRenders = harness.renderCounts.AutopilotDeck
  const initialStageRenders = harness.renderCounts.DeckCardStage
  const initialRemixRenders = harness.renderCounts.DeckRemixBar
  const initialActionRenders = harness.renderCounts.DeckActionBar

  const target = harness.frontNode
  assert.ok(target, 'frontCardRef should be attached to article.ap-card-front')
  assert.ok(harness.stackBackNode, 'stackBackRef should be attached to div.ap-stack-2')

  const makeEvt = (clientX, clientY = 200, type = 'pointermove') => ({
    type,
    button: 0,
    pointerId: 1,
    clientX,
    clientY,
    target: { closest: () => null },
    currentTarget: target,
  })

  // Start drag near center of 390px viewport (outside 24px edge dead zone)
  harness.act(() => {
    harness.frontProps.onPointerDown(makeEvt(150, 200, 'pointerdown'))
  })

  // Fire 60 raw pointermove events moving right from dx=2 to dx=120 in +2px increments
  let scheduledFrames = 0
  for (let i = 1; i <= 60; i += 1) {
    harness.act(() => {
      harness.frontProps.onPointerMove(makeEvt(150 + i * 2, 200, 'pointermove'))
    })
    // Every 4 raw pointermove events, flush a single animation frame (simulating high-rate pointer input)
    if (i % 4 === 0 && harness.rafQueue.length > 0) {
      assert.equal(
        harness.rafQueue.filter((f) => !f.canceled).length,
        1,
        'multiple pointermove events before frame paint must coalesce into 1 rAF',
      )
      harness.flushNextRaf()
      scheduledFrames += 1
    }
  }

  // Verify live DOM styles were written via refs inside rAF
  assert.ok(scheduledFrames > 0)
  assert.match(harness.frontNode.style.transform, /translate3d\(120px, 0px, 0\) rotate\(/)
  assert.equal(harness.frontNode.style.getPropertyValue('--ap-glint-x'), '74%')
  assert.equal(harness.frontNode.style.getPropertyValue('--ap-glint-y'), '35%')
  assert.match(harness.stackBackNode.style.transform, /scale\(0\.98\) translate3d\(0, 4px, 0\)/)
  assert.ok(harness.stampNode, 'stampRef should be attached while swiping right')
  assert.equal(harness.stampNode.style.opacity, '1')

  // Release without committing? Here dx=120 >= 90, so pointerup clears styles and commits
  const committed = []
  harness.act(() => {
    harness.frontProps.onPointerUp(makeEvt(150 + 60, 200, 'pointerup'))
  })

  const deckRendersDuringSwipe = harness.renderCounts.AutopilotDeck - initialDeckRenders
  const stageRendersDuringSwipe = harness.renderCounts.DeckCardStage - initialStageRenders
  const remixRendersDuringSwipe = harness.renderCounts.DeckRemixBar - initialRemixRenders
  const actionRendersDuringSwipe = harness.renderCounts.DeckActionBar - initialActionRenders

  // Before this optimization: 56+ renders (1 per post-lock pointermove). After: <= 3 coarse transitions.
  assert.ok(
    deckRendersDuringSwipe <= 3,
    `expected <= 3 AutopilotDeck renders across 60-event swipe, got ${deckRendersDuringSwipe}`,
  )
  assert.ok(
    stageRendersDuringSwipe <= 3,
    `expected <= 3 DeckCardStage renders across 60-event swipe, got ${stageRendersDuringSwipe}`,
  )
  assert.equal(remixRendersDuringSwipe, 0, 'DeckRemixBar must not re-render during drag')
  assert.equal(actionRendersDuringSwipe, 0, 'DeckActionBar must not re-render during drag')
  assert.equal(harness.frontNode.style.transform, '', 'inline transform must be cleared on pointerup')
  assert.equal(harness.frontNode.style.getPropertyValue('--ap-glint-x'), '')
  assert.equal(harness.stackBackNode.style.transform, 'scale(0.94) translate3d(0, 14px, 0)')
  assert.equal(committed.length, 0)

  harness.unmount()
})

test('PERF-DRAG: initial stamp opacity is applied on mount frame and pending rAF is canceled on pointercancel and unmount', async () => {
  const harness = await createDeckTestHarness()
  const cards = buildDeckFromSheet(
    { id: 't_cancel', title: 'Cancel Deck' },
    {
      data: {
        title: 'Cancel Deck',
        deck: true,
        questions: [
          {
            id: 'q1',
            text: 'Cancel test',
            options: [
              { id: 'A', label: 'Opt A', visualMock: { layoutVariant: 'A', theme: 'cyan' } },
              { id: 'B', label: 'Opt B', visualMock: { layoutVariant: 'B', theme: 'amber' } },
            ],
          },
        ],
      },
    },
  )

  harness.mount({ cards })
  while (harness.flushNextRaf()) {}
  const target = harness.frontNode
  const makeEvt = (clientX, type) => ({
    type,
    button: 0,
    pointerId: 7,
    clientX,
    clientY: 200,
    target: { closest: () => null },
    currentTarget: target,
  })

  // Jump straight to dx=45 (progress=0.5 -> opacity=0.65) on first move BEFORE flushing rAF
  harness.act(() => {
    harness.frontProps.onPointerDown(makeEvt(150, 'pointerdown'))
    harness.frontProps.onPointerMove(makeEvt(195, 'pointermove'))
  })

  // Stamp mounted with accurate initial opacity even before rAF fires
  assert.ok(harness.stampProps, 'stamp should mount once swipeDirection crosses threshold')
  assert.ok(
    Math.abs(harness.stampProps.style.opacity - 0.65) < 1e-9,
    `expected initial stamp opacity ~0.65, got ${harness.stampProps.style.opacity}`,
  )
  assert.equal(harness.rafQueue.filter((f) => !f.canceled).length, 1, '1 pending rAF before pointercancel')

  // pointercancel must cancel the pending rAF and clear inline drag styles
  const pendingIdBeforeCancel = harness.rafQueue[0].id
  harness.act(() => {
    harness.frontProps.onPointerCancel(makeEvt(195, 'pointercancel'))
  })
  assert.ok(
    harness.canceledRafIds.includes(pendingIdBeforeCancel),
    'pointercancel must cancel pending animation frame',
  )
  assert.equal(harness.frontNode.style.transform, '')
  assert.equal(harness.stackBackNode.style.transform, 'scale(0.94) translate3d(0, 14px, 0)')

  // Start another drag with a pending rAF and unmount mid-drag
  harness.act(() => {
    harness.frontProps.onPointerDown(makeEvt(150, 'pointerdown'))
    harness.frontProps.onPointerMove(makeEvt(210, 'pointermove'))
  })
  const pendingBeforeUnmount = harness.rafQueue.find((f) => !f.canceled)
  assert.ok(pendingBeforeUnmount, 'should have pending rAF before unmount')

  harness.unmount()
  assert.ok(
    harness.canceledRafIds.includes(pendingBeforeUnmount.id),
    'unmount cleanup must cancel pending animation frame',
  )
})

