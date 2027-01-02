import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createChatForksStore, handleChatForksApi } from '../src/chat-forks.js'

function makeTmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'hp-chat-forks-'))
}

test('createChatForksStore: persists lineage in plugin dataDir and never touches state.db', () => {
  const dir = makeTmpDir()
  try {
    const store = createChatForksStore(dir)
    assert.deepEqual(store.list(), [])

    const saved = store.record({
      sessionId: 'child-1',
      profile: 'mobile',
      parentSessionId: 'parent-1',
      parentProfile: 'mobile',
      parentTitle: 'Fix login bug',
      kind: 'edit',
      turnCount: 3,
    })

    assert.equal(saved.sessionId, 'child-1')
    assert.equal(saved.parentSessionId, 'parent-1')
    assert.equal(saved.kind, 'edit')
    assert.equal(saved.turnCount, 3)
    assert.ok(fs.existsSync(path.join(dir, 'chat-forks.json')))
    assert.equal(fs.existsSync(path.join(dir, 'state.db')), false)

    // Re-open store from disk to verify atomic persistence
    const reopened = createChatForksStore(dir)
    assert.equal(reopened.list().length, 1)
    assert.equal(reopened.list()[0].parentTitle, 'Fix login bug')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('createChatForksStore: validates required ids and deduplicates by (profile, sessionId)', () => {
  const dir = makeTmpDir()
  try {
    const store = createChatForksStore(dir)
    assert.throws(() => store.record({ sessionId: '', parentSessionId: 'p1' }), { code: 'SESSION_REQUIRED' })
    assert.throws(() => store.record({ sessionId: 'c1', parentSessionId: '' }), { code: 'SESSION_REQUIRED' })

    store.record({ sessionId: 'c1', profile: 'default', parentSessionId: 'p1', kind: 'fork' })
    store.record({ sessionId: 'c1', profile: 'default', parentSessionId: 'p2', kind: 'regenerate' })
    const rows = store.list()
    assert.equal(rows.length, 1)
    assert.equal(rows[0].parentSessionId, 'p2')
    assert.equal(rows[0].kind, 'regenerate')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('createChatForksStore: enrichSessions attaches parent link and child branch count', () => {
  const dir = makeTmpDir()
  try {
    const store = createChatForksStore(dir)
    store.record({
      sessionId: 'child-a',
      profile: 'mobile',
      parentSessionId: 'parent-1',
      parentProfile: 'mobile',
      parentTitle: 'Original thread',
      kind: 'edit',
      turnCount: 2,
    })
    store.record({
      sessionId: 'child-b',
      profile: 'mobile',
      parentSessionId: 'parent-1',
      parentProfile: 'mobile',
      parentTitle: 'Original thread',
      kind: 'regenerate',
      turnCount: 4,
    })

    const input = [
      { id: 'parent-1', profile: 'mobile', title: 'Original thread' },
      { id: 'child-a', profile: 'mobile', title: 'Fork: Original thread' },
      { id: 'unrelated', profile: 'default', title: 'Other' },
    ]
    const enriched = store.enrichSessions(input)
    assert.equal(enriched[0].forkChildrenCount, 2)
    assert.equal(enriched[0].fork, undefined)
    assert.equal(enriched[1].fork.parentSessionId, 'parent-1')
    assert.equal(enriched[1].fork.parentTitle, 'Original thread')
    assert.equal(enriched[1].fork.kind, 'edit')
    assert.equal(enriched[2].fork, undefined)
    assert.equal(enriched[2].forkChildrenCount, undefined)
    // Input objects are not mutated
    assert.equal(input[0].forkChildrenCount, undefined)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('handleChatForksApi: GET, POST, rate limit, audit, and 405', async () => {
  const dir = makeTmpDir()
  try {
    const chatForks = createChatForksStore(dir)
    const audits = []
    const auth = { audit: (e) => audits.push(e) }
    const cfg = { rate: { maxWrites: 10, windowMs: 60_000 } }

    const run = async (method, body = null, allowed = true) => {
      let status = 0
      let payload = null
      await handleChatForksApi({
        req: { method },
        res: {},
        chatForks,
        auth,
        cfg,
        writeAllowed: () => allowed,
        readJson: async () => body,
        sendJson: (_res, s, p) => {
          status = s
          payload = p
        },
        sendError: (_res, s, code) => {
          status = s
          payload = { ok: false, code }
        },
      })
      return { status, payload }
    }

    const r1 = await run('POST', { sessionId: 'c1', parentSessionId: 'p1', kind: 'fork' })
    assert.equal(r1.status, 201)
    assert.equal(r1.payload.ok, true)
    assert.equal(r1.payload.fork.sessionId, 'c1')
    assert.equal(audits.length, 1)
    assert.equal(audits[0].kind, 'sessions.fork')

    const r2 = await run('GET')
    assert.equal(r2.status, 200)
    assert.equal(r2.payload.forks.length, 1)

    const r3 = await run('POST', { sessionId: 'c2', parentSessionId: 'p1' }, false)
    assert.equal(r3.status, 429)
    assert.equal(r3.payload.code, 'RATE_LIMITED')

    const r4 = await run('DELETE')
    assert.equal(r4.status, 405)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
