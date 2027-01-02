/**
 * Zero-dependency Web Push crypto helpers (RFC 8292 VAPID + RFC 8291 aes128gcm).
 *
 * Uses Node.js >=22 built-in `node:crypto` (P-256 ECDH, HKDF-SHA256, AES-128-GCM, ES256 JWT)
 * so Hermes Pilot keeps its minimal dependency footprint.
 */

import crypto from 'node:crypto'

const P256_UNCOMPRESSED_BYTES = 65
const AUTH_SECRET_BYTES = 16
const SALT_BYTES = 16
const RECORD_SIZE = 4096
const MAX_ENDPOINT_LENGTH = 2048
const MAX_PAYLOAD_BYTES = 3500
const VAPID_TTL_SEC = 12 * 3600

/**
 * Decode a base64url string into a Buffer.
 * @param {unknown} value
 * @returns {Buffer|null}
 */
export function fromBase64Url(value) {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed || !/^[A-Za-z0-9_-]+$/.test(trimmed)) return null
  try {
    return Buffer.from(trimmed, 'base64url')
  } catch {
    return null
  }
}

/**
 * Encode a Buffer or Uint8Array to base64url without padding.
 * @param {Buffer|Uint8Array} buf
 * @returns {string}
 */
export function toBase64Url(buf) {
  return Buffer.from(buf).toString('base64url')
}

/**
 * Generate a fresh EC P-256 VAPID key pair.
 *
 * @returns {{ publicKey: string, privateKey: JsonWebKey }}
 */
export function generateVapidKeys() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const pubJwk = publicKey.export({ format: 'jwk' })
  const privJwk = privateKey.export({ format: 'jwk' })
  const x = Buffer.from(pubJwk.x, 'base64url')
  const y = Buffer.from(pubJwk.y, 'base64url')
  const uncompressed = Buffer.concat([Buffer.from([0x04]), x, y])
  return {
    publicKey: toBase64Url(uncompressed),
    privateKey: privJwk,
  }
}

/**
 * Validate a browser PushSubscription object.
 *
 * Rejects non-HTTPS endpoints (preventing SSRF to plaintext internal hosts) and
 * checks that `keys.p256dh` is a 65-byte uncompressed P-256 public key and
 * `keys.auth` is a 16-byte authentication secret.
 *
 * @param {unknown} raw
 * @returns {{ endpoint: string, keys: { p256dh: string, auth: string } } | null}
 */
export function validateSubscription(raw) {
  if (!raw || typeof raw !== 'object') return null
  const endpointRaw = typeof raw.endpoint === 'string' ? raw.endpoint.trim() : ''
  if (!endpointRaw || endpointRaw.length > MAX_ENDPOINT_LENGTH) return null
  let parsed
  try {
    parsed = new URL(endpointRaw)
  } catch {
    return null
  }
  if (parsed.protocol !== 'https:') return null

  const keys = raw.keys
  if (!keys || typeof keys !== 'object') return null
  const p256dhBuf = fromBase64Url(keys.p256dh)
  const authBuf = fromBase64Url(keys.auth)
  if (!p256dhBuf || p256dhBuf.length !== P256_UNCOMPRESSED_BYTES || p256dhBuf[0] !== 0x04) return null
  if (!authBuf || authBuf.length !== AUTH_SECRET_BYTES) return null

  return {
    endpoint: parsed.toString(),
    keys: {
      p256dh: toBase64Url(p256dhBuf),
      auth: toBase64Url(authBuf),
    },
  }
}

/**
 * Build the RFC 8292 `Authorization: vapid t=..., k=...` header value.
 *
 * @param {{
 *   endpoint: string,
 *   publicKey: string,
 *   privateKey: JsonWebKey,
 *   subject: string,
 *   nowSec?: number,
 * }} opts
 * @returns {string}
 */
export function buildVapidAuthHeader({ endpoint, publicKey, privateKey, subject, nowSec }) {
  const origin = new URL(endpoint).origin
  const exp = Math.floor(nowSec ?? Date.now() / 1000) + VAPID_TTL_SEC
  const header = toBase64Url(Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' })))
  const claims = toBase64Url(Buffer.from(JSON.stringify({ aud: origin, exp, sub: subject })))
  const signingInput = `${header}.${claims}`
  const keyObj = crypto.createPrivateKey({ key: privateKey, format: 'jwk' })
  const sig = crypto.sign('sha256', Buffer.from(signingInput), {
    key: keyObj,
    dsaEncoding: 'ieee-p1363',
  })
  const jwt = `${signingInput}.${toBase64Url(sig)}`
  return `vapid t=${jwt}, k=${publicKey}`
}

/**
 * Encrypt a Web Push payload using RFC 8291 `aes128gcm` content encoding.
 *
 * @param {{
 *   payload: string | Buffer,
 *   p256dh: string,
 *   auth: string,
 *   salt?: Buffer,
 * }} opts
 * @returns {Buffer}
 */
export function encryptPushPayload({ payload, p256dh, auth, salt }) {
  const uaPublic = fromBase64Url(p256dh)
  const authSecret = fromBase64Url(auth)
  if (!uaPublic || uaPublic.length !== P256_UNCOMPRESSED_BYTES || uaPublic[0] !== 0x04) {
    throw new Error('Invalid p256dh key')
  }
  if (!authSecret || authSecret.length !== AUTH_SECRET_BYTES) {
    throw new Error('Invalid auth secret')
  }

  const plaintextBuf = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload ?? ''), 'utf8')
  if (plaintextBuf.length > MAX_PAYLOAD_BYTES) {
    throw new Error('Push payload exceeds size limit')
  }

  const asEcdh = crypto.createECDH('prime256v1')
  asEcdh.generateKeys()
  const asPublic = asEcdh.getPublicKey(null, 'uncompressed')
  const sharedSecret = asEcdh.computeSecret(uaPublic)

  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'utf8'), uaPublic, asPublic])
  const ikm = Buffer.from(crypto.hkdfSync('sha256', sharedSecret, authSecret, keyInfo, 32))

  const contentSalt = salt && Buffer.isBuffer(salt) && salt.length === SALT_BYTES
    ? salt
    : crypto.randomBytes(SALT_BYTES)

  const cek = Buffer.from(
    crypto.hkdfSync('sha256', ikm, contentSalt, Buffer.from('Content-Encoding: aes128gcm\0', 'utf8'), 16),
  )
  const nonce = Buffer.from(
    crypto.hkdfSync('sha256', ikm, contentSalt, Buffer.from('Content-Encoding: nonce\0', 'utf8'), 12),
  )

  // RFC 8291 final record delimiter is 0x02 (no extra padding bytes needed)
  const padded = Buffer.concat([plaintextBuf, Buffer.from([0x02])])
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce)
  const encrypted = Buffer.concat([cipher.update(padded), cipher.final()])
  const tag = cipher.getAuthTag()

  const rsBuf = Buffer.alloc(4)
  rsBuf.writeUInt32BE(RECORD_SIZE, 0)
  const idLenBuf = Buffer.from([asPublic.length])

  return Buffer.concat([contentSalt, rsBuf, idLenBuf, asPublic, encrypted, tag])
}
