import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createPushService, MAX_SUBSCRIPTIONS, sanitizePushPayload } from '../src/push.js'
import { createPushWatcher } from '../src/push-watcher.js'
import { toBase64Url } from '../src/push-crypto.js'

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'hp-push-test-'))
}

function makeSub(suffix = '1') {
  const ecdh = crypto.createECDH('prime256v1')
  ecdh.generateKeys()
  return {
    endpoint: `https://push.example.test/sub/${suffix}`,
    keys: {
      p256dh: toBase64Url(ecdh.getPublicKey(null, 'uncompressed')),
      auth: toBase64Url(crypto.randomBytes(16)),
    },
  }
}

test('createPushService persists VAPID keys with 0600 permissions across restarts', () => {
  const dir = makeTempDir()
  const cfg = { pluginDataDir: dir, pairing: { tailscaleDns: 'pilot.ts.net' } }
  const first = createPushService(cfg)
  assert.ok(fs.existsSync(first.vapidPath))
  const mode = fs.statSync(first.vapidPath).mode & 0o777
  assert.equal(mode, 0o600, 'vapid.json must have owner-only 0600 permissions')

  const sub = makeSub('persist')
  first.subscribe(sub, { lang: 'en' })
  assert.equal(first.getConfig().subscriptionCount, 1)

  // Simulate bridge restart
  const second = createPushService(cfg)
  assert.equal(second.publicKey, first.publicKey)
  assert.equal(second.getConfig().subscriptionCount, 1)
})

test('createPushService prunes HTTP 404/410 subscriptions cleanly without crashing', async () => {
  const dir = makeTempDir()
  const delivered = []
  const push = createPushService(
    { pluginDataDir: dir },
    {
      fetchImpl: async (url, init) => {
        delivered.push({ url, headers: init.headers })
        if (url.endsWith('/gone')) return { status: 410 }
        if (url.endsWith('/missing')) return { status: 404 }
        return { status: 201 }
      },
    },
  )

  push.subscribe(makeSub('ok'))
  push.subscribe(makeSub('gone'))
  push.subscribe(makeSub('missing'))
  assert.equal(push.getConfig().subscriptionCount, 3)

  const res = await push.notifyAll({ type: 'approval', title: 'Need reply', body: 'Board: app', url: '/#inbox:t_1' })
  assert.equal(res.sent, 1)
  assert.equal(res.failed, 2)
  assert.equal(res.pruned, 2)
  assert.equal(push.getConfig().subscriptionCount, 1)
  assert.equal(delivered.length, 3)
  assert.equal(delivered[0].headers['content-encoding'], 'aes128gcm')
  assert.match(delivered[0].headers.authorization, /^vapid t=/)
})

test('createPushService enforces subscription limit and rate limiting', async () => {
  const dir = makeTempDir()
  let nowMs = 1_700_000_000_000
  const push = createPushService(
    { pluginDataDir: dir },
    {
      maxSubscriptions: 2,
      rateWindowMs: 60_000,
      rateMaxAlerts: 2,
      now: () => nowMs,
      fetchImpl: async () => ({ status: 201 }),
    },
  )

  assert.equal(MAX_SUBSCRIPTIONS, 20)
  push.subscribe(makeSub('a'))
  push.subscribe(makeSub('b'))
  assert.throws(() => push.subscribe(makeSub('c')), (err) => err.code === 'PUSH_SUBSCRIPTION_LIMIT')

  const r1 = await push.notifyAll({ type: 'approval', title: '1', url: '/#inbox:t_1' })
  const r2 = await push.notifyAll({ type: 'approval', title: '2', url: '/#inbox:t_2' })
  const r3 = await push.notifyAll({ type: 'approval', title: '3', url: '/#inbox:t_3' })
  assert.equal(r1.sent, 2)
  assert.equal(r2.sent, 2)
  assert.equal(r3.skipped, 'rate_limited')

  nowMs += 61_000
  const r4 = await push.notifyAll({ type: 'approval', title: '4', url: '/#inbox:t_4' })
  assert.equal(r4.sent, 2)
})

test('sanitizePushPayload strips unknown fields and bounds lengths', () => {
  const out = sanitizePushPayload({
    type: 'approval',
    title: 'A'.repeat(200),
    body: 'B'.repeat(300),
    url: 'https://evil.example/phish',
    token: 'secret-token',
    transcript: 'full sensitive log',
  })
  assert.equal(out.title.length, 80)
  assert.equal(out.body.length, 140)
  assert.equal(out.url, '/#inbox')
  assert.equal('token' in out, false)
  assert.equal('transcript' in out, false)
})

test('createPushWatcher establishes baseline without bursting, emits approval/review/pipeline alerts, and deduplicates across restarts', async () => {
  const dir = makeTempDir()
  const sent = []
  const fakePush = {
    async notifyAll(payload, opts) {
      sent.push({ payload, opts })
      return { ok: true, sent: 1, failed: 0, pruned: 0 }
    },
  }

  let subscriber = null
  const fakeBoardTick = {
    subscribe(fn) {
      subscriber = fn
      return () => {
        subscriber = null
      }
    },
    latest() {
      return null
    },
  }

  const watcher = createPushWatcher({ pluginDataDir: dir }, { push: fakePush, boardTick: fakeBoardTick })
  assert.equal(typeof subscriber, 'function')

  // Tick 1: baseline with historical blocked & done tasks -> MUST NOT send alerts
  const t1 = await watcher.tick({
    rows: [
      { id: 't_old', board: 'mobile', title: 'Old blocked', body: '', status: 'blocked' },
      { id: 't_run1', board: 'mobile', title: 'Build API', body: 'Spec: docs/SPEC-A.md', status: 'running' },
      { id: 't_rev1', board: 'mobile', title: 'Visual pass', body: '[review] label=ui', status: 'running' },
    ],
    changes: [
      { id: 't_old', board: 'mobile', kind: 'new', from: null, to: 'blocked' },
      { id: 't_run1', board: 'mobile', kind: 'new', from: null, to: 'running' },
      { id: 't_rev1', board: 'mobile', kind: 'new', from: null, to: 'running' },
    ],
  })
  assert.equal(t1.baseline, true)
  assert.equal(sent.length, 0)

  // Tick 2: approval gate blocks, review blocks, pipeline task completes & converges
  const t2 = await watcher.tick({
    rows: [
      { id: 't_old', board: 'mobile', title: 'Old blocked', body: '', status: 'blocked' },
      { id: 't_run1', board: 'mobile', title: 'Build API', body: 'Spec: docs/SPEC-A.md', status: 'done' },
      { id: 't_rev1', board: 'mobile', title: 'Visual pass', body: '[review] label=ui', status: 'blocked' },
      { id: 't_ask1', board: 'mobile', title: 'Need DB choice', body: '', status: 'blocked' },
    ],
    changes: [
      { id: 't_run1', board: 'mobile', kind: 'status', from: 'running', to: 'done' },
      { id: 't_rev1', board: 'mobile', kind: 'status', from: 'running', to: 'blocked' },
      { id: 't_ask1', board: 'mobile', kind: 'new', from: null, to: 'blocked' },
    ],
  })
  assert.equal(t2.baseline, false)
  assert.equal(sent.length, 3)

  const reviewAlert = sent.find((x) => x.opts.category === 'reviews')
  const approvalAlert = sent.find((x) => x.opts.category === 'approvals')
  const pipelineAlert = sent.find((x) => x.opts.category === 'pipelines')
  assert.ok(reviewAlert)
  assert.equal(reviewAlert.payload.url, '/#review:t_rev1')
  assert.ok(approvalAlert)
  assert.equal(approvalAlert.payload.url, '/#inbox:t_ask1')
  assert.ok(pipelineAlert)
  assert.equal(pipelineAlert.payload.url, '/#chat')
  assert.match(pipelineAlert.payload.title, /Pipeline complete/)

  // Restart watcher with same state file and same snapshot -> MUST NOT re-send delivered alerts
  const watcher2 = createPushWatcher({ pluginDataDir: dir }, { push: fakePush })
  const t3 = await watcher2.tick({
    rows: [
      { id: 't_old', board: 'mobile', title: 'Old blocked', body: '', status: 'blocked' },
      { id: 't_run1', board: 'mobile', title: 'Build API', body: 'Spec: docs/SPEC-A.md', status: 'done' },
      { id: 't_rev1', board: 'mobile', title: 'Visual pass', body: '[review] label=ui', status: 'blocked' },
      { id: 't_ask1', board: 'mobile', title: 'Need DB choice', body: '', status: 'blocked' },
    ],
    changes: [
      { id: 't_old', board: 'mobile', kind: 'new', from: null, to: 'blocked' },
      { id: 't_run1', board: 'mobile', kind: 'new', from: null, to: 'done' },
      { id: 't_rev1', board: 'mobile', kind: 'new', from: null, to: 'blocked' },
      { id: 't_ask1', board: 'mobile', kind: 'new', from: null, to: 'blocked' },
    ],
  })
  assert.equal(t3.baseline, false)
  assert.equal(sent.length, 3, 'restart must not re-send previously delivered alerts')
  watcher.stop()
})
