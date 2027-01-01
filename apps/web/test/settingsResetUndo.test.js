import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  DEFAULT_TOAST_MS,
  UNDO_TOAST_MS,
  createUndoQueue,
  normalizeToast,
  resolveResetTargets,
  restoreAtIndex,
} from '../src/lib/undoCommit.js'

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

  // App.jsx removes aria-hidden when toast has an action button
  assert.match(app, /aria-hidden=\{toast\.action \? undefined : 'true'\}/)
  assert.match(app, /className="toast-action"/)

  // Both en.json and ja.json contain all new keys, and ja.json uses ターミナル (not 端末)
  const keys = [
    'common.undo',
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
