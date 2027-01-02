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

function parseIpv4Octets(host) {
  const parts = host.split('.')
  if (parts.length !== 4) return null
  const nums = []
  for (const part of parts) {
    if (!/^(?:0|[1-9]\d{0,2})$/.test(part)) return null
    const n = Number(part)
    if (n < 0 || n > 255) return null
    nums.push(n)
  }
  return nums
}

function isBlockedIpv4(octets) {
  const [a, b, c] = octets
  if (a === 0) return true // 0.0.0.0/8
  if (a === 10) return true // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true // 100.64.0.0/10
  if (a === 127) return true // 127.0.0.0/8
  if (a === 169 && b === 254) return true // 169.254.0.0/16
  if (a === 172 && b >= 16 && b <= 31) return true // 172.16.0.0/12
  if (a === 192 && b === 0 && c === 0) return true // 192.0.0.0/24
  if (a === 192 && b === 168) return true // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true // 198.18.0.0/15
  if (a >= 224) return true // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved (incl. 255.255.255.255)
  return false
}

function parseIpv6Hextets(raw) {
  const addr = raw.toLowerCase()
  if (!addr || addr.includes('%')) return null
  const halves = addr.split('::')
  if (halves.length > 2) return null

  const parseSide = (side) => {
    if (!side) return []
    const tokens = side.split(':')
    const out = []
    for (let i = 0; i < tokens.length; i += 1) {
      const tok = tokens[i]
      if (tok.includes('.')) {
        if (i !== tokens.length - 1) return null
        const v4 = parseIpv4Octets(tok)
        if (!v4) return null
        out.push((v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3])
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(tok)) return null
        out.push(Number.parseInt(tok, 16))
      }
    }
    return out
  }

  const left = parseSide(halves[0])
  if (!left) return null
  if (halves.length === 1) return left.length === 8 ? left : null
  const right = parseSide(halves[1])
  if (!right) return null
  const missing = 8 - left.length - right.length
  if (missing < 1) return null
  return [...left, ...new Array(missing).fill(0), ...right]
}

function isBlockedIpv6(h) {
  // ::, ::1, and ::/96 (IPv4-compatible)
  if (h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0) return true
  // ::ffff:0:0/96 (IPv4-mapped) — re-check embedded IPv4 against blocked IPv4 ranges
  if (h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0xffff) {
    const v4 = [(h[6] >> 8) & 0xff, h[6] & 0xff, (h[7] >> 8) & 0xff, h[7] & 0xff]
    return isBlockedIpv4(v4)
  }
  // 64:ff9b::/96 (NAT64 well-known) and 64:ff9b:1::/48 (NAT64 local-use)
  if (h[0] === 0x0064 && h[1] === 0xff9b) {
    if (h[2] === 0x0001) return true
    if (h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0) return true
  }
  // fc00::/7 (ULA)
  if ((h[0] & 0xfe00) === 0xfc00) return true
  // fe80::/10 (link-local)
  if ((h[0] & 0xffc0) === 0xfe80) return true
  // ff00::/8 (multicast)
  if ((h[0] & 0xff00) === 0xff00) return true
  // 2002::/16 (6to4)
  if (h[0] === 0x2002) return true
  return false
}

function isAllowedPushUrl(parsed) {
  if (parsed.protocol !== 'https:') return false
  if (parsed.username || parsed.password) return false
  if (parsed.port !== '' && parsed.port !== '443') return false

  const rawHost = parsed.hostname
  if (!rawHost) return false

  // IPv6 literal (URL.hostname wraps IPv6 addresses in brackets)
  if (rawHost.startsWith('[') && rawHost.endsWith(']')) {
    const hextets = parseIpv6Hextets(rawHost.slice(1, -1))
    if (!hextets) return false
    return !isBlockedIpv6(hextets)
  }

  const host = rawHost.replace(/\.+$/, '').toLowerCase()
  if (!host) return false

  const v4 = parseIpv4Octets(host)
  if (v4) return !isBlockedIpv4(v4)

  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.home.arpa') ||
    !host.includes('.')
  ) {
    return false
  }
  return true
}

/**
 * Validate a browser PushSubscription object.
 *
 * Rejects non-HTTPS, credentialed, non-443, private/loopback/link-local/reserved IP,
 * and local/internal/single-label hostnames to prevent SSRF, and checks that
 * `keys.p256dh` is a 65-byte uncompressed P-256 public key and `keys.auth` is a
 * 16-byte authentication secret.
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
  if (!isAllowedPushUrl(parsed)) return null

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
