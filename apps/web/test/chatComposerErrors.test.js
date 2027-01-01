/**
 * Unit tests for `useChatComposer` error handling:
 * - Restores unsent draft text (with `fitComposer` resize) and attachments on
 *   `session.create`, `stageAttachments`, and `prompt.submit` failures.
 * - Removes the orphaned empty `open: true` assistant bubble by `_cid` before
 *   appending the notice block.
 * - Suppresses `haptic('action')` and `celebrate('send')` on failed sends.
 * - Preserves `override` sends, newly typed drafts, and `objectUrlsRef` preview URLs.
 * - Reports `session.interrupt` RPC errors via `chat.interruptFailed` without
 *   clearing `streaming` or notifying `chat.interrupted`.
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { transformWithEsbuild } from 'vite'
import { translate } from '../src/i18n/lang.js'
import { needsResume } from '../src/lib/chatRpcScope.js'

const here = import.meta.dirname
const root = path.resolve(here, '../../..')
const composerPath = path.join(root, 'apps/web/src/features/chat/useChatComposer.js')

const transformed = await transformWithEsbuild(fs.readFileSync(composerPath, 'utf8'), composerPath, {
  loader: 'js',
  format: 'cjs',
})

function depsChanged(prev, next) {
  if (!prev || !next || prev.length !== next.length) return true
  for (let i = 0; i < prev.length; i += 1) {
    if (!Object.is(prev[i], next[i])) return true
  }
  return false
}

/**
 * Mounts `useChatComposer` in an isolated VM with a minimal React hook runner
 * and spies for external side effects (`haptic`, `celebrate`, `fitComposer`, etc.).
 */
function mountComposer(overrides = {}) {
  const spies = {
    haptics: [],
    celebrations: [],
    fitCalls: [],
    revokedUrls: [],
    notifications: [],
    streamingCalls: [],
    thinkingCalls: [],
    sidCalls: [],
    storedSidCalls: [],
    storedProfileCalls: [],
    titleCalls: [],
    pendingRepoCalls: [],
    rafQueue: [],
  }

  let cidSeq = 0
  let blocks = [...(overrides.initialBlocks ?? [])]
  let streaming = overrides.streaming ?? false
  let sid = 'sid' in overrides ? overrides.sid : 'sess-1'

  const setBlocks = (fn) => {
    blocks = typeof fn === 'function' ? fn(blocks) : fn
  }
  const setStreaming = (v) => {
    streaming = v
    spies.streamingCalls.push(v)
  }
  const setThinking = (v) => {
    spies.thinkingCalls.push(v)
  }
  const notify = (msg) => {
    spies.notifications.push(msg)
  }

  const hooks = []
  let hookCursor = 0
  let lastResult = null

  const fakeReact = {
    useState(initial) {
      const idx = hookCursor++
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
      const idx = hookCursor++
      if (hooks.length <= idx) {
        hooks.push({ current: initial })
      }
      return hooks[idx]
    },
    useCallback(fn, deps) {
      const idx = hookCursor++
      if (hooks.length <= idx || depsChanged(hooks[idx].deps, deps)) {
        hooks[idx] = { value: fn, deps }
      }
      return hooks[idx].value
    },
    useEffect() {
      const idx = hookCursor++
      if (hooks.length <= idx) {
        hooks.push({ effect: true })
      }
    },
  }

  class FakeFileReader {
    readAsDataURL(file) {
      queueMicrotask(() => {
        if (file?.failRead) {
          this.onerror?.(new Error('read error'))
        } else {
          this.result = `data:${file?.type || 'application/octet-stream'};base64,QUJD`
          this.onload?.()
        }
      })
    }
  }

  const fakeRequire = (id) => {
    if (id === 'react') return fakeReact
    if (id === '../../lib/repoPicker.js') {
      return { writePendingRepo: (...args) => spies.pendingRepoCalls.push(args) }
    }
    if (id === '../../lib/chatRpcScope.js') {
      return {
        newSubmissionId: () => 'sub-1',
        needsResume,
        bindSessionProfile: () => {},
      }
    }
    if (id === '../../lib/haptic.js') {
      return { haptic: (kind) => spies.haptics.push(kind) }
    }
    if (id === '../../lib/vibe.js') {
      return { celebrate: (kind, opts) => spies.celebrations.push({ kind, opts }) }
    }
    if (id === '../../i18n/lang.js') {
      return { t: (key, vars) => translate('en', key, vars) }
    }
    if (id === './ChatParts.jsx') {
      return { fitComposer: (el) => spies.fitCalls.push(el) }
    }
    if (id === '../../lib/streamBatch.js') {
      return { nextClientBlockId: () => `cid-${++cidSeq}` }
    }
    throw new Error(`Unexpected require in test: ${id}`)
  }

  const module = { exports: {} }
  const sandbox = {
    require: fakeRequire,
    module,
    exports: module.exports,
    FileReader: FakeFileReader,
    URL: {
      createObjectURL: () => 'blob:mock-preview',
      revokeObjectURL: (url) => spies.revokedUrls.push(url),
    },
    requestAnimationFrame: (cb) => {
      spies.rafQueue.push(cb)
      return spies.rafQueue.length
    },
    Date,
    Set,
    Promise,
    Error,
    String,
    Math,
    globalThis: {},
  }
  vm.runInNewContext(transformed.code, sandbox)
  const { useChatComposer } = module.exports

  const rpc = overrides.rpc ?? (async () => ({ result: { ok: true } }))
  const resumeInto = overrides.resumeInto ?? (async () => ({ ok: false }))

  function rerender() {
    hookCursor = 0
    lastResult = useChatComposer({
      notify,
      rpc,
      sid,
      setSid: (v) => {
        sid = v
        spies.sidCalls.push(v)
      },
      setStoredSid: (v) => spies.storedSidCalls.push(v),
      setStoredProfile: (v) => spies.storedProfileCalls.push(v),
      profile: overrides.profile ?? 'default',
      pilotDefault: overrides.pilotDefault ?? 'default',
      streaming,
      setStreaming,
      setThinking,
      setBlocks,
      setTitle: (v) => spies.titleCalls.push(v),
      storedRef: { current: overrides.storedSid ?? null },
      storedProfileRef: { current: overrides.storedProfile ?? 'default' },
      repoRef: { current: overrides.repo ?? null },
      resumeInto,
      setSeedOpen: () => {},
    })
  }

  rerender()

  return {
    get composer() {
      return lastResult
    },
    get blocks() {
      return blocks
    },
    get streaming() {
      return streaming
    },
    spies,
    setBlocks,
    flushRaf() {
      while (spies.rafQueue.length) {
        const fn = spies.rafQueue.shift()
        fn()
      }
    },
  }
}

test('session.create failure restores multi-line draft and attachments, resizes textarea, cleans up empty assistant bubble, and suppresses feedback', async () => {
  const h = mountComposer({
    sid: null,
    rpc: async (method) => {
      if (method === 'session.create') return { error: { message: 'boom' } }
      return { result: {} }
    },
  })

  const fakeTa = { style: { height: '80px' } }
  h.composer.taRef.current = fakeTa
  const imgItem = {
    id: 'img-1',
    kind: 'image',
    name: 'shot.png',
    bytes: 120,
    file: { type: 'image/png' },
    preview: 'blob:shot-1',
  }
  h.composer.objectUrlsRef.current.add('blob:shot-1')
  h.composer.setAttached([imgItem])
  h.composer.setText('line 1\nline 2')

  await h.composer.sendText()
  h.flushRaf()

  assert.equal(h.composer.getText(), 'line 1\nline 2')
  assert.deepEqual(h.composer.attached, [imgItem])
  assert.equal(h.spies.revokedUrls.length, 0, 'preview object URL must stay alive for restored attachment')
  assert.ok(h.composer.objectUrlsRef.current.has('blob:shot-1'))
  assert.deepEqual(h.spies.fitCalls, [fakeTa], 'fitComposer should resize restored multi-line draft')
  assert.equal(h.streaming, false)
  assert.deepEqual(h.spies.haptics, [])
  assert.deepEqual(h.spies.celebrations, [])
  assert.deepEqual(h.spies.notifications, ['Could not create the session'])

  // Optimistic empty open assistant bubble must be removed; user + notice remain.
  assert.equal(h.blocks.length, 2)
  assert.equal(h.blocks[0].role, 'user')
  assert.equal(h.blocks[0].text, 'line 1\nline 2')
  assert.equal(h.blocks[1].role, 'notice')
  assert.equal(h.blocks[1].text, 'Could not create the session')
  assert.equal(
    h.blocks.some((b) => b.role === 'assistant' && b.open),
    false,
  )
})

test('stageAttachments failure restores draft and attachments, resets attachBusy, cleans up open assistant bubble, and suppresses feedback', async () => {
  const h = mountComposer({
    sid: 'sess-1',
    rpc: async (method) => {
      if (method === 'file.attach') return { error: { message: 'upload rejected' } }
      return { result: {} }
    },
  })

  const fileItem = {
    id: 'file-1',
    kind: 'file',
    name: 'notes.txt',
    bytes: 42,
    file: { type: 'text/plain' },
    preview: null,
  }
  h.composer.setAttached([fileItem])
  h.composer.setText('check this file')

  await h.composer.sendText()

  assert.equal(h.composer.getText(), 'check this file')
  assert.deepEqual(h.composer.attached, [fileItem])
  assert.equal(h.composer.attachBusy, false)
  assert.equal(h.streaming, false)
  assert.deepEqual(h.spies.haptics, [])
  assert.deepEqual(h.spies.celebrations, [])
  assert.deepEqual(h.spies.notifications, ['Could not attach the file: upload rejected'])
  assert.equal(
    h.blocks.some((b) => b.role === 'assistant' && b.open),
    false,
  )
  assert.equal(h.blocks.at(-1).role, 'notice')
})

test('prompt.submit failure restores draft and attachments, cleans up open assistant bubble, and does NOT run haptic or celebrate', async () => {
  const h = mountComposer({
    sid: 'sess-1',
    rpc: async (method) => {
      if (method === 'prompt.submit') return { error: { message: 'gateway down' } }
      return { result: {} }
    },
  })

  const fakeTa = { style: { height: '48px' } }
  h.composer.taRef.current = fakeTa
  h.composer.setText('hello hermes')

  await h.composer.sendText()
  h.flushRaf()

  assert.equal(h.composer.getText(), 'hello hermes')
  assert.deepEqual(h.spies.fitCalls, [fakeTa])
  assert.equal(h.streaming, false)
  assert.deepEqual(h.spies.haptics, [], 'haptic must not run on prompt.submit failure')
  assert.deepEqual(h.spies.celebrations, [], 'celebrate must not run on prompt.submit failure')
  assert.deepEqual(h.spies.notifications, ['Send failed: gateway down'])
  assert.equal(h.blocks.length, 2)
  assert.equal(h.blocks[0].role, 'user')
  assert.equal(h.blocks[1].role, 'notice')
  assert.equal(h.blocks[1].text, 'Send failed: gateway down')
})

test('prompt.submit success keeps draft cleared, keeps open assistant bubble, and triggers haptic + celebrate', async () => {
  const h = mountComposer({
    sid: 'sess-1',
    rpc: async (method) => {
      if (method === 'prompt.submit') return { result: { ok: true } }
      return { result: {} }
    },
  })

  h.composer.setText('ship it')
  await h.composer.sendText()

  assert.equal(h.composer.getText(), '')
  assert.equal(h.streaming, true)
  assert.deepEqual(h.spies.haptics, ['action'])
  assert.equal(h.spies.celebrations.length, 1)
  assert.equal(h.spies.celebrations[0].kind, 'send')
  assert.equal(h.blocks.length, 2)
  assert.equal(h.blocks[1].role, 'assistant')
  assert.equal(h.blocks[1].open, true)
})

test('edge case: override (long-press snippet) failure does not overwrite existing draft text', async () => {
  const h = mountComposer({
    sid: 'sess-1',
    rpc: async () => ({ error: { message: 'offline' } }),
  })

  h.composer.setText('my unfinished draft')
  await h.composer.sendText('quick snippet')
  h.flushRaf()

  assert.equal(h.composer.getText(), 'my unfinished draft')
  assert.deepEqual(h.spies.fitCalls, [])
  assert.equal(
    h.blocks.some((b) => b.role === 'assistant' && b.open),
    false,
  )
})

test('edge case: failed send does not overwrite a new draft typed while RPC was in flight', async () => {
  let resolveRpc
  const h = mountComposer({
    sid: 'sess-1',
    rpc: () =>
      new Promise((resolve) => {
        resolveRpc = resolve
      }),
  })

  h.composer.setText('first draft')
  const pending = h.composer.sendText()

  // User starts typing a new draft before the RPC fails.
  assert.equal(h.composer.getText(), '')
  h.composer.setText('new draft in progress')

  resolveRpc({ error: { message: 'timeout' } })
  await pending
  h.flushRaf()

  assert.equal(h.composer.getText(), 'new draft in progress')
  assert.deepEqual(h.spies.fitCalls, [])
})

test('interrupt reports RPC error via chat.interruptFailed without clearing streaming or showing chat.interrupted', async () => {
  const h = mountComposer({
    sid: 'sess-1',
    streaming: true,
    rpc: async (method) => {
      if (method === 'session.interrupt') return { error: { message: 'not connected' } }
      return { result: {} }
    },
  })

  await h.composer.interrupt()

  assert.equal(h.streaming, true, 'streaming must remain true when interrupt fails')
  assert.deepEqual(h.spies.streamingCalls, [])
  assert.deepEqual(h.spies.thinkingCalls, [])
  assert.deepEqual(h.spies.notifications, ['Interrupt failed: not connected'])
})

test('interrupt clears streaming and thinking and notifies chat.interrupted on success', async () => {
  const h = mountComposer({
    sid: 'sess-1',
    streaming: true,
    rpc: async (method) => {
      if (method === 'session.interrupt') return { result: { ok: true } }
      return { result: {} }
    },
  })

  await h.composer.interrupt()

  assert.equal(h.streaming, false)
  assert.deepEqual(h.spies.streamingCalls, [false])
  assert.deepEqual(h.spies.thinkingCalls, [''])
  assert.deepEqual(h.spies.notifications, ['Interrupted'])
})
