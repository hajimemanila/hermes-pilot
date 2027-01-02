import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_REPLAY_CHAR_BUDGET,
  DEFAULT_TOOL_CHAR_BUDGET,
  buildForkReplayPrompt,
  buildForkTitle,
  findBlockIndex,
  findPrecedingUserIndex,
  recoveryActionsForMenu,
  resolveForkTargetProfile,
  sliceRetainedBlocks,
  summarizeToolRows,
} from '../src/lib/chatFork.js'

const sampleBlocks = [
  { role: 'user', text: 'First question', mid: 10 },
  {
    role: 'assistant',
    text: 'First answer',
    mid: 11,
    tools: [{ name: 'read_file', detail: 'src/app.js' }],
  },
  { role: 'user', text: 'Second question with typo', mid: 12 },
  { role: 'assistant', text: 'Second answer', mid: 13 },
]

test('findBlockIndex: prefers blockIndex, falls back to mid and role+text', () => {
  assert.equal(findBlockIndex(sampleBlocks, { blockIndex: 2, role: 'user', text: 'Second question with typo' }), 2)
  assert.equal(findBlockIndex(sampleBlocks, { mid: 13, role: 'assistant', text: 'other' }), 3)
  assert.equal(findBlockIndex(sampleBlocks, { role: 'user', text: 'First question' }), 0)
  assert.equal(findBlockIndex(sampleBlocks, { role: 'user', text: 'Missing' }), -1)
})

test('findPrecedingUserIndex: finds nearest user turn before assistant', () => {
  assert.equal(findPrecedingUserIndex(sampleBlocks, 3), 2)
  assert.equal(findPrecedingUserIndex(sampleBlocks, 1), 0)
  assert.equal(findPrecedingUserIndex([{ role: 'assistant', text: 'Hello' }], 0), -1)
})

test('sliceRetainedBlocks: handles edit, regenerate, and fork modes accurately', () => {
  const edit = sliceRetainedBlocks(sampleBlocks, 2, 'edit')
  assert.equal(edit.ok, true)
  assert.equal(edit.retained.length, 2)
  assert.equal(edit.promptText, 'Second question with typo')

  const regen = sliceRetainedBlocks(sampleBlocks, 3, 'regenerate')
  assert.equal(regen.ok, true)
  assert.equal(regen.retained.length, 2)
  assert.equal(regen.promptText, 'Second question with typo')

  const fork = sliceRetainedBlocks(sampleBlocks, 1, 'fork')
  assert.equal(fork.ok, true)
  assert.equal(fork.retained.length, 2)
  assert.equal(fork.promptText, '')
})

test('summarizeToolRows: summarizes and truncates within maxToolChars', () => {
  assert.equal(summarizeToolRows([], DEFAULT_TOOL_CHAR_BUDGET), '')
  const short = summarizeToolRows([{ name: 'read_file', detail: 'a.js' }], 120)
  assert.equal(short, '[Tools: read_file(a.js)]')

  const many = Array.from({ length: 20 }, (_, i) => ({
    name: `tool_${i}`,
    detail: 'x'.repeat(80),
  }))
  const clipped = summarizeToolRows(many, 80)
  assert.ok(clipped.length <= 80)
  assert.ok(clipped.startsWith('[Tools'))
})

test('buildForkReplayPrompt: returns prompt directly when no retained turns, enforces budget when large', () => {
  assert.equal(buildForkReplayPrompt({ retainedBlocks: [], nextPrompt: 'Hello world' }), 'Hello world')

  const normal = buildForkReplayPrompt({
    retainedBlocks: sampleBlocks.slice(0, 2),
    nextPrompt: 'Second question fixed',
    maxChars: DEFAULT_REPLAY_CHAR_BUDGET,
  })
  assert.ok(normal.includes('First question'))
  assert.ok(normal.includes('First answer'))
  assert.ok(normal.includes('Second question fixed'))
  assert.ok(normal.length <= DEFAULT_REPLAY_CHAR_BUDGET)

  const hugeBlocks = Array.from({ length: 30 }, (_, i) => ({
    role: i % 2 === 0 ? 'user' : 'assistant',
    text: `Turn ${i}: ` + 'lorem ipsum '.repeat(40),
    tools: i % 2 === 1 ? [{ name: 'run_cmd', detail: 'npm test ' + 'z'.repeat(100) }] : undefined,
  }))
  const budgeted = buildForkReplayPrompt({
    retainedBlocks: hugeBlocks,
    nextPrompt: 'Final edited prompt',
    maxChars: 1500,
    maxToolChars: 80,
  })
  assert.ok(budgeted.length <= 1500)
  assert.ok(budgeted.includes('Final edited prompt'))
  assert.ok(budgeted.includes('omitted to fit context budget'))
})

test('recoveryActionsForMenu & resolveForkTargetProfile: writable vs read-only visibility', () => {
  const userWritable = recoveryActionsForMenu({
    menu: { role: 'user', blockIndex: 2, text: 'Second question with typo' },
    blocks: sampleBlocks,
    readonly: null,
    profile: 'mobile',
    pilotDefault: 'mobile',
    profiles: ['default', 'mobile'],
  })
  assert.equal(userWritable.showEditFork, true)
  assert.equal(userWritable.showForkHere, true)
  assert.equal(userWritable.showRegenerate, false)

  const botWritable = recoveryActionsForMenu({
    menu: { role: 'assistant', blockIndex: 3, text: 'Second answer' },
    blocks: sampleBlocks,
    readonly: null,
    profile: 'mobile',
    pilotDefault: 'mobile',
    profiles: ['default', 'mobile'],
  })
  assert.equal(botWritable.showRegenerate, true)
  assert.equal(botWritable.showForkHere, true)
  assert.equal(botWritable.showEditFork, false)

  // Assistant with no preceding user cannot regenerate, but can still fork
  const orphanBot = recoveryActionsForMenu({
    menu: { role: 'assistant', blockIndex: 0, text: 'Greeting' },
    blocks: [{ role: 'assistant', text: 'Greeting' }],
    readonly: null,
    profile: 'default',
    pilotDefault: 'mobile',
  })
  assert.equal(orphanBot.showRegenerate, false)
  assert.equal(orphanBot.showForkHere, true)

  // Read-only session hides Edit & fork and Regenerate, allows Fork from here when valid profile exists
  const roWithProfile = recoveryActionsForMenu({
    menu: { role: 'user', blockIndex: 0, text: 'First question' },
    blocks: sampleBlocks,
    readonly: { sessionId: 'local-worker-1', profile: null },
    profile: 'mobile',
    pilotDefault: 'mobile',
    profiles: ['default', 'mobile'],
  })
  assert.equal(roWithProfile.showEditFork, false)
  assert.equal(roWithProfile.showRegenerate, false)
  assert.equal(roWithProfile.showForkHere, true)
  assert.equal(roWithProfile.targetProfile, 'mobile')

  // Read-only session with no valid profile hides Fork from here
  const roNoProfile = resolveForkTargetProfile({
    readonly: { sessionId: 'local-worker-1', profile: null },
    profile: '',
    pilotDefault: '',
    profiles: [],
  })
  assert.equal(roNoProfile.canFork, false)
})

test('buildForkTitle: adds Fork prefix without duplicating and truncates cleanly', () => {
  assert.equal(buildForkTitle('Login refactor'), 'Fork: Login refactor')
  assert.equal(buildForkTitle('Fork: Login refactor'), 'Fork: Login refactor')
  assert.equal(buildForkTitle('', 'Fallback prompt line\nsecond line'), 'Fork: Fallback prompt line')
  assert.ok(buildForkTitle('A'.repeat(120)).length <= 60)
})
