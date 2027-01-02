import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import vm from 'node:vm'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { transformWithEsbuild } from 'vite'
import {
  DEFAULT_TOAST_MS,
  UNDO_EXTENDED_MS,
  UNDO_EXTEND_MS,
  UNDO_MAX_EXTENSIONS,
  UNDO_TIMING_KEY,
  UNDO_TOAST_MS,
  createUndoQueue,
  getUndoTiming,
  normalizeToast,
  normalizeUndoTiming,
  onUndoTimingChange,
  resolveResetTargets,
  resolveUndoDelayMs,
  restoreAtIndex,
  setUndoTiming,
} from '../src/lib/undoCommit.js'
import { createMemoryStorage } from '../src/lib/safeStorage.js'

const ROOT = resolve(import.meta.dirname, '../../..')
const read = (rel) => readFileSync(resolve(ROOT, rel), 'utf8')

test('normalizeToast keeps string-only calls at 2600ms and defaults actionable toasts to 5000ms', () => {
  const plain = normalizeToast('Saved')
  assert.equal(plain.msg, 'Saved')
  assert.equal(plain.action, null)
  assert.equal(plain.durationMs, DEFAULT_TOAST_MS)
  assert.equal(plain.durationMs, 2600)

  const undo = () => {}
  const actionable = normalizeToast('Snippet removed', { action: { label: 'Undo', onClick: undo } })
  assert.equal(actionable.msg, 'Snippet removed')
  assert.equal(actionable.action?.label, 'Undo')
  assert.equal(actionable.action?.onClick, undo)
  assert.equal(actionable.durationMs, UNDO_TOAST_MS)
  assert.equal(actionable.durationMs, 5000)

  const customDuration = normalizeToast('Custom', { durationMs: 3200 })
  assert.equal(customDuration.durationMs, 3200)
})

test('resolveResetTargets maps chat, term, and both scopes to exact endpoints', () => {
  assert.deepEqual(resolveResetTargets('chat'), {
    scope: 'chat',
    resetChat: true,
    resetTerm: false,
    endpoints: ['/api/snippets'],
  })
  assert.deepEqual(resolveResetTargets('term'), {
    scope: 'term',
    resetChat: false,
    resetTerm: true,
    endpoints: ['/api/snippets/term'],
  })
  assert.deepEqual(resolveResetTargets('both'), {
    scope: 'both',
    resetChat: true,
    resetTerm: true,
    endpoints: ['/api/snippets', '/api/snippets/term'],
  })
})

test('restoreAtIndex re-inserts removed item at original index without duplicating', () => {
  const initial = [{ id: 'a' }, { id: 'c' }]
  const restored = restoreAtIndex(initial, { id: 'b' }, 1, (x) => x.id === 'b')
  assert.deepEqual(restored, [{ id: 'a' }, { id: 'b' }, { id: 'c' }])

  const deduped = restoreAtIndex(restored, { id: 'b' }, 1, (x) => x.id === 'b')
  assert.equal(deduped, restored)
})

test('createUndoQueue cancels pending commit on undo and calls rollback with zero commits', async () => {
  const queue = createUndoQueue({ delayMs: 40 })
  let committed = 0
  let rolledBack = 0

  const handle = queue.schedule({
    commit: async () => {
      committed += 1
      return 'ok'
    },
    rollback: () => {
      rolledBack += 1
    },
  })

  assert.equal(queue.hasPending(), true)
  assert.equal(handle.cancel(), true)
  assert.equal(queue.hasPending(), false)
  assert.equal(rolledBack, 1)

  await new Promise((r) => setTimeout(r, 70))
  assert.equal(committed, 0)
  // Second cancel is a no-op
  assert.equal(handle.cancel(), false)
  assert.equal(rolledBack, 1)
})

test('createUndoQueue commits after delay expires and passes isLatest=true', async () => {
  const queue = createUndoQueue({ delayMs: 25 })
  const events = []

  queue.schedule({
    commit: async () => {
      events.push('commit')
      return { ok: true }
    },
    rollback: () => events.push('rollback'),
    onSuccess: (res, meta) => events.push({ success: res, meta }),
    onError: (e) => events.push({ error: e.message }),
  })

  await new Promise((r) => setTimeout(r, 60))
  assert.equal(queue.hasPending(), false)
  assert.deepEqual(events, ['commit', { success: { ok: true }, meta: { isLatest: true } }])
})

test('createUndoQueue flushes previous pending item immediately and sequentially when a second removal is scheduled', async () => {
  const queue = createUndoQueue({ delayMs: 60 })
  const order = []

  queue.schedule({
    commit: async () => {
      order.push('start-1')
      await new Promise((r) => setTimeout(r, 15))
      order.push('end-1')
      return 'res-1'
    },
    onSuccess: (_res, { isLatest }) => order.push(`success-1:${isLatest}`),
  })

  const second = queue.schedule({
    commit: async () => {
      order.push('start-2')
      return 'res-2'
    },
    rollback: () => order.push('rollback-2'),
    onSuccess: (_res, { isLatest }) => order.push(`success-2:${isLatest}`),
  })

  // Undo second while first was flushed
  assert.equal(second.cancel(), true)
  await queue.flush()
  assert.deepEqual(order, ['rollback-2', 'start-1', 'end-1', 'success-1:false'])
})

test('createUndoQueue flushes immediately on leave/unmount and rolls back with error callback on API failure', async () => {
  const queue = createUndoQueue({ delayMs: 500 })
  const events = []

  queue.schedule({
    commit: async () => {
      events.push('commit')
      throw new Error('Bridge unreachable')
    },
    rollback: () => events.push('rollback'),
    onError: (err) => events.push(`error:${err.message}`),
  })

  assert.equal(queue.hasPending(), true)
  await queue.flush()
  assert.equal(queue.hasPending(), false)
  assert.deepEqual(events, ['commit', 'rollback', 'error:Bridge unreachable'])
})

test('SettingsPane, SnippetsResetPanel, App, and i18n satisfy reset guard and accessible undo toast contracts', () => {
  const settings = read('apps/web/src/features/SettingsPane.jsx')
  const panel = read('apps/web/src/features/SnippetsResetPanel.jsx')
  const app = read('apps/web/src/App.jsx')
  const en = JSON.parse(read('apps/web/src/i18n/en.json'))
  const ja = JSON.parse(read('apps/web/src/i18n/ja.json'))

  // Header Reset button toggles disclosure instead of calling resetDefaults directly
  assert.ok(!settings.includes('onClick={resetDefaults}'), 'Header button must not invoke resetDefaults directly')
  assert.match(settings, /aria-expanded=\{resetOpen\}/)
  assert.ok(settings.includes('<SnippetsResetPanel'))

  // Reset panel reuses HoldButton and ToggleChipGroup/ToggleChip
  assert.ok(panel.includes('<HoldButton'))
  assert.ok(panel.includes('tone="danger"'))
  assert.ok(panel.includes('ms={1500}'))
  assert.ok(panel.includes('<ToggleChipGroup'))
  assert.ok(panel.includes('<ToggleChip'))

  // App.jsx delegates actionable toasts to ActionToast and keeps non-actionable toasts aria-hidden
  const ui = read('apps/web/src/components/Ui.jsx')
  assert.ok(app.includes('<ActionToast'))
  assert.ok(app.includes('aria-hidden="true"'))
  assert.match(ui, /export function ActionToast\s*\(/)
  assert.match(ui, /className="toast-action"/)

  // Both en.json and ja.json contain all new keys, and ja.json uses ターミナル (not 端末)
  const keys = [
    'common.undo',
    'common.extendTime',
    'common.extendTimeLabel',
    'common.commitAction',
    'toast.undoTimedAnnouncement',
    'toast.undoManualAnnouncement',
    'toast.extendedAnnouncement',
    'settings.undoTiming',
    'settings.undoTimingDefault',
    'settings.undoTimingExtended',
    'settings.undoTimingManual',
    'settings.undoTimingHint',
    'settings.snippetResetScope',
    'settings.snippetResetScopeBoth',
    'settings.snippetResetHoldChat',
    'settings.snippetResetHoldTerm',
    'settings.snippetResetHoldBoth',
    'settings.snippetResetHoldSub',
    'settings.snippetResetChatDone',
    'settings.snippetResetTermDone',
    'settings.snippetRemoved',
    'settings.repoHidden',
    'settings.scanDirRemoved',
  ]
  for (const key of keys) {
    assert.ok(key in en && en[key].length > 0, `Missing en.json key: ${key}`)
    assert.ok(key in ja && ja[key].length > 0, `Missing ja.json key: ${key}`)
  }
  assert.match(ja['settings.snippetResetHoldTerm'], /ターミナル/)
  assert.ok(!ja['settings.snippetResetHoldTerm'].includes('端末'))
  assert.match(ja['settings.snippetResetTermDone'], /ターミナル/)
  assert.ok(!ja['settings.snippetResetTermDone'].includes('端末'))
})

test('normalizeToast supports manual mode (durationMs: null) for actionable toasts while keeping non-actionable toasts at 2600ms', () => {
  const manual = normalizeToast('Snippet removed', {
    durationMs: null,
    action: { label: 'Undo', onClick: () => {} },
    announcement: 'Custom announcement',
  })
  assert.equal(manual.durationMs, null)
  assert.equal(manual.announcement, 'Custom announcement')
  assert.equal(manual.autoFocus, true)

  // Non-actionable toast ignores durationMs: null and stays at DEFAULT_TOAST_MS
  const plainNull = normalizeToast('Saved', { durationMs: null })
  assert.equal(plainNull.durationMs, DEFAULT_TOAST_MS)
})

test('undo timing preference persists in storage, normalizes values, and resolves WCAG G180/G198 delays', () => {
  const storage = createMemoryStorage()
  assert.equal(getUndoTiming(storage), 'default')
  assert.equal(resolveUndoDelayMs('default'), UNDO_TOAST_MS)
  assert.equal(resolveUndoDelayMs('extended'), UNDO_EXTENDED_MS)
  assert.equal(UNDO_EXTENDED_MS, 50000)
  assert.equal(resolveUndoDelayMs('manual'), null)
  assert.equal(normalizeUndoTiming('invalid'), null)

  const seen = []
  const unsub = onUndoTimingChange((m) => seen.push(m))
  try {
    assert.equal(setUndoTiming('extended', storage), 'extended')
    assert.equal(storage.getItem(UNDO_TIMING_KEY), 'extended')
    assert.equal(getUndoTiming(storage), 'extended')

    assert.equal(setUndoTiming('manual', storage), 'manual')
    assert.equal(storage.getItem(UNDO_TIMING_KEY), 'manual')
    assert.equal(getUndoTiming(storage), 'manual')
    assert.deepEqual(seen, ['extended', 'manual'])
  } finally {
    unsub()
  }
})

test('createUndoQueue pause() freezes timer and resume() continues until commit', async () => {
  const queue = createUndoQueue({ delayMs: 45 })
  let committed = 0

  const handle = queue.schedule({
    commit: async () => {
      committed += 1
    },
  })

  await new Promise((r) => setTimeout(r, 15))
  assert.equal(handle.pause(), true)
  assert.equal(handle.pause(), false, 'pausing twice is a no-op')
  assert.equal(queue.getState().paused, true)

  // Wait longer than the original 45ms window while paused; commit must NOT fire
  await new Promise((r) => setTimeout(r, 80))
  assert.equal(committed, 0)
  assert.equal(queue.hasPending(), true)

  assert.equal(handle.resume(), true)
  assert.equal(queue.getState().paused, false)
  await new Promise((r) => setTimeout(r, 70))
  assert.equal(committed, 1)
  assert.equal(queue.hasPending(), false)
})

test('createUndoQueue extend() adds time up to 10 extensions and preserves extended time when paused', async () => {
  assert.equal(UNDO_EXTEND_MS, 20000)
  assert.equal(UNDO_MAX_EXTENSIONS, 10)
  const queue = createUndoQueue({ delayMs: 40, maxExtensions: UNDO_MAX_EXTENSIONS })
  let committed = 0

  const handle = queue.schedule({
    commit: async () => {
      committed += 1
    },
  })

  assert.equal(handle.pause(), true)
  for (let i = 1; i <= 10; i += 1) {
    const res = handle.extend(20)
    assert.equal(res.extended, true)
    assert.equal(res.extensionsUsed, i)
    assert.equal(res.maxExtensions, 10)
  }
  const blocked = handle.extend(20)
  assert.equal(blocked.extended, false)
  assert.equal(blocked.extensionsUsed, 10)
  assert.equal(queue.getState().canExtend, false)
  assert.equal(committed, 0)

  handle.cancel()
  assert.equal(queue.hasPending(), false)
})

test('createUndoQueue supports non-expiring manual mode (delayMs: null) with sequential flush and error rollback', async () => {
  const queue = createUndoQueue({ delayMs: null })
  const events = []

  const first = queue.schedule({
    commit: async () => {
      events.push('commit-1')
    },
    rollback: () => events.push('rollback-1'),
  })

  assert.equal(queue.hasPending(), true)
  assert.equal(first.getState().manual, true)
  assert.equal(first.getState().remainingMs, null)
  assert.equal(first.pause(), false)
  assert.equal(first.extend().extended, false)

  // Stays pending with no auto-commit
  await new Promise((r) => setTimeout(r, 60))
  assert.equal(queue.hasPending(), true)
  assert.deepEqual(events, [])

  // Scheduling a second item flushes the first sequentially, and error rolls back the second
  queue.schedule({
    delayMs: null,
    commit: async () => {
      events.push('commit-2')
      throw new Error('Failed')
    },
    rollback: () => events.push('rollback-2'),
    onError: (err) => events.push(`error:${err.message}`),
  })

  await queue.flush()
  assert.equal(queue.hasPending(), false)
  assert.deepEqual(events, ['commit-1', 'commit-2', 'rollback-2', 'error:Failed'])
})

test('SettingsPane wires Undo timing ToggleChipGroup and focus management into all three deletion flows', () => {
  const settings = read('apps/web/src/features/SettingsPane.jsx')
  assert.ok(settings.includes('UNDO_TIMING_CHOICES'))
  assert.ok(settings.includes("label={t('settings.undoTiming')}"))
  assert.ok(settings.includes('setUndoTiming(o.value)'))
  assert.ok(settings.includes('useListRemovalFocus()'))
  assert.ok(settings.includes('resolveRemovalFocusTarget('))
  assert.ok(settings.includes('customFocus.registerItem('))
  assert.ok(settings.includes('repoFocus.registerItem('))
  assert.ok(settings.includes('scanDirFocus.registerItem('))
  assert.ok(settings.includes('customFocus.fallbackRef'))
  assert.ok(settings.includes('repoFocus.fallbackRef'))
  assert.ok(settings.includes('scanDirFocus.fallbackRef'))
  assert.ok(settings.includes('timerControl: handle'))
})

async function loadUiModule() {
  const fullPath = resolve(ROOT, 'apps/web/src/components/Ui.jsx')
  const src = readFileSync(fullPath, 'utf8')
  const { code } = await transformWithEsbuild(src, fullPath, {
    loader: 'jsx',
    format: 'cjs',
    jsx: 'transform',
  })
  const module = { exports: {} }
  vm.runInNewContext(code, {
    React,
    require: (id) => {
      if (id === 'react') return React
      if (id === 'react-dom') return { createPortal: (el) => el }
      if (id === '../i18n/index.js') return { useI18n: () => ({ t: (k) => k }) }
      return {}
    },
    module,
    exports: module.exports,
    setTimeout,
    clearTimeout,
  })
  return module.exports
}

test('resolveRemovalFocusTarget picks next item, previous item when removing last, or null when list empties', async () => {
  const ui = await loadUiModule()
  assert.equal(ui.resolveRemovalFocusTarget(['a', 'b', 'c'], 0), 'b')
  assert.equal(ui.resolveRemovalFocusTarget(['a', 'b', 'c'], 1), 'c')
  assert.equal(ui.resolveRemovalFocusTarget(['a', 'b', 'c'], 2), 'b')
  assert.equal(ui.resolveRemovalFocusTarget(['only'], 0), null)
  assert.equal(ui.resolveRemovalFocusTarget([], 0), null)
})

test('ActionToast renders plain role=region without aria-live, shows Extend when timed and Commit when manual', async () => {
  const ui = await loadUiModule()
  const timedHtml = renderToStaticMarkup(
    React.createElement(ui.ActionToast, {
      toast: { msg: 'Snippet removed', action: { label: 'Undo', onClick: () => {} }, durationMs: 5000 },
      className: 'settings',
      isManual: false,
      canExtend: true,
      extendLabel: '+20s',
      onAction: () => {},
      onExtend: () => {},
      onCommit: () => {},
    }),
  )
  assert.match(timedHtml, /role="region"/)
  assert.match(timedHtml, /aria-label="Snippet removed"/)
  assert.ok(!timedHtml.includes('aria-live'), 'ActionToast must not include aria-live')
  assert.ok(timedHtml.includes('>Undo<'))
  assert.ok(timedHtml.includes('>+20s<'))
  assert.ok(!timedHtml.includes('>common.commitAction<'))

  const manualHtml = renderToStaticMarkup(
    React.createElement(ui.ActionToast, {
      toast: { msg: 'Repository hidden', action: { label: 'Undo', onClick: () => {} }, durationMs: null },
      className: 'settings',
      isManual: true,
      commitLabel: 'Commit',
      onAction: () => {},
      onExtend: () => {},
      onCommit: () => {},
    }),
  )
  assert.match(manualHtml, /role="region"/)
  assert.ok(!manualHtml.includes('aria-live'))
  assert.ok(manualHtml.includes('>Undo<'))
  assert.ok(manualHtml.includes('>Commit<'))
  assert.ok(!manualHtml.includes('>+20s<'))
})

test('ActionToast pauses on focus/hover, ignores internal relatedTarget blur, resumes on external blur, and commits on Escape', async () => {
  const fullPath = resolve(ROOT, 'apps/web/src/components/Ui.jsx')
  const src = readFileSync(fullPath, 'utf8')
  const { code } = await transformWithEsbuild(src, fullPath, {
    loader: 'jsx',
    format: 'cjs',
    jsx: 'transform',
  })
  const refs = []
  const fakeReact = {
    createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    forwardRef: (fn) => fn,
    createContext: (v) => ({ Provider: () => null, _v: v }),
    useContext: (c) => c?._v,
    useId: () => 'id-1',
    useState: (init) => [typeof init === 'function' ? init() : init, () => {}],
    useCallback: (fn) => fn,
    useEffect: () => {},
    useRef: (init) => {
      const r = { current: init }
      refs.push(r)
      return r
    },
  }
  const module = { exports: {} }
  vm.runInNewContext(code, {
    React: fakeReact,
    require: (id) => {
      if (id === 'react') return fakeReact
      if (id === 'react-dom') return { createPortal: (el) => el }
      if (id === '../i18n/index.js') return { useI18n: () => ({ t: (k) => k }) }
      return {}
    },
    module,
    exports: module.exports,
  })

  const events = []
  const el = module.exports.ActionToast({
    toast: { msg: 'Scan folder removed', action: { label: 'Undo', onClick: () => {} }, durationMs: 5000 },
    isManual: false,
    canExtend: true,
    onPause: () => events.push('pause'),
    onResume: () => events.push('resume'),
    onCommit: () => events.push('commit'),
  })

  const innerBtn = { id: 'extend-btn' }
  const outerEl = { id: 'outside' }
  const container = { contains: (target) => target === innerBtn }

  el.props.onFocus()
  // Moving focus between Undo and Extend inside the toast must NOT resume the timer
  el.props.onBlur({ currentTarget: container, relatedTarget: innerBtn })
  assert.deepEqual(events, ['pause'])

  // Moving focus outside the toast resumes the timer
  el.props.onBlur({ currentTarget: container, relatedTarget: outerEl })
  assert.deepEqual(events, ['pause', 'resume'])

  // Hovering pauses and leaving resumes; if both hovering and focused, leaving mouse does NOT resume
  el.props.onMouseEnter()
  el.props.onFocus()
  el.props.onMouseLeave()
  assert.deepEqual(events, ['pause', 'resume', 'pause', 'pause'])
  el.props.onBlur({ currentTarget: container, relatedTarget: outerEl })
  assert.deepEqual(events, ['pause', 'resume', 'pause', 'pause', 'resume'])

  // Escape triggers onCommit
  let prevented = false
  el.props.onKeyDown({ key: 'Escape', preventDefault: () => { prevented = true } })
  assert.equal(prevented, true)
  assert.equal(events.at(-1), 'commit')
})

async function createActionToastHarness() {
  const fullPath = resolve(ROOT, 'apps/web/src/components/Ui.jsx')
  const src = readFileSync(fullPath, 'utf8')
  const { code } = await transformWithEsbuild(src, fullPath, {
    loader: 'jsx',
    format: 'cjs',
    jsx: 'transform',
  })
  const effects = []
  const fakeReact = {
    createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    forwardRef: (fn) => fn,
    createContext: (v) => ({ Provider: () => null, _v: v }),
    useContext: (c) => c?._v,
    useId: () => 'id-1',
    useState: (init) => [typeof init === 'function' ? init() : init, () => {}],
    useCallback: (fn) => fn,
    useEffect: (fn) => {
      effects.push(fn)
    },
    useRef: (init) => ({ current: init }),
  }
  const module = { exports: {} }
  vm.runInNewContext(code, {
    React: fakeReact,
    require: (id) => {
      if (id === 'react') return fakeReact
      if (id === 'react-dom') return { createPortal: (el) => el }
      if (id === '../i18n/index.js') return { useI18n: () => ({ t: (k) => k }) }
      return {}
    },
    module,
    exports: module.exports,
  })
  return { ActionToast: module.exports.ActionToast, effects }
}

function findButtonByClass(node, cls) {
  if (!node || typeof node !== 'object') return null
  if (node.type === 'button' && String(node.props?.className || '').split(/\s+/).includes(cls)) return node
  for (const ch of node.children || []) {
    const found = findButtonByClass(ch, cls)
    if (found) return found
  }
  return null
}

test('ActionToast initial programmatic auto-focus does not pause undo timer and lets deferred deletion commit', async () => {
  const { ActionToast, effects } = await createActionToastHarness()
  const queue = createUndoQueue({ delayMs: 45 })
  let committed = 0
  let pauseCalls = 0
  let focusCalls = 0

  const handle = queue.schedule({
    commit: async () => {
      committed += 1
    },
  })

  const el = ActionToast({
    toast: { msg: 'Snippet removed', action: { label: 'Undo', onClick: () => {} }, durationMs: 45, at: 1 },
    isManual: false,
    canExtend: true,
    onPause: () => {
      pauseCalls += 1
      handle.pause()
    },
    onResume: () => handle.resume(),
    onCommit: () => handle.flush(),
  })

  // Attach mock Undo button whose focus() synchronously fires onFocus (as in real DOM)
  const undoBtnNode = findButtonByClass(el, 'toast-action')
  assert.ok(undoBtnNode?.props?.ref, 'Undo button ref should be attached')
  undoBtnNode.props.ref.current = {
    focus: () => {
      focusCalls += 1
      el.props.onFocus()
    },
  }

  for (const runEffect of effects) runEffect()

  assert.equal(focusCalls, 1, 'initial auto-focus should focus the Undo button')
  assert.equal(pauseCalls, 0, 'initial auto-focus must not call onPause')
  assert.equal(queue.getState().paused, false, 'undo queue must stay running after initial auto-focus')

  await new Promise((r) => setTimeout(r, 80))
  assert.equal(committed, 1, 'deferred deletion must commit automatically when left idle')
  assert.equal(queue.hasPending(), false)
})

test('ActionToast still pauses on hover, internal Tab focus move, and manual re-focus after initial auto-focus, then resumes on exit', async () => {
  // 1) Hover pause & resume after initial auto-focus
  {
    const { ActionToast, effects } = await createActionToastHarness()
    const queue = createUndoQueue({ delayMs: 45 })
    let committed = 0
    const handle = queue.schedule({ commit: async () => { committed += 1 } })

    const el = ActionToast({
      toast: { msg: 'Repo hidden', action: { label: 'Undo', onClick: () => {} }, durationMs: 45, at: 2 },
      isManual: false,
      canExtend: true,
      onPause: () => handle.pause(),
      onResume: () => handle.resume(),
      onCommit: () => handle.flush(),
    })
    const undoBtnNode = findButtonByClass(el, 'toast-action')
    undoBtnNode.props.ref.current = { focus: () => el.props.onFocus() }
    for (const runEffect of effects) runEffect()

    assert.equal(queue.getState().paused, false)
    el.props.onMouseEnter()
    assert.equal(queue.getState().paused, true, 'hovering after auto-focus must pause the timer')
    await new Promise((r) => setTimeout(r, 75))
    assert.equal(committed, 0, 'timer must remain paused while hovered')

    el.props.onMouseLeave()
    assert.equal(queue.getState().paused, false, 'leaving hover after auto-focus must resume the timer')
    await new Promise((r) => setTimeout(r, 75))
    assert.equal(committed, 1, 'timer must commit after mouse leaves')
  }

  // 2) Internal Tab move (Undo -> +20s) pauses, external blur resumes
  {
    const { ActionToast, effects } = await createActionToastHarness()
    const queue = createUndoQueue({ delayMs: 45 })
    let committed = 0
    const handle = queue.schedule({ commit: async () => { committed += 1 } })

    const el = ActionToast({
      toast: { msg: 'Scan folder removed', action: { label: 'Undo', onClick: () => {} }, durationMs: 45, at: 3 },
      isManual: false,
      canExtend: true,
      onPause: () => handle.pause(),
      onResume: () => handle.resume(),
      onCommit: () => handle.flush(),
    })
    const undoBtnNode = findButtonByClass(el, 'toast-action')
    undoBtnNode.props.ref.current = { focus: () => el.props.onFocus() }
    for (const runEffect of effects) runEffect()

    const extendBtn = { id: 'extend-btn' }
    const outsideEl = { id: 'outside' }
    const container = { contains: (target) => target === extendBtn }

    // User presses Tab from auto-focused Undo to +20s inside the toast
    el.props.onBlur({ currentTarget: container, relatedTarget: extendBtn })
    el.props.onFocus()
    assert.equal(queue.getState().paused, true, 'Tabbing to another button inside toast must pause timer')
    await new Promise((r) => setTimeout(r, 75))
    assert.equal(committed, 0, 'timer must stay paused while user focuses +20s')

    // User Tabs out of the toast
    el.props.onBlur({ currentTarget: container, relatedTarget: outsideEl })
    assert.equal(queue.getState().paused, false, 'blurring outside toast must resume timer')
    await new Promise((r) => setTimeout(r, 75))
    assert.equal(committed, 1, 'timer must commit after focus leaves toast')
  }

  // 3) Manual focus from outside pauses, and external blur resumes
  {
    const { ActionToast, effects } = await createActionToastHarness()
    const queue = createUndoQueue({ delayMs: 45 })
    let committed = 0
    let resumeCalls = 0
    const handle = queue.schedule({ commit: async () => { committed += 1 } })

    const el = ActionToast({
      toast: { msg: 'Snippet removed', action: { label: 'Undo', onClick: () => {} }, durationMs: 45, at: 4 },
      isManual: false,
      canExtend: true,
      onPause: () => handle.pause(),
      onResume: () => {
        resumeCalls += 1
        handle.resume()
      },
      onCommit: () => handle.flush(),
    })
    const undoBtnNode = findButtonByClass(el, 'toast-action')
    undoBtnNode.props.ref.current = { focus: () => el.props.onFocus() }
    for (const runEffect of effects) runEffect()

    const outsideEl = { id: 'outside' }
    const container = { contains: () => false }

    // Blur away from auto-focused Undo without ever pausing -> should not spuriously call onResume
    el.props.onBlur({ currentTarget: container, relatedTarget: outsideEl })
    assert.equal(resumeCalls, 0)

    // User manually tabs back into toast -> pauses
    el.props.onFocus()
    assert.equal(queue.getState().paused, true, 'manual focus from outside must pause timer')
    await new Promise((r) => setTimeout(r, 75))
    assert.equal(committed, 0)

    // User tabs out -> resumes and commits
    el.props.onBlur({ currentTarget: container, relatedTarget: outsideEl })
    assert.equal(resumeCalls, 1)
    assert.equal(queue.getState().paused, false)
    await new Promise((r) => setTimeout(r, 75))
    assert.equal(committed, 1)
  }
})
