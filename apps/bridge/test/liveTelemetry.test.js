/**
 * AP2-3 tests for `/api/live` tool history telemetry (`recentTools`, `toolCount`, `telemetry`).
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { RECENT_TOOLS_LIMIT, createLive } from '../src/live.js'

function makeTelemetryFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hm-live-telemetry-'))
  const dbPath = path.join(dir, 'state.db')
  const db = new DatabaseSync(dbPath)
  db.exec(`
    CREATE TABLE sessions (id TEXT PRIMARY KEY, title TEXT, source TEXT, chat_type TEXT,
      last_activity_description TEXT, last_activity_at REAL);
    CREATE TABLE session_turn_leases (conversation_id TEXT, holder TEXT, acquired_at REAL, expires_at REAL);
    CREATE TABLE messages (id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, content TEXT,
      tool_name TEXT, timestamp REAL);
  `)
  const now = Date.now() / 1000
  db.prepare('INSERT INTO sessions VALUES (?,?,?,?,?,?)').run(
    's_tel',
    'Autopilot Telemetry',
    'cli',
    '',
    'render-mocks',
    now,
  )
  db.prepare('INSERT INTO session_turn_leases VALUES (?,?,?,?)').run(
    's_tel',
    'pid=10:turn=t1:platform=local',
    now - 120,
    now + 240,
  )
  const ins = db.prepare(
    'INSERT INTO messages (session_id, role, content, tool_name, timestamp) VALUES (?,?,?,?,?)',
  )
  const tools = ['read_file', 'grep_search', 'write_file', 'terminal', 'render_mocks', 'vision_analyze', 'edit_file', 'kanban_create']
  tools.forEach((tool, idx) => {
    ins.run('s_tel', 'assistant', `step ${idx + 1}`, tool, now - (tools.length - idx) * 5)
  })
  ins.run('s_tel', 'user', 'go', null, now - 1)
  db.close()
  return { dir, dbPath }
}

test('AP2-3: live snapshot includes recentTools (limit 6), toolCount (8), and top-level telemetry', () => {
  const { dir, dbPath } = makeTelemetryFixture()
  try {
    const live = createLive(
      { home: '/nonexistent', stateDb: dbPath },
      { boards: () => [], tasks: () => [] },
    )
    const snap = live.snapshot({
      architect: [{ id: 'arch-1', status: 'running', phase: 'round1_sheet', startedAt: Date.now() - 5000 }],
    })

    assert.equal(RECENT_TOOLS_LIMIT, 6)
    assert.equal(snap.ok, true)
    assert.equal(snap.turns.length, 1)
    const turn = snap.turns[0]
    assert.equal(turn.recentTools.length, 6)
    assert.equal(turn.toolCount, 8)
    assert.equal(turn.lastTool.name, 'kanban_create')
    assert.equal(turn.recentTools[0].name, 'kanban_create')
    assert.equal(turn.recentTools[5].name, 'write_file')

    assert.equal(snap.telemetry.toolCount, 8)
    assert.equal(snap.telemetry.activeTurns, 1)
    assert.equal(snap.telemetry.activeTasks, 0)
    assert.equal(snap.telemetry.phaseLabel, 'round1_sheet')
    assert.equal(snap.telemetry.recentTools.length, 6)
    assert.equal(snap.telemetry.recentTools[0].name, 'kanban_create')
    assert.equal(snap.telemetry.recentTools[0].sessionId, 's_tel')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('AP3-1: live snapshot computes runTokens and cacheHitPct when sessions token columns exist', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hm-live-runtokens-'))
  try {
    const dbPath = path.join(dir, 'state.db')
    const db = new DatabaseSync(dbPath)
    db.exec(`
      CREATE TABLE sessions (id TEXT PRIMARY KEY, title TEXT, source TEXT, chat_type TEXT,
        last_activity_description TEXT, last_activity_at REAL,
        input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER, estimated_cost_usd REAL);
      CREATE TABLE session_turn_leases (conversation_id TEXT, holder TEXT, acquired_at REAL, expires_at REAL);
      CREATE TABLE messages (id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, content TEXT,
        tool_name TEXT, timestamp REAL);
    `)
    const now = Date.now() / 1000
    db.prepare('INSERT INTO sessions VALUES (?,?,?,?,?,?,?,?,?,?)').run(
      's_tok',
      'Autopilot Run',
      'cli',
      '',
      'editing UI',
      now,
      14200,
      4200,
      11600,
      0.042,
    )
    db.prepare('INSERT INTO session_turn_leases VALUES (?,?,?,?)').run(
      's_tok',
      'pid=11:turn=t2:platform=local',
      now - 45,
      now + 255,
    )
    db.prepare('INSERT INTO messages (session_id, role, content, tool_name, timestamp) VALUES (?,?,?,?,?)').run(
      's_tok',
      'assistant',
      'edit',
      'edit_file',
      now - 4,
    )
    db.close()

    const live = createLive(
      { home: '/nonexistent', stateDb: dbPath },
      { boards: () => [], tasks: () => [] },
    )
    const snap = live.snapshot()
    assert.equal(snap.ok, true)
    assert.equal(snap.turns[0].tokens.total, 18400)
    assert.equal(snap.telemetry.runTokens, 18400)
    assert.equal(snap.telemetry.runCacheRead, 11600)
    assert.equal(snap.telemetry.cacheHitPct, 39)
    assert.equal(snap.telemetry.activeWorkers, 1)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('live snapshot with since accumulates finished and active sessions since Autopilot start and starts at 0 before sessions exist', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hm-live-since-'))
  try {
    const dbPath = path.join(dir, 'state.db')
    const db = new DatabaseSync(dbPath)
    db.exec(`
      CREATE TABLE sessions (id TEXT PRIMARY KEY, title TEXT, source TEXT, chat_type TEXT,
        last_activity_description TEXT, started_at REAL, last_activity_at REAL,
        input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER, estimated_cost_usd REAL);
      CREATE TABLE session_turn_leases (conversation_id TEXT, holder TEXT, acquired_at REAL, expires_at REAL);
      CREATE TABLE messages (id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, content TEXT,
        tool_name TEXT, timestamp REAL);
    `)
    const nowSec = Date.now() / 1000
    const runStartMs = Math.round((nowSec - 120) * 1000)

    // Pre-run historical session (must be excluded)
    db.prepare('INSERT INTO sessions VALUES (?,?,?,?,?,?,?,?,?,?,?)').run(
      's_old',
      'Old Run',
      'cli',
      '',
      'old',
      nowSec - 3600,
      nowSec - 3500,
      50000,
      10000,
      20000,
      0.5,
    )
    // Finished Round 1 session after run start (no lease anymore)
    db.prepare('INSERT INTO sessions VALUES (?,?,?,?,?,?,?,?,?,?,?)').run(
      's_r1',
      'Round 1',
      'cli',
      '',
      'done',
      nowSec - 110,
      nowSec - 80,
      6000,
      2000,
      4000,
      0.02,
    )
    // Active worker session with lease
    db.prepare('INSERT INTO sessions VALUES (?,?,?,?,?,?,?,?,?,?,?)').run(
      's_w1',
      'Worker 1',
      'cli',
      '',
      'building',
      nowSec - 40,
      nowSec - 2,
      8000,
      2500,
      5000,
      0.03,
    )
    db.prepare('INSERT INTO session_turn_leases VALUES (?,?,?,?)').run(
      's_w1',
      'pid=12:turn=t3:platform=local',
      nowSec - 40,
      nowSec + 260,
    )
    db.close()

    const live = createLive(
      { home: '/nonexistent', stateDb: dbPath },
      { boards: () => [], tasks: () => [] },
    )
    const snap = live.snapshot({ since: runStartMs })
    assert.equal(snap.telemetry.runTokenScope, 'since')
    assert.equal(snap.telemetry.runTokens, 18500)
    assert.equal(snap.telemetry.runCacheRead, 9000)

    // Future `since` before any post-start session yields strictly 0 (pre-start sessions excluded)
    const futureSnap = live.snapshot({ since: Date.now() + 60_000 })
    assert.equal(futureSnap.telemetry.runTokenScope, 'since')
    assert.equal(futureSnap.telemetry.runTokens, 0)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('PN-1: live snapshot detects failed tools with 3-line errorTail, computes durationMs, and reports contextPct', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hm-live-pn1-'))
  try {
    const dbPath = path.join(dir, 'state.db')
    const db = new DatabaseSync(dbPath)
    db.exec(`
      CREATE TABLE sessions (id TEXT PRIMARY KEY, title TEXT, source TEXT, chat_type TEXT,
        last_activity_description TEXT, started_at REAL, last_activity_at REAL,
        input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER, estimated_cost_usd REAL,
        context_tokens INTEGER, max_context_tokens INTEGER);
      CREATE TABLE session_turn_leases (conversation_id TEXT, holder TEXT, acquired_at REAL, expires_at REAL);
      CREATE TABLE messages (id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, content TEXT,
        tool_name TEXT, timestamp REAL);
    `)
    const nowSec = Date.now() / 1000
    db.prepare('INSERT INTO sessions VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)').run(
      's_pn1',
      'Panoptes Telemetry',
      'cli',
      '',
      'running tests',
      nowSec - 60,
      nowSec - 1,
      20000,
      5000,
      10000,
      0.08,
      152000,
      200000,
    )
    db.prepare('INSERT INTO session_turn_leases VALUES (?,?,?,?)').run(
      's_pn1',
      'pid=99:turn=t9:platform=local',
      nowSec - 60,
      nowSec + 240,
    )
    const ins = db.prepare('INSERT INTO messages (session_id, role, content, tool_name, timestamp) VALUES (?,?,?,?,?)')
    ins.run('s_pn1', 'assistant', 'tests: 12 pass, 0 fail', 'terminal', nowSec - 15)
    ins.run('s_pn1', 'assistant', 'line 1 ok\nError: ENOENT missing file\nat step 2\nexit code 1', 'terminal', nowSec - 10)
    ins.run('s_pn1', 'assistant', 'captured screenshot ok', 'render_mocks', nowSec - 8.2)
    db.close()

    const live = createLive(
      { home: '/nonexistent', stateDb: dbPath },
      { boards: () => [], tasks: () => [] },
    )
    const snap = live.snapshot()
    assert.equal(snap.telemetry.contextPct, 76)
    assert.equal(snap.telemetry.failedTools.length, 1)
    assert.equal(snap.telemetry.failedTools[0].name, 'terminal')
    assert.equal(snap.telemetry.failedTools[0].errorTail, 'Error: ENOENT missing file\nat step 2\nexit code 1')
    assert.equal(snap.telemetry.recentTools[0].name, 'render_mocks')
    assert.equal(snap.telemetry.recentTools[1].failed, true)
    assert.equal(snap.telemetry.recentTools[1].durationMs, 1800)
    assert.equal(snap.telemetry.recentTools[2].failed, false)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('XR-1: live snapshot extracts filePath, added/removed diff counts, command, and aggregates fileChanges', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hm-live-xr1-'))
  try {
    const dbPath = path.join(dir, 'state.db')
    const db = new DatabaseSync(dbPath)
    db.exec(`
      CREATE TABLE sessions (id TEXT PRIMARY KEY, title TEXT, source TEXT, chat_type TEXT,
        last_activity_description TEXT, started_at REAL, last_activity_at REAL,
        input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER, estimated_cost_usd REAL);
      CREATE TABLE session_turn_leases (conversation_id TEXT, holder TEXT, acquired_at REAL, expires_at REAL);
      CREATE TABLE messages (id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, content TEXT,
        tool_name TEXT, tool_calls TEXT, tool_call_id TEXT, timestamp REAL);
    `)
    const nowSec = Date.now() / 1000
    db.prepare('INSERT INTO sessions VALUES (?,?,?,?,?,?,?,?,?,?,?)').run(
      's_xr1',
      'X-Ray Run',
      'cli',
      '',
      'editing styles',
      nowSec - 30,
      nowSec - 1,
      5000,
      1200,
      2000,
      0.02,
    )
    db.prepare('INSERT INTO session_turn_leases VALUES (?,?,?,?)').run(
      's_xr1',
      'pid=55:turn=tx:platform=local',
      nowSec - 30,
      nowSec + 200,
    )
    const calls = JSON.stringify([
      {
        id: 'call_edit_1',
        name: 'edit_file',
        arguments: {
          Path: '/repo/apps/web/src/styles/detail.css',
          Target: '.a { color: red; }\n.b { margin: 0; }',
          Replacement: '.a { color: cyan; }\n.b { margin: 0; }\n.c { padding: 4px; }',
        },
      },
      {
        id: 'call_cmd_1',
        name: 'terminal',
        arguments: {
          CommandLine: 'npm run build && npm run check:pwa',
        },
      },
    ])
    const ins = db.prepare(
      'INSERT INTO messages (session_id, role, content, tool_name, tool_calls, tool_call_id, timestamp) VALUES (?,?,?,?,?,?,?)',
    )
    ins.run('s_xr1', 'assistant', '', null, calls, null, nowSec - 12)
    ins.run('s_xr1', 'tool', 'ok', 'edit_file', null, 'call_edit_1', nowSec - 10)
    ins.run('s_xr1', 'tool', 'built cleanly', 'terminal', null, 'call_cmd_1', nowSec - 4)
    db.close()

    const live = createLive(
      { home: '/nonexistent', stateDb: dbPath },
      { boards: () => [], tasks: () => [] },
    )
    const snap = live.snapshot()
    const termEntry = snap.telemetry.recentTools.find((t) => t.name === 'terminal')
    const editEntry = snap.telemetry.recentTools.find((t) => t.name === 'edit_file')
    assert.equal(termEntry.command, 'npm run build && npm run check:pwa')
    assert.equal(editEntry.filePath, 'styles/detail.css')
    assert.equal(editEntry.addedLines, 2)
    assert.equal(editEntry.removedLines, 1)
    assert.equal(snap.telemetry.fileChanges.fileCount, 1)
    assert.equal(snap.telemetry.fileChanges.totalAdded, 2)
    assert.equal(snap.telemetry.fileChanges.items[0].file, 'styles/detail.css')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('batched turnsFrom preserves multi-turn parity (window >32, duplicate leases, X-Ray, and missing messages table)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hm-live-batch-parity-'))
  try {
    const dbPath = path.join(dir, 'state.db')
    const db = new DatabaseSync(dbPath)
    db.exec(`
      CREATE TABLE sessions (id TEXT PRIMARY KEY, title TEXT, source TEXT, chat_type TEXT,
        last_activity_description TEXT, started_at REAL, last_activity_at REAL,
        input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER, estimated_cost_usd REAL);
      CREATE TABLE session_turn_leases (conversation_id TEXT, holder TEXT, acquired_at REAL, expires_at REAL);
      CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT, role TEXT, content TEXT,
        tool_name TEXT, tool_calls TEXT, tool_call_id TEXT, timestamp REAL);
    `)
    const now = Date.now() / 1000
    const insSess = db.prepare('INSERT INTO sessions VALUES (?,?,?,?,?,?,?,?,?,?,?)')
    const insLease = db.prepare('INSERT INTO session_turn_leases VALUES (?,?,?,?)')
    const insMsg = db.prepare(
      'INSERT INTO messages (session_id, role, content, tool_name, tool_calls, tool_call_id, timestamp) VALUES (?,?,?,?,?,?,?)',
    )

    insSess.run('s_a', 'Session A', 'cli', '', 'editing', now - 200, now - 1, 5000, 1000, 2000, 0.02)
    insSess.run('s_b', 'Session B', 'cli', '', 'searching', now - 100, now - 1, 3000, 500, 1000, 0.01)
    // Duplicate lease for s_a plus distinct lease for s_b
    insLease.run('s_a', 'pid=1:turn=t1:platform=local', now - 180, now + 200)
    insLease.run('s_a', 'pid=2:turn=t2:platform=local', now - 150, now + 200)
    insLease.run('s_b', 'pid=3:turn=t3:platform=local', now - 90, now + 200)

    // 35 older tool messages for s_a (beyond the 32-row window) + 3 recent ones with X-Ray & failure
    for (let i = 0; i < 35; i += 1) {
      insMsg.run('s_a', 'tool', `old ${i}`, 'read_file', null, null, now - 100 + i)
    }
    const calls = JSON.stringify([
      {
        id: 'call_e1',
        name: 'edit_file',
        arguments: { Path: '/repo/src/app.js', Target: 'const a = 1', Replacement: 'const a = 2\nconst b = 3' },
      },
    ])
    insMsg.run('s_a', 'assistant', '', null, calls, null, now - 20)
    insMsg.run('s_a', 'tool', 'ok', 'edit_file', null, 'call_e1', now - 18)
    insMsg.run('s_a', 'tool', 'Error: boom\nexit code 1', 'terminal', null, null, now - 12)
    insMsg.run('s_a', 'tool', 'done', 'render_mocks', null, null, now - 10)

    // Distinct messages for s_b
    insMsg.run('s_b', 'tool', 'found', 'grep_search', null, null, now - 15)
    insMsg.run('s_b', 'tool', 'written', 'write_file', null, null, now - 8)
    db.close()

    const live = createLive({ home: '/nonexistent', stateDb: dbPath }, { boards: () => [], tasks: () => [] })
    const snap = live.snapshot()
    assert.equal(snap.ok, true)
    assert.equal(snap.turns.length, 3)

    const turnsA = snap.turns.filter((t) => t.sessionId === 's_a')
    assert.equal(turnsA.length, 2)
    for (const ta of turnsA) {
      assert.equal(ta.toolCount, 38, 'toolCount counts all tool messages across the session, not just last 32')
      assert.equal(ta.recentTools.length, RECENT_TOOLS_LIMIT)
      assert.equal(ta.recentTools[0].name, 'render_mocks')
      assert.equal(ta.recentTools[1].name, 'terminal')
      assert.equal(ta.recentTools[1].failed, true)
      assert.equal(ta.recentTools[1].durationMs, 2000)
      assert.equal(ta.recentTools[2].name, 'edit_file')
      assert.equal(ta.recentTools[2].filePath, 'src/app.js')
      assert.equal(ta.recentTools[2].addedLines, 2)
      assert.equal(ta.recentTools[2].removedLines, 1)
    }

    const turnB = snap.turns.find((t) => t.sessionId === 's_b')
    assert.equal(turnB.toolCount, 2)
    assert.deepEqual(
      turnB.recentTools.map((t) => t.name),
      ['write_file', 'grep_search'],
    )

    // Missing messages table fallback
    const noMsgPath = path.join(dir, 'no-messages.db')
    const noMsgDb = new DatabaseSync(noMsgPath)
    noMsgDb.exec(`
      CREATE TABLE sessions (id TEXT PRIMARY KEY, title TEXT, source TEXT, chat_type TEXT,
        last_activity_description TEXT, last_activity_at REAL);
      CREATE TABLE session_turn_leases (conversation_id TEXT, holder TEXT, acquired_at REAL, expires_at REAL);
    `)
    noMsgDb.prepare('INSERT INTO sessions VALUES (?,?,?,?,?,?)').run('s_x', 'No Msg', 'cli', '', null, now)
    noMsgDb.prepare('INSERT INTO session_turn_leases VALUES (?,?,?,?)').run('s_x', 'pid=9:platform=local', now - 10, now + 200)
    noMsgDb.close()

    const noMsgSnap = createLive({ home: '/nonexistent', stateDb: noMsgPath }, { boards: () => [], tasks: () => [] }).snapshot()
    assert.equal(noMsgSnap.ok, true)
    assert.equal(noMsgSnap.turns.length, 1)
    assert.deepEqual(noMsgSnap.turns[0].recentTools, [])
    assert.equal(noMsgSnap.turns[0].toolCount, 0)
    assert.equal(noMsgSnap.turns[0].lastTool, null)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('regression: live snapshot batches messages queries (no N+1 per active turn) and skips messages when idle', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hm-live-qcount-'))
  try {
    const dbPath = path.join(dir, 'state.db')
    const db = new DatabaseSync(dbPath)
    db.exec(`
      CREATE TABLE sessions (id TEXT PRIMARY KEY, title TEXT, source TEXT, chat_type TEXT,
        last_activity_description TEXT, last_activity_at REAL);
      CREATE TABLE session_turn_leases (conversation_id TEXT, holder TEXT, acquired_at REAL, expires_at REAL);
      CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT, role TEXT, content TEXT,
        tool_name TEXT, timestamp REAL);
    `)
    const now = Date.now() / 1000
    const insSess = db.prepare('INSERT INTO sessions VALUES (?,?,?,?,?,?)')
    const insLease = db.prepare('INSERT INTO session_turn_leases VALUES (?,?,?,?)')
    const insMsg = db.prepare('INSERT INTO messages (session_id, role, content, tool_name, timestamp) VALUES (?,?,?,?,?)')
    for (let i = 0; i < 10; i += 1) {
      const sid = `s_${i}`
      insSess.run(sid, `Turn ${i}`, 'cli', '', 'running', now)
      insLease.run(sid, `pid=${i}:platform=local`, now - 50 - i, now + 250)
      for (let m = 0; m < 5; m += 1) {
        insMsg.run(sid, 'tool', `ok ${m}`, 'terminal', now - 20 + m)
      }
    }
    db.close()

    const live = createLive({ home: '/nonexistent', stateDb: dbPath }, { boards: () => [], tasks: () => [] })
    const countQueries = () => {
      let total = 0
      let messageDataQueries = 0
      let messagePragmaQueries = 0
      const origPrepare = DatabaseSync.prototype.prepare
      DatabaseSync.prototype.prepare = function patchedPrepare(sql) {
        const stmt = origPrepare.call(this, sql)
        const s = String(sql)
        const bump = () => {
          total += 1
          if (/FROM\s+messages\b/i.test(s)) messageDataQueries += 1
          if (/PRAGMA\s+table_info\(messages\)/i.test(s)) messagePragmaQueries += 1
        }
        const origAll = stmt.all.bind(stmt)
        const origGet = stmt.get.bind(stmt)
        stmt.all = (...args) => {
          bump()
          return origAll(...args)
        }
        stmt.get = (...args) => {
          bump()
          return origGet(...args)
        }
        return stmt
      }
      try {
        const snap = live.snapshot()
        return { snap, total, messageDataQueries, messagePragmaQueries }
      } finally {
        DatabaseSync.prototype.prepare = origPrepare
      }
    }

    const active = countQueries()
    assert.equal(active.snap.turns.length, 10)
    assert.equal(active.messageDataQueries, 2, '10 active turns must run exactly 2 batched messages queries, not N+1')
    assert.equal(active.messagePragmaQueries, 1)
    assert.equal(active.total, 5)

    // Idle state (no active leases): skip PRAGMA table_info(messages) and messages queries entirely
    const clearDb = new DatabaseSync(dbPath)
    clearDb.exec('DELETE FROM session_turn_leases')
    clearDb.close()

    const idle = countQueries()
    assert.equal(idle.snap.turns.length, 0)
    assert.equal(idle.messageDataQueries, 0)
    assert.equal(idle.messagePragmaQueries, 0)
    assert.equal(idle.total, 2)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
