import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import {
  buildVapidAuthHeader,
  encryptPushPayload,
  fromBase64Url,
  generateVapidKeys,
  toBase64Url,
  validateSubscription,
} from '../src/push-crypto.js'

function makeUaKeys() {
  const ecdh = crypto.createECDH('prime256v1')
  ecdh.generateKeys()
  const auth = crypto.randomBytes(16)
  return {
    ecdh,
    p256dh: toBase64Url(ecdh.getPublicKey(null, 'uncompressed')),
    auth: toBase64Url(auth),
    authBuf: auth,
  }
}

/** RFC 8291 aes128gcm decryptor to verify round-trip correctness. */
function decryptAes128Gcm(body, uaEcdh, authSecret) {
  const salt = body.subarray(0, 16)
  const rs = body.readUInt32BE(16)
  const idLen = body[20]
  assert.equal(rs, 4096)
  assert.equal(idLen, 65)
  const asPublic = body.subarray(21, 21 + idLen)
  const ciphertextWithTag = body.subarray(21 + idLen)
  const ciphertext = ciphertextWithTag.subarray(0, ciphertextWithTag.length - 16)
  const tag = ciphertextWithTag.subarray(ciphertextWithTag.length - 16)

  const uaPublic = uaEcdh.getPublicKey(null, 'uncompressed')
  const shared = uaEcdh.computeSecret(asPublic)
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'utf8'), uaPublic, asPublic])
  const ikm = Buffer.from(crypto.hkdfSync('sha256', shared, authSecret, keyInfo, 32))
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0', 'utf8'), 16))
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0', 'utf8'), 12))

  const decipher = crypto.createDecipheriv('aes-128-gcm', cek, nonce)
  decipher.setAuthTag(tag)
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()])
  assert.equal(decrypted[decrypted.length - 1], 0x02, 'final RFC 8291 record delimiter must be 0x02')
  return decrypted.subarray(0, decrypted.length - 1).toString('utf8')
}

test('generateVapidKeys creates a valid uncompressed P-256 key pair and ES256 JWT verifies', () => {
  const keys = generateVapidKeys()
  const pubRaw = fromBase64Url(keys.publicKey)
  assert.ok(pubRaw)
  assert.equal(pubRaw.length, 65)
  assert.equal(pubRaw[0], 0x04)

  const header = buildVapidAuthHeader({
    endpoint: 'https://fcm.googleapis.com/fcm/send/abc123',
    publicKey: keys.publicKey,
    privateKey: keys.privateKey,
    subject: 'https://pilot.tailnet.ts.net',
    nowSec: 1_700_000_000,
  })
  assert.match(header, /^vapid t=[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+, k=[A-Za-z0-9_-]+$/)
  const [, jwt, k] = /^vapid t=([^,]+), k=(.+)$/.exec(header)
  assert.equal(k, keys.publicKey)

  const [hB64, cB64, sB64] = jwt.split('.')
  const claims = JSON.parse(fromBase64Url(cB64).toString('utf8'))
  assert.equal(claims.aud, 'https://fcm.googleapis.com')
  assert.equal(claims.sub, 'https://pilot.tailnet.ts.net')
  assert.equal(claims.exp, 1_700_000_000 + 12 * 3600)

  const pubKeyObj = crypto.createPublicKey({
    key: {
      kty: 'EC',
      crv: 'P-256',
      x: toBase64Url(pubRaw.subarray(1, 33)),
      y: toBase64Url(pubRaw.subarray(33, 65)),
    },
    format: 'jwk',
  })
  const verified = crypto.verify(
    'sha256',
    Buffer.from(`${hB64}.${cB64}`),
    { key: pubKeyObj, dsaEncoding: 'ieee-p1363' },
    fromBase64Url(sB64),
  )
  assert.equal(verified, true)
})

test('encryptPushPayload produces valid RFC 8291 aes128gcm ciphertext decryptable by recipient', () => {
  const ua = makeUaKeys()
  const payload = JSON.stringify({
    type: 'approval',
    title: 'Approval needed: Deploy fix',
    body: 'Board: mobile',
    url: '/#inbox:t_42',
    badge: 2,
  })
  const encrypted = encryptPushPayload({ payload, p256dh: ua.p256dh, auth: ua.auth })
  assert.ok(encrypted.length > 86 + 16)
  const decrypted = decryptAes128Gcm(encrypted, ua.ecdh, ua.authBuf)
  assert.equal(decrypted, payload)
})

test('validateSubscription enforces HTTPS endpoints and valid P-256/auth keys', () => {
  const ua = makeUaKeys()
  const ok = validateSubscription({
    endpoint: 'https://updates.push.services.mozilla.com/wpush/v2/token',
    keys: { p256dh: ua.p256dh, auth: ua.auth },
  })
  assert.ok(ok)
  assert.equal(ok.endpoint, 'https://updates.push.services.mozilla.com/wpush/v2/token')

  // Rejects HTTP (SSRF / insecure)
  assert.equal(
    validateSubscription({
      endpoint: 'http://127.0.0.1:4097/push',
      keys: { p256dh: ua.p256dh, auth: ua.auth },
    }),
    null,
  )
  // Rejects bad p256dh length
  assert.equal(
    validateSubscription({
      endpoint: 'https://fcm.googleapis.com/fcm/send/1',
      keys: { p256dh: toBase64Url(Buffer.alloc(32, 1)), auth: ua.auth },
    }),
    null,
  )
  // Rejects bad auth length
  assert.equal(
    validateSubscription({
      endpoint: 'https://fcm.googleapis.com/fcm/send/1',
      keys: { p256dh: ua.p256dh, auth: toBase64Url(Buffer.alloc(8, 2)) },
    }),
    null,
  )
})

test('validateSubscription blocks SSRF targets (private/loopback/link-local/IPv6/credentials/non-443) and allows public HTTPS', () => {
  const ua = makeUaKeys()
  const keys = { p256dh: ua.p256dh, auth: ua.auth }

  const blocked = [
    'http://fcm.googleapis.com/fcm/send/1',
    'https://user:pass@fcm.googleapis.com/fcm/send/1',
    'https://fcm.googleapis.com:8443/fcm/send/1',
    'https://localhost/push',
    'https://sub.localhost/push',
    'https://foo.local/push',
    'https://bar.internal/push',
    'https://router.home.arpa/push',
    'https://intranet/push',
    'https://127.0.0.1/push',
    'https://10.0.0.1/push',
    'https://172.16.0.1/push',
    'https://192.168.1.1/push',
    'https://169.254.169.254/latest/meta-data/',
    'https://100.64.0.1/push',
    'https://0.0.0.0/push',
    'https://255.255.255.255/push',
    'https://[::1]/push',
    'https://[::ffff:127.0.0.1]/push',
    'https://[::ffff:169.254.169.254]/push',
    'https://[fc00::1]/push',
    'https://[fe80::1]/push',
    'https://[64:ff9b::127.0.0.1]/push',
    'https://[2002:7f00:1::1]/push',
    'https://[ff02::1]/push',
  ]
  for (const endpoint of blocked) {
    assert.equal(validateSubscription({ endpoint, keys }), null, `expected SSRF endpoint to be rejected: ${endpoint}`)
  }

  const allowed = [
    'https://fcm.googleapis.com/fcm/send/abc',
    'https://web.push.apple.com/token123',
    'https://updates.push.services.mozilla.com/wpush/v2/token',
    'https://push.example.test:443/sub/1',
  ]
  for (const endpoint of allowed) {
    const valid = validateSubscription({ endpoint, keys })
    assert.ok(valid, `expected public HTTPS endpoint to be accepted: ${endpoint}`)
  }
})
