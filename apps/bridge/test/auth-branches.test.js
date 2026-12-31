import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createAuth, isAllowedWsOrigin } from '../src/auth.js'

const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex')

function makeTempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

function cfgFor(dir, overrides = {}) {
  return {
    dataDir: dir,
    tokenPath: path.join(dir, 'token'),
    auditPath: path.join(dir, 'audit.jsonl'),
    cookieName: 'hm_session',
    sessionTtlMs: 60_000,
    ...overrides,
  }
}

test('isAllowedWsOrigin: rejects non-string origins and missing/empty hosts, accepts array-valued hosts', () => {
  // Non-string origin values are rejected
  assert.equal(
    isAllowedWsOrigin({ headers: { host: 'example.ts.net:8444', origin: ['https://example.ts.net:8444'] } }),
    false,
  )
  assert.equal(
    isAllowedWsOrigin({ headers: { host: 'example.ts.net:8444', origin: 123 } }),
    false,
  )

  // Missing or empty host / x-forwarded-host headers are rejected when origin is present
  assert.equal(
    isAllowedWsOrigin({ headers: { origin: 'https://example.ts.net:8444' } }),
    false,
  )
  assert.equal(
    isAllowedWsOrigin({ headers: { host: '   ', origin: 'https://example.ts.net:8444' } }),
    false,
  )
  assert.equal(
    isAllowedWsOrigin({ headers: { host: [''], origin: 'https://example.ts.net:8444' } }),
    false,
  )

  // Array-valued host and x-forwarded-host headers use the first entry
  assert.equal(
    isAllowedWsOrigin({
      headers: {
        host: ['example.ts.net:8444', 'other.example'],
        origin: 'https://example.ts.net:8444',
      },
    }),
    true,
  )
  assert.equal(
    isAllowedWsOrigin({
      headers: {
        host: '127.0.0.1:8787',
        'x-forwarded-host': ['example.ts.net:8444, proxy.local', 'ignored.local'],
        origin: 'https://example.ts.net:8444',
      },
    }),
    true,
  )
  assert.equal(
    isAllowedWsOrigin({
      headers: {
        host: ['evil.example', 'example.ts.net:8444'],
        origin: 'https://example.ts.net:8444',
      },
    }),
    false,
  )
})

test('cookieHeader: handles array-valued x-forwarded-proto from loopback addresses', (t) => {
  const dir = makeTempDir(t, 'hm-auth-proto-')
  const auth = createAuth(cfgFor(dir, { sessionTtlMs: 1000 }))
  const expectedBase = 'hm_session=tok123; Path=/; HttpOnly; SameSite=Strict; Max-Age=1'

  for (const remoteAddress of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) {
    assert.equal(
      auth.cookieHeader('tok123', {
        socket: { remoteAddress },
        headers: { 'x-forwarded-proto': ['https', 'http'] },
      }),
      `${expectedBase}; Secure`,
    )
    assert.equal(
      auth.cookieHeader('tok123', {
        socket: { remoteAddress },
        headers: { 'x-forwarded-proto': ['HTTPS, http', 'http'] },
      }),
      `${expectedBase}; Secure`,
    )
    assert.equal(
      auth.cookieHeader('tok123', {
        socket: { remoteAddress },
        headers: { 'x-forwarded-proto': ['http', 'https'] },
      }),
      expectedBase,
    )
  }

  // Non-string first element in array does not set Secure
  assert.equal(
    auth.cookieHeader('tok123', {
      socket: { remoteAddress: '127.0.0.1' },
      headers: { 'x-forwarded-proto': [null, 'https'] },
    }),
    expectedBase,
  )
})

test('authorized: handles empty-name cookies, array/non-Bearer Authorization headers, and undefined req.url', (t) => {
  const dir = makeTempDir(t, 'hm-auth-parse-')
  const auth = createAuth(cfgFor(dir))
  const cookie = auth.exchange(auth.token)
  assert.ok(cookie)

  // parseCookies skips empty-name segments like `=orphan`
  assert.equal(
    auth.authorized({
      url: '/api/me',
      headers: { cookie: `=orphan; hm_session=${cookie}` },
      method: 'GET',
    }),
    true,
  )
  assert.equal(
    auth.authorized({
      url: '/api/me',
      headers: { cookie: '=orphan;   =another' },
      method: 'GET',
    }),
    false,
  )

  // bearerToken accepts array-valued Authorization headers and rejects non-Bearer schemes
  assert.equal(
    auth.authorized({
      url: '/api/me',
      headers: { authorization: [`Bearer ${auth.token}`, 'Bearer ignored'] },
      method: 'GET',
    }),
    true,
  )
  assert.equal(
    auth.authorized({
      url: '/api/me',
      headers: { authorization: 'Basic dXNlcjpwYXNz' },
      method: 'GET',
    }),
    false,
  )

  // undefined req.url falls back to '/'
  assert.equal(
    auth.authorized({
      url: undefined,
      headers: { cookie: `hm_session=${cookie}` },
      method: 'GET',
    }),
    true,
  )
  assert.equal(
    auth.authorized({
      headers: { authorization: `Bearer ${auth.token}` },
      method: 'GET',
    }),
    true,
  )
})

test('exchange: accepts one-time pairing codes when token does not match', (t) => {
  const dir = makeTempDir(t, 'hm-auth-pair-')
  const consumed = []
  const auth = createAuth(cfgFor(dir), {
    pairCodes: {
      consume(code) {
        consumed.push(code)
        return code === 'valid-pair-code'
      },
    },
  })

  assert.equal(auth.exchange('invalid-pair-code'), null)
  const session = auth.exchange('valid-pair-code')
  assert.ok(session)
  assert.deepEqual(consumed, ['invalid-pair-code', 'valid-pair-code'])
  assert.equal(
    auth.authorized({ url: '/api/me', headers: { cookie: `hm_session=${session}` }, method: 'GET' }),
    true,
  )
})

test('healthProof: validates nonce format and computes expected HMAC-SHA256 digest', (t) => {
  const dir = makeTempDir(t, 'hm-auth-health-')
  const auth = createAuth(cfgFor(dir))

  const validNonce = 'nonce_A1.b-2'
  const expected = crypto
    .createHmac('sha256', auth.token)
    .update(`hermes-pilot-healthz:${validNonce}`)
    .digest('hex')
  assert.equal(auth.healthProof(validNonce), expected)

  // Boundary: exactly 128 allowed characters succeeds
  const maxNonce = 'a'.repeat(128)
  const expectedMax = crypto
    .createHmac('sha256', auth.token)
    .update(`hermes-pilot-healthz:${maxNonce}`)
    .digest('hex')
  assert.equal(auth.healthProof(maxNonce), expectedMax)

  // Non-string values return null
  for (const bad of [null, undefined, 123, {}, ['abc'], true]) {
    assert.equal(auth.healthProof(bad), null)
  }

  // Empty string, invalid characters, and >128 characters return null
  assert.equal(auth.healthProof(''), null)
  assert.equal(auth.healthProof('bad nonce'), null)
  assert.equal(auth.healthProof('bad/nonce'), null)
  assert.equal(auth.healthProof('bad:nonce'), null)
  assert.equal(auth.healthProof('a'.repeat(129)), null)
})

test('audit: creates JSONL file and ignores write errors when auditPath is a directory', (t) => {
  const dir = makeTempDir(t, 'hm-auth-audit-')
  const nestedAuditPath = path.join(dir, 'nested', 'logs', 'audit.jsonl')
  const auth = createAuth(cfgFor(dir, { auditPath: nestedAuditPath }))

  auth.audit({ event: 'login', ok: true })
  auth.audit({ event: 'revoke', count: 2 })

  const lines = fs.readFileSync(nestedAuditPath, 'utf8').trim().split('\n')
  assert.equal(lines.length, 2)
  const first = JSON.parse(lines[0])
  const second = JSON.parse(lines[1])
  assert.equal(first.event, 'login')
  assert.equal(first.ok, true)
  assert.ok(!Number.isNaN(Date.parse(first.at)))
  assert.equal(second.event, 'revoke')
  assert.equal(second.count, 2)

  // Directory collision at auditPath triggers catch without throwing
  const badAuditDir = path.join(dir, 'audit-dir')
  fs.mkdirSync(badAuditDir)
  const failingAuth = createAuth(cfgFor(dir, { auditPath: badAuditDir }))
  assert.doesNotThrow(() => failingAuth.audit({ event: 'should-not-throw' }))
})

test('sessions persistence: handles missing lastSeen/created timestamps and sessions.json write failure', (t) => {
  const dir = makeTempDir(t, 'hm-auth-persist-')
  const cfg = cfgFor(dir, { sessionTtlMs: 60_000 })
  const token = 'seeded-token-value-1234567890'
  fs.writeFileSync(cfg.tokenPath, token, { mode: 0o600 })
  const fingerprint = sha256(token).slice(0, 16)

  const cookieMissingLastSeen = 'cookie-missing-last-seen'
  const cookieMissingBoth = 'cookie-missing-both'
  const createdAt = Date.now() - 1000

  // Seed sessions.json with a record missing lastSeen and a record missing both timestamps
  fs.writeFileSync(
    path.join(dir, 'sessions.json'),
    JSON.stringify({
      version: 1,
      tokenFingerprint: fingerprint,
      sessions: {
        [sha256(cookieMissingLastSeen)]: { created: createdAt },
        [sha256(cookieMissingBoth)]: {},
      },
    }),
  )

  const auth = createAuth(cfg)
  // prune() drops the record missing both timestamps (fallback to 0) and keeps the record with created
  const listed = auth.sessions()
  assert.equal(listed.length, 1)
  assert.equal(listed[0].created, new Date(createdAt).toISOString())
  assert.equal(listed[0].lastSeen, new Date(createdAt).toISOString())

  // authorized() uses rec.lastSeen ?? rec.created fallback for the remaining record
  assert.equal(
    auth.authorized({ url: '/api/me', headers: { cookie: `hm_session=${cookieMissingLastSeen}` }, method: 'GET' }),
    true,
  )
  assert.equal(
    auth.authorized({ url: '/api/me', headers: { cookie: `hm_session=${cookieMissingBoth}` }, method: 'GET' }),
    false,
  )

  // Also cover authorized() fallback when both lastSeen and created are missing (record survives prune with huge TTL)
  const dir2 = makeTempDir(t, 'hm-auth-persist-ttl-')
  const cfg2 = cfgFor(dir2, { sessionTtlMs: Number.MAX_SAFE_INTEGER })
  fs.writeFileSync(cfg2.tokenPath, token, { mode: 0o600 })
  fs.writeFileSync(
    path.join(dir2, 'sessions.json'),
    JSON.stringify({
      version: 1,
      tokenFingerprint: fingerprint,
      sessions: {
        [sha256(cookieMissingBoth)]: {},
      },
    }),
  )
  const auth2 = createAuth(cfg2)
  assert.equal(
    auth2.authorized({ url: '/api/me', headers: { cookie: `hm_session=${cookieMissingBoth}` }, method: 'GET' }),
    true,
  )

  // Directory collision at sessions.json exercises flush() catch block without breaking auth
  const dir3 = makeTempDir(t, 'hm-auth-flush-fail-')
  const cfg3 = cfgFor(dir3)
  fs.mkdirSync(path.join(dir3, 'sessions.json'))
  const auth3 = createAuth(cfg3)
  const issued = auth3.exchange(auth3.token)
  assert.ok(issued)
  assert.equal(
    auth3.authorized({ url: '/api/me', headers: { cookie: `hm_session=${issued}` }, method: 'GET' }),
    true,
  )
})
