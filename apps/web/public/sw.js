/* Hermes Pilot: 殻だけキャッシュする
   - 画面遷移（index.html）は network-first（デプロイ後の更新が必ず届く）
   - ハッシュ付きアセットは cache-first
   - API / WS はネットワークのみ（失敗時は 503 の JSON `{ok:false, code:'OFFLINE', error:'Offline'}`）。
     表示文はフロントが `t('err.OFFLINE')` で多言語化する（SPEC §1.2 G4） */
const CACHE = 'hermes-pilot-v4'
const SHELL = [
  '/',
  '/icon-192-v6.png',
  '/icon-512-v6.png',
  '/icon-maskable-512-v6.png',
  '/icon-v6.svg',
]

/** オフライン応答（JSON・フロントが code で訳す）。 */
function offlineJson() {
  return new Response(JSON.stringify({ ok: false, code: 'OFFLINE', error: 'Offline' }), {
    status: 503,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  })
}

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()))
})

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  )
})

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url)
  if (e.request.method !== 'GET' || url.origin !== location.origin) return
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/ws/')) {
    e.respondWith(fetch(e.request).catch(() => offlineJson()))
    return
  }
  e.respondWith(
    (async () => {
      const isNav = e.request.mode === 'navigate' || url.pathname === '/'
      if (isNav) {
        const hit = await caches.match('/')
        if (hit) {
          const net = fetch(e.request).then((res) => {
            if (res.ok) caches.open(CACHE).then((c) => c.put('/', res.clone())).catch(() => {})
            return res
          })
          return Promise.race([
            net.catch(() => hit),
            new Promise((resolve) => setTimeout(() => resolve(hit), 4000)),
          ])
        }
        try {
          const res = await fetch(e.request)
          if (res.ok) caches.open(CACHE).then((c) => c.put('/', res.clone())).catch(() => {})
          return res
        } catch {
          return offlineJson()
        }
      }
      const hit = await caches.match(e.request)
      if (hit) return hit
      const res = await fetch(e.request)
      if (res.ok && url.pathname.startsWith('/assets/')) {
        const copy = res.clone()
        caches.open(CACHE).then((c) => c.put(e.request, copy))
      }
      return res
    })(),
  )
})

const ALLOWED_PUSH_HASH_RE = /^(?:|#chat|#inbox|#review|#(?:inbox|review):[A-Za-z0-9_-]{1,128})$/

/** Sanitize a notification deep-link URL to an allowlisted same-origin hash route. */
function normalizePushTargetUrl(raw) {
  if (typeof raw !== 'string') return '/'
  const s = raw.trim()
  if (!s || /[\s\x00-\x1f\x7f\\]/.test(s) || /%5c/i.test(s)) return '/'
  try {
    const parsed = new URL(s, self.location.origin)
    if (parsed.origin !== self.location.origin) return '/'
    if (parsed.pathname !== '/' || parsed.search !== '') return '/'
    if (!ALLOWED_PUSH_HASH_RE.test(parsed.hash)) return '/'
    return `/${parsed.hash}`
  } catch {
    return '/'
  }
}

self.addEventListener('push', (event) => {
  let data = {}
  if (event.data) {
    try {
      data = event.data.json()
    } catch {
      try {
        data = { body: event.data.text() }
      } catch {
        data = {}
      }
    }
  }

  const title = typeof data.title === 'string' && data.title.trim() ? data.title.trim() : 'Hermes Pilot'
  const body = typeof data.body === 'string' ? data.body.trim() : ''
  const targetUrl = normalizePushTargetUrl(data.url)
  const tag = typeof data.tag === 'string' && data.tag.trim() ? data.tag.trim() : 'hermes-pilot-alert'
  const badgeCount = typeof data.badge === 'number' && Number.isFinite(data.badge) ? Math.max(0, Math.floor(data.badge)) : null

  const options = {
    body,
    icon: '/icon-192-v6.png',
    badge: '/icon-192-v6.png',
    tag,
    renotify: true,
    data: {
      url: targetUrl,
      type: typeof data.type === 'string' ? data.type : 'alert',
    },
  }

  event.waitUntil(
    (async () => {
      try {
        if (badgeCount !== null && self.navigator) {
          if (badgeCount > 0 && typeof self.navigator.setAppBadge === 'function') {
            await self.navigator.setAppBadge(badgeCount)
          } else if (badgeCount === 0 && typeof self.navigator.clearAppBadge === 'function') {
            await self.navigator.clearAppBadge()
          }
        }
      } catch {
        /* OS app badge unsupported */
      }
      await self.registration.showNotification(title, options)
    })(),
  )
})

self.addEventListener('notificationclick', (event) => {
  event.notification?.close?.()
  const targetPath = normalizePushTargetUrl(event.notification?.data?.url)
  const targetUrl = new URL(targetPath, self.location.origin).href

  event.waitUntil(
    (async () => {
      const clientsList = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      for (const client of clientsList) {
        try {
          const clientOrigin = new URL(client.url).origin
          if (clientOrigin !== self.location.origin) continue
          if (typeof client.postMessage === 'function') {
            client.postMessage({ type: 'push-navigate', url: targetPath })
          }
          if (typeof client.focus === 'function') {
            await client.focus()
          }
          return
        } catch {
          /* try next client */
        }
      }
      if (typeof self.clients.openWindow === 'function') {
        await self.clients.openWindow(targetUrl)
      }
    })(),
  )
})

