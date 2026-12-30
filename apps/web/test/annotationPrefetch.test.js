/**
 * Regression tests for gating annotation prefetch to the active Review tab
 * with a 60-second client TTL cache and in-flight promise deduplication.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  ANNOTATION_CACHE_TTL_MS,
  ANNOTATION_LIBRARY_ENDPOINT,
  ANNOTATION_TARGETS_ENDPOINT,
  createAnnotationPrefetcher,
} from '../src/lib/annotationPrefetch.js'
import { SYNC_TOPICS, createSyncScheduler } from '../src/lib/syncScheduler.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '../../..')
const REVIEW_PANE_PATH = path.join(ROOT, 'apps/web/src/features/ReviewPane.jsx')
const ANNOTATION_CREATE_PATH = path.join(ROOT, 'apps/web/src/features/review/AnnotationCreate.jsx')
const APP_PATH = path.join(ROOT, 'apps/web/src/App.jsx')

const flush = () => new Promise((resolve) => setImmediate(resolve))

function makeDeferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

async function advance(t, ms, step = 15_000) {
  let left = ms
  while (left > 0) {
    const delta = Math.min(step, left)
    t.mock.timers.tick(delta)
    left -= delta
    await flush()
  }
}

test('before-and-after 60s poll measurement: inactive ReviewPane drops from 8 requests/min to 0 while App badge still polls', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] })

  // 1. Baseline: ungated reviewWaiting subscriber calling uncached prefetch on every 15s tick.
  const baselineRequests = []
  const baselineApi = async (url) => {
    baselineRequests.push(url)
    if (url === ANNOTATION_LIBRARY_ENDPOINT) return { items: [{ path: 'a.png' }] }
    if (url === ANNOTATION_TARGETS_ENDPOINT) return { targets: [{ id: 'repo', path: '/repo' }] }
    return { items: [] }
  }
  const baselineScheduler = createSyncScheduler({
    topics: SYNC_TOPICS.filter((topic) => topic.id === 'reviewWaiting'),
    sources: { reviewWaiting: () => baselineApi('/api/review') },
    isVisible: () => true,
    currentTab: () => 'chat',
  })
  baselineScheduler.subscribe('reviewWaiting', () => {
    // Legacy behavior: applyItems unconditionally calls uncached prefetch on every poll even when inactive.
    Promise.allSettled([
      baselineApi(ANNOTATION_LIBRARY_ENDPOINT),
      baselineApi(ANNOTATION_TARGETS_ENDPOINT),
    ])
  })
  baselineScheduler.start()
  await advance(t, 60_000)
  baselineScheduler.stop()

  const baselineLib = baselineRequests.filter((u) => u === ANNOTATION_LIBRARY_ENDPOINT).length
  const baselineTargets = baselineRequests.filter((u) => u === ANNOTATION_TARGETS_ENDPOINT).length
  assert.equal(baselineLib, 4, 'baseline fires 4 library requests per minute (240/hr)')
  assert.equal(baselineTargets, 4, 'baseline fires 4 targets requests per minute (240/hr)')
  assert.equal(baselineLib + baselineTargets, 8, 'baseline fires 8 annotation requests per minute (480/hr)')

  // 2. Post-fix: App stays subscribed to reviewWaiting; ReviewPane gates subscription & prefetch on active.
  let clock = 100_000
  const postFixRequests = []
  const postFixApi = async (url) => {
    postFixRequests.push(url)
    if (url === ANNOTATION_LIBRARY_ENDPOINT) return { items: [{ path: 'a.png' }] }
    if (url === ANNOTATION_TARGETS_ENDPOINT) return { targets: [{ id: 'repo', path: '/repo' }] }
    return { items: [] }
  }
  const prefetcher = createAnnotationPrefetcher({
    apiFn: postFixApi,
    now: () => clock,
    ttlMs: ANNOTATION_CACHE_TTL_MS,
  })
  const scheduler = createSyncScheduler({
    topics: SYNC_TOPICS.filter((topic) => topic.id === 'reviewWaiting'),
    sources: { reviewWaiting: () => postFixApi('/api/review') },
    isVisible: () => true,
    currentTab: () => 'chat',
    now: () => clock,
  })

  // App.jsx global badge subscription remains active on all tabs.
  let appBadgeTicks = 0
  scheduler.subscribe('reviewWaiting', () => {
    appBadgeTicks += 1
  })

  // Simulate ReviewPane mounted with active=false: does not subscribe to reviewWaiting or call prefetch().
  let reviewActive = false
  let reviewOff = null
  const setReviewActive = (next) => {
    reviewActive = next
    if (reviewOff) {
      reviewOff()
      reviewOff = null
    }
    if (reviewActive) {
      reviewOff = scheduler.subscribe('reviewWaiting', () => {})
      prefetcher.prefetch()
    }
  }

  scheduler.start()
  setReviewActive(false)
  for (let i = 0; i < 4; i += 1) {
    clock += 15_000
    await advance(t, 15_000)
  }

  assert.equal(appBadgeTicks, 4, 'App global reviewWaiting badge still updates 4 times in 60s')
  assert.equal(
    postFixRequests.filter((u) => u === ANNOTATION_LIBRARY_ENDPOINT).length,
    0,
    '0 library requests while ReviewPane is inactive',
  )
  assert.equal(
    postFixRequests.filter((u) => u === ANNOTATION_TARGETS_ENDPOINT).length,
    0,
    '0 targets requests while ReviewPane is inactive',
  )

  // Activate ReviewPane: warms cache once (1 library + 1 targets).
  setReviewActive(true)
  await flush()
  assert.equal(postFixRequests.filter((u) => u === ANNOTATION_LIBRARY_ENDPOINT).length, 1)
  assert.equal(postFixRequests.filter((u) => u === ANNOTATION_TARGETS_ENDPOINT).length, 1)

  // Repeated 15s polls and tab toggles within the 60s TTL window fire 0 additional annotation requests.
  clock += 15_000
  await advance(t, 15_000)
  setReviewActive(false)
  clock += 15_000
  await advance(t, 15_000)
  setReviewActive(true)
  await flush()
  // Opening NewAnnotationSheet within TTL also reuses cached data with 0 extra requests.
  await prefetcher.prefetch()

  assert.equal(
    postFixRequests.filter((u) => u === ANNOTATION_LIBRARY_ENDPOINT).length,
    1,
    'at most 1 library request within 60s TTL window',
  )
  assert.equal(
    postFixRequests.filter((u) => u === ANNOTATION_TARGETS_ENDPOINT).length,
    1,
    'at most 1 targets request within 60s TTL window',
  )

  scheduler.stop()
})

test('concurrent prefetch calls and NewAnnotationSheet mount share a single in-flight promise', async () => {
  const libDeferred = makeDeferred()
  const targetsDeferred = makeDeferred()
  const calls = []

  const prefetcher = createAnnotationPrefetcher({
    apiFn: (url) => {
      calls.push(url)
      if (url === ANNOTATION_LIBRARY_ENDPOINT) return libDeferred.promise
      if (url === ANNOTATION_TARGETS_ENDPOINT) return targetsDeferred.promise
      throw new Error(`unexpected url: ${url}`)
    },
    now: () => 10_000,
  })

  const p1 = prefetcher.prefetch()
  const p2 = prefetcher.prefetch()
  const p3 = prefetcher.prefetch()

  assert.strictEqual(p1, p2, 'second concurrent prefetch returns the same in-flight promise')
  assert.strictEqual(p2, p3, 'NewAnnotationSheet mount reuses the same in-flight promise')
  assert.deepEqual(calls, [ANNOTATION_LIBRARY_ENDPOINT, ANNOTATION_TARGETS_ENDPOINT])

  libDeferred.resolve({ items: [{ path: 'shot-1.png', name: 'shot-1.png' }] })
  targetsDeferred.resolve({ targets: [{ id: 'pilot', path: '/pilot', label: 'pilot' }] })

  const [r1, r2, r3] = await Promise.all([p1, p2, p3])
  assert.deepEqual(r1.library, [{ path: 'shot-1.png', name: 'shot-1.png' }])
  assert.deepEqual(r1.targets, [{ id: 'pilot', path: '/pilot', label: 'pilot' }])
  assert.deepEqual(r2, r1)
  assert.deepEqual(r3, r1)
  assert.equal(prefetcher.isFresh(), true)
})

test('TTL expires after 60 seconds and fetches fresh data on the next prefetch', async () => {
  let clock = 50_000
  let version = 0
  const calls = []

  const prefetcher = createAnnotationPrefetcher({
    apiFn: async (url) => {
      calls.push(url)
      if (url === ANNOTATION_LIBRARY_ENDPOINT) return { items: [{ path: `v${version}.png` }] }
      if (url === ANNOTATION_TARGETS_ENDPOINT) return { targets: [{ id: `repo-${version}`, path: `/r${version}` }] }
      throw new Error(`unexpected url: ${url}`)
    },
    now: () => clock,
    ttlMs: ANNOTATION_CACHE_TTL_MS,
  })

  version = 1
  const first = await prefetcher.prefetch()
  assert.deepEqual(first.library, [{ path: 'v1.png' }])
  assert.equal(calls.length, 2)

  // Just before TTL expiry (59,999 ms): cache hit.
  clock += ANNOTATION_CACHE_TTL_MS - 1
  version = 2
  const cached = await prefetcher.prefetch()
  assert.deepEqual(cached.library, [{ path: 'v1.png' }])
  assert.equal(calls.length, 2)

  // At TTL expiry (60,000 ms): cache miss, refetches fresh data.
  clock += 1
  const refreshed = await prefetcher.prefetch()
  assert.deepEqual(refreshed.library, [{ path: 'v2.png' }])
  assert.deepEqual(refreshed.targets, [{ id: 'repo-2', path: '/r2' }])
  assert.equal(calls.length, 4)
})

test('invalidate() clears freshness timestamp while preserving snapshot for instant render and discards stale in-flight writes', async () => {
  let clock = 1_000
  let version = 1
  const calls = []

  const prefetcher = createAnnotationPrefetcher({
    apiFn: async (url) => {
      calls.push(url)
      if (url === ANNOTATION_LIBRARY_ENDPOINT) return { items: [{ path: `item-${version}.png` }] }
      if (url === ANNOTATION_TARGETS_ENDPOINT) return { targets: [{ id: `t-${version}`, path: `/t-${version}` }] }
      throw new Error(`unexpected url: ${url}`)
    },
    now: () => clock,
  })

  await prefetcher.prefetch()
  assert.equal(prefetcher.isFresh(), true)
  assert.deepEqual(prefetcher.getSnapshot().library, [{ path: 'item-1.png' }])

  // Invalidate after annotation creation or manual refresh.
  prefetcher.invalidate()
  assert.equal(prefetcher.isFresh(), false)
  assert.equal(prefetcher.getSnapshot().fetchedAt, null)
  // Last-known snapshot remains available for instant NewAnnotationSheet render.
  assert.deepEqual(prefetcher.getSnapshot().library, [{ path: 'item-1.png' }])

  // Next prefetch fetches immediately even though clock did not advance.
  version = 2
  const afterInvalidate = await prefetcher.prefetch()
  assert.deepEqual(afterInvalidate.library, [{ path: 'item-2.png' }])
  assert.equal(calls.length, 4)

  // Invalidation while a request is in flight prevents stale resolution from stamping freshness.
  const staleLib = makeDeferred()
  const staleTargets = makeDeferred()
  let mode = 'stale'
  const racePrefetcher = createAnnotationPrefetcher({
    apiFn: (url) => {
      if (mode === 'stale') {
        return url === ANNOTATION_LIBRARY_ENDPOINT ? staleLib.promise : staleTargets.promise
      }
      if (url === ANNOTATION_LIBRARY_ENDPOINT) return Promise.resolve({ items: [{ path: 'fresh.png' }] })
      return Promise.resolve({ targets: [{ id: 'fresh', path: '/fresh' }] })
    },
    now: () => clock,
  })

  const stalePromise = racePrefetcher.prefetch()
  racePrefetcher.invalidate()
  mode = 'fresh'
  const freshResult = await racePrefetcher.prefetch()
  assert.deepEqual(freshResult.library, [{ path: 'fresh.png' }])

  staleLib.resolve({ items: [{ path: 'stale.png' }] })
  staleTargets.resolve({ targets: [{ id: 'stale', path: '/stale' }] })
  await stalePromise
  assert.deepEqual(
    racePrefetcher.getSnapshot().library,
    [{ path: 'fresh.png' }],
    'stale in-flight response must not overwrite newer cache after invalidation',
  )
})

test('partial endpoint failure does not mark cache fresh so subsequent open retries', async () => {
  let shouldFail = true
  let calls = 0

  const prefetcher = createAnnotationPrefetcher({
    apiFn: async (url) => {
      calls += 1
      if (url === ANNOTATION_LIBRARY_ENDPOINT && shouldFail) {
        throw new Error('library unavailable')
      }
      if (url === ANNOTATION_LIBRARY_ENDPOINT) return { items: [{ path: 'ok.png' }] }
      return { targets: [{ id: 'pilot', path: '/pilot' }] }
    },
    now: () => 5_000,
  })

  const failed = await prefetcher.prefetch()
  assert.ok(failed.libraryError instanceof Error)
  assert.equal(failed.targetsError, null)
  assert.deepEqual(failed.targets, [{ id: 'pilot', path: '/pilot' }])
  assert.equal(prefetcher.isFresh(), false, 'partial failure must not stamp cache as fresh')

  shouldFail = false
  const retried = await prefetcher.prefetch()
  assert.equal(retried.libraryError, null)
  assert.deepEqual(retried.library, [{ path: 'ok.png' }])
  assert.equal(prefetcher.isFresh(), true)
  assert.equal(calls, 4)
})

test('ReviewPane, AnnotationCreate, App, and syncScheduler wiring invariants hold', () => {
  const reviewSrc = fs.readFileSync(REVIEW_PANE_PATH, 'utf8')
  const createSrc = fs.readFileSync(ANNOTATION_CREATE_PATH, 'utf8')
  const appSrc = fs.readFileSync(APP_PATH, 'utf8')

  // Requirement 1: applyItems must NOT call prefetchAnnotationData().
  const applyItemsMatch = reviewSrc.match(/const applyItems = useCallback\(([\s\S]*?)\n  \)/)
  assert.ok(applyItemsMatch, 'ReviewPane must define applyItems')
  assert.doesNotMatch(
    applyItemsMatch[1],
    /prefetchAnnotationData\s*\(/,
    'applyItems must not call prefetchAnnotationData()',
  )

  // Requirement 2: reviewWaiting subscription must be gated on active.
  const reviewWaitingEffect = reviewSrc.match(
    /useEffect\(\(\)\s*=>\s*\{([\s\S]*?subscribeSync\(['"]reviewWaiting['"][\s\S]*?)\},\s*\[([^\]]+)\]\)/,
  )
  assert.ok(reviewWaitingEffect, 'ReviewPane must subscribe to reviewWaiting in useEffect')
  assert.match(reviewWaitingEffect[1], /if\s*\(!active\)\s*return/, 'reviewWaiting effect must guard on !active')
  assert.match(reviewWaitingEffect[2], /\bactive\b/, 'reviewWaiting effect deps must include active')

  // Requirement 3: dedicated active-gated useEffect calls prefetchAnnotationData().
  const prefetchEffect = reviewSrc.match(
    /useEffect\(\(\)\s*=>\s*\{([\s\S]*?prefetchAnnotationData\(\)[\s\S]*?)\},\s*\[([^\]]+)\]\)/,
  )
  assert.ok(prefetchEffect, 'ReviewPane must call prefetchAnnotationData() in a dedicated useEffect')
  assert.match(prefetchEffect[1], /if\s*\(!active\)\s*return/, 'prefetch effect must guard on !active')
  assert.match(prefetchEffect[2], /\bactive\b/, 'prefetch effect deps must include active')

  // Requirement 6: refreshReview invalidates annotation cache.
  const refreshReviewMatch = reviewSrc.match(/const refreshReview = useCallback\(([\s\S]*?)\n  \)/)
  assert.ok(refreshReviewMatch, 'ReviewPane must define refreshReview')
  assert.match(
    refreshReviewMatch[1],
    /invalidateAnnotationCache\(\)/,
    'refreshReview must invalidate the annotation cache',
  )

  // Requirement 4, 5, 6 in AnnotationCreate.jsx.
  assert.match(createSrc, /createAnnotationPrefetcher\(/, 'AnnotationCreate must use createAnnotationPrefetcher')
  assert.match(createSrc, /export function prefetchAnnotationData\(/, 'AnnotationCreate must export prefetchAnnotationData')
  assert.match(createSrc, /export function invalidateAnnotationCache\(/, 'AnnotationCreate must export invalidateAnnotationCache')
  assert.match(
    createSrc,
    /useEffect\(\(\)\s*=>\s*\{[\s\S]*?prefetchAnnotationData\(\)/,
    'NewAnnotationSheet mount effect must reuse prefetchAnnotationData()',
  )
  const createFnMatch = createSrc.match(/async function create\(body\)\s*\{([\s\S]*?)\n  \}/)
  assert.ok(createFnMatch, 'NewAnnotationSheet must define create(body)')
  assert.match(createFnMatch[1], /invalidateAnnotationCache\(\)/, 'create(body) must invalidate annotation cache')

  // Guardrail: App.jsx remains subscribed to reviewWaiting and SYNC_TOPICS schedule is unchanged.
  assert.match(appSrc, /scheduler\.subscribe\(['"]reviewWaiting['"]/, 'App.jsx must remain subscribed to reviewWaiting')
  const reviewWaitingTopic = SYNC_TOPICS.find((topic) => topic.id === 'reviewWaiting')
  assert.equal(reviewWaitingTopic?.everyMs, 15_000, 'SYNC_TOPICS reviewWaiting interval must stay 15,000 ms')
})
