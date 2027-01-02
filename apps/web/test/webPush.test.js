import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { getPushSupport, isIosBrowserNeedingInstall, urlBase64ToUint8Array } from '../src/lib/webPush.js'
import { readDeepLink } from '../src/lib/deeplink.js'

const SW_PATH = path.resolve(import.meta.dirname, '../public/sw.js')

test('urlBase64ToUint8Array decodes base64url VAPID public keys accurately', () => {
  const bytes = urlBase64ToUint8Array('AQID_w')
  assert.deepEqual([...bytes], [1, 2, 3, 255])
})

test('getPushSupport reflects granted, denied, default, iOS non-standalone, insecure, and unsupported states', () => {
  const baseEnv = {
    isSecureContext: true,
    navigator: { userAgent: 'Mozilla/5.0 Chrome/130.0', serviceWorker: {} },
    PushManager: function PushManager() {},
    Notification: { permission: 'default' },
  }
  assert.deepEqual(getPushSupport(baseEnv), {
    supported: true,
    reason: 'ok',
    permission: 'default',
    iosNeedsInstall: false,
  })
  assert.equal(getPushSupport({ ...baseEnv, Notification: { permission: 'granted' } }).permission, 'granted')
  assert.equal(getPushSupport({ ...baseEnv, Notification: { permission: 'denied' } }).permission, 'denied')

  // iOS Safari outside Home Screen mode (no PushManager/Notification)
  const iosBrowser = {
    isSecureContext: true,
    navigator: { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) Safari/604.1', standalone: false, serviceWorker: {} },
    matchMedia: () => ({ matches: false }),
  }
  assert.equal(isIosBrowserNeedingInstall(iosBrowser), true)
  const iosSupport = getPushSupport(iosBrowser)
  assert.equal(iosSupport.supported, false)
  assert.equal(iosSupport.reason, 'ios-install')
  assert.equal(iosSupport.permission, 'unsupported')

  // Insecure HTTP origin
  const httpEnv = { ...baseEnv, isSecureContext: false }
  assert.equal(getPushSupport(httpEnv).supported, false)
  assert.equal(getPushSupport(httpEnv).reason, 'insecure')

  // Unsupported browser without PushManager
  const noPushEnv = { isSecureContext: true, navigator: { userAgent: 'Firefox/120' } }
  assert.equal(getPushSupport(noPushEnv).supported, false)
  assert.equal(getPushSupport(noPushEnv).reason, 'unsupported')
})

test('sw.js handles push events with icon/badge and notificationclick focus or openWindow', async () => {
  const src = fs.readFileSync(SW_PATH, 'utf8')
  const listeners = new Map()
  const shown = []
  const opened = []
  const posted = []
  let focused = 0
  let badgeSet = null
  let existingClients = []

  const swContext = {
    URL,
    Response,
    Promise,
    setTimeout,
    location: { origin: 'https://pilot.ts.net' },
    caches: { open: async () => ({ addAll: async () => {}, put: async () => {} }), keys: async () => [], match: async () => null },
    fetch: async () => new Response('ok'),
    self: null,
  }
  swContext.self = {
    location: swContext.location,
    navigator: {
      setAppBadge: async (n) => {
        badgeSet = n
      },
      clearAppBadge: async () => {
        badgeSet = 0
      },
    },
    registration: {
      showNotification: async (title, opts) => {
        shown.push({ title, opts })
      },
    },
    clients: {
      claim: async () => {},
      matchAll: async () => existingClients,
      openWindow: async (url) => {
        opened.push(url)
      },
    },
    skipWaiting: async () => {},
    addEventListener: (type, fn) => {
      listeners.set(type, fn)
    },
  }

  vm.runInNewContext(src, swContext)
  assert.ok(listeners.has('push'), 'sw.js must register push listener')
  assert.ok(listeners.has('notificationclick'), 'sw.js must register notificationclick listener')

  // 1. Trigger push event
  let pushWait = null
  listeners.get('push')({
    data: {
      json: () => ({
        type: 'approval',
        title: 'Approval needed: Fix build',
        body: 'Board: mobile',
        url: '/#inbox:t_99',
        tag: 'approval:t_99',
        badge: 3,
      }),
    },
    waitUntil: (p) => {
      pushWait = p
    },
  })
  await pushWait
  assert.equal(badgeSet, 3)
  assert.equal(shown.length, 1)
  assert.equal(shown[0].title, 'Approval needed: Fix build')
  assert.equal(shown[0].opts.icon, '/icon-192-v6.png')
  assert.equal(shown[0].opts.data.url, '/#inbox:t_99')

  // 2. notificationclick with no open client -> openWindow
  let clickWait1 = null
  let closed1 = false
  listeners.get('notificationclick')({
    notification: {
      data: { url: '/#inbox:t_99' },
      close: () => {
        closed1 = true
      },
    },
    waitUntil: (p) => {
      clickWait1 = p
    },
  })
  await clickWait1
  assert.equal(closed1, true)
  assert.deepEqual(opened, ['https://pilot.ts.net/#inbox:t_99'])

  // 3. notificationclick with an open client -> postMessage + focus
  existingClients = [
    {
      url: 'https://pilot.ts.net/',
      postMessage: (m) => posted.push(m),
      focus: async () => {
        focused += 1
      },
    },
  ]
  let clickWait2 = null
  listeners.get('notificationclick')({
    notification: {
      data: { url: '/#review:t_rev7' },
      close: () => {},
    },
    waitUntil: (p) => {
      clickWait2 = p
    },
  })
  await clickWait2
  assert.equal(focused, 1)
  assert.equal(posted.length, 1)
  assert.equal(posted[0].type, 'push-navigate')
  assert.equal(posted[0].url, '/#review:t_rev7')
})

test('readDeepLink parses #inbox:<task>, #review:<task>, and #chat', () => {
  const prevWindow = globalThis.window
  try {
    for (const [hash, expected] of [
      ['#inbox:t_42', { open: 'inbox', task: 't_42', board: null }],
      ['#review:t_rev1', { open: 'review', task: 't_rev1', board: null }],
      ['#chat', { open: 'chat', task: null, board: null }],
    ]) {
      globalThis.window = {
        location: { search: '', hash, pathname: '/' },
        history: { replaceState() {} },
      }
      assert.deepEqual(readDeepLink(), expected)
    }
  } finally {
    globalThis.window = prevWindow
  }
})

test('sw.js allowlists push target URLs and falls back to "/" on open-redirect or arbitrary paths', async () => {
  const src = fs.readFileSync(SW_PATH, 'utf8')
  const listeners = new Map()
  const opened = []

  const swContext = {
    URL,
    Response,
    Promise,
    setTimeout,
    location: { origin: 'https://pilot.ts.net' },
    caches: { open: async () => ({ addAll: async () => {}, put: async () => {} }), keys: async () => [], match: async () => null },
    fetch: async () => new Response('ok'),
    self: null,
  }
  swContext.self = {
    location: swContext.location,
    navigator: {},
    registration: { showNotification: async () => {} },
    clients: {
      claim: async () => {},
      matchAll: async () => [],
      openWindow: async (url) => {
        opened.push(url)
      },
    },
    skipWaiting: async () => {},
    addEventListener: (type, fn) => {
      listeners.set(type, fn)
    },
  }
  vm.runInNewContext(src, swContext)

  const clickWith = async (url) => {
    opened.length = 0
    let p = null
    listeners.get('notificationclick')({
      notification: { data: { url }, close: () => {} },
      waitUntil: (promise) => {
        p = promise
      },
    })
    await p
    return opened[0]
  }

  const unsafe = [
    '/\\evil.com',
    '/%5cevil.com',
    '/%5Cevil.com',
    '//evil.com',
    'https://evil.com/#chat',
    '/api/push/config',
    '/auth',
    '/#inbox:bad/../../x',
    'javascript:alert(1)',
    '/#settings',
  ]
  for (const bad of unsafe) {
    assert.equal(await clickWith(bad), 'https://pilot.ts.net/', `expected unsafe URL to fall back to "/": ${bad}`)
  }

  const safe = [
    ['/', 'https://pilot.ts.net/'],
    ['/#chat', 'https://pilot.ts.net/#chat'],
    ['/#inbox', 'https://pilot.ts.net/#inbox'],
    ['/#review', 'https://pilot.ts.net/#review'],
    ['/#inbox:t_99', 'https://pilot.ts.net/#inbox:t_99'],
    ['/#review:t_rev7', 'https://pilot.ts.net/#review:t_rev7'],
  ]
  for (const [input, expected] of safe) {
    assert.equal(await clickWith(input), expected, `expected safe URL to be preserved: ${input}`)
  }
})
