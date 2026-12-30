import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createSheetPrefetcher } from '../src/lib/autopilot/sheetPrefetch.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const AUTOPILOT_VIEW_PATH = path.resolve(__dirname, '../src/features/autopilot/AutopilotView.jsx')

function makeDeferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function makeWaitingItems(n) {
  return Array.from({ length: n }, (_, i) => ({
    id: `t_wait_${i + 1}`,
    status: 'blocked',
    title: `Review ${i + 1}`,
    review: { mode: 'sheet' },
  }))
}

async function flushMicrotasks(ticks = 6) {
  for (let i = 0; i < ticks; i += 1) {
    await Promise.resolve()
  }
}

/**
 * Simulates the legacy `[waiting, sheetById]` effect with `alive = false` cleanup
 * to record baseline request and wave counts when items resolve one by one.
 */
async function simulateLegacyPrefetch(n) {
  const waiting = makeWaitingItems(n)
  let sheetById = {}
  let cleanup = () => {}
  let totalRequests = 0
  let waves = 0
  let pendingById = new Map()

  const runEffect = () => {
    cleanup()
    let alive = true
    let waveLaunched = 0
    const nextPending = new Map()
    for (const item of waiting) {
      if (Object.prototype.hasOwnProperty.call(sheetById, item.id) || item.review?.mode === 'annotation') continue
      waveLaunched += 1
      totalRequests += 1
      const d = makeDeferred()
      nextPending.set(item.id, d)
      d.promise
        .then((res) => {
          if (alive) {
            sheetById = { ...sheetById, [item.id]: res }
            runEffect()
          }
        })
        .catch(() => {
          if (alive) {
            sheetById = { ...sheetById, [item.id]: null }
            runEffect()
          }
        })
    }
    if (waveLaunched > 0) waves += 1
    pendingById = nextPending
    cleanup = () => {
      alive = false
    }
  }

  runEffect()
  for (const item of waiting) {
    const d = pendingById.get(item.id)
    assert.ok(d, `expected pending request for ${item.id}`)
    d.resolve({ data: { id: item.id, questions: [] } })
    await flushMicrotasks()
  }

  return { totalRequests, waves, resolvedCount: Object.keys(sheetById).length }
}

/**
 * Exercises `createSheetPrefetcher()` with a controllable deferred `fetchSheet` stub
 * while resolving items one by one and triggering re-renders / effect re-runs.
 */
async function simulateCoordinatorPrefetch(n) {
  const waiting = makeWaitingItems(n)
  const prefetcher = createSheetPrefetcher()
  const sheetById = {}
  let totalRequests = 0
  let waves = 0
  const pendingById = new Map()

  const fetchSheet = (id) => {
    totalRequests += 1
    const d = makeDeferred()
    pendingById.set(id, d)
    return d.promise
  }

  const runPrefetch = (items) => {
    const before = totalRequests
    prefetcher.prefetch(items, fetchSheet, (id, data) => {
      sheetById[id] = data
    })
    if (totalRequests > before) waves += 1
  }

  runPrefetch(waiting)

  for (const item of waiting) {
    const d = pendingById.get(item.id)
    assert.ok(d, `expected single deferred request for ${item.id}`)
    d.resolve({ data: { id: item.id, questions: [] } })
    await flushMicrotasks()
    // Even if prefetch is invoked again after each state update, no new requests fire.
    runPrefetch(waiting)
  }

  return { totalRequests, waves, resolvedCount: Object.keys(sheetById).length, sheetById }
}

test('before-and-after measurement: N=5, N=10, N=20 drop from N*(N+1)/2 in N waves to N in 1 wave', async () => {
  const cases = [
    { n: 5, legacyRequests: 15, legacyWaves: 5 },
    { n: 10, legacyRequests: 55, legacyWaves: 10 },
    { n: 20, legacyRequests: 210, legacyWaves: 20 },
  ]

  for (const { n, legacyRequests, legacyWaves } of cases) {
    const baseline = await simulateLegacyPrefetch(n)
    assert.equal(baseline.totalRequests, legacyRequests)
    assert.equal(baseline.waves, legacyWaves)
    assert.equal(baseline.resolvedCount, n)

    const optimized = await simulateCoordinatorPrefetch(n)
    assert.equal(optimized.totalRequests, n)
    assert.equal(optimized.waves, 1)
    assert.equal(optimized.resolvedCount, n)
  }
})

test('repeated waiting array replacements during in-flight fetches trigger zero duplicate requests', async () => {
  const prefetcher = createSheetPrefetcher()
  const requests = []
  const pendingById = new Map()
  const sheetById = {}

  const fetchSheet = (id) => {
    requests.push(id)
    const d = makeDeferred()
    pendingById.set(id, d)
    return d.promise
  }

  const commit = (id, data) => {
    sheetById[id] = data
  }

  const initialWaiting = makeWaitingItems(6)
  prefetcher.prefetch(initialWaiting, fetchSheet, commit)
  assert.equal(requests.length, 6)

  // Simulate multiple 15-second reviewWaiting polls replacing the waiting array reference
  // while all 6 fetches are still in-flight.
  for (let poll = 0; poll < 4; poll += 1) {
    const freshWaitingRef = makeWaitingItems(6)
    prefetcher.prefetch(freshWaitingRef, fetchSheet, commit)
  }
  assert.equal(requests.length, 6)

  // Resolve half, poll again with a brand-new 7th item, and verify only the 7th item fetches.
  for (let i = 1; i <= 3; i += 1) {
    pendingById.get(`t_wait_${i}`).resolve({ data: { id: `t_wait_${i}` } })
  }
  await flushMicrotasks()

  const expandedWaiting = [...makeWaitingItems(6), { id: 't_wait_7', status: 'blocked', review: { mode: 'sheet' } }]
  prefetcher.prefetch(expandedWaiting, fetchSheet, commit)
  assert.equal(requests.length, 7)
  assert.equal(requests[6], 't_wait_7')

  for (let i = 4; i <= 7; i += 1) {
    pendingById.get(`t_wait_${i}`).resolve({ data: { id: `t_wait_${i}` } })
  }
  await flushMicrotasks()

  assert.equal(Object.keys(sheetById).length, 7)
  for (let i = 1; i <= 7; i += 1) {
    assert.deepEqual(sheetById[`t_wait_${i}`], { data: { id: `t_wait_${i}` } })
    assert.equal(prefetcher.hasInFlight(`t_wait_${i}`), false)
    assert.equal(prefetcher.hasCached(`t_wait_${i}`), true)
  }
})

test('skips annotation items, commits null on rejection, and clears inFlight in finally', async () => {
  const prefetcher = createSheetPrefetcher()
  const requests = []
  const committed = {}

  const waiting = [
    { id: 't_annot', status: 'blocked', review: { mode: 'annotation' } },
    { id: 't_ok', status: 'blocked', review: { mode: 'sheet' } },
    { id: 't_fail', status: 'blocked', review: { mode: 'sheet' } },
  ]

  const tasks = prefetcher.prefetch(
    waiting,
    (id) => {
      requests.push(id)
      if (id === 't_fail') return Promise.reject(new Error('network error'))
      return Promise.resolve({ ok: true, id })
    },
    (id, data) => {
      committed[id] = data
    },
  )

  assert.deepEqual(requests, ['t_ok', 't_fail'])
  await Promise.all(tasks)

  assert.equal(Object.prototype.hasOwnProperty.call(committed, 't_annot'), false)
  assert.deepEqual(committed.t_ok, { ok: true, id: 't_ok' })
  assert.equal(committed.t_fail, null)
  assert.equal(prefetcher.hasInFlight('t_ok'), false)
  assert.equal(prefetcher.hasInFlight('t_fail'), false)

  // Subsequent poll does not re-request failed or succeeded items.
  prefetcher.prefetch(waiting, (id) => {
    requests.push(id)
    return Promise.resolve({ ok: true, id })
  }, (id, data) => {
    committed[id] = data
  })
  assert.deepEqual(requests, ['t_ok', 't_fail'])
})

test('commits zero updates after unmount and handles React 18 StrictMode remount', async () => {
  const prefetcher = createSheetPrefetcher()
  const pendingById = new Map()
  const commits = []
  const mountedRef = { current: true }

  const waiting = makeWaitingItems(3)
  prefetcher.prefetch(
    waiting,
    (id) => {
      const d = makeDeferred()
      pendingById.set(id, d)
      return d.promise
    },
    (id, data) => {
      commits.push([id, data])
    },
    () => mountedRef.current,
  )

  // Unmount while requests are still in-flight.
  mountedRef.current = false
  prefetcher.unmount()

  pendingById.get('t_wait_1').resolve({ data: { id: 't_wait_1' } })
  pendingById.get('t_wait_2').reject(new Error('aborted'))
  await flushMicrotasks()

  assert.equal(commits.length, 0)
  assert.equal(prefetcher.hasInFlight('t_wait_1'), false)
  assert.equal(prefetcher.hasInFlight('t_wait_2'), false)

  // Simulate React 18 StrictMode remount reusing the same refs:
  // t_wait_3 is still in-flight and should commit once resolved;
  // t_wait_1 and t_wait_2 settled while unmounted, so remounting cleanly re-fetches them.
  mountedRef.current = true
  prefetcher.mount()

  const remountRequests = []
  prefetcher.prefetch(
    waiting,
    (id) => {
      remountRequests.push(id)
      const d = makeDeferred()
      pendingById.set(id, d)
      return d.promise
    },
    (id, data) => {
      commits.push([id, data])
    },
    () => mountedRef.current,
  )

  assert.deepEqual(remountRequests, ['t_wait_1', 't_wait_2'])

  pendingById.get('t_wait_1').resolve({ data: { id: 't_wait_1' } })
  pendingById.get('t_wait_2').resolve({ data: { id: 't_wait_2' } })
  pendingById.get('t_wait_3').resolve({ data: { id: 't_wait_3' } })
  await flushMicrotasks()

  assert.equal(commits.length, 3)
})

test('AutopilotView wires createSheetPrefetcher with [waiting]-only effect and mount-only mountedRef', () => {
  const src = fs.readFileSync(AUTOPILOT_VIEW_PATH, 'utf8')
  assert.match(src, /import\s+\{\s*createSheetPrefetcher\s*\}\s+from\s+['"]\.\.\/\.\.\/lib\/autopilot\/sheetPrefetch\.js['"]/)
  assert.match(src, /useRef\(true\)/)
  assert.match(src, /mountedRef\.current\s*=\s*true/)
  assert.match(src, /mountedRef\.current\s*=\s*false/)
  assert.match(
    src,
    /useEffect\(\(\)\s*=>\s*\{\s*sheetPrefetcherRef\.current\.prefetch\([\s\S]*?\}\s*,\s*\[waiting\]\)/,
  )
})
