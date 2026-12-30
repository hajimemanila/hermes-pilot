/**
 * Streaming performance, delta batching, stable timeline merge, and render isolation tests.
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { createDeltaBatcher, nextClientBlockId } from '../src/lib/streamBatch.js'
import { createIncrementalMarkdown, renderMarkdown } from '../src/lib/markdown.js'
import { mergeTimeline } from '../src/lib/chatReports.js'

const SRC_ROOT = path.resolve(import.meta.dirname, '../src')
const readSrc = (rel) => fs.readFileSync(path.join(SRC_ROOT, rel), 'utf8')

function buildSampleReply(targetBytes = 10240) {
  const section = (i) =>
    [
      `## Section ${i} Overview`,
      '',
      `Here is **important** context with \`inlineCode_${i}\` and a [reference](https://example.com/s/${i}) explaining step ${i}.`,
      '',
      '```js',
      `export function compute_${i}(items) {`,
      `  return items.filter(Boolean).map((x) => x.value * ${i + 1})`,
      '}',
      '```',
      '',
      '| Metric | Before | After |',
      '| --- | ---: | ---: |',
      `| Parse | ${100 + i}ms | ${10 + i}ms |`,
      '| Rows | 300 | 1 |',
      '',
      `> Note ${i}: keep **exact** equivalence across all constructs.`,
      '',
      `- Bullet one for section ${i}`,
      `- Bullet two for section ${i}`,
      '',
    ].join('\n')

  let full = ''
  for (let i = 0; full.length < targetBytes; i += 1) full += section(i)
  return full
}

test('createDeltaBatcher coalesces rapid message.delta and thinking.delta bursts into one flush per frame', () => {
  const frames = []
  const canceled = []
  let nextId = 1
  const messageFlushes = []
  const thinkingFlushes = []

  const batcher = createDeltaBatcher({
    onFlushMessage: (chunk) => messageFlushes.push(chunk),
    onFlushThinking: (chunk) => thinkingFlushes.push(chunk),
    requestFrame: (cb) => {
      const id = nextId++
      frames.push({ id, cb })
      return id
    },
    cancelFrame: (id) => {
      canceled.push(id)
    },
  })

  // Empty chunks do not schedule a frame
  batcher.pushMessageDelta('')
  batcher.pushThinkingDelta('')
  assert.equal(frames.length, 0)
  assert.equal(batcher.hasPending(), false)

  // Rapid burst within a single frame schedules exactly 1 rAF
  batcher.pushThinkingDelta('step 1 ')
  batcher.pushMessageDelta('Hello')
  batcher.pushMessageDelta(', ')
  batcher.pushThinkingDelta('step 2')
  batcher.pushMessageDelta('world!')

  assert.equal(frames.length, 1, 'multiple deltas in one frame schedule a single rAF')
  assert.equal(messageFlushes.length, 0, 'no synchronous flush before frame fires')
  assert.equal(thinkingFlushes.length, 0)

  // Execute the animation frame
  frames[0].cb()

  assert.deepEqual(thinkingFlushes, ['step 1 step 2'])
  assert.deepEqual(messageFlushes, ['Hello, world!'])
  assert.equal(batcher.hasPending(), false)
  assert.equal(canceled.length, 0)
})

test('createDeltaBatcher.flush() synchronously drains buffered deltas in order before message.complete / lifecycle events', () => {
  const frames = []
  const canceled = []
  let nextId = 1
  const events = []

  const batcher = createDeltaBatcher({
    onFlushThinking: (chunk) => events.push(['thinking', chunk]),
    onFlushMessage: (chunk) => events.push(['message', chunk]),
    requestFrame: (cb) => {
      const id = nextId++
      frames.push({ id, cb })
      return id
    },
    cancelFrame: (id) => canceled.push(id),
  })

  batcher.pushMessageDelta('part-1 ')
  batcher.pushMessageDelta('part-2 ')
  batcher.pushThinkingDelta('thought-1')
  assert.equal(frames.length, 1)

  // Simulate message.complete arriving before rAF fires
  batcher.flush()
  events.push(['complete'])

  assert.deepEqual(canceled, [1], 'pending animation frame is canceled on synchronous flush')
  assert.deepEqual(events, [
    ['thinking', 'thought-1'],
    ['message', 'part-1 part-2 '],
    ['complete'],
  ])
  assert.equal(batcher.hasPending(), false)

  // Subsequent flush is a no-op
  batcher.flush()
  assert.equal(events.length, 3)
})

test('nextClientBlockId generates unique monotonic IDs for live streaming blocks', () => {
  const a = nextClientBlockId()
  const b = nextClientBlockId()
  assert.notEqual(a, b)
  assert.match(a, /^live-\d+$/)
  assert.match(b, /^live-\d+$/)
})

test('mergeTimeline preserves stable item wrappers for all 299 completed rows across 500 streaming deltas', () => {
  const completed = Array.from({ length: 299 }, (_, i) => ({
    role: i % 2 === 0 ? 'user' : 'assistant',
    text: `Message ${i}`,
    at: 1000 + i * 10,
  }))
  const reports = [
    { key: 'r1:1500', at: 1500, text: 'Report 1' },
    { key: 'r2:6000', at: 6000, text: 'Report 2' },
  ]
  let blocks = [...completed, { _cid: 'live-test', role: 'assistant', text: '', open: true, at: 5000 }]
  let prevSnap = null

  for (let i = 0; i < 500; i += 1) {
    const nextBlocks = blocks.slice()
    nextBlocks[nextBlocks.length - 1] = {
      ...nextBlocks[nextBlocks.length - 1],
      text: `${nextBlocks[nextBlocks.length - 1].text}tok${i} `,
    }
    const merged = mergeTimeline(nextBlocks, reports, prevSnap)
    if (prevSnap) {
      assert.equal(merged.length, prevSnap.timeline.length)
      let changedCount = 0
      for (let j = 0; j < merged.length; j += 1) {
        if (merged[j] !== prevSnap.timeline[j]) changedCount += 1
      }
      assert.equal(changedCount, 1, 'only the single trailing open block wrapper should change')
    }
    blocks = nextBlocks
    prevSnap = { blocks, reports, timeline: merged }
  }

  // Verify exact equivalence against a fresh full merge without prev snapshot
  const fresh = mergeTimeline(blocks, reports)
  assert.deepEqual(prevSnap.timeline, fresh)
})

test('benchmark: incremental markdown streaming cuts cumulative parse+render time by >= 80% for 500 deltas into 10 KB', () => {
  const full = buildSampleReply(10240)
  const chunkSize = Math.ceil(full.length / 500)
  const chunks = []
  for (let i = 0; i < full.length; i += chunkSize) {
    chunks.push(full.slice(i, i + chunkSize))
  }

  // Warmup JIT
  renderMarkdown(full)
  createIncrementalMarkdown().render(full)

  const tFull0 = performance.now()
  let acc = ''
  for (const c of chunks) {
    acc += c
    renderMarkdown(acc)
  }
  const fullMs = performance.now() - tFull0

  const inc = createIncrementalMarkdown()
  const tInc0 = performance.now()
  acc = ''
  let prevCommittedNodes = null
  for (const c of chunks) {
    acc += c
    const el = inc.render(acc)
    const { committedBlockCount } = inc.stats()
    if (prevCommittedNodes && prevCommittedNodes.length > 0) {
      // Every previously committed block React element must be reused by identity (O(1) prefix work)
      assert.equal(el.props.children[0], prevCommittedNodes[0])
      assert.equal(
        el.props.children[prevCommittedNodes.length - 1],
        prevCommittedNodes[prevCommittedNodes.length - 1],
      )
    }
    if (committedBlockCount > 0) {
      prevCommittedNodes = el.props.children.slice(0, committedBlockCount)
    }
  }
  const incMs = performance.now() - tInc0

  const reductionPct = (1 - incMs / fullMs) * 100
  assert.ok(
    reductionPct >= 80,
    `expected >= 80% parse time reduction, got ${reductionPct.toFixed(1)}% (full=${fullMs.toFixed(2)}ms, inc=${incMs.toFixed(2)}ms)`,
  )
})

test('render isolation regression: ChatPane, ChatTimeline, ChatComposer, and useChatConnection uphold isolation invariants', () => {
  const paneSrc = readSrc('features/ChatPane.jsx')
  const timelineSrc = readSrc('features/chat/ChatTimeline.jsx')
  const composerHookSrc = readSrc('features/chat/useChatComposer.js')
  const composerSrc = readSrc('features/chat/ChatComposer.jsx')
  const connSrc = readSrc('features/chat/useChatConnection.js')
  const partsSrc = readSrc('features/chat/ChatParts.jsx')

  // 1. No top-level nowTick state or 1s setInterval in ChatPane
  assert.doesNotMatch(paneSrc, /\bnowTick\b/, 'nowTick must not live in ChatPane')
  assert.doesNotMatch(paneSrc, /setInterval\(/, '1s setInterval must not live in ChatPane')

  // 2. WorkingStatusCard owns nowTick and pauses when !active or document.hidden
  assert.match(timelineSrc, /const WorkingStatusCard = React\.memo\(/)
  assert.match(timelineSrc, /visibilitychange/)
  assert.match(timelineSrc, /document\.hidden/)
  assert.match(timelineSrc, /!active/)

  // 3. ChatTimeline and timeline message rows are memoized, and MarkdownBody receives open={Boolean(block.open)}
  assert.match(timelineSrc, /const ChatTimelineMemo = React\.memo\(/)
  assert.match(timelineSrc, /const TimelineUserRow = React\.memo\(/)
  assert.match(timelineSrc, /const TimelineAssistantRow = React\.memo\(/)
  assert.match(timelineSrc, /const TimelineNoticeRow = React\.memo\(/)
  assert.match(timelineSrc, /const TimelineReportRow = React\.memo\(/)
  assert.match(timelineSrc, /open=\{Boolean\(block\.open\)\}/)
  assert.match(partsSrc, /export const MarkdownBody = React\.memo\(/)
  assert.match(partsSrc, /createIncrementalMarkdown/)

  // 4. ChatPane memoizes all 5 ChatTimeline prop bundles
  for (const propName of ['timelineScroll', 'timelineSession', 'timelineFeed', 'timelineHandlers', 'timelineUi']) {
    assert.match(paneSrc, new RegExp(`const ${propName} = useMemo\\(`), `${propName} must be memoized in ChatPane`)
  }

  // 5. Composer text state is isolated from ChatPane via external store + useSyncExternalStore
  assert.doesNotMatch(composerHookSrc, /const \[text,\s*setText\] = useState\(/, 'composer text must not be useState in ChatPane hook')
  assert.match(composerSrc, /useSyncExternalStore/)

  // 6. useChatConnection batches deltas and coalesces auto-scroll in requestAnimationFrame
  assert.match(connSrc, /createDeltaBatcher/)
  assert.match(connSrc, /pushMessageDelta/)
  assert.match(connSrc, /pushThinkingDelta/)
  assert.match(connSrc, /scrollRafRef/)
  assert.match(connSrc, /requestAnimationFrame/)
})
