/**
 * WebSocket 半開き検知（ping/pong・bridge.ping・keepalive timeout）の単体テスト。
 * ポートは開かずモックソケットのみで検証する。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'

import { attachClientKeepalive, createWsHandlers } from '../src/server/ws-handlers.js'
import { createPtyGate } from '../src/server/ptyGate.js'
import { checkFrame, rejectionFrame } from '../src/chat-profile.js'

/** PTY を作れる環境を装う門番（/dev/ptmx を実際に触らない）。 */
const openGate = () => createPtyGate({ openImpl: () => 7, closeImpl: () => {} })

function mockSocket() {
  const ee = new EventEmitter()
  const sent = []
  let pings = 0
  let terminated = 0
  let closed = 0
  return {
    readyState: 1,
    sent,
    get pings() {
      return pings
    },
    get terminated() {
      return terminated
    },
    get closed() {
      return closed
    },
    on: ee.on.bind(ee),
    emit: ee.emit.bind(ee),
    send: (d) => sent.push(String(d)),
    ping: () => {
      pings += 1
    },
    terminate: () => {
      terminated += 1
      ee.emit('close')
    },
    close: () => {
      closed += 1
      ee.emit('close')
    },
  }
}

test('openTerm: {t:"ping"} は PTY へ書かず {t:"pong"} を返す', () => {
  const written = []
  let killed = 0
  const handlers = createWsHandlers({
    cfg: { hermesBase: 'http://127.0.0.1:8642' },
    hermes: { wsUrl: async () => '' },
    auth: { audit: () => {} },
    pty: {
      spawn: () => ({
        pid: 4242,
        onData: () => {},
        onExit: () => {},
        write: (d) => written.push(d),
        resize: () => {},
        kill: () => {
          killed += 1
        },
      }),
    },
    listProfiles: async () => [],
    checkFrame: (t) => ({ ok: true, text: t }),
    rejectionFrame: () => '',
    ptyGate: openGate(),
  })

  const ws = mockSocket()
  handlers.openTerm(ws)
  ws.emit('message', Buffer.from(JSON.stringify({ t: 'ping' })))
  ws.emit('message', Buffer.from(JSON.stringify({ t: 'in', d: 'ls\r' })))

  assert.deepEqual(written, ['ls\r'])
  assert.deepEqual(
    ws.sent.map((s) => JSON.parse(s)),
    [{ t: 'pong' }],
  )
  ws.close()
  assert.equal(killed, 1)
})

test('openTerm: WS が閉じたら destroy() で master fd を即返す（GC 任せにしない）', () => {
  let destroyed = 0
  let killed = 0
  const handlers = createWsHandlers({
    cfg: { hermesBase: 'http://127.0.0.1:8642' },
    hermes: { wsUrl: async () => '' },
    auth: { audit: () => {} },
    pty: {
      spawn: () => ({
        pid: 4343,
        onData: () => {},
        onExit: () => {},
        write: () => {},
        resize: () => {},
        destroy: () => {
          destroyed += 1
        },
        kill: () => {
          killed += 1
        },
      }),
    },
    listProfiles: async () => [],
    checkFrame: (t) => ({ ok: true, text: t }),
    rejectionFrame: () => '',
    ptyGate: openGate(),
  })

  const ws = mockSocket()
  handlers.openTerm(ws)
  ws.close()
  // kill() だけでは node-pty の `_close()` が fd を閉じない（PTY 枯渇の一因）。destroy を優先する。
  assert.equal(destroyed, 1)
  assert.equal(killed, 0)
})

test('openTerm: resize の非有限値・負数・小数・過大値を安全な有限整数にクランプする', () => {
  const resizes = []
  const handlers = createWsHandlers({
    cfg: { hermesBase: 'http://127.0.0.1:8642' },
    hermes: { wsUrl: async () => '' },
    auth: { audit: () => {} },
    pty: {
      spawn: () => ({
        pid: 4444,
        onData: () => {},
        onExit: () => {},
        write: () => {},
        resize: (c, r) => resizes.push([c, r]),
        destroy: () => {},
      }),
    },
    listProfiles: async () => [],
    checkFrame: (t) => ({ ok: true, text: t }),
    rejectionFrame: () => '',
    ptyGate: openGate(),
  })

  const ws = mockSocket()
  handlers.openTerm(ws)

  const frames = [
    { t: 'resize', c: 'Infinity', r: 24 },
    { t: 'resize', c: '-Infinity', r: 'NaN' },
    { t: 'resize', c: NaN, r: 1e309 },
    { t: 'resize', c: -50, r: -10 },
    { t: 'resize', c: 120.9, r: 30.7 },
    { t: 'resize', c: 99999, r: 99999 },
    { t: 'resize', c: 19.9, r: 4.9 },
    { t: 'resize', c: 500, r: 200 },
    { t: 'resize', c: null, r: '' },
  ]
  for (const frame of frames) {
    ws.emit('message', Buffer.from(JSON.stringify(frame)))
  }

  assert.deepEqual(resizes, [
    [80, 24],
    [80, 24],
    [80, 24],
    [20, 5],
    [120, 30],
    [500, 200],
    [20, 5],
    [500, 200],
    [80, 24],
  ])

  ws.emit('message', Buffer.from(JSON.stringify({ t: 'ping' })))
  assert.deepEqual(
    ws.sent.map((s) => JSON.parse(s)),
    [{ t: 'pong' }],
  )
  ws.close()
})

test('openTerm: proc.resize / proc.write が同期例外を投げても落ちず ping に応答できる', () => {
  let resizeCalls = 0
  let writeCalls = 0
  const handlers = createWsHandlers({
    cfg: { hermesBase: 'http://127.0.0.1:8642' },
    hermes: { wsUrl: async () => '' },
    auth: { audit: () => {} },
    pty: {
      spawn: () => ({
        pid: 4545,
        onData: () => {},
        onExit: () => {},
        write: () => {
          writeCalls += 1
          throw new Error('pty write failed')
        },
        resize: () => {
          resizeCalls += 1
          throw new Error('resizing must be done using positive cols and rows')
        },
        destroy: () => {},
      }),
    },
    listProfiles: async () => [],
    checkFrame: (t) => ({ ok: true, text: t }),
    rejectionFrame: () => '',
    ptyGate: openGate(),
  })

  const ws = mockSocket()
  handlers.openTerm(ws)

  assert.doesNotThrow(() => {
    ws.emit('message', Buffer.from(JSON.stringify({ t: 'resize', c: 'Infinity', r: 24 })))
    ws.emit('message', Buffer.from(JSON.stringify({ t: 'in', d: 'ls\r' })))
    ws.emit('message', Buffer.from('raw non-json input'))
    ws.emit('message', Buffer.from(JSON.stringify({ t: 'ping' })))
  })

  assert.equal(resizeCalls, 1)
  assert.equal(writeCalls, 2)
  assert.deepEqual(
    ws.sent.map((s) => JSON.parse(s)),
    [{ t: 'pong' }],
  )
  ws.close()
})

test('openTerm: proc.onExit 後に届いたメッセージ（ws close 前）は無視し PTY を触らない', () => {
  let onExitCb = null
  let writeCalls = 0
  let resizeCalls = 0
  const handlers = createWsHandlers({
    cfg: { hermesBase: 'http://127.0.0.1:8642' },
    hermes: { wsUrl: async () => '' },
    auth: { audit: () => {} },
    pty: {
      spawn: () => ({
        pid: 4646,
        onData: () => {},
        onExit: (cb) => {
          onExitCb = cb
        },
        write: () => {
          writeCalls += 1
          throw new Error('write after exit')
        },
        resize: () => {
          resizeCalls += 1
          throw new Error('resize after exit')
        },
        destroy: () => {},
      }),
    },
    listProfiles: async () => [],
    checkFrame: (t) => ({ ok: true, text: t }),
    rejectionFrame: () => '',
    ptyGate: openGate(),
  })

  const ws = mockSocket()
  // close() が同期で 'close' を emit しない状況（onExit と ws close の間のウィンドウ）を再現
  ws.close = () => {}
  handlers.openTerm(ws)
  onExitCb({ exitCode: 0 })

  assert.doesNotThrow(() => {
    ws.emit('message', Buffer.from(JSON.stringify({ t: 'in', d: 'echo hi\r' })))
    ws.emit('message', Buffer.from(JSON.stringify({ t: 'resize', c: 100, r: 40 })))
    ws.emit('message', Buffer.from('raw input'))
  })
  assert.equal(writeCalls, 0)
  assert.equal(resizeCalls, 0)
})

test('proxyChat: bridge.ping に上流へ流さず JSON-RPC ok で即応する', async () => {
  const audits = []
  let rejectUpstream = null
  const handlers = createWsHandlers({
    cfg: { hermesBase: 'http://127.0.0.1:8642' },
    hermes: {
      wsUrl: () =>
        new Promise((_resolve, reject) => {
          rejectUpstream = reject
        }),
    },
    auth: { audit: (e) => audits.push(e) },
    pty: null,
    listProfiles: async () => [],
    checkFrame: () => {
      throw new Error('bridge.ping は上流チェックを通さない')
    },
    rejectionFrame: () => '',
  })

  const client = mockSocket()
  const running = handlers.proxyChat(client)
  client.emit('message', Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: 77, method: 'bridge.ping', params: {} })))

  assert.deepEqual(
    client.sent.map((s) => JSON.parse(s)),
    [{ jsonrpc: '2.0', id: 77, result: { ok: true } }],
  )
  assert.equal(audits.length, 0)

  client.close()
  rejectUpstream(new Error('test cleanup'))
  await running
})

test('attachClientKeepalive: 無応答なら terminate し、pong/message で延命する', async () => {
  const silent = mockSocket()
  const stopSilent = attachClientKeepalive(silent, { intervalMs: 12, timeoutMs: 28 })
  await new Promise((r) => setTimeout(r, 70))
  stopSilent()
  assert.ok(silent.pings >= 1)
  assert.equal(silent.terminated, 1)

  const alive = mockSocket()
  const stopAlive = attachClientKeepalive(alive, { intervalMs: 12, timeoutMs: 35 })
  const keeper = setInterval(() => alive.emit('pong'), 10)
  await new Promise((r) => setTimeout(r, 55))
  clearInterval(keeper)
  stopAlive()
  assert.equal(alive.terminated, 0)
  assert.ok(alive.pings >= 1)
})

test('proxyChat: client が wsUrl 解決前に閉じたら上流 WS を作らず安全終了する', async () => {
  let resolveUrl
  let ctorCalls = 0
  class CountingWs extends EventEmitter {
    static CONNECTING = 0
    static OPEN = 1
    constructor() {
      super()
      ctorCalls += 1
    }
  }
  const handlers = createWsHandlers({
    cfg: { hermesBase: 'http://127.0.0.1:8642' },
    hermes: { wsUrl: () => new Promise((r) => { resolveUrl = r }) },
    auth: { audit: () => {} },
    pty: null,
    listProfiles: async () => [],
    checkFrame: (t) => ({ ok: true, text: t }),
    rejectionFrame: () => '',
    WebSocket: CountingWs,
  })

  const client = mockSocket()
  const running = handlers.proxyChat(client)
  client.close()
  resolveUrl('ws://127.0.0.1:8642/api/ws')
  await running
  assert.equal(ctorCalls, 0, '既に閉じたクライアントのために上流 WS を作らない')
})

test('proxyChat: 上流が CONNECTING 中に client が閉じても Unhandled error で落ちない', async () => {
  let upstreamRef = null
  let terminated = 0
  class ConnectingRaceWs extends EventEmitter {
    static CONNECTING = 0
    static OPEN = 1
    constructor() {
      super()
      this.readyState = 0
      upstreamRef = this
    }
    terminate() {
      terminated += 1
      this.readyState = 3
      process.nextTick(() => this.emit('error', new Error('WebSocket was closed before the connection was established')))
    }
    close() {
      this.terminate()
    }
  }
  const handlers = createWsHandlers({
    cfg: { hermesBase: 'http://127.0.0.1:8642' },
    hermes: { wsUrl: async () => 'ws://127.0.0.1:8642/api/ws' },
    auth: { audit: () => {} },
    pty: null,
    listProfiles: async () => [],
    checkFrame: (t) => ({ ok: true, text: t }),
    rejectionFrame: () => '',
    WebSocket: ConnectingRaceWs,
  })

  const client = mockSocket()
  await handlers.proxyChat(client)
  assert.ok(upstreamRef)
  assert.ok(upstreamRef.listenerCount('error') >= 1, 'CONNECTING 中から同期で error リスナーが登録されている')

  // CONNECTING 中に client が閉じる（ws の terminate() は次 tick で error を emit する）
  client.close()
  await new Promise((r) => setImmediate(r))
  assert.equal(terminated, 1)
})

test('proxyChat: JSON-RPC バッチ配列と不正プロファイルは -32602 で拒否し上流へ流さない', async () => {
  const audits = []
  const upstreamSent = []
  let upstreamRef = null
  class MockUpstreamWs extends EventEmitter {
    static CONNECTING = 0
    static OPEN = 1
    constructor() {
      super()
      this.readyState = 1
      upstreamRef = this
    }
    send(d) {
      upstreamSent.push(String(d))
    }
    ping() {}
    close() {
      this.readyState = 3
    }
    terminate() {
      this.readyState = 3
    }
  }

  const handlers = createWsHandlers({
    cfg: { hermesBase: 'http://127.0.0.1:8642' },
    hermes: { wsUrl: async () => 'ws://127.0.0.1:8642/api/ws' },
    auth: { audit: (e) => audits.push(e) },
    pty: null,
    listProfiles: async () => [{ name: 'default' }],
    checkFrame,
    rejectionFrame,
    WebSocket: MockUpstreamWs,
  })

  const client = mockSocket()
  await handlers.proxyChat(client)
  upstreamRef.emit('open')
  await new Promise((r) => setImmediate(r))

  // bridge.ready イベントを除いて応答を見る
  client.sent.length = 0

  const singleBad = JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'session.create',
    params: { title: 'single', profile: '../unlisted-marker' },
  })
  const batchBad = JSON.stringify([
    {
      jsonrpc: '2.0',
      id: 2,
      method: 'session.create',
      params: { title: 'batch', profile: '../unlisted-marker' },
    },
  ])
  client.emit('message', Buffer.from(singleBad))
  client.emit('message', Buffer.from(batchBad))

  assert.equal(upstreamSent.length, 0, '不正単一オブジェクトもバッチ配列も上流に流さない')
  const replies = client.sent.map((s) => JSON.parse(s))
  assert.equal(replies.length, 2)
  assert.equal(replies[0].id, 1)
  assert.equal(replies[0].error.code, -32602)
  assert.equal(replies[1].id, null)
  assert.equal(replies[1].error.code, -32602)

  assert.deepEqual(audits, [
    { kind: 'chat.profile', method: 'session.create', profile: '../unlisted-marker', blocked: true },
    { kind: 'chat.profile', method: null, profile: null, blocked: true },
  ])

  // 正常な単一オブジェクトは通る
  const validSingle = JSON.stringify({
    jsonrpc: '2.0',
    id: 3,
    method: 'session.create',
    params: { title: 'ok', profile: 'default' },
  })
  client.emit('message', Buffer.from(validSingle))
  assert.equal(upstreamSent.length, 1)
  assert.equal(JSON.parse(upstreamSent[0]).params.profile, 'default')
  assert.deepEqual(audits[2], { kind: 'chat.profile', method: 'session.create', profile: 'default' })

  client.close()
})

