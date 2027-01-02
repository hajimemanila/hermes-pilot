/**
 * Browser Web Push capability detection and subscription helpers.
 *
 * Handles standard browsers, iOS Safari outside Home Screen standalone mode,
 * insecure (non-HTTPS) origins, and base64url VAPID key conversion.
 */

/**
 * Convert a base64url-encoded VAPID public key string to a Uint8Array
 * suitable for `PushManager.subscribe({ applicationServerKey })`.
 *
 * @param {string} base64Url
 * @returns {Uint8Array}
 */
export function urlBase64ToUint8Array(base64Url) {
  const clean = String(base64Url ?? '').trim()
  const pad = '='.repeat((4 - (clean.length % 4)) % 4)
  const base64 = (clean + pad).replace(/-/g, '+').replace(/_/g, '/')
  const raw = atob(base64)
  const out = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i += 1) {
    out[i] = raw.charCodeAt(i)
  }
  return out
}

/**
 * Detect whether the current device is iOS/iPadOS Safari running outside Home Screen standalone mode.
 *
 * @param {object} [env]
 * @returns {boolean}
 */
export function isIosBrowserNeedingInstall(env = globalThis) {
  const nav = env?.navigator
  const ua = String(nav?.userAgent ?? '')
  const isIos =
    /iPad|iPhone|iPod/i.test(ua) ||
    (String(nav?.platform ?? '') === 'MacIntel' && Number(nav?.maxTouchPoints ?? 0) > 1)
  if (!isIos) return false
  const standalone =
    Boolean(nav?.standalone) ||
    Boolean(env?.matchMedia?.('(display-mode: standalone)')?.matches)
  return !standalone
}

/**
 * Inspect Web Push support and current Notification permission state.
 *
 * @param {object} [env]
 * @returns {{
 *   supported: boolean,
 *   reason: 'ok'|'ios-install'|'insecure'|'unsupported',
 *   permission: 'granted'|'denied'|'default'|'unsupported',
 *   iosNeedsInstall: boolean,
 * }}
 */
export function getPushSupport(env = globalThis) {
  const iosNeedsInstall = isIosBrowserNeedingInstall(env)
  const hasSw = Boolean(env?.navigator && 'serviceWorker' in env.navigator)
  const hasPush = Boolean(env && 'PushManager' in env)
  const hasNotif = Boolean(env && 'Notification' in env)
  const isSecure = env?.isSecureContext !== false

  if (iosNeedsInstall && (!hasPush || !hasNotif)) {
    return {
      supported: false,
      reason: 'ios-install',
      permission: 'unsupported',
      iosNeedsInstall: true,
    }
  }
  if (!isSecure) {
    return {
      supported: false,
      reason: 'insecure',
      permission: 'unsupported',
      iosNeedsInstall,
    }
  }
  if (!hasSw || !hasPush || !hasNotif) {
    return {
      supported: false,
      reason: iosNeedsInstall ? 'ios-install' : 'unsupported',
      permission: 'unsupported',
      iosNeedsInstall,
    }
  }

  const rawPerm = String(env.Notification?.permission ?? 'default')
  const permission =
    rawPerm === 'granted' || rawPerm === 'denied' || rawPerm === 'default' ? rawPerm : 'default'

  return {
    supported: true,
    reason: 'ok',
    permission,
    iosNeedsInstall: false,
  }
}

/**
 * Retrieve the active browser PushSubscription, if any.
 *
 * @returns {Promise<PushSubscription|null>}
 */
export async function getCurrentPushSubscription() {
  if (!getPushSupport().supported) return null
  try {
    const reg = await navigator.serviceWorker.ready
    if (!reg?.pushManager) return null
    return await reg.pushManager.getSubscription()
  } catch {
    return null
  }
}

/**
 * Request notification permission (if needed) and subscribe via PushManager.
 *
 * @param {string} vapidPublicKey
 * @returns {Promise<{ ok: boolean, permission: string, subscription: object|null, reason?: string }>}
 */
export async function subscribeBrowserPush(vapidPublicKey) {
  const support = getPushSupport()
  if (!support.supported) {
    return { ok: false, permission: 'unsupported', subscription: null, reason: support.reason }
  }
  const notifApi = globalThis.Notification
  let permission = notifApi?.permission ?? 'denied'
  if (permission === 'default' && typeof notifApi?.requestPermission === 'function') {
    permission = await notifApi.requestPermission()
  }
  if (permission !== 'granted') {
    return { ok: false, permission, subscription: null, reason: 'denied' }
  }
  const reg = await navigator.serviceWorker.ready
  let sub = await reg.pushManager.getSubscription()
  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(vapidPublicKey),
    })
  }
  return {
    ok: true,
    permission,
    subscription: typeof sub.toJSON === 'function' ? sub.toJSON() : sub,
  }
}

/**
 * Unsubscribe the active browser PushSubscription and return its endpoint if present.
 *
 * @returns {Promise<string|null>}
 */
export async function unsubscribeBrowserPush() {
  const sub = await getCurrentPushSubscription()
  if (!sub) return null
  const endpoint = sub.endpoint ?? null
  try {
    await sub.unsubscribe()
  } catch {
    /* ignore browser unsubscribe errors so bridge cleanup still runs */
  }
  return endpoint
}
