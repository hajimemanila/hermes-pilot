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

test('createChatForksStore: rejects self-reference, direct cycle, and multi-hop cycle without saving', () => {
  const dir = makeTmpDir()
  try {
    const store = createChatForksStore(dir)

    // Self-reference (A -> A)
    assert.throws(
      () => store.record({ sessionId: 'sess-a', parentSessionId: 'sess-a', profile: 'mobile' }),
      (err) => err?.statusCode === 400 && err?.code === 'BAD_REQUEST',
    )
    assert.equal(store.list().length, 0)

    // Direct cycle: A -> B exists (child=B, parent=A), then B -> A (child=A, parent=B) must fail
    store.record({ sessionId: 'sess-b', parentSessionId: 'sess-a', profile: 'mobile' })
    assert.throws(
      () => store.record({ sessionId: 'sess-a', parentSessionId: 'sess-b', profile: 'mobile' }),
      (err) => err?.statusCode === 409 && err?.code === 'CONFLICT',
    )
    assert.equal(store.list().length, 1)

    // Multi-hop cycle: A -> B -> C exists, then C -> A (child=A, parent=C) must fail
    store.record({ sessionId: 'sess-c', parentSessionId: 'sess-b', profile: 'mobile' })
    assert.throws(
      () => store.record({ sessionId: 'sess-a', parentSessionId: 'sess-c', profile: 'mobile' }),
      (err) => err?.statusCode === 409 && err?.code === 'CONFLICT',
    )
    assert.equal(store.list().length, 2)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('createChatForksStore: strictly validates session ID types, length (<=128), and forbidden characters', () => {
  const dir = makeTmpDir()
  try {
    const store = createChatForksStore(dir)

    // Non-string IDs rejected with 400
    for (const bad of [123, null, {}, ['a'], true]) {
      assert.throws(
        () => store.record({ sessionId: bad, parentSessionId: 'parent-1' }),
        (err) => err?.statusCode === 400 && err?.code === 'BAD_REQUEST',
      )
      assert.throws(
        () => store.record({ sessionId: 'child-1', parentSessionId: bad }),
        (err) => err?.statusCode === 400 && err?.code === 'BAD_REQUEST',
      )
    }

    // Whitespace-only, embedded whitespace, control chars, and >128 char IDs rejected with 400
    assert.throws(
      () => store.record({ sessionId: '   ', parentSessionId: 'parent-1' }),
      (err) => err?.statusCode === 400 && err?.code === 'SESSION_REQUIRED',
    )
    for (const bad of ['bad id', ' leading', 'trailing ', 'tab\tid', 'nl\nid', 'nul\x00id', 'del\x7fid', 'a'.repeat(129)]) {
      assert.throws(
        () => store.record({ sessionId: bad, parentSessionId: 'parent-1' }),
        (err) => err?.statusCode === 400 && err?.code === 'BAD_REQUEST',
      )
      assert.throws(
        () => store.record({ sessionId: 'child-1', parentSessionId: bad }),
        (err) => err?.statusCode === 400 && err?.code === 'BAD_REQUEST',
      )
    }
    assert.equal(store.list().length, 0)

    // Legitimate Hermes session IDs (exact 128 chars and - _ . : symbols) are accepted
    const maxId = 's'.repeat(128)
    const valid = store.record({ sessionId: maxId, parentSessionId: 'hermes_2027-01-02.1:abc' })
    assert.equal(valid.sessionId, maxId)
    assert.equal(valid.parentSessionId, 'hermes_2027-01-02.1:abc')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('createChatForksStore: pre-existing corrupted cycles in chat-forks.json never hang record() or enrichSessions()', () => {
  const dir = makeTmpDir()
  try {
    fs.writeFileSync(
      path.join(dir, 'chat-forks.json'),
      JSON.stringify({
        forks: [
          { sessionId: 'loop-a', profile: 'default', parentSessionId: 'loop-b', parentProfile: 'default', kind: 'fork' },
          { sessionId: 'loop-b', profile: 'default', parentSessionId: 'loop-a', parentProfile: 'default', kind: 'fork' },
          { sessionId: 'self-x', profile: 'default', parentSessionId: 'self-x', parentProfile: 'default', kind: 'fork' },
          null,
        ],
      }),
    )
    const store = createChatForksStore(dir)

    // enrichSessions completes cleanly without throwing and drops self-reference / malformed entries
    const enriched = store.enrichSessions([
      { id: 'loop-a', profile: 'default' },
      { id: 'loop-b', profile: 'default' },
      { id: 'self-x', profile: 'default' },
    ])
    assert.equal(enriched.length, 3)
    assert.equal(enriched[2].fork, undefined)

    // Recording a brand-new child off a pre-existing corrupted cycle terminates safely
    const saved = store.record({ sessionId: 'fresh-child', parentSessionId: 'loop-a', profile: 'default' })
    assert.equal(saved.sessionId, 'fresh-child')

    // Re-recording an edge within the corrupted cycle is still rejected with 409
    assert.throws(
      () => store.record({ sessionId: 'loop-a', parentSessionId: 'loop-b', profile: 'default' }),
      (err) => err?.statusCode === 409 && err?.code === 'CONFLICT',
    )
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('handleChatForksApi: returns HTTP 400/409 (never 500) on invalid IDs, self-reference, and cycles', async () => {
  const dir = makeTmpDir()
  try {
    const chatForks = createChatForksStore(dir)
    const audits = []
    const auth = { audit: (e) => audits.push(e) }
    const cfg = { rate: { maxWrites: 20, windowMs: 60_000 } }

    const post = async (body) => {
      let status = 0
      let payload = null
      await handleChatForksApi({
        req: { method: 'POST' },
        res: {},
        chatForks,
        auth,
        cfg,
        writeAllowed: () => true,
        readJson: async () => body,
        sendJson: (_res, s, p) => {
          status = s
          payload = p
        },
        sendError: (_res, s, code, params) => {
          status = s
          payload = { ok: false, code, params }
        },
      })
      return { status, payload }
    }

    assert.equal((await post({ sessionId: 'a'.repeat(129), parentSessionId: 'p1' })).status, 400)
    assert.equal((await post({ sessionId: 'bad id', parentSessionId: 'p1' })).status, 400)
    assert.equal((await post({ sessionId: 's1', parentSessionId: 's1' })).status, 400)
    assert.equal((await post({ sessionId: 'b', parentSessionId: 'a' })).status, 201)
    const cyc = await post({ sessionId: 'a', parentSessionId: 'b' })
    assert.equal(cyc.status, 409)
    assert.equal(cyc.payload.code, 'CONFLICT')
    assert.equal(audits.length, 1)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
