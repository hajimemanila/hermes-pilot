/**
 * Native VAPID Web Push service for Hermes Pilot bridge.
 *
 * Responsibilities:
 * - Generate and persist a VAPID key pair in `<pluginDataDir>/push/vapid.json` (`0o600`).
 * - Persist bounded device subscriptions and category preferences atomically (`0o600`).
 * - Deliver encrypted RFC 8291 Web Push payloads with RFC 8292 VAPID auth headers.
 * - Prune expired subscriptions cleanly when push services return HTTP 404 or 410.
 * - Enforce per-instance subscription cap and sliding-window alert rate limiting.
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { ApiError } from './api-errors.js'
import { writeJsonAtomic } from './lib/atomic.js'
import {
  buildVapidAuthHeader,
  encryptPushPayload,
  generateVapidKeys,
  validateSubscription,
} from './push-crypto.js'

export const MAX_SUBSCRIPTIONS = 20
const DEFAULT_PUSH_PREFERENCES = Object.freeze({
  enabled: true,
  categories: Object.freeze({
    approvals: true,
    reviews: true,
    pipelines: true,
  }),
})

const PUSH_TTL_SEC = 86_400
const PUSH_TIMEOUT_MS = 10_000
const RATE_WINDOW_MS = 60_000
const RATE_MAX_ALERTS = 10
const TITLE_MAX = 80
const BODY_MAX = 140
const URL_MAX = 200
const TAG_MAX = 80

function pushDirFor(cfg = {}) {
  return (
    cfg.pushDir ??
    path.join(
      cfg.pluginDataDir ?? path.join(cfg.dataDir ?? '.', 'push-data'),
      'push',
    )
  )
}

function vapidSubjectFor(cfg = {}) {
  const dns = typeof cfg.pairing?.tailscaleDns === 'string' ? cfg.pairing.tailscaleDns.trim() : ''
  if (dns && /^[a-z0-9.-]+$/i.test(dns)) return `https://${dns}`
  return 'mailto:hermes-pilot@localhost'
}

function endpointHash(endpoint) {
  return crypto.createHash('sha256').update(String(endpoint)).digest('hex').slice(0, 16)
}

function clipText(value, max) {
  const clean = String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!clean) return ''
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean
}

function sanitizeUrl(raw) {
  const s = String(raw ?? '/#inbox').trim()
  if (!s.startsWith('/') && !s.startsWith('#')) return '/#inbox'
  const normalized = s.startsWith('#') ? `/${s}` : s
  if (normalized.startsWith('//')) return '/#inbox'
  return normalized.slice(0, URL_MAX)
}

/**
 * Sanitize an outgoing push payload so only concise metadata and safe deep links leave the bridge.
 * Never allows auth tokens, secrets, or full transcripts.
 *
 * @param {object} raw
 * @returns {{ type: string, title: string, body: string, url: string, tag: string, badge: number|null, ts: number }}
 */
export function sanitizePushPayload(raw = {}) {
  const allowedTypes = new Set(['approval', 'review', 'pipeline', 'test'])
  const type = allowedTypes.has(raw.type) ? raw.type : 'test'
  const badgeNum = Number(raw.badge)
  return {
    type,
    title: clipText(raw.title || 'Hermes Pilot', TITLE_MAX),
    body: clipText(raw.body || '', BODY_MAX),
    url: sanitizeUrl(raw.url),
    tag: clipText(raw.tag || `hp-${type}`, TAG_MAX),
    badge: Number.isFinite(badgeNum) && badgeNum >= 0 ? Math.min(999, Math.floor(badgeNum)) : null,
    ts: Number.isFinite(Number(raw.ts)) ? Number(raw.ts) : Date.now(),
  }
}

function normalizePreferences(raw, base = DEFAULT_PUSH_PREFERENCES) {
  const src = raw && typeof raw === 'object' ? raw : {}
  const cats = src.categories && typeof src.categories === 'object' ? src.categories : {}
  return {
    enabled: typeof src.enabled === 'boolean' ? src.enabled : Boolean(base.enabled),
    categories: {
      approvals: typeof cats.approvals === 'boolean' ? cats.approvals : Boolean(base.categories.approvals),
      reviews: typeof cats.reviews === 'boolean' ? cats.reviews : Boolean(base.categories.reviews),
      pipelines: typeof cats.pipelines === 'boolean' ? cats.pipelines : Boolean(base.categories.pipelines),
    },
  }
}

/**
 * Create the bridge Web Push service.
 *
 * @param {object} cfg Bridge config
 * @param {{
 *   fetchImpl?: Function,
 *   now?: () => number,
 *   logger?: object,
 *   maxSubscriptions?: number,
 *   rateWindowMs?: number,
 *   rateMaxAlerts?: number,
 * }} [opts]
 */
export function createPushService(cfg = {}, opts = {}) {
  const dir = pushDirFor(cfg)
  const vapidPath = path.join(dir, 'vapid.json')
  const storePath = path.join(dir, 'subscriptions.json')
  const fetchImpl = typeof opts.fetchImpl === 'function' ? opts.fetchImpl : globalThis.fetch
  const now = typeof opts.now === 'function' ? opts.now : () => Date.now()
  const log = opts.logger ?? console
  const maxSubscriptions = Math.max(1, Number(opts.maxSubscriptions) || MAX_SUBSCRIPTIONS)
  const rateWindowMs = Math.max(1000, Number(opts.rateWindowMs) || RATE_WINDOW_MS)
  const rateMaxAlerts = Math.max(1, Number(opts.rateMaxAlerts) || RATE_MAX_ALERTS)

  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })

  function loadOrCreateVapid() {
    try {
      const parsed = JSON.parse(fs.readFileSync(vapidPath, 'utf8'))
      if (
        parsed &&
        typeof parsed.publicKey === 'string' &&
        parsed.publicKey.length > 40 &&
        parsed.privateKey &&
        typeof parsed.privateKey === 'object'
      ) {
        return {
          publicKey: parsed.publicKey,
          privateKey: parsed.privateKey,
          subject: typeof parsed.subject === 'string' && parsed.subject ? parsed.subject : vapidSubjectFor(cfg),
        }
      }
    } catch {
      /* first run or corrupt file — regenerate */
    }
    const keys = generateVapidKeys()
    const record = {
      version: 1,
      publicKey: keys.publicKey,
      privateKey: keys.privateKey,
      subject: vapidSubjectFor(cfg),
      createdAt: new Date(now()).toISOString(),
    }
    writeJsonAtomic(vapidPath, record, { mode: 0o600, newline: true })
    return { publicKey: record.publicKey, privateKey: record.privateKey, subject: record.subject }
  }

  function loadStore() {
    try {
      const parsed = JSON.parse(fs.readFileSync(storePath, 'utf8'))
      if (!parsed || typeof parsed !== 'object') {
        return { version: 1, preferences: normalizePreferences(null), subscriptions: [] }
      }
      const subs = []
      const seen = new Set()
      for (const item of Array.isArray(parsed.subscriptions) ? parsed.subscriptions : []) {
        const valid = validateSubscription(item)
        if (!valid || seen.has(valid.endpoint)) continue
        seen.add(valid.endpoint)
        subs.push({
          id: endpointHash(valid.endpoint),
          endpoint: valid.endpoint,
          keys: valid.keys,
          lang: item.lang === 'ja' ? 'ja' : 'en',
          label: clipText(item.label || '', 64),
          createdAt: typeof item.createdAt === 'string' ? item.createdAt : new Date(now()).toISOString(),
          updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : new Date(now()).toISOString(),
        })
        if (subs.length >= maxSubscriptions) break
      }
      return {
        version: 1,
        preferences: normalizePreferences(parsed.preferences),
        subscriptions: subs,
      }
    } catch {
      return { version: 1, preferences: normalizePreferences(null), subscriptions: [] }
    }
  }

  const vapid = loadOrCreateVapid()
  let store = loadStore()
  const alertTimestamps = []

  function persistStore() {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    writeJsonAtomic(storePath, store, { mode: 0o600, newline: true })
  }

  function allowAlert() {
    const t = now()
    while (alertTimestamps.length > 0 && t - alertTimestamps[0] >= rateWindowMs) {
      alertTimestamps.shift()
    }
    if (alertTimestamps.length >= rateMaxAlerts) return false
    alertTimestamps.push(t)
    return true
  }

  function getConfig() {
    return {
      ok: true,
      publicKey: vapid.publicKey,
      preferences: normalizePreferences(store.preferences),
      subscriptionCount: store.subscriptions.length,
      maxSubscriptions,
    }
  }

  function subscribe(rawSub, meta = {}) {
    const valid = validateSubscription(rawSub)
    if (!valid) throw new ApiError('PUSH_SUBSCRIPTION_INVALID', {}, 400)
    const ts = new Date(now()).toISOString()
    const id = endpointHash(valid.endpoint)
    const idx = store.subscriptions.findIndex((s) => s.endpoint === valid.endpoint)
    const lang = meta.lang === 'ja' ? 'ja' : 'en'
    const label = clipText(meta.label || '', 64)

    if (idx >= 0) {
      store.subscriptions[idx] = {
        ...store.subscriptions[idx],
        keys: valid.keys,
        lang,
        label: label || store.subscriptions[idx].label,
        updatedAt: ts,
      }
    } else {
      if (store.subscriptions.length >= maxSubscriptions) {
        throw new ApiError('PUSH_SUBSCRIPTION_LIMIT', { max: maxSubscriptions }, 409)
      }
      store.subscriptions.push({
        id,
        endpoint: valid.endpoint,
        keys: valid.keys,
        lang,
        label,
        createdAt: ts,
        updatedAt: ts,
      })
    }

    if (meta.preferences && typeof meta.preferences === 'object') {
      store.preferences = normalizePreferences(meta.preferences, store.preferences)
    } else {
      store.preferences = { ...store.preferences, enabled: true }
    }
    persistStore()
    return {
      ok: true,
      id,
      preferences: normalizePreferences(store.preferences),
      subscriptionCount: store.subscriptions.length,
    }
  }

  function unsubscribe(endpoint) {
    const target = typeof endpoint === 'string' ? endpoint.trim() : ''
    if (!target) {
      return { ok: true, removed: false, subscriptionCount: store.subscriptions.length }
    }
    const before = store.subscriptions.length
    store.subscriptions = store.subscriptions.filter((s) => s.endpoint !== target)
    const removed = store.subscriptions.length !== before
    if (removed) persistStore()
    return { ok: true, removed, subscriptionCount: store.subscriptions.length }
  }

  function updatePreferences(nextPrefs) {
    store.preferences = normalizePreferences(nextPrefs, store.preferences)
    persistStore()
    return {
      ok: true,
      preferences: normalizePreferences(store.preferences),
      subscriptionCount: store.subscriptions.length,
    }
  }

  function isCategoryEnabled(category) {
    if (!store.preferences.enabled) return false
    if (!category) return true
    return store.preferences.categories[category] !== false
  }

  async function sendToOne(sub, payloadObj, urgency = 'normal') {
    if (typeof fetchImpl !== 'function') {
      return { ok: false, status: 0, error: 'fetch unavailable' }
    }
    const validSub = validateSubscription(sub)
    if (!validSub) {
      return { ok: false, status: 0, error: 'invalid subscription endpoint' }
    }
    const body = encryptPushPayload({
      payload: JSON.stringify(payloadObj),
      p256dh: validSub.keys.p256dh,
      auth: validSub.keys.auth,
    })
    const authHeader = buildVapidAuthHeader({
      endpoint: validSub.endpoint,
      publicKey: vapid.publicKey,
      privateKey: vapid.privateKey,
      subject: vapid.subject,
      nowSec: Math.floor(now() / 1000),
    })

    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null
    const timer = controller ? setTimeout(() => controller.abort(), PUSH_TIMEOUT_MS) : null
    try {
      const res = await fetchImpl(validSub.endpoint, {
        method: 'POST',
        redirect: 'error',
        signal: controller?.signal,
        headers: {
          authorization: authHeader,
          'content-encoding': 'aes128gcm',
          'content-type': 'application/octet-stream',
          'content-length': String(body.length),
          ttl: String(PUSH_TTL_SEC),
          urgency,
        },
        body,
      })
      const status = Number(res?.status ?? 0)
      if (status >= 200 && status < 300) return { ok: true, status }
      if (status >= 300 && status < 400) return { ok: false, status, error: 'redirect blocked' }
      return { ok: false, status, expired: status === 404 || status === 410 }
    } catch (err) {
      return { ok: false, status: 0, error: String(err?.message ?? err) }
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  /**
   * Send a notification to all registered subscriptions (or a single target endpoint).
   *
   * @param {object} rawPayload
   * @param {{ category?: 'approvals'|'reviews'|'pipelines'|null, endpoint?: string|null, bypassRateLimit?: boolean, urgency?: string }} [sendOpts]
   */
  async function notifyAll(rawPayload, sendOpts = {}) {
    const category = sendOpts.category ?? null
    if (category && !isCategoryEnabled(category)) {
      return { ok: true, sent: 0, failed: 0, pruned: 0, skipped: 'disabled' }
    }
    if (!sendOpts.bypassRateLimit && !allowAlert()) {
      return { ok: true, sent: 0, failed: 0, pruned: 0, skipped: 'rate_limited' }
    }
    const targetEndpoint = typeof sendOpts.endpoint === 'string' && sendOpts.endpoint.trim()
      ? sendOpts.endpoint.trim()
      : null
    const targets = targetEndpoint
      ? store.subscriptions.filter((s) => s.endpoint === targetEndpoint)
      : [...store.subscriptions]

    if (targets.length === 0) {
      return { ok: true, sent: 0, failed: 0, pruned: 0, skipped: 'no_subscriptions' }
    }

    const payload = sanitizePushPayload({ ...rawPayload, ts: now() })
    const urgency = sendOpts.urgency ?? (payload.type === 'approval' ? 'high' : 'normal')
    let sent = 0
    let failed = 0
    const expiredEndpoints = new Set()

    await Promise.all(
      targets.map(async (sub) => {
        const res = await sendToOne(sub, payload, urgency)
        if (res.ok) {
          sent += 1
          return
        }
        failed += 1
        if (res.expired) {
          expiredEndpoints.add(sub.endpoint)
        } else if (res.error || res.status) {
          log.warn?.(`[push] delivery failed (${res.status || res.error}) for ${sub.id}`)
        }
      }),
    )

    let pruned = 0
    if (expiredEndpoints.size > 0) {
      const before = store.subscriptions.length
      store.subscriptions = store.subscriptions.filter((s) => !expiredEndpoints.has(s.endpoint))
      pruned = before - store.subscriptions.length
      if (pruned > 0) persistStore()
    }

    return { ok: true, sent, failed, pruned }
  }

  async function sendTest({ endpoint = null, lang = 'en' } = {}) {
    if (store.subscriptions.length === 0) {
      throw new ApiError('PUSH_NO_SUBSCRIPTIONS', {}, 400)
    }
    if (!allowAlert()) {
      throw new ApiError('PUSH_RATE_LIMITED', {}, 429)
    }
    const isJa = lang === 'ja'
    const payload = {
      type: 'test',
      title: isJa ? 'Hermes Pilot テスト通知' : 'Hermes Pilot test alert',
      body: isJa
        ? 'プッシュ通知は正常に届いています。'
        : 'Push notifications are active on this device.',
      url: '/#inbox',
      tag: 'hp-test',
    }
    return notifyAll(payload, { endpoint, bypassRateLimit: true, urgency: 'high' })
  }

  return {
    dir,
    vapidPath,
    storePath,
    publicKey: vapid.publicKey,
    getConfig,
    subscribe,
    unsubscribe,
    updatePreferences,
    isCategoryEnabled,
    notifyAll,
    sendTest,
  }
}
