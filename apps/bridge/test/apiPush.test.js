import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { createAuth } from '../src/auth.js'
import { createPushService } from '../src/push.js'
import { createPushApi } from '../src/server/api-push.js'
import { toBase64Url } from '../src/push-crypto.js'
import { langOf, readJson, sendError, sendJson } from '../src/http/respond.js'

function makeReq(method, pathname, { headers = {}, body = null } = {}) {
  const payload = body === null ? '' : JSON.stringify(body)
  const req = Readable.from(payload ? [Buffer.from(payload)] : [])
  req.method = method
  req.url = pathname
  req.headers = headers
  req.socket = { encrypted: true, remoteAddress: '127.0.0.1' }
  return req
}

function makeRes() {
  const out = { status: 0, headers: {}, body: '' }
  return {
    writeHead(status, headers) {
      out.status = status
      out.headers = headers
      return this
    },
    end(chunk = '') {
      out.body = String(chunk)
      return this
    },
    result() {
      return { ...out, json: out.body ? JSON.parse(out.body) : null }
    },
  }
}

function makeSub(suffix = '1') {
  const ecdh = crypto.createECDH('prime256v1')
  ecdh.generateKeys()
  return {
    endpoint: `https://push.example.test/api/${suffix}`,
    keys: {
      p256dh: toBase64Url(ecdh.getPublicKey(null, 'uncompressed')),
      auth: toBase64Url(crypto.randomBytes(16)),
    },
  }
}

test('push API enforces auth (cookie + X-Client: mobile) and handles config/subscribe/preferences/test/unsubscribe', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hp-apipush-'))
  const cfg = {
    dataDir: dir,
    pluginDataDir: dir,
    tokenPath: path.join(dir, 'token'),
    auditPath: path.join(dir, 'audit.jsonl'),
    cookieName: 'hm_session',
    sessionTtlMs: 3600_000,
    rate: { windowMs: 60_000, maxWrites: 60 },
  }
  const auth = createAuth(cfg)
  const session = auth.exchange(auth.token)
  const cookie = `hm_session=${session}`

  let sentCount = 0
  const pushService = createPushService(cfg, {
    fetchImpl: async () => {
      sentCount += 1
      return { status: 201 }
    },
  })
  const apiPush = createPushApi({
    cfg,
    auth,
    pushService,
    sendJson,
    sendError,
    readJson,
    langOf,
    writeAllowed: () => true,
  })

  // Auth checks: write without X-Client: mobile is rejected by auth.authorized
  const unauthReq = makeReq('POST', '/api/push/subscribe', { headers: { cookie }, body: { subscription: makeSub('x') } })
  assert.equal(auth.authorized(unauthReq), false)

  const authedWriteHeaders = { cookie, 'x-client': 'mobile', 'content-type': 'application/json' }
  const authedReadHeaders = { cookie }

  // 1. GET /api/push/config
  const reqCfg = makeReq('GET', '/api/push/config', { headers: authedReadHeaders })
  assert.equal(auth.authorized(reqCfg), true)
  const resCfg = makeRes()
  await apiPush.handlePush(reqCfg, resCfg, new URL('http://127.0.0.1/api/push/config'), ['api', 'push', 'config'])
  assert.equal(resCfg.result().status, 200)
  assert.equal(resCfg.result().json.publicKey, pushService.publicKey)
  assert.equal(resCfg.result().json.subscriptionCount, 0)

  // 2. POST /api/push/subscribe
  const sub = makeSub('device1')
  const reqSub = makeReq('POST', '/api/push/subscribe', { headers: authedWriteHeaders, body: { subscription: sub, lang: 'en' } })
  assert.equal(auth.authorized(reqSub), true)
  const resSub = makeRes()
  await apiPush.handlePush(reqSub, resSub, new URL('http://127.0.0.1/api/push/subscribe'), ['api', 'push', 'subscribe'])
  assert.equal(resSub.result().status, 200)
  assert.equal(resSub.result().json.subscriptionCount, 1)

  // 3. PUT /api/push/preferences
  const reqPref = makeReq('PUT', '/api/push/preferences', {
    headers: authedWriteHeaders,
    body: { enabled: true, categories: { approvals: true, reviews: false, pipelines: true } },
  })
  const resPref = makeRes()
  await apiPush.handlePush(reqPref, resPref, new URL('http://127.0.0.1/api/push/preferences'), ['api', 'push', 'preferences'])
  assert.equal(resPref.result().status, 200)
  assert.equal(resPref.result().json.preferences.categories.reviews, false)

  // 4. POST /api/push/test
  const reqTest = makeReq('POST', '/api/push/test', { headers: authedWriteHeaders, body: { lang: 'en' } })
  const resTest = makeRes()
  await apiPush.handlePush(reqTest, resTest, new URL('http://127.0.0.1/api/push/test'), ['api', 'push', 'test'])
  assert.equal(resTest.result().status, 200)
  assert.equal(resTest.result().json.sent, 1)
  assert.equal(sentCount, 1)

  // 5. POST /api/push/unsubscribe
  const reqUnsub = makeReq('POST', '/api/push/unsubscribe', {
    headers: authedWriteHeaders,
    body: { endpoint: sub.endpoint },
  })
  const resUnsub = makeRes()
  await apiPush.handlePush(reqUnsub, resUnsub, new URL('http://127.0.0.1/api/push/unsubscribe'), ['api', 'push', 'unsubscribe'])
  assert.equal(resUnsub.result().status, 200)
  assert.equal(resUnsub.result().json.removed, true)
  assert.equal(resUnsub.result().json.subscriptionCount, 0)
})

test('push service passes redirect: "error" and treats 302 responses as delivery failure without pruning', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hp-push-redir-'))
  try {
    const cfg = { dataDir: dir, pluginDataDir: dir }
    const seenOpts = []
    const pushService = createPushService(cfg, {
      fetchImpl: async (_url, opts) => {
        seenOpts.push(opts)
        return { status: 302 }
      },
    })

    const sub = makeSub('redir1')
    pushService.subscribe(sub, { lang: 'en' })
    const res = await pushService.notifyAll(
      { type: 'approval', title: 'Test', body: 'Check', url: '/#inbox:t_1' },
      { category: 'approvals' },
    )
    assert.equal(seenOpts.length, 1)
    assert.equal(seenOpts[0].redirect, 'error')
    assert.equal(res.sent, 0)
    assert.equal(res.failed, 1)
    assert.equal(res.pruned, 0)
    assert.equal(pushService.getConfig().subscriptionCount, 1)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
