/**
 * Behavioral & contract tests for transactional rollback in MemosPane and
 * honest delivery/error states in AutopilotView, LiveStudioCard, and LiveRadarCard.
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import { transformWithEsbuild } from 'vite'
import { buildRadarSummary } from '../src/lib/liveRadar.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')

function depsChanged(prev, next) {
  if (!prev || !next || prev.length !== next.length) return true
  for (let i = 0; i < prev.length; i += 1) {
    if (!Object.is(prev[i], next[i])) return true
  }
  return false
}

/** Minimal React element tree helpers for inspecting rendered JSX without DOM. */
function createElement(type, props, ...children) {
  return {
    $$el: true,
    type,
    props: {
      ...(props || {}),
      children: children.length === 1 ? children[0] : children.length > 1 ? children : props?.children,
    },
  }
}

function findElements(node, predicate, out = []) {
  if (!node || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    for (const item of node) findElements(item, predicate, out)
    return out
  }
  if (node.$$el) {
    if (predicate(node)) out.push(node)
    if (node.props?.children !== undefined) findElements(node.props.children, predicate, out)
  }
  return out
}

function textContent(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textContent).join('')
  if (node.$$el && node.props?.children !== undefined) return textContent(node.props.children)
  return ''
}

async function compileJsx(relPath) {
  const fullPath = path.join(ROOT, relPath)
  const src = fs.readFileSync(fullPath, 'utf8')
  const { code } = await transformWithEsbuild(src, fullPath, {
    loader: 'jsx',
    format: 'cjs',
    jsx: 'transform',
  })
  return code
}

const memosCode = await compileJsx('apps/web/src/features/MemosPane.jsx')
const autopilotViewCode = await compileJsx('apps/web/src/features/autopilot/AutopilotView.jsx')
const autopilotCardsCode = await compileJsx('apps/web/src/features/autopilot/AutopilotCards.jsx')
const liveRadarCardCode = await compileJsx('apps/web/src/features/autopilot/LiveRadarCard.jsx')

function createHookRunner() {
  const hooks = []
  let cursor = 0
  let idSeq = 0
  let renderFn = null
  let lastTree = null
  const pendingEffects = []

  const ReactStub = {
    createElement,
    Fragment: Symbol('Fragment'),
    memo: (fn) => fn,
    useId() {
      const idx = cursor++
      if (hooks.length <= idx) hooks.push({ id: `id-${++idSeq}` })
      return hooks[idx].id
    },
    useState(initial) {
      const idx = cursor++
      if (hooks.length <= idx) {
        const value = typeof initial === 'function' ? initial() : initial
        const setter = (next) => {
          const prev = hooks[idx].value
          const resolved = typeof next === 'function' ? next(prev) : next
          if (!Object.is(prev, resolved)) {
            hooks[idx].value = resolved
            rerender()
          }
        }
        hooks.push({ value, setter })
      }
      return [hooks[idx].value, hooks[idx].setter]
    },
    useRef(initial) {
      const idx = cursor++
      if (hooks.length <= idx) hooks.push({ current: initial })
      return hooks[idx]
    },
    useMemo(factory, deps) {
      const idx = cursor++
      if (hooks.length <= idx || depsChanged(hooks[idx].deps, deps)) {
        hooks[idx] = { value: factory(), deps }
      }
      return hooks[idx].value
    },
    useCallback(fn, deps) {
      const idx = cursor++
      if (hooks.length <= idx || depsChanged(hooks[idx].deps, deps)) {
        hooks[idx] = { value: fn, deps }
      }
      return hooks[idx].value
    },
    useEffect(fn, deps) {
      const idx = cursor++
      if (hooks.length <= idx || depsChanged(hooks[idx].deps, deps)) {
        const prevCleanup = hooks[idx]?.cleanup
        hooks[idx] = { deps, cleanup: null }
        pendingEffects.push({ idx, fn, prevCleanup })
      }
    },
  }

  function flushEffects() {
    while (pendingEffects.length > 0) {
      const eff = pendingEffects.shift()
      if (typeof eff.prevCleanup === 'function') eff.prevCleanup()
      const cleanup = eff.fn()
      if (typeof cleanup === 'function') hooks[eff.idx].cleanup = cleanup
    }
  }

  function rerender() {
    if (!renderFn) return null
    cursor = 0
    lastTree = renderFn()
    return lastTree
  }

  function mount(fn) {
    renderFn = fn
    rerender()
    flushEffects()
    return {
      get tree() {
        return lastTree
      },
      rerender,
      flushEffects,
    }
  }

  return { ReactStub, mount }
}

function mountMemosPane({ apiImpl, view = 'one' } = {}) {
  const { ReactStub, mount } = createHookRunner()
  const spies = { haptics: [], notifications: [], apiCalls: [] }
  const RefreshButton = (props) => createElement('RefreshButton', props)
  const CheckItem = (props) => createElement('CheckItem', props)
  const CardPrimaryAction = (props) => createElement('CardPrimaryAction', props)
  const FormField = (props) => createElement('FormField', props)
  const AlertBanner = (props) => createElement('AlertBanner', props)
  const Icon = (props) => createElement('Icon', props)
  const Loader = (props) => createElement('Loader', props)
  const Sheet = (props) => createElement('Sheet', props)
  const ToggleChip = (props) => createElement('ToggleChip', props)
  const ToggleChipGroup = (props) => createElement('ToggleChipGroup', props)

  const mod = { exports: {} }
  const fakeRequire = (id) => {
    if (id === 'react') return ReactStub
    if (id === '../api.js') {
      return {
        api: async (url, opts) => {
          spies.apiCalls.push({ url, opts })
          return apiImpl(url, opts)
        },
      }
    }
    if (id === '../components/Ui.jsx') {
      return { AlertBanner, CardPrimaryAction, CheckItem, FormField, Icon, Loader, RefreshButton, Sheet, ToggleChip, ToggleChipGroup }
    }
    if (id === '../i18n/index.js') return { useI18n: () => ({ t: (k) => k, lang: 'en' }) }
    if (id === '../lib/haptic.js') return { haptic: (kind) => spies.haptics.push(kind) }
    if (id === '../lib/memoDraft.js') return { draftSnapshot: () => ({}), hasDraftContent: () => true, isDraftDirty: () => false }
    if (id === '../lib/memoListMenu.js') return { memoMenuRows: () => [], showsCardButtons: () => true, showsListMenu: () => false }
    if (id === '../lib/memoView.js') {
      return {
        checklistPreview: (list) => ({ visible: list || [], hidden: 0 }),
        readMemosView: () => view,
        rememberMemosView: () => true,
      }
    }
    if (id === '../lib/vibe.js') return { celebrate: () => {} }
    if (id === '../lib/useModalDialog.js') return { useInlineFocusHandoff: () => ({ containerRef: { current: null } }) }
    if (id === '../contracts/events.js') return { HM_EVENTS: { MEMOS_CHANGED: 'hm:memos' }, emitHmEvent: () => {} }
    if (id === '../lib/useWakeSync.js') return { useWakeSync: () => {} }
    return {}
  }

  vm.runInNewContext(memosCode, {
    React: ReactStub,
    require: fakeRequire,
    module: mod,
    exports: mod.exports,
    window: { addEventListener: () => {}, removeEventListener: () => {} },
    encodeURIComponent,
  })

  const { MemosPane } = mod.exports
  const inst = mount(() => MemosPane({ notify: (m) => spies.notifications.push(m), active: true }))
  return { inst, spies, AlertBanner, RefreshButton, CheckItem }
}

test('MemosPane shows load error with Retry instead of notes.empty and returns false to RefreshButton on failure', async () => {
  let failMemos = true
  const sampleMemos = [{ id: 'm1', title: 'Alpha', body: 'Body', pinned: false, checklist: [] }]
  const { inst, spies, AlertBanner, RefreshButton } = mountMemosPane({
    apiImpl: async (url) => {
      if (url === '/api/memos') {
        if (failMemos) throw new Error('Bridge offline')
        return { memos: sampleMemos }
      }
      return { items: [] }
    },
  })

  await new Promise((r) => setTimeout(r, 0))

  const errorBanner = findElements(inst.tree, (el) => el.type === AlertBanner && el.props?.className === 'memos-load-error')
  assert.equal(errorBanner.length, 1, 'should render persistent AlertBanner on initial failure')
  assert.match(String(errorBanner[0].props.message), /Bridge offline/)

  const emptyDivs = findElements(inst.tree, (el) => el.props?.className === 'empty')
  assert.equal(emptyDivs.length, 0, 'must not render notes.empty when loadError is active')

  const refreshBtn = findElements(inst.tree, (el) => el.type === RefreshButton)[0]
  const refreshOk1 = await refreshBtn.props.onRefresh()
  assert.equal(refreshOk1, false, 'loadAll must return false so RefreshButton does not show checkmark')

  // Retry succeeds -> clears error (AlertBanner stays mounted with empty message) and shows cached memos
  failMemos = false
  errorBanner[0].props.onRetry()
  await new Promise((r) => setTimeout(r, 0))

  const clearedBanner = findElements(inst.tree, (el) => el.type === AlertBanner && el.props?.className === 'memos-load-error')
  assert.equal(clearedBanner.length, 1, 'AlertBanner must stay persistently mounted when error clears')
  assert.equal(clearedBanner[0].props.message, null)
  assert.equal(findElements(inst.tree, (el) => el.type === 'article').length, 1)

  // Subsequent refresh fails -> keeps cached memos, shows error, and returns false
  failMemos = true
  const refreshBtnAfter = findElements(inst.tree, (el) => el.type === RefreshButton)[0]
  const refreshOk2 = await refreshBtnAfter.props.onRefresh()
  assert.equal(refreshOk2, false)
  const retryBanner = findElements(inst.tree, (el) => el.type === AlertBanner && el.props?.className === 'memos-load-error')
  assert.equal(retryBanner.length, 1)
  assert.match(String(retryBanner[0].props.message), /Bridge offline/)
  assert.equal(findElements(inst.tree, (el) => el.type === 'article').length, 1, 'cached memos must be preserved')
})

test('MemosPane togglePin and toggleChecklistItem roll back only the failed memo and notify on error', async () => {
  const initialMemos = [
    {
      id: 'm1',
      title: 'Card 1',
      body: 'Body 1',
      pinned: false,
      checklist: [
        { id: 'c1', text: 'Step 1', done: false },
        { id: 'c2', text: 'Step 2', done: true },
      ],
    },
    {
      id: 'm2',
      title: 'Card 2',
      body: 'Body 2',
      pinned: true,
      checklist: [{ id: 'c3', text: 'Other', done: false }],
    },
  ]

  let rejectM1 = null
  const { inst, spies, CheckItem } = mountMemosPane({
    apiImpl: async (url, opts) => {
      if (url === '/api/memos') return { memos: initialMemos }
      if (url === '/api/memos/m1' && opts?.method === 'PATCH') {
        return new Promise((_, reject) => {
          rejectM1 = reject
        })
      }
      if (url === '/api/memos/m2' && opts?.method === 'PATCH') {
        return { memo: null }
      }
      return { items: [] }
    },
  })

  await new Promise((r) => setTimeout(r, 0))

  // Trigger pin toggle on m1 (optimistic) and m2 (concurrent healthy edit)
  const pinBtns = findElements(inst.tree, (el) => String(el.props?.className || '').includes('memo-pin-btn'))
  assert.equal(pinBtns.length, 2)
  const p1 = pinBtns[0].props.onClick({ stopPropagation() {} })
  // Immediately optimistic: m1 is pinned
  const afterOptPin = findElements(inst.tree, (el) => String(el.props?.className || '').includes('memo-pin-btn'))
  assert.match(afterOptPin[0].props.className, /\bon\b/, 'm1 should optimistically show pinned')

  // Concurrent edit on m2 succeeds (unpins m2)
  await afterOptPin[1].props.onClick({ stopPropagation() {} })

  // Now fail m1 PATCH
  rejectM1(new Error('Network down'))
  await p1

  const afterRollbackPin = findElements(inst.tree, (el) => String(el.props?.className || '').includes('memo-pin-btn'))
  assert.doesNotMatch(afterRollbackPin[0].props.className, /\bon\b/, 'm1 must roll back to unpinned')
  assert.doesNotMatch(afterRollbackPin[1].props.className, /\bon\b/, 'm2 concurrent edit must not be clobbered')
  assert.ok(spies.haptics.includes('error'))
  assert.ok(spies.notifications.includes('Network down'))

  // Now test checklist rollback on m1
  spies.haptics.length = 0
  spies.notifications.length = 0
  const checkItems = findElements(inst.tree, (el) => el.type === CheckItem)
  assert.equal(checkItems[0].props.checked, false)
  const pCheck = checkItems[0].props.onClick({ stopPropagation() {} })
  const afterOptCheck = findElements(inst.tree, (el) => el.type === CheckItem)
  assert.equal(afterOptCheck[0].props.checked, true, 'checklist item should optimistically toggle to checked')

  rejectM1(new Error('Checklist save failed'))
  await pCheck

  const afterRollbackCheck = findElements(inst.tree, (el) => el.type === CheckItem)
  assert.equal(afterRollbackCheck[0].props.checked, false, 'checklist item must roll back on PATCH failure')
  assert.equal(afterRollbackCheck[1].props.checked, true)
  assert.ok(spies.haptics.includes('error'))
  assert.ok(spies.notifications.includes('Checklist save failed'))
})

function mountAutopilotView({ apiImpl, initialStageAct = 'live', initialTasks = [{ id: 't1', status: 'running' }] } = {}) {
  const { ReactStub, mount } = createHookRunner()
  const spies = { haptics: [], notifications: [], apiCalls: [], anchorsWritten: [] }
  const AlertBanner = (props) => createElement('AlertBanner', props)
  const LiveStudioCard = (props) => createElement('LiveStudioCard', props)
  const AutopilotProjectBar = (props) => createElement('AutopilotProjectBar', props)
  const AutopilotProjectSheet = (props) => createElement('AutopilotProjectSheet', props)
  const CompletionCard = (props) => createElement('CompletionCard', props)
  const StarterStage = (props) => createElement('StarterStage', props)
  const AutopilotDeck = (props) => createElement('AutopilotDeck', props)

  const mod = { exports: {} }
  const fakeRequire = (id) => {
    if (id === 'react') return ReactStub
    if (id === '../../api.js') {
      return {
        api: async (url, opts) => {
          spies.apiCalls.push({ url, opts })
          return apiImpl(url, opts)
        },
      }
    }
    if (id === '../../components/Ui.jsx') return { AlertBanner }
    if (id === '../../contracts/events.js') return { HM_EVENTS: { MEMOS_CHANGED: 'hm:memos' }, emitHmEvent: () => {} }
    if (id === '../../contracts/storage.js') return { HM_STORAGE: { BOARD: 'hm.board' } }
    if (id === '../../i18n/index.js') return { useI18n: () => ({ t: (k) => k, lang: 'en' }) }
    if (id === '../../lib/autopilotDeck.js') {
      return {
        AUTOPILOT_RECIPES: [],
        buildAnswerPayload: () => ({}),
        buildDeckFromSheet: () => [],
        projectStudioStage: () => ({
          act: initialStageAct,
          activeTask: initialTasks[0] || null,
          runKey: 'run-1',
          runStartedAt: 1000,
          cards: [],
          deliverable: { id: 'd1' },
        }),
      }
    }
    if (id === '../../lib/autopilot/studio.js') {
      return {
        clearAutopilotRunAnchor: () => {},
        readAutopilotRunAnchor: () => ({ runId: 'run-1', startedAt: 1000, maxTokens: 0, nudges: [] }),
        writeAutopilotRunAnchor: (k, v) => spies.anchorsWritten.push({ k, v }),
      }
    }
    if (id === '../../lib/autopilot/sheetPrefetch.js') {
      return { createSheetPrefetcher: () => ({ mount: () => {}, unmount: () => {}, prefetch: () => {} }) }
    }
    if (id === '../../lib/chatReports.js') return { readActiveChatId: () => null }
    if (id === '../../lib/haptic.js') return { haptic: (kind) => spies.haptics.push(kind) }
    if (id === '../../lib/specSeed.js') return { buildSeedPayload: (x) => x }
    if (id === '../../lib/stableState.js') return { stableState: (_p, n) => n }
    if (id === '../../lib/syncSources.js') {
      return {
        refreshSync: () => {},
        setSyncParams: () => {},
        setSyncState: () => {},
        subscribeSync: () => () => {},
        tickSync: () => {},
      }
    }
    if (id === '../../lib/vibe.js') return { celebrate: () => {} }
    if (id === '../MissionReceiptSheet.jsx') return { MissionReceiptSheet: () => null }
    if (id === './AutopilotCards.jsx') {
      return { AutopilotProjectBar, AutopilotProjectSheet, CompletionCard, LiveStudioCard, StarterStage }
    }
    if (id === './AutopilotDeck.jsx') return { AutopilotDeck }
    return {}
  }

  vm.runInNewContext(autopilotViewCode, {
    React: ReactStub,
    require: fakeRequire,
    module: mod,
    exports: mod.exports,
    localStorage: { getItem: () => 'demo-board', setItem: () => {} },
    encodeURIComponent,
  })

  const { AutopilotView } = mod.exports
  const inst = mount(() => AutopilotView({ overview: { board: 'demo-board' }, notify: (m) => spies.notifications.push(m) }))
  return { inst, spies, AlertBanner, LiveStudioCard }
}

test('AutopilotView handleSendNudge records failed status when both APIs fail and upgrades in-place on retry', async () => {
  let memoShouldFail = true
  let commentShouldFail = true

  const { inst, spies, LiveStudioCard } = mountAutopilotView({
    apiImpl: async (url) => {
      if (url === '/api/boards') return { boards: [{ slug: 'demo-board', name: 'Demo' }] }
      if (url === '/api/memos') {
        if (memoShouldFail) throw new Error('memo failed')
        return { memo: { id: 'm1' } }
      }
      if (url.includes('/comment')) {
        if (commentShouldFail) throw new Error('comment failed')
        return { ok: true }
      }
      return { ok: false }
    },
  })

  await new Promise((r) => setTimeout(r, 0))

  const liveCard = findElements(inst.tree, (el) => el.type === LiveStudioCard)[0]
  assert.ok(liveCard, 'LiveStudioCard should be rendered')

  // Both writes fail
  const delivered1 = await liveCard.props.onSendNudge('Make header bolder')
  assert.equal(delivered1, false)
  assert.ok(spies.haptics.includes('error'))
  assert.ok(spies.notifications.includes('autopilot.nudge.failedToast'))
  assert.ok(!spies.notifications.includes('autopilot.nudge.queuedToast'))

  const liveCardAfterFail = findElements(inst.tree, (el) => el.type === LiveStudioCard)[0]
  assert.equal(liveCardAfterFail.props.nudges.length, 1)
  const failedEntry = liveCardAfterFail.props.nudges[0]
  assert.equal(failedEntry.status, 'failed')
  assert.equal(failedEntry.text, 'Make header bolder')

  // Retry succeeds via comment only -> updates in-place to queued
  spies.notifications.length = 0
  commentShouldFail = false
  const delivered2 = await liveCardAfterFail.props.onSendNudge(failedEntry.text, failedEntry.id)
  assert.equal(delivered2, true)
  assert.ok(spies.notifications.includes('autopilot.nudge.queuedToast'))

  const liveCardAfterRetry = findElements(inst.tree, (el) => el.type === LiveStudioCard)[0]
  assert.equal(liveCardAfterRetry.props.nudges.length, 1, 'retry must update existing entry in-place')
  assert.equal(liveCardAfterRetry.props.nudges[0].id, failedEntry.id)
  assert.equal(liveCardAfterRetry.props.nudges[0].status, 'queued')

  // New nudge succeeds via memo only -> queued
  memoShouldFail = false
  commentShouldFail = true
  const delivered3 = await liveCardAfterRetry.props.onSendNudge('Use softer border')
  assert.equal(delivered3, true)
  const liveCardAfterThird = findElements(inst.tree, (el) => el.type === LiveStudioCard)[0]
  assert.equal(liveCardAfterThird.props.nudges.length, 2)
  assert.equal(liveCardAfterThird.props.nudges[1].status, 'queued')
})

test('AutopilotView surfaces loadBoards error with Retry and handleSaveMemo returns false on error', async () => {
  let boardsShouldFail = true
  const { inst, spies, AlertBanner, LiveStudioCard } = mountAutopilotView({
    apiImpl: async (url) => {
      if (url === '/api/boards') {
        if (boardsShouldFail) throw new Error('Boards unreachable')
        return { boards: [{ slug: 'demo-board', name: 'Demo' }] }
      }
      if (url === '/api/memos') throw new Error('Memo save failed')
      return { ok: false }
    },
  })

  await new Promise((r) => setTimeout(r, 0))

  const boardsErr = findElements(inst.tree, (el) => el.type === AlertBanner && el.props?.className === 'ap-boards-error')
  assert.equal(boardsErr.length, 1)
  assert.match(String(boardsErr[0].props.message), /Boards unreachable/)

  // Retry clears boardsError while keeping AlertBanner persistently mounted
  boardsShouldFail = false
  boardsErr[0].props.onRetry()
  await new Promise((r) => setTimeout(r, 0))
  const clearedErr = findElements(inst.tree, (el) => el.type === AlertBanner && el.props?.className === 'ap-boards-error')
  assert.equal(clearedErr.length, 1)
  assert.equal(clearedErr[0].props.message, null)

  // handleSaveMemo notifies and returns false
  const liveCard = findElements(inst.tree, (el) => el.type === LiveStudioCard)[0]
  const saved = await liveCard.props.onSaveMemo('Unsaved note')
  assert.equal(saved, false)
  assert.ok(spies.haptics.includes('error'))
  assert.ok(spies.notifications.includes('Memo save failed'))
})

test('LiveStudioCard counts only queued nudges and preserves memoText when onSaveMemo returns false', async () => {
  const { ReactStub, mount } = createHookRunner()
  const LiveRadarCard = (props) => createElement('LiveRadarCard', props)
  const FormField = (props) => createElement('FormField', props)

  const mod = { exports: {} }
  const fakeRequire = (id) => {
    if (id === 'react') return ReactStub
    if (id === '../../api.js') return { api: async () => ({}) }
    if (id === '../../components/Ui.jsx') {
      return {
        DescribedButton: () => null,
        FormField,
        PickListItem: () => null,
        Sheet: () => null,
        StatusRegion: (props) => createElement('div', props, props.children),
        useAnnounce: () => () => {},
      }
    }
    if (id === '../../i18n/index.js') return { useI18n: () => ({ t: (k) => k }) }
    if (id === '../../lib/haptic.js') return { haptic: () => {} }
    if (id === '../../lib/autopilot/studio.js') return { formatElapsedClock: () => '00:00' }
    if (id === '../../lib/repoPicker.js') return { repoLabel: () => '' }
    if (id === '../../lib/specSeed.js') return { SEED_MAX: 200, canSubmit: () => true }
    if (id === '../../lib/vibe.js') return { celebrateAction: () => {} }
    if (id === './BeforeAfterTimelapse.jsx') return { BeforeAfterTimelapse: () => null }
    if (id === './LiveRadarCard.jsx') return { LiveRadarCard }
    return {}
  }

  vm.runInNewContext(autopilotCardsCode, {
    React: ReactStub,
    require: fakeRequire,
    module: mod,
    exports: mod.exports,
    encodeURIComponent,
  })

  const { LiveStudioCard } = mod.exports
  const onSendNudge = () => {}
  const nudges = [
    { id: 'n1', text: 'Failed one', status: 'failed' },
    { id: 'n2', text: 'Queued one', status: 'queued' },
    { id: 'n3', text: 'Applied one', status: 'applied' },
  ]
  const inst = mount(() =>
    LiveStudioCard({
      stage: { stepIndex: 1, totalCount: 2, doneCount: 1 },
      nudges,
      onSendNudge,
    }),
  )

  const badge = findElements(inst.tree, (el) => el.props?.className === 'ap-nudge-badge')
  assert.equal(badge.length, 1)
  assert.equal(textContent(badge[0]), '1', 'queuedCount must count only status === queued')

  const radar = findElements(inst.tree, (el) => el.type === LiveRadarCard)[0]
  assert.equal(radar.props.onSendNudge, onSendNudge, 'LiveStudioCard must forward onSendNudge to LiveRadarCard')

  // When onSendNudge is omitted and onSaveMemo returns false, form stays open with text preserved
  const { ReactStub: ReactStub2, mount: mount2 } = createHookRunner()
  const mod2 = { exports: {} }
  vm.runInNewContext(autopilotCardsCode, {
    React: ReactStub2,
    require: (id) => (id === 'react' ? ReactStub2 : fakeRequire(id)),
    module: mod2,
    exports: mod2.exports,
    encodeURIComponent,
  })
  const inst2 = mount2(() =>
    mod2.exports.LiveStudioCard({
      stage: { stepIndex: 1, totalCount: 2, doneCount: 1 },
      nudges: [],
      onSendNudge: null,
      onSaveMemo: async () => false,
    }),
  )
  const triggerBtn = findElements(inst2.tree, (el) => String(el.props?.className || '').includes('ap-nudge-trigger'))[0]
  triggerBtn.props.onClick()
  const input = findElements(inst2.tree, (el) => el.type === 'input')[0]
  input.props.onChange({ target: { value: 'Keep my draft' } })
  const form = findElements(inst2.tree, (el) => el.type === 'form')[0]
  await form.props.onSubmit({ preventDefault() {} })
  const inputAfter = findElements(inst2.tree, (el) => el.type === 'input')
  assert.equal(inputAfter.length, 1, 'memo form must stay open on save failure')
  assert.equal(inputAfter[0].props.value, 'Keep my draft', 'unsaved memo text must not be discarded')
})

test('LiveRadarCard renders failed badge + Retry button and buildRadarSummary counts only queued nudges', () => {
  const nudges = [
    { id: 'n1', text: 'Failed nudge', status: 'failed', at: 1000 },
    { id: 'n2', text: 'Applied nudge', status: 'applied', at: 900 },
  ]
  const summary = buildRadarSummary({ nudges })
  assert.equal(summary.queuedNudges.length, 0, 'failed nudges must not be counted in queuedNudges')
  assert.equal(summary.nudges.length, 2, 'summary.nudges must retain failed nudges for display')

  const { ReactStub, mount } = createHookRunner()
  const retried = []
  const mod = { exports: {} }
  const fakeRequire = (id) => {
    if (id === 'react') return ReactStub
    if (id === '../../components/Ui.jsx') return { useAnnounce: () => () => {} }
    if (id === '../../i18n/index.js') return { useI18n: () => ({ t: (k) => k }) }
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

  vm.runInNewContext(liveRadarCardCode, {
    React: ReactStub,
    require: fakeRequire,
    module: mod,
    exports: mod.exports,
  })

  const { LiveRadarCard } = mod.exports
  const inst = mount(() =>
    LiveRadarCard({
      nudges,
      onSendNudge: (text, id) => retried.push({ text, id }),
    }),
  )

  // Activate YOU station to open nudge peek
  const youBtn = findElements(inst.tree, (el) => el.type === 'button' && el.props?.['data-station'] === 'you')[0]
  assert.ok(youBtn)
  youBtn.props.onClick()

  const errBadges = findElements(inst.tree, (el) => el.props?.className === 'ap-xray-badge err')
  assert.equal(errBadges.length, 1)
  assert.equal(textContent(errBadges[0]), 'autopilot.radar.xrayFailed')

  const retryBtns = findElements(inst.tree, (el) => el.props?.className === 'ap-xray-retry')
  assert.equal(retryBtns.length, 1, 'only failed nudge should render a Retry button')
  retryBtns[0].props.onClick()
  assert.deepEqual(retried, [{ text: 'Failed nudge', id: 'n1' }])
})

test('EN and JA i18n dictionaries contain all new rollback & nudge status keys', () => {
  const en = JSON.parse(fs.readFileSync(path.join(ROOT, 'apps/web/src/i18n/en.json'), 'utf8'))
  const ja = JSON.parse(fs.readFileSync(path.join(ROOT, 'apps/web/src/i18n/ja.json'), 'utf8'))
  const required = [
    'notes.loadFailed',
    'autopilot.project.loadFailed',
    'autopilot.nudge.failedToast',
    'autopilot.nudge.retry',
    'autopilot.radar.xrayFailed',
  ]
  for (const key of required) {
    assert.ok(typeof en[key] === 'string' && en[key].length > 0, `Missing EN key: ${key}`)
    assert.ok(typeof ja[key] === 'string' && ja[key].length > 0, `Missing JA key: ${key}`)
  }
})
