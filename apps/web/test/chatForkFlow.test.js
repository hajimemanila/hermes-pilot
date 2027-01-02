import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { transformWithEsbuild } from 'vite'
import { translate } from '../src/i18n/lang.js'
import * as chatForkLib from '../src/lib/chatFork.js'
import * as chatRpcScope from '../src/lib/chatRpcScope.js'

const here = import.meta.dirname
const root = path.resolve(here, '../../..')
const hookPath = path.join(root, 'apps/web/src/features/chat/useChatFork.js')

const transformed = await transformWithEsbuild(fs.readFileSync(hookPath, 'utf8'), hookPath, {
  loader: 'js',
  format: 'cjs',
})

function mountUseChatFork(overrides = {}) {
  const rpcCalls = []
  const apiCalls = []
  const notifications = []
  const loadSessionsCalls = []
  let sid = 'sid' in overrides ? overrides.sid : 'sess-orig'
  let storedSid = 'storedSid' in overrides ? overrides.storedSid : 'sess-orig'
  let title = overrides.title ?? 'Original Chat'
  let blocks = [...(overrides.blocks ?? [
    { role: 'user', text: 'First prompt', at: 1 },
    { role: 'assistant', text: 'First reply', at: 2 },
    { role: 'user', text: 'Second prompt typo', at: 3 },
    { role: 'assistant', text: 'Second reply', at: 4 },
  ])]
  let readonly = overrides.readonly ?? null
  let profile = overrides.profile ?? 'mobile'
  let storedProfile = profile
  let streaming = overrides.streaming ?? false
  let thinking = ''
  let cidSeq = 0

  const stateSlots = []
  const refSlots = []
  let stateIdx = 0
  let refIdx = 0
  let latest = null

  const fakeReact = {
    useState(init) {
      const idx = stateIdx++
      if (!(idx in stateSlots)) stateSlots[idx] = typeof init === 'function' ? init() : init
      const setter = (next) => {
        stateSlots[idx] = typeof next === 'function' ? next(stateSlots[idx]) : next
        render()
      }
      return [stateSlots[idx], setter]
    },
    useRef(init) {
      const idx = refIdx++
      if (!(idx in refSlots)) refSlots[idx] = { current: init }
      return refSlots[idx]
    },
    useCallback(fn) {
      return fn
    },
  }

  const rpc = async (method, params) => {
    rpcCalls.push({ method, params })
    if (overrides.rpc) return overrides.rpc(method, params)
    if (method === 'session.interrupt') return { ok: true }
    if (method === 'session.create') return { result: { session_id: 'sess-fork-1', stored_session_id: 'sess-fork-1' } }
    if (method === 'prompt.submit') return { result: { ok: true } }
    return { result: {} }
  }

  const fakeApi = async (url, opts) => {
    apiCalls.push({ url, opts })
    return { ok: true }
  }

  const mod = { exports: {} }
  const fakeRequire = (id) => {
    if (id === 'react') return fakeReact
    if (id.endsWith('/api.js')) return { api: fakeApi }
    if (id.endsWith('/chatRpcScope.js')) return chatRpcScope
    if (id.endsWith('/streamBatch.js')) return { nextClientBlockId: () => `cid-${++cidSeq}` }
    if (id.endsWith('/chatFork.js')) return chatForkLib
    if (id.endsWith('/haptic.js')) return { haptic: () => {} }
    if (id.endsWith('/vibe.js')) return { celebrate: () => {} }
    if (id.endsWith('/lang.js')) return { t: (k, p) => translate('en', k, p) }
    throw new Error(`Unexpected require: ${id}`)
  }

  const activeTimers = new Set()
  const useRealTimers = Boolean(overrides.useRealTimers)

  vm.runInNewContext(transformed.code, {
    require: fakeRequire,
    module: mod,
    exports: mod.exports,
    setTimeout: useRealTimers
      ? (fn, ms) => {
          const handle = globalThis.setTimeout(() => {
            activeTimers.delete(handle)
            fn()
          }, ms)
          activeTimers.add(handle)
          return handle
        }
      : (fn) => {
          fn()
          return 1
        },
    clearTimeout: useRealTimers
      ? (handle) => {
          activeTimers.delete(handle)
          globalThis.clearTimeout(handle)
        }
      : () => {},
  })

  const render = () => {
    stateIdx = 0
    refIdx = 0
    latest = mod.exports.useChatFork({
      notify: (m) => notifications.push(m),
      rpc,
      sid,
      storedSid,
      title,
      blocks,
      readonly,
      profile,
      pilotDefault: overrides.pilotDefault ?? 'mobile',
      profiles: overrides.profiles ?? ['default', 'mobile'],
      streaming,
      isWorking: overrides.isWorking ?? streaming,
      repoRef: { current: overrides.repo ?? { id: 'repo1', path: '/work/repo1' } },
      taRef: { current: { focus: () => {} } },
      setSid: (v) => { sid = v; render() },
      setStoredSid: (v) => { storedSid = v },
      setTitle: (v) => { title = v },
      setBlocks: (fn) => { blocks = typeof fn === 'function' ? fn(blocks) : fn },
      setTranscriptMeta: () => {},
      setUsage: () => {},
      setReadonly: (v) => { readonly = v },
      setProfile: (v) => { profile = v },
      setStoredProfile: (v) => { storedProfile = v },
      setStreaming: (v) => { streaming = v },
      setThinking: (v) => { thinking = v },
      setProgress: () => {},
      loadSessions: () => loadSessionsCalls.push(1),
      flushPendingDeltas: () => {},
      ...(overrides.interruptTimeoutMs !== undefined ? { interruptTimeoutMs: overrides.interruptTimeoutMs } : {}),
    })
  }

  render()
  return {
    get hook() { return latest },
    get state() { return { sid, storedSid, title, blocks, readonly, profile, storedProfile, streaming, thinking } },
    get activeTimerCount() { return activeTimers.size },
    rpcCalls,
    apiCalls,
    notifications,
    loadSessionsCalls,
  }
}

test('Edit and fork: interrupts active stream, creates session with profile+cwd, replays prior turns, records lineage', async () => {
  const h = mountUseChatFork({ streaming: true })
  h.hook.openEditFork({ role: 'user', blockIndex: 2, text: 'Second prompt typo' })
  assert.equal(h.hook.editForkDraft.draftText, 'Second prompt typo')

  h.hook.updateEditForkText('Second prompt fixed')
  const res = await h.hook.submitEditFork()

  assert.equal(res.ok, true)
  assert.deepEqual(
    h.rpcCalls.map((c) => c.method),
    ['session.interrupt', 'session.create', 'prompt.submit'],
  )
  assert.equal(h.rpcCalls[0].params.session_id, 'sess-orig')
  assert.equal(h.rpcCalls[1].params.profile, 'mobile')
  assert.equal(h.rpcCalls[1].params.cwd, '/work/repo1')
  assert.ok(h.rpcCalls[2].params.text.includes('First prompt'))
  assert.ok(h.rpcCalls[2].params.text.includes('Second prompt fixed'))

  assert.equal(h.apiCalls.length, 1)
  assert.equal(h.apiCalls[0].url, '/api/sessions/forks')
  assert.equal(h.apiCalls[0].opts.body.parentSessionId, 'sess-orig')
  assert.equal(h.apiCalls[0].opts.body.kind, 'edit')
  assert.equal(h.hook.editForkDraft, null)
  assert.equal(h.state.sid, 'sess-fork-1')
  assert.equal(h.state.blocks.filter((b) => b.role === 'user').at(-1).text, 'Second prompt fixed')
})

test('Regenerate: forks from preceding user turn and submits original prompt without altering source', async () => {
  const h = mountUseChatFork()
  const res = await h.hook.regenerateFromMenu({ role: 'assistant', blockIndex: 3, text: 'Second reply' })

  assert.equal(res.ok, true)
  assert.deepEqual(
    h.rpcCalls.map((c) => c.method),
    ['session.create', 'prompt.submit'],
  )
  assert.ok(h.rpcCalls[1].params.text.includes('First prompt'))
  assert.ok(h.rpcCalls[1].params.text.includes('Second prompt typo'))
  assert.equal(h.apiCalls[0].opts.body.kind, 'regenerate')
})

test('Fork from here on read-only session: creates writable session, shows history-only notice, seeds next prompt', async () => {
  const h = mountUseChatFork({
    sid: null,
    storedSid: null,
    readonly: { sessionId: 'local-kanban-9', title: 'Kanban Log', profile: null },
  })
  const res = await h.hook.forkFromMenu({ role: 'assistant', blockIndex: 1, text: 'First reply' })

  assert.equal(res.ok, true)
  assert.deepEqual(h.rpcCalls.map((c) => c.method), ['session.create'])
  assert.equal(h.state.readonly, null)
  assert.equal(h.state.sid, 'sess-fork-1')
  assert.equal(h.apiCalls[0].opts.body.parentSessionId, 'local-kanban-9')
  assert.ok(h.state.blocks.some((b) => b.role === 'notice' && /workspace files are unchanged/i.test(b.text)))

  // Next user prompt consumes the pending seed context once
  const seeded = h.hook.consumePendingSeed('sess-fork-1', 'Continue from here')
  assert.ok(seeded.includes('First prompt'))
  assert.ok(seeded.includes('First reply'))
  assert.ok(seeded.includes('Continue from here'))
  assert.equal(h.hook.consumePendingSeed('sess-fork-1', 'Second turn'), null)
})

test('Failure handling: preserves edited draft text and shows error notice if session.create or prompt.submit fails', async () => {
  // Case 1: session.create fails
  const h1 = mountUseChatFork({
    rpc: async (method) => {
      if (method === 'session.create') return { error: { message: 'gateway down' } }
      return { result: {} }
    },
  })
  h1.hook.openEditFork({ role: 'user', blockIndex: 2, text: 'Second prompt typo' })
  h1.hook.updateEditForkText('Carefully edited prompt')
  const r1 = await h1.hook.submitEditFork()

  assert.equal(r1.ok, false)
  assert.equal(h1.hook.editForkDraft.draftText, 'Carefully edited prompt')
  assert.match(h1.hook.editForkDraft.error, /gateway down/)
  assert.ok(h1.notifications.some((m) => /gateway down/.test(m)))

  // Case 2: prompt.submit fails after session.create succeeds
  const h2 = mountUseChatFork({
    rpc: async (method) => {
      if (method === 'session.create') return { result: { session_id: 'sess-fork-2' } }
      if (method === 'prompt.submit') return { error: { message: 'quota exceeded' } }
      return { result: {} }
    },
  })
  h2.hook.openEditFork({ role: 'user', blockIndex: 2, text: 'Second prompt typo' })
  h2.hook.updateEditForkText('Another careful edit')
  const r2 = await h2.hook.submitEditFork()

  assert.equal(r2.ok, false)
  assert.equal(h2.hook.editForkDraft.draftText, 'Another careful edit')
  assert.match(h2.hook.editForkDraft.error, /quota exceeded/)
  assert.ok(h2.notifications.some((m) => /quota exceeded/.test(m)))
})

test('Interrupt timeout: recovers via short timeout, continues fork, clears timer, and releases forkBusy', async () => {
  const h = mountUseChatFork({
    streaming: true,
    useRealTimers: true,
    interruptTimeoutMs: 25,
    rpc: async (method) => {
      if (method === 'session.interrupt') {
        // Simulate an unresponsive gateway that never answers interrupt
        return new Promise(() => {})
      }
      if (method === 'session.create') {
        return { result: { session_id: 'sess-fork-timeout', stored_session_id: 'sess-fork-timeout' } }
      }
      if (method === 'prompt.submit') return { result: { ok: true } }
      return { result: {} }
    },
  })

  h.hook.openEditFork({ role: 'user', blockIndex: 2, text: 'Second prompt typo' })
  h.hook.updateEditForkText('Recovered after interrupt timeout')
  const res = await h.hook.submitEditFork()

  assert.equal(res.ok, true)
  assert.equal(res.sid, 'sess-fork-timeout')
  assert.deepEqual(
    h.rpcCalls.map((c) => c.method),
    ['session.interrupt', 'session.create', 'prompt.submit'],
  )
  assert.equal(h.hook.forkBusy, false)
  assert.equal(h.hook.editForkDraft, null)
  assert.equal(h.activeTimerCount, 0)
})

test('Failed prompt.submit retry: reuses created fork session and original snapshot without duplicating session.create', async () => {
  let submitAttempt = 0
  let createCount = 0
  const h = mountUseChatFork({
    rpc: async (method) => {
      if (method === 'session.create') {
        createCount += 1
        return { result: { session_id: `sess-fork-retry-${createCount}`, stored_session_id: `sess-fork-retry-${createCount}` } }
      }
      if (method === 'prompt.submit') {
        submitAttempt += 1
        if (submitAttempt === 1) return { error: { message: 'temporary overload' } }
        return { result: { ok: true } }
      }
      return { result: {} }
    },
  })

  h.hook.openEditFork({ role: 'user', blockIndex: 2, text: 'Second prompt typo' })
  h.hook.updateEditForkText('First attempt edit')
  const r1 = await h.hook.submitEditFork()

  assert.equal(r1.ok, false)
  assert.equal(createCount, 1)
  assert.equal(h.state.sid, 'sess-fork-retry-1')
  assert.equal(h.hook.forkBusy, false)
  assert.equal(h.hook.editForkDraft.draftText, 'First attempt edit')

  // Refine draft and retry from the open sheet: must reuse sess-fork-retry-1 and retained [First prompt, First reply]
  h.hook.updateEditForkText('Second attempt refined edit')
  const r2 = await h.hook.submitEditFork()

  assert.equal(r2.ok, true)
  assert.equal(r2.sid, 'sess-fork-retry-1')
  assert.equal(createCount, 1)
  assert.equal(h.apiCalls.length, 1)
  assert.deepEqual(
    h.rpcCalls.map((c) => c.method),
    ['session.create', 'prompt.submit', 'prompt.submit'],
  )
  const retrySubmit = h.rpcCalls[2]
  assert.equal(retrySubmit.params.session_id, 'sess-fork-retry-1')
  assert.ok(retrySubmit.params.text.includes('First prompt'))
  assert.ok(retrySubmit.params.text.includes('First reply'))
  assert.ok(retrySubmit.params.text.includes('Second attempt refined edit'))
  assert.ok(!retrySubmit.params.text.includes('First attempt edit'))
  assert.equal(h.hook.editForkDraft, null)
  assert.equal(h.hook.forkBusy, false)
})
