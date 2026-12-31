/**
 * Unit tests for the in-memory sliding-window HTTP rate limiters
 * (`writeAllowed`, `loginAllowed`, `readAllowed`).
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { loginAllowed, readAllowed, writeAllowed } from '../src/http/rate-limit.js'

// Monotonically advancing synthetic clock so each test starts cleanly past any
// prior sliding window without depending on real wall-clock time.
let nextEpoch = 10_000_000_000_000

function useClock(t) {
  nextEpoch += 1_000_000
  let now = nextEpoch
  t.mock.method(Date, 'now', () => now)
  return {
    now: () => now,
    advance(ms) {
      now += ms
      return now
    },
  }
}

test('writeAllowed: enforces default threshold (60/60s) and restores capacity after window expiry', (t) => {
  const clock = useClock(t)

  for (let i = 0; i < 60; i += 1) {
    assert.equal(writeAllowed(), true, `write attempt ${i + 1} should be allowed`)
  }
  assert.equal(writeAllowed(), false, '61st write attempt within 60s should be blocked')

  // Boundary: exactly windowMs elapsed is still inside the window (strictly > windowMs)
  clock.advance(60_000)
  assert.equal(writeAllowed(), false, 'still blocked when elapsed === windowMs')

  // 1ms past windowMs expires all previous timestamps
  clock.advance(1)
  assert.equal(writeAllowed(), true, 'capacity restored once elapsed > windowMs')
})

test('writeAllowed: supports custom max/windowMs and staggered sliding-window expiry', (t) => {
  const clock = useClock(t)

  assert.equal(writeAllowed(2, 1000), true)
  clock.advance(400)
  assert.equal(writeAllowed(2, 1000), true)
  assert.equal(writeAllowed(2, 1000), false, 'blocked at custom max=2')

  // At t=1000, first entry has elapsed=1000 (not > 1000) -> still blocked
  clock.advance(600)
  assert.equal(writeAllowed(2, 1000), false)

  // At t=1001, first entry expires (elapsed=1001 > 1000), second entry (at t=400) remains
  clock.advance(1)
  assert.equal(writeAllowed(2, 1000), true, 'one slot freed after first timestamp expires')
  assert.equal(writeAllowed(2, 1000), false, 'second slot still occupied by t=400 entry')

  // At t=1401, second entry (at t=400) expires
  clock.advance(400)
  assert.equal(writeAllowed(2, 1000), true, 'slot freed after second timestamp expires')
})

test('loginAllowed: enforces default threshold (12/60s) and custom max/windowMs expiry', (t) => {
  const clock = useClock(t)

  for (let i = 0; i < 12; i += 1) {
    assert.equal(loginAllowed(), true, `login attempt ${i + 1} should be allowed`)
  }
  assert.equal(loginAllowed(), false, '13th login attempt within 60s should be blocked')

  clock.advance(60_000)
  assert.equal(loginAllowed(), false, 'still blocked at exact 60_000ms boundary')

  clock.advance(1)
  assert.equal(loginAllowed(), true, 'allowed after 60_001ms')

  // Expire prior entry and test custom max/windowMs
  clock.advance(60_001)
  assert.equal(loginAllowed(3, 500), true)
  assert.equal(loginAllowed(3, 500), true)
  assert.equal(loginAllowed(3, 500), true)
  assert.equal(loginAllowed(3, 500), false)

  clock.advance(500)
  assert.equal(loginAllowed(3, 500), false)

  clock.advance(1)
  assert.equal(loginAllowed(3, 500), true)
})

test('readAllowed: enforces default bucket/threshold (240/60s) and window expiry', (t) => {
  const clock = useClock(t)

  for (let i = 0; i < 240; i += 1) {
    assert.equal(readAllowed(), true, `default read attempt ${i + 1} should be allowed`)
  }
  assert.equal(readAllowed(), false, '241st default read attempt should be blocked')

  clock.advance(60_000)
  assert.equal(readAllowed(), false, 'still blocked at exact 60_000ms boundary')

  clock.advance(1)
  assert.equal(readAllowed(), true, 'default bucket restored after 60_001ms')
})

test('readAllowed: isolates buckets and expires sliding windows independently', (t) => {
  const clock = useClock(t)

  // Exhaust bucket-a (max=2, windowMs=1000)
  assert.equal(readAllowed('bucket-a', 2, 1000), true)
  assert.equal(readAllowed('bucket-a', 2, 1000), true)
  assert.equal(readAllowed('bucket-a', 2, 1000), false, 'bucket-a should be exhausted')

  // bucket-b and default bucket must remain unaffected
  assert.equal(readAllowed('bucket-b', 2, 1000), true, 'bucket-b should be isolated from bucket-a')
  assert.equal(readAllowed('bucket-b', 2, 1000), true)
  assert.equal(readAllowed('bucket-b', 2, 1000), false, 'bucket-b enforces its own limit')
  assert.equal(readAllowed('bucket-c', 1, 500), true, 'bucket-c has independent capacity')
  assert.equal(readAllowed('bucket-c', 1, 500), false)

  // After 501ms, bucket-c expires while bucket-a and bucket-b are still blocked
  clock.advance(501)
  assert.equal(readAllowed('bucket-c', 1, 500), true, 'bucket-c restored after 501ms')
  assert.equal(readAllowed('bucket-a', 2, 1000), false, 'bucket-a still blocked at 501ms')
  assert.equal(readAllowed('bucket-b', 2, 1000), false, 'bucket-b still blocked at 501ms')

  // After 1001ms total, bucket-a and bucket-b expire
  clock.advance(500)
  assert.equal(readAllowed('bucket-a', 2, 1000), true, 'bucket-a restored after 1001ms')
  assert.equal(readAllowed('bucket-b', 2, 1000), true, 'bucket-b restored after 1001ms')
})

test('writeAllowed, loginAllowed, and readAllowed maintain separate state', (t) => {
  useClock(t)

  assert.equal(loginAllowed(1, 5000), true)
  assert.equal(loginAllowed(1, 5000), false, 'login limiter exhausted')

  assert.equal(writeAllowed(1, 5000), true, 'write limiter unaffected by exhausted login limiter')
  assert.equal(writeAllowed(1, 5000), false, 'write limiter exhausted')

  assert.equal(readAllowed('isolated-check', 1, 5000), true, 'read limiter unaffected by login/write limiters')
})
