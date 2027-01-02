/**
 * `/auth` レート制限・監査ログ・POST 移行の回帰テスト。
 *
 * - `GET /auth` は `cache-control: no-store` 付きで POST フォームと `type="password"` を返す
 * - `GET /auth?t=...` はトークンを交換せず、12 回超過で HTTP 429 を返し `audit.jsonl` に記録する
 * - `POST /auth` はフォーム本文の `t` を検証し、空・超過サイズでもクラッシュしない
 * - `POST /auth` と `POST /api/auth/login` は同じ `loginAllowed()` 枠（12/60s）を共有する
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '../../..')
const SERVER = path.join(ROOT, 'apps', 'bridge', 'src', 'server.js')

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.once('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address()
      srv.close(() => resolve(port))
    })
  })
}

async function startBridge(extraEnv = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hm-auth-route-'))
  const dataDir = path.join(dir, 'data')
  const port = await freePort()
  const child = spawn(process.execPath, [SERVER], {
    env: {
      ...process.env,
      HOME: dir,
      HERMES_HOME: path.join(dir, 'hermes'),
      HM_DATA: dataDir,
      HM_STATE_DB: path.join(dir, 'state.db'),
      HM_HOST: '127.0.0.1',
      HM_PORT: String(port),
      HERMES_BASE: 'http://127.0.0.1:9',
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })

  await new Promise((resolve, reject) => {
    let out = ''
    const timer = setTimeout(() => reject(new Error(`bridge did not start in time: ${out}`)), 10_000)
    const onData = (buf) => {
      out += buf.toString()
      if (out.includes('/auth')) {
        clearTimeout(timer)
        resolve()
      }
    }
    child.stdout.on('data', onData)
    child.stderr.on('data', onData)
    child.once('error', (err) => {
      clearTimeout(timer)
      reject(err)
    })
    child.once('exit', (code) => {
      clearTimeout(timer)
      reject(new Error(`bridge exited early (${code}): ${out}`))
    })
  })

  const token = fs.readFileSync(path.join(dataDir, 'token'), 'utf8').trim()
  const auditPath = path.join(dataDir, 'audit.jsonl')
  const baseUrl = `http://127.0.0.1:${port}`

  const stop = async () => {
    if (child.exitCode === null) {
      child.kill('SIGTERM')
      await new Promise((resolve) => {
        const t = setTimeout(() => {
          child.kill('SIGKILL')
          resolve()
        }, 2000)
        child.once('exit', () => {
          clearTimeout(t)
          resolve()
        })
      })
    }
    fs.rmSync(dir, { recursive: true, force: true })
  }

  return { baseUrl, port, token, auditPath, stop }
}

function sendRawTcp(port, payload) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: '127.0.0.1', port })
    let data = ''
    const timer = setTimeout(() => {
      socket.destroy()
      reject(new Error(`raw TCP request timed out; partial response: ${data}`))
    }, 5000)
    socket.on('connect', () => {
      socket.write(payload)
    })
    socket.on('data', (chunk) => {
      data += chunk.toString('utf8')
    })
    socket.on('end', () => {
      clearTimeout(timer)
      resolve(data)
    })
    socket.on('close', () => {
      clearTimeout(timer)
      resolve(data)
    })
    socket.on('error', (err) => {
      clearTimeout(timer)
      if (data) resolve(data)
      else reject(err)
    })
  })
}

function readAudit(auditPath) {
  if (!fs.existsSync(auditPath)) return []
  return fs
    .readFileSync(auditPath, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))
}

test('GET /auth serves POST login form with password input and cache-control: no-store', async () => {
  const srv = await startBridge()
  try {
    const res = await fetch(`${srv.baseUrl}/auth`, { redirect: 'manual' })
    const html = await res.text()
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('cache-control'), 'no-store')
    assert.match(html, /<form method="post" action="\/auth">/)
    assert.equal(html.includes('<form method="get" action="/auth">'), false)
    assert.match(html, /<input type="password" name="t"/)
    assert.equal(readAudit(srv.auditPath).length, 0, 'GET /auth without ?t= does not log auth attempt')
  } finally {
    await srv.stop()
  }
})

test('POST /auth exchanges valid token, rejects empty/oversized bodies cleanly, and audits results', async () => {
  const srv = await startBridge()
  try {
    // Empty body -> 401
    const emptyRes = await fetch(`${srv.baseUrl}/auth`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: '',
      redirect: 'manual',
    })
    assert.equal(emptyRes.status, 401)
    assert.equal(emptyRes.headers.get('cache-control'), 'no-store')
    assert.equal(emptyRes.headers.get('set-cookie'), null)

    // Oversized body (> 4096 bytes) -> 400 without crashing server
    const bigRes = await fetch(`${srv.baseUrl}/auth`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: `t=${'a'.repeat(8192)}`,
      redirect: 'manual',
    })
    assert.equal(bigRes.status, 400)
    assert.equal(bigRes.headers.get('cache-control'), 'no-store')
    assert.equal(bigRes.headers.get('set-cookie'), null)

    // Valid token -> 302 with HttpOnly cookie and cache-control: no-store
    const okRes = await fetch(`${srv.baseUrl}/auth`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: `t=${encodeURIComponent(srv.token)}`,
      redirect: 'manual',
    })
    assert.equal(okRes.status, 302)
    assert.equal(okRes.headers.get('location'), '/')
    assert.equal(okRes.headers.get('cache-control'), 'no-store')
    const setCookie = okRes.headers.get('set-cookie')
    assert.ok(setCookie && setCookie.includes('HttpOnly'), 'sets HttpOnly session cookie')
    assert.ok(setCookie.includes('SameSite=Strict'), 'sets SameSite=Strict on POST /auth cookie')

    // Cookie authorizes /api/capabilities
    const cookiePair = setCookie.split(';')[0]
    const capRes = await fetch(`${srv.baseUrl}/api/capabilities`, {
      headers: { cookie: cookiePair },
    })
    assert.equal(capRes.status, 200)

    const entries = readAudit(srv.auditPath)
    assert.equal(entries.length, 3)
    assert.equal(entries[0].kind, 'auth.login')
    assert.equal(entries[0].ok, false)
    assert.equal(entries[1].kind, 'auth.login')
    assert.equal(entries[1].ok, false)
    assert.equal(entries[2].kind, 'auth.login')
    assert.equal(entries[2].ok, true)
  } finally {
    await srv.stop()
  }
})

test('GET /auth?t=... never exchanges token, logs failures, and returns 429 after 12 attempts', async () => {
  const srv = await startBridge()
  try {
    // Even with the valid token in query string, GET /auth?t= must NOT authenticate
    const validGet = await fetch(`${srv.baseUrl}/auth?t=${encodeURIComponent(srv.token)}`, {
      redirect: 'manual',
    })
    assert.equal(validGet.status, 401)
    assert.equal(validGet.headers.get('set-cookie'), null)
    assert.equal(validGet.headers.get('cache-control'), 'no-store')

    const statuses = [validGet.status]
    for (let i = 2; i <= 15; i += 1) {
      const r = await fetch(`${srv.baseUrl}/auth?t=test-marker-${i}`, { redirect: 'manual' })
      assert.equal(r.headers.get('cache-control'), 'no-store')
      statuses.push(r.status)
    }

    assert.deepEqual(
      statuses.slice(0, 12),
      Array(12).fill(401),
      'first 12 attempts return 401',
    )
    assert.deepEqual(
      statuses.slice(12),
      [429, 429, 429],
      'attempts 13..15 return 429',
    )

    const entries = readAudit(srv.auditPath)
    assert.equal(entries.length, 12)
    assert.ok(entries.every((e) => e.kind === 'auth.login' && e.ok === false))
  } finally {
    await srv.stop()
  }
})

test('/auth and POST /api/auth/login share the same loginAllowed() 12-attempt window', async () => {
  const srv = await startBridge()
  try {
    for (let i = 0; i < 6; i += 1) {
      const r = await fetch(`${srv.baseUrl}/auth`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: `t=wrong-${i}`,
        redirect: 'manual',
      })
      assert.equal(r.status, 401)
    }
    for (let i = 0; i < 6; i += 1) {
      const r = await fetch(`${srv.baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-client': 'mobile' },
        body: JSON.stringify({ token: `wrong-api-${i}` }),
      })
      assert.equal(r.status, 401)
    }

    // 13th attempt on /auth must be 429
    const rAuth = await fetch(`${srv.baseUrl}/auth`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: `t=${encodeURIComponent(srv.token)}`,
      redirect: 'manual',
    })
    assert.equal(rAuth.status, 429)
    assert.equal(rAuth.headers.get('cache-control'), 'no-store')

    // 14th attempt on /api/auth/login must also be 429
    const rApi = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-client': 'mobile' },
      body: JSON.stringify({ token: srv.token }),
    })
    assert.equal(rApi.status, 429)
    assert.equal(rApi.headers.get('cache-control'), 'no-store')
  } finally {
    await srv.stop()
  }
})

test('malformed Cookie, Host, and WebSocket upgrade requests return 400/401 without crashing bridge', async () => {
  const srv = await startBridge()
  try {
    // 1. Malformed Cookie percent-encoding -> 401
    const badCookieRes = await sendRawTcp(
      srv.port,
      `GET /api/me HTTP/1.1\r\nHost: 127.0.0.1:${srv.port}\r\nCookie: hm_session=%E0%A4%A\r\nConnection: close\r\n\r\n`,
    )
    assert.match(badCookieRes, /^HTTP\/1\.1 401 /)

    // 2. Malformed Host header -> 400
    const badHostRes = await sendRawTcp(
      srv.port,
      'GET /healthz HTTP/1.1\r\nHost: bad host\r\nConnection: close\r\n\r\n',
    )
    assert.match(badHostRes, /^HTTP\/1\.1 400 /)

    // 3. Missing Host header (HTTP/1.0) still falls back to 127.0.0.1 -> 200
    const noHostRes = await sendRawTcp(srv.port, 'GET /healthz HTTP/1.0\r\nConnection: close\r\n\r\n')
    assert.match(noHostRes, /^HTTP\/1\.1 200 /)

    // 4. Malformed Cookie on WebSocket upgrade -> 401
    const wsBadCookieRes = await sendRawTcp(
      srv.port,
      `GET /ws/chat HTTP/1.1\r\nHost: 127.0.0.1:${srv.port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\nCookie: hm_session=%E0%A4%A\r\n\r\n`,
    )
    assert.match(wsBadCookieRes, /^HTTP\/1\.1 401 /)

    // 5. Malformed Host on WebSocket upgrade -> 400
    const wsBadHostRes = await sendRawTcp(
      srv.port,
      'GET /ws/chat HTTP/1.1\r\nHost: bad host\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n',
    )
    assert.match(wsBadHostRes, /^HTTP\/1\.1 400 /)

    // 6. Valid session cookie still works alongside an unrelated malformed cookie
    const loginRes = await fetch(`${srv.baseUrl}/auth`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: `t=${encodeURIComponent(srv.token)}`,
      redirect: 'manual',
    })
    assert.equal(loginRes.status, 302)
    const cookiePair = loginRes.headers.get('set-cookie').split(';')[0]
    const mixedCookieRes = await fetch(`${srv.baseUrl}/api/capabilities`, {
      headers: { cookie: `unrelated=%E0%A4%A; ${cookiePair}` },
    })
    assert.equal(mixedCookieRes.status, 200)

    // 7. Server remains healthy
    const healthRes = await fetch(`${srv.baseUrl}/healthz`)
    assert.equal(healthRes.status, 200)
    const healthBody = await healthRes.json()
    assert.equal(healthBody.ok, true)
  } finally {
    await srv.stop()
  }
})

test('POST /auth and POST /api/auth/login emit Secure cookie under loopback X-Forwarded-Proto: https only', async () => {
  const srv = await startBridge()
  try {
    // Plain HTTP on 127.0.0.1 -> omits Secure
    const plainApi = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: srv.token }),
    })
    assert.equal(plainApi.status, 200)
    const plainApiCookie = plainApi.headers.get('set-cookie')
    assert.ok(plainApiCookie && plainApiCookie.includes('HttpOnly'))
    assert.ok(plainApiCookie.includes('SameSite=Strict'), 'POST /api/auth/login emits SameSite=Strict')
    assert.equal(plainApiCookie.includes('; Secure'), false)

    const plainForm = await fetch(`${srv.baseUrl}/auth`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: `t=${encodeURIComponent(srv.token)}`,
      redirect: 'manual',
    })
    assert.equal(plainForm.status, 302)
    const plainFormCookie = plainForm.headers.get('set-cookie')
    assert.ok(plainFormCookie && plainFormCookie.includes('HttpOnly'))
    assert.ok(plainFormCookie.includes('SameSite=Strict'), 'POST /auth emits SameSite=Strict')
    assert.equal(plainFormCookie.includes('; Secure'), false)

    // Loopback X-Forwarded-Proto: https -> includes Secure on both routes
    const httpsApi = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-proto': 'https' },
      body: JSON.stringify({ token: srv.token }),
    })
    assert.equal(httpsApi.status, 200)
    const httpsApiCookie = httpsApi.headers.get('set-cookie')
    assert.ok(httpsApiCookie && httpsApiCookie.includes('HttpOnly'), 'POST /api/auth/login emits HttpOnly')
    assert.ok(httpsApiCookie.includes('SameSite=Strict'), 'POST /api/auth/login emits SameSite=Strict')
    assert.ok(httpsApiCookie.includes('; Secure'), 'POST /api/auth/login emits ; Secure')

    const httpsForm = await fetch(`${srv.baseUrl}/auth`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-forwarded-proto': 'https, http' },
      body: `t=${encodeURIComponent(srv.token)}`,
      redirect: 'manual',
    })
    assert.equal(httpsForm.status, 302)
    const httpsFormCookie = httpsForm.headers.get('set-cookie')
    assert.ok(httpsFormCookie && httpsFormCookie.includes('HttpOnly'), 'POST /auth emits HttpOnly')
    assert.ok(httpsFormCookie.includes('SameSite=Strict'), 'POST /auth emits SameSite=Strict')
    assert.ok(httpsFormCookie.includes('; Secure'), 'POST /auth emits ; Secure')
  } finally {
    await srv.stop()
  }
})

test('/healthz returns HMAC proof for nonce and API accepts Authorization: Bearer', async () => {
  const srv = await startBridge()
  try {
    // Plain /healthz omits proof
    const plainHealth = await fetch(`${srv.baseUrl}/healthz`)
    assert.equal(plainHealth.status, 200)
    const plainBody = await plainHealth.json()
    assert.equal(plainBody.ok, true)
    assert.equal('proof' in plainBody, false)

    // /healthz?nonce=... returns HMAC-SHA256 proof keyed by the bridge app token
    const nonce = 'test-nonce-0123456789abcdef'
    const proofRes = await fetch(`${srv.baseUrl}/healthz?nonce=${encodeURIComponent(nonce)}`)
    assert.equal(proofRes.status, 200)
    const proofBody = await proofRes.json()
    const expected = crypto
      .createHmac('sha256', srv.token)
      .update(`hermes-pilot-healthz:${nonce}`)
      .digest('hex')
    assert.equal(proofBody.ok, true)
    assert.equal(proofBody.proof, expected)

    // Invalid nonce (invalid chars / too long) omits proof
    const badNonceRes = await fetch(`${srv.baseUrl}/healthz?nonce=${encodeURIComponent('bad nonce!')}`)
    assert.equal(badNonceRes.status, 200)
    const badNonceBody = await badNonceRes.json()
    assert.equal('proof' in badNonceBody, false)

    // Valid Authorization: Bearer token authorizes GET /api/me
    const bearerOk = await fetch(`${srv.baseUrl}/api/me`, {
      headers: { authorization: `Bearer ${srv.token}` },
    })
    assert.equal(bearerOk.status, 200)
    const meBody = await bearerOk.json()
    assert.equal(meBody.ok, true)

    // Wrong Authorization: Bearer token is rejected with 401
    const bearerBad = await fetch(`${srv.baseUrl}/api/me`, {
      headers: { authorization: 'Bearer wrong-token' },
    })
    assert.equal(bearerBad.status, 401)

    // State-changing Bearer request still requires x-client: mobile
    const postNoClient = await fetch(`${srv.baseUrl}/api/repos`, {
      method: 'POST',
      headers: { authorization: `Bearer ${srv.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({}),
    })
    assert.equal(postNoClient.status, 401)
  } finally {
    await srv.stop()
  }
})

test('query-string tokens are rejected on /api/capabilities?t= and POST /api/auth/login?token=', async () => {
  const srv = await startBridge()
  try {
    // GET /api/capabilities?t=<token> without Authorization header or hm_session cookie -> 401
    const capQueryRes = await fetch(`${srv.baseUrl}/api/capabilities?t=${encodeURIComponent(srv.token)}`)
    assert.equal(capQueryRes.status, 401)

    // POST /api/auth/login?token=<token> with empty JSON body -> 401 and no hm_session cookie
    const loginQueryRes = await fetch(`${srv.baseUrl}/api/auth/login?token=${encodeURIComponent(srv.token)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
    assert.equal(loginQueryRes.status, 401)
    assert.equal(loginQueryRes.headers.get('set-cookie'), null)

    const entries = readAudit(srv.auditPath)
    assert.equal(entries.length, 1)
    assert.equal(entries[0].kind, 'auth.login')
    assert.equal(entries[0].ok, false)
  } finally {
    await srv.stop()
  }
})

test('GET /api/auth/pairing mints a one-time code that exchanges once and rejects replay with 401', async () => {
  const srv = await startBridge()
  try {
    const pairRes = await fetch(`${srv.baseUrl}/api/auth/pairing`, {
      headers: { authorization: `Bearer ${srv.token}` },
    })
    assert.equal(pairRes.status, 200)
    const pairBody = await pairRes.json()
    assert.equal(pairBody.ok, true)
    assert.ok(Array.isArray(pairBody.targets) && pairBody.targets.length > 0)

    const pairingUrl = new URL(pairBody.targets[0].url)
    const oneTimeCode = pairingUrl.searchParams.get('token')
    assert.ok(oneTimeCode && oneTimeCode.length >= 6, 'pairing URL contains one-time code')
    assert.notEqual(oneTimeCode, srv.token, 'pairing code must not expose permanent app token')

    // First exchange succeeds and sets HttpOnly + SameSite=Strict cookie
    const firstExchange = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: oneTimeCode }),
    })
    assert.equal(firstExchange.status, 200)
    assert.equal(firstExchange.headers.get('cache-control'), 'no-store')
    const setCookie = firstExchange.headers.get('set-cookie')
    assert.ok(setCookie && setCookie.includes('HttpOnly'), 'pairing exchange sets HttpOnly cookie')
    assert.ok(setCookie.includes('SameSite=Strict'), 'pairing exchange sets SameSite=Strict cookie')

    // Issued cookie authorizes authenticated API requests
    const meRes = await fetch(`${srv.baseUrl}/api/me`, {
      headers: { cookie: setCookie.split(';')[0] },
    })
    assert.equal(meRes.status, 200)

    // Replaying the same one-time code fails with 401 and no Set-Cookie
    const replayExchange = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: oneTimeCode }),
    })
    assert.equal(replayExchange.status, 401)
    assert.equal(replayExchange.headers.get('set-cookie'), null)

    const entries = readAudit(srv.auditPath)
    assert.equal(entries.length, 3)
    assert.equal(entries[0].kind, 'auth.pairing')
    assert.equal(entries[1].kind, 'auth.login')
    assert.equal(entries[1].ok, true)
    assert.equal(entries[2].kind, 'auth.login')
    assert.equal(entries[2].ok, false)
  } finally {
    await srv.stop()
  }
})

test('WebSocket upgrade rejects mismatched or null Origin with 403 and unknown /ws/* path with 404', async () => {
  const srv = await startBridge()
  try {
    // Mismatched Origin -> 403 Forbidden (even with valid Bearer auth)
    const mismatchedOriginRes = await sendRawTcp(
      srv.port,
      `GET /ws/chat HTTP/1.1\r\nHost: 127.0.0.1:${srv.port}\r\nOrigin: https://evil.example\r\nAuthorization: Bearer ${srv.token}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`,
    )
    assert.match(mismatchedOriginRes, /^HTTP\/1\.1 403 Forbidden/)

    // Origin: null -> 403 Forbidden (even with valid Bearer auth)
    const nullOriginRes = await sendRawTcp(
      srv.port,
      `GET /ws/chat HTTP/1.1\r\nHost: 127.0.0.1:${srv.port}\r\nOrigin: null\r\nAuthorization: Bearer ${srv.token}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`,
    )
    assert.match(nullOriginRes, /^HTTP\/1\.1 403 Forbidden/)

    // Authorized upgrade with matching Origin to unknown /ws/* path -> 404 Not Found
    const unknownWsPathRes = await sendRawTcp(
      srv.port,
      `GET /ws/unknown HTTP/1.1\r\nHost: 127.0.0.1:${srv.port}\r\nOrigin: http://127.0.0.1:${srv.port}\r\nAuthorization: Bearer ${srv.token}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`,
    )
    assert.match(unknownWsPathRes, /^HTTP\/1\.1 404 Not Found/)
  } finally {
    await srv.stop()
  }
})

test('auth routes reject disallowed HTTP methods with 405 and malformed login JSON with 401 + audit', async () => {
  const srv = await startBridge()
  try {
    // Disallowed HTTP methods on /auth -> 405
    const putAuth = await fetch(`${srv.baseUrl}/auth`, { method: 'PUT', redirect: 'manual' })
    assert.equal(putAuth.status, 405)

    const deleteAuth = await fetch(`${srv.baseUrl}/auth`, { method: 'DELETE', redirect: 'manual' })
    assert.equal(deleteAuth.status, 405)

    // Disallowed HTTP methods on /api/auth/login -> 405
    const getLogin = await fetch(`${srv.baseUrl}/api/auth/login`, { method: 'GET' })
    assert.equal(getLogin.status, 405)

    const putLogin = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: srv.token }),
    })
    assert.equal(putLogin.status, 405)

    // Malformed JSON body on POST /api/auth/login -> 401, no Set-Cookie, failed auth.login audit entry
    const malformedRes = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{not-valid-json',
    })
    assert.equal(malformedRes.status, 401)
    assert.equal(malformedRes.headers.get('set-cookie'), null)

    const entries = readAudit(srv.auditPath)
    assert.equal(entries.length, 1)
    assert.equal(entries[0].kind, 'auth.login')
    assert.equal(entries[0].ok, false)
  } finally {
    await srv.stop()
  }
})

test('GET /api/auth/pairing returns an 8-character single-use code and expiresAt', async () => {
  const srv = await startBridge()
  try {
    const before = Date.now()
    const res = await fetch(`${srv.baseUrl}/api/auth/pairing`, {
      headers: { authorization: `Bearer ${srv.token}` },
    })
    assert.equal(res.status, 200)
    const data = await res.json()
    assert.equal(data.ok, true)
    assert.equal(typeof data.code, 'string')
    assert.match(data.code, /^[A-Z0-9]{8}$/)
    assert.equal(typeof data.expiresAt, 'number')
    assert.ok(data.expiresAt > before, 'expiresAt should be in the future')

    // The returned 8-character code can be exchanged for a session cookie once
    const loginRes = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: data.code }),
    })
    assert.equal(loginRes.status, 200)
    assert.ok(loginRes.headers.get('set-cookie'), 'pairing code login should establish session cookie')

    // Reusing the same single-use code must fail with 401
    const reuseRes = await fetch(`${srv.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: data.code }),
    })
    assert.equal(reuseRes.status, 401)
  } finally {
    await srv.stop()
  }
})

test('GET /api/auth/pairing omits QR on 127.0.0.1 without tailscale serve, and emits verified QR for 0.0.0.0 or active tailscale serve', async () => {
  // 1. Default 127.0.0.1 without tailscale serve -> omits QR
  const fakeTsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hm-ts-bin-'))
  try {
    const fakeNoServe = path.join(fakeTsDir, 'ts-no-serve')
    fs.writeFileSync(
      fakeNoServe,
      `#!${process.execPath}
const args = process.argv.slice(2).join(' ')
if (args === 'status --json') console.log(JSON.stringify({ Self: { DNSName: 'box.tail1.ts.net.' } }))
else if (args === 'serve status --json') console.log('{}')
`,
      { mode: 0o755 },
    )
    const srvNoServe = await startBridge({ HM_HOST: '127.0.0.1', HP_TAILSCALE_BIN: fakeNoServe })
    try {
      const res = await fetch(`${srvNoServe.baseUrl}/api/auth/pairing`, {
        headers: { authorization: `Bearer ${srvNoServe.token}` },
      })
      assert.equal(res.status, 200)
      const body = await res.json()
      assert.equal(body.reachable, false)
      assert.equal(body.loopback, true)
      assert.equal(body.reason, 'tailscale_serve_inactive')
      assert.equal(body.qrPng, null)
      assert.equal(body.qrRows, null)
      assert.equal(body.qrSvg, null)
      assert.equal(body.targets.find((t) => t.kind === 'tailscale')?.reachable, false)
    } finally {
      await srvNoServe.stop()
    }

    // 2. Active tailscale serve forwarding to 127.0.0.1:<port> -> emits verified Tailscale HTTPS QR even on 127.0.0.1
    const fakeActiveServe = path.join(fakeTsDir, 'ts-active-serve')
    fs.writeFileSync(
      fakeActiveServe,
      `#!${process.execPath}
const args = process.argv.slice(2).join(' ')
const port = process.env.HM_PORT || '4097'
if (args === 'status --json') console.log(JSON.stringify({ Self: { DNSName: 'box.tail1.ts.net.' } }))
else if (args === 'serve status --json') console.log(JSON.stringify({
  TCP: { '443': { HTTPS: true } },
  Web: { 'box.tail1.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:' + port } } } }
}))
`,
      { mode: 0o755 },
    )
    const srvActiveServe = await startBridge({ HM_HOST: '127.0.0.1', HP_TAILSCALE_BIN: fakeActiveServe })
    try {
      const res = await fetch(`${srvActiveServe.baseUrl}/api/auth/pairing`, {
        headers: { authorization: `Bearer ${srvActiveServe.token}` },
      })
      assert.equal(res.status, 200)
      const body = await res.json()
      assert.equal(body.reachable, true)
      assert.equal(body.tailscaleServe, true)
      assert.equal(body.bindHost, '127.0.0.1')
      assert.equal(body.reason, null)
      assert.ok(typeof body.qrPng === 'string' && body.qrPng.startsWith('data:image/png;base64,'))
      assert.ok(Array.isArray(body.qrRows) && body.qrRows.length >= 21)
      assert.ok(typeof body.qrSvg === 'string' && body.qrSvg.startsWith('<svg'))
    } finally {
      await srvActiveServe.stop()
    }

    // 3. HM_HOST=0.0.0.0 -> emits verified LAN QR (when a non-loopback interface exists)
    const srvLan = await startBridge({ HM_HOST: '0.0.0.0', HP_TAILSCALE_BIN: '/nonexistent-tailscale-bin' })
    try {
      const res = await fetch(`${srvLan.baseUrl}/api/auth/pairing`, {
        headers: { authorization: `Bearer ${srvLan.token}` },
      })
      assert.equal(res.status, 200)
      const body = await res.json()
      assert.equal(body.bindHost, '0.0.0.0')
      assert.equal(body.loopback, false)
      if (body.lanIp) {
        assert.equal(body.reachable, true)
        assert.ok(typeof body.qrPng === 'string' && body.qrPng.startsWith('data:image/png;base64,'))
      }
    } finally {
      await srvLan.stop()
    }
  } finally {
    fs.rmSync(fakeTsDir, { recursive: true, force: true })
  }
})

