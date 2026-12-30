/**
 * Unit tests for `apps/bridge/src/lib/async-pool.js`.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_CONCURRENCY, mapWithConcurrency } from '../src/lib/async-pool.js'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

test('mapWithConcurrency bounds in-flight workers, starts in input order, and preserves output order', async () => {
  assert.equal(DEFAULT_CONCURRENCY, 4)

  const items = [0, 1, 2, 3, 4, 5, 6, 7]
  const started = []
  let inFlight = 0
  let maxInFlight = 0

  const results = await mapWithConcurrency(
    items,
    async (item, idx) => {
      assert.equal(item, idx)
      started.push(item)
      inFlight += 1
      if (inFlight > maxInFlight) maxInFlight = inFlight
      // Reverse completion timing so later items finish earlier than earlier items.
      await sleep((items.length - item) * 8)
      inFlight -= 1
      return item * 10
    },
    { concurrency: 3 },
  )

  assert.equal(inFlight, 0)
  assert.equal(maxInFlight, 3)
  assert.deepEqual(started, items)
  assert.deepEqual(
    results,
    items.map((item) => ({ status: 'fulfilled', value: item * 10 })),
  )
})

test('mapWithConcurrency isolates synchronous throws and async rejections without aborting siblings', async () => {
  const items = ['ok-0', 'sync-fail', 'async-fail', 'ok-3', 'ok-4']
  const results = await mapWithConcurrency(
    items,
    (item) => {
      if (item === 'sync-fail') throw new Error('sync boom')
      if (item === 'async-fail') {
        return sleep(10).then(() => {
          throw new Error('async boom')
        })
      }
      return sleep(5).then(() => `done:${item}`)
    },
    { concurrency: 2 },
  )

  assert.equal(results.length, 5)
  assert.deepEqual(results[0], { status: 'fulfilled', value: 'done:ok-0' })
  assert.equal(results[1].status, 'rejected')
  assert.match(results[1].reason.message, /sync boom/)
  assert.equal(results[2].status, 'rejected')
  assert.match(results[2].reason.message, /async boom/)
  assert.deepEqual(results[3], { status: 'fulfilled', value: 'done:ok-3' })
  assert.deepEqual(results[4], { status: 'fulfilled', value: 'done:ok-4' })
})

test('mapWithConcurrency handles empty input, iterables, concurrency=1, and invalid concurrency values', async () => {
  assert.deepEqual(await mapWithConcurrency([], async () => 1), [])

  const setResults = await mapWithConcurrency(new Set(['a', 'b']), async (v) => v.toUpperCase())
  assert.deepEqual(setResults, [
    { status: 'fulfilled', value: 'A' },
    { status: 'fulfilled', value: 'B' },
  ])

  let inFlight = 0
  let maxInFlight = 0
  const seq = await mapWithConcurrency(
    [1, 2, 3],
    async (v) => {
      inFlight += 1
      if (inFlight > maxInFlight) maxInFlight = inFlight
      await sleep(10)
      inFlight -= 1
      return v
    },
    { concurrency: 1 },
  )
  assert.equal(maxInFlight, 1)
  assert.deepEqual(seq.map((r) => r.value), [1, 2, 3])

  // Non-positive concurrency clamps to 1; NaN falls back to DEFAULT_CONCURRENCY.
  let maxZero = 0
  await mapWithConcurrency(
    [1, 2],
    async () => {
      inFlight += 1
      if (inFlight > maxZero) maxZero = inFlight
      await sleep(10)
      inFlight -= 1
    },
    { concurrency: 0 },
  )
  assert.equal(maxZero, 1)

  let maxNaN = 0
  await mapWithConcurrency(
    [1, 2, 3, 4, 5],
    async () => {
      inFlight += 1
      if (inFlight > maxNaN) maxNaN = inFlight
      await sleep(15)
      inFlight -= 1
    },
    { concurrency: Number.NaN },
  )
  assert.equal(maxNaN, DEFAULT_CONCURRENCY)
})
