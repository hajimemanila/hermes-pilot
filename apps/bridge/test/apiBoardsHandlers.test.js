/**
 * `createBoardsApi`（`apps/bridge/src/server/api-boards.js`）の実ハンドラ結合テスト。
 *
 * RefactorSheet からの単発タスク起票（全 6 プリセット × en/ja）と、分割時に
 * destructure / import が抜けやすい各ルートを実際に実行して HTTP 応答を検証する。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createBoardsApi } from '../src/server/api-boards.js'
import { createKanban } from '../src/kanban.js'
import { createReview } from '../src/review.js'
import { normalizeCapture } from '../src/capture.js'
import { errorBody } from '../src/api-errors.js'
import { langOf, sendError, sendFailure, sendJson } from '../src/http/respond.js'
import { SWEEP_PRESETS, buildSweepPayload } from '../../web/src/lib/coherenceSweep.js'

function mockRes() {
  return {
    status: 0,
    headers: {},
    body: '',
    writeHead(status, headers = {}) {
      this.status = status
      this.headers = headers
    },
    end(chunk = '') {
      this.body = String(chunk ?? '')
    },
    json() {
      return JSON.parse(this.body)
    },
  }
}

function makeHarness() {
  let nudges = 0
  let watcherSyncs = 0
  const createdCalls = []
  const audits = []

  const ctx = {
    cfg: { rate: { maxWrites: 100, windowMs: 60_000 } },
    auth: { audit: (e) => audits.push(e) },
    kanban: {
      boards: () => [{ slug: 'mobile', name: 'Mobile', current: true }],
      tasks: () => [{ id: 't_1', status: 'blocked', title: 'Blocked task' }],
      task: (_b, id) => ({ id, status: 'blocked', title: 'Task' }),
      abort: async (_b, id) => ({ ok: true, id }),
    },
    repos: {},
    review: {
      board: 'mobile',
      workdir: () => '/tmp/demo',
      list: () => [],
      feed: (limit) => [{ kind: 'done', text: 'ok', at: 1000, limit }],
      chatReports: () => [{ sessionId: 's1', taskId: 't_1', at: 1000 }],
      chatReport: (sid) => [{ sessionId: sid, taskId: 't_1', at: 1000 }],
      sheetHtml: (id) => ({
        ok: true,
        html: `<!doctype html><html><body><p>Sheet ${id}</p></body></html>`,
      }),
      answer: async (id) => ({ ok: true, taskId: id }),
      reopen: async (id) => ({ ok: true, taskId: id }),
      approve: async (id) => ({ ok: true, taskId: id, moved: 'done' }),
      saveAnnotation: async () => ({ ok: true, marks: 1 }),
      createFromImage: async () => ({ ok: true, taskId: 't_anno' }),
    },
    ops: {},
    live: {},
    inbox: {
      close: async (_b, id) => ({ ok: true, id, status: 'archived' }),
      unblock: async (_b, id) => ({ ok: true, id, status: 'ready' }),
      retry: async (_b, id) => ({ ok: true, id, status: 'ready', changed: true }),
    },
    usage: {},
    search: {},
    discord: { forAnchor: () => null },
    memos: {},
    capture: {
      create: async (input) => {
        const c = normalizeCapture(input)
        createdCalls.push(c)
        return {
          ok: true,
          created: true,
          task: {
            id: `t_sweep_${createdCalls.length}`,
            title: c.title,
            status: 'ready',
            priority: c.priority,
            assignee: c.assignee,
            board: c.board,
          },
        }
      },
    },
    transcript: {},
    reviewWatcher: {},
    gitinfo: { entryFor: () => null, forTask: async () => null },
    pipelineWatcher: {},
    stateDbFor: () => '',
    listProfiles: async () => [],
    listStateDbs: async () => [],
    readWorkerFeed: async () => ({ feed: { messages: [] } }),
    loadSnippetStore: () => ({}),
    saveSnippetStore: () => ({}),
    snippetPayload: () => ({}),
    SNIPPET_STORE: {},
    tailLog: () => '',
    sendJson,
    sendError,
    sendFailure,
    readJson: async (req) => req._body ?? {},
    langOf,
    readAllowed: () => true,
    writeAllowed: () => true,
    errorBody,
    normalizePath: (p) => p,
    listSpecs: () => [],
    archiveSpec: () => ({ ok: true }),
    partitionSpecs: () => ({ active: [], archived: [] }),
    readRuns: () => [],
    attachRunTaskIds: (x) => x,
    resolveSpecRepo: () => null,
    BULK_ARCHIVE_MAX: 50,
    TASK_ID_RE: /^t_[0-9a-z]+$/i,
    sendOutcome: (res, out) => sendJson(res, out?.ok === false ? 502 : 200, out),
    getPilotProfile: () => 'mobile',
    ensureWatchersFresh: async () => {
      watcherSyncs += 1
    },
    nudgeWatchers: () => {
      nudges += 1
    },
    VERSION: '0.2.4',
  }

  return {
    api: createBoardsApi(ctx),
    get nudges() {
      return nudges
    },
    get watcherSyncs() {
      return watcherSyncs
    },
    createdCalls,
  }
}

test('POST /api/boards/:slug/tasks は RefactorSheet 全 6 プリセット（en/ja）を assignee 省略でも 201 で起票できる', async () => {
  const h = makeHarness()
  for (const lang of ['en', 'ja']) {
    for (const preset of SWEEP_PRESETS) {
      const payload = buildSweepPayload({
        preset,
        report: {
          available: true,
          hardFails: [{ rule: 'state-relay', file: 'src/a.js', detail: 'relay drift' }],
          softSignals: [],
          hotspots: [],
          summary: { hardFailCount: 1, softSignalCount: 0, hotspotCount: 0 },
        },
        target: 'x'.repeat(240),
        mode: 'single',
        board: 'mobile',
        lang,
        autoFix: preset === 'bug-hunt',
      })
      const url = new URL('http://127.0.0.1/api/boards/mobile/tasks')
      const req = { method: 'POST', headers: { 'accept-language': lang }, _body: { title: payload.title, body: payload.body, priority: 1 } }
      const res = mockRes()
      await h.api.handleBoards(req, res, url, ['api', 'boards', 'mobile', 'tasks'])
      assert.equal(res.status, 201, `${preset}/${lang} failed: ${res.body}`)
      assert.equal(res.json().created, true)
    }
  }
  assert.equal(h.createdCalls.length, SWEEP_PRESETS.length * 2)
  assert.ok(h.createdCalls.every((c) => c.assignee === 'mobile'))
  assert.equal(h.nudges, SWEEP_PRESETS.length * 2)
})

test('handleBoards の更新系と handleReview の各エンドポイントが未定義参照なく応答する', async () => {
  const h = makeHarness()
  const run = async (fn, method, pathname, body = {}) => {
    const url = new URL(`http://127.0.0.1${pathname}`)
    const seg = url.pathname.split('/').filter(Boolean)
    const res = mockRes()
    await fn({ method, headers: {}, _body: body }, res, url, seg)
    return res
  }

  assert.equal((await run(h.api.handleBoards, 'POST', '/api/boards/mobile/tasks/bulk-archive', { taskIds: ['t_1'] })).status, 200)
  assert.equal((await run(h.api.handleBoards, 'POST', '/api/boards/mobile/tasks/t_1/close', { action: 'done' })).status, 200)
  assert.equal((await run(h.api.handleBoards, 'POST', '/api/boards/mobile/tasks/t_1/unblock', {})).status, 200)
  assert.equal((await run(h.api.handleBoards, 'POST', '/api/boards/mobile/tasks/t_1/retry', {})).status, 200)
  assert.equal((await run(h.api.handleBoards, 'POST', '/api/boards/mobile/tasks/t_1/abort', {})).status, 200)

  assert.equal((await run(h.api.handleReview, 'GET', '/api/review/feed?limit=10')).status, 200)
  assert.equal((await run(h.api.handleReview, 'GET', '/api/review/chat-reports')).status, 200)
  assert.equal((await run(h.api.handleReview, 'GET', '/api/review/chat-report?session_id=s1')).status, 200)
  assert.equal(h.watcherSyncs, 3)

  const sheetRes = await run(h.api.handleReview, 'GET', '/api/review/t_1/sheet')
  assert.equal(sheetRes.status, 200)
  assert.match(sheetRes.body, /Sheet t_1/)
  assert.ok(sheetRes.headers['content-security-policy'])

  const viewRes = await run(h.api.handleReview, 'GET', '/api/review/t_1/view')
  assert.equal(viewRes.status, 200)
  assert.match(viewRes.body, /<iframe/)

  assert.equal((await run(h.api.handleReview, 'POST', '/api/review/t_1/answer', {})).status, 200)
  assert.equal((await run(h.api.handleReview, 'POST', '/api/review/t_1/reopen', {})).status, 200)
  assert.equal((await run(h.api.handleReview, 'POST', '/api/review/t_1/approve', {})).status, 200)
  assert.equal((await run(h.api.handleReview, 'POST', '/api/review/t_1/annotation', {})).status, 200)
  assert.equal((await run(h.api.handleReview, 'POST', '/api/review/annotation/new', {})).status, 201)
  assert.equal(h.nudges, 10)
})

test('POST /api/boards/:slug/tasks/:id/retry はレート制限・kanban.retry 監査・watcher 通知を行う', async () => {
  const audits = []
  const calls = []
  let nudges = 0
  let allowed = true
  let nextResult = { ok: true, board: 'mobile', id: 't_f1', status: 'ready', changed: true }

  const api = createBoardsApi({
    cfg: { rate: { maxWrites: 100, windowMs: 60_000 } },
    auth: { audit: (e) => audits.push(e) },
    inbox: {
      retry: async (board, id, note, by, lang) => {
        calls.push({ board, id, note, by, lang })
        return nextResult
      },
    },
    sendJson,
    sendError,
    sendFailure,
    readJson: async (req) => req._body ?? {},
    langOf,
    writeAllowed: () => allowed,
    sendOutcome: (res, out) => sendJson(res, out?.ok === false ? 502 : 200, out),
    nudgeWatchers: () => {
      nudges += 1
    },
  })

  const post = async (body, headers = {}) => {
    const res = mockRes()
    await api.handleBoards(
      { method: 'POST', headers, _body: body },
      res,
      new URL('http://127.0.0.1/api/boards/mobile/tasks/t_f1/retry'),
      ['api', 'boards', 'mobile', 'tasks', 't_f1', 'retry'],
    )
    return res
  }

  // 1. フォローアップ付きで再実行 -> 200, chars 記録, watcher nudge
  const res1 = await post({ note: '  Use fallback timeout  ' }, { 'accept-language': 'en' })
  assert.equal(res1.status, 200)
  assert.equal(res1.json().status, 'ready')
  assert.equal(res1.json().changed, true)
  assert.equal(nudges, 1)
  assert.deepEqual(audits[0], {
    kind: 'kanban.retry',
    board: 'mobile',
    task: 't_f1',
    status: 'ready',
    noop: false,
    chars: 'Use fallback timeout'.length,
  })

  // 2. noop のときは watcher を nudge せず、chars=0 で記録
  nextResult = { ok: true, board: 'mobile', id: 't_f1', status: 'ready', noop: true }
  const res2 = await post({ note: '   ' })
  assert.equal(res2.status, 200)
  assert.equal(res2.json().noop, true)
  assert.equal(nudges, 1)
  assert.equal(audits[1].noop, true)
  assert.equal(audits[1].chars, 0)

  // 3. レート制限超過 -> 429 RATE_LIMITED
  allowed = false
  const res3 = await post({})
  assert.equal(res3.status, 429)
  assert.equal(res3.json().code, 'RATE_LIMITED')
})

test('GET /api/boards/:slug/tasks は boardWorkdir と forTasks を使い kanban.boards() を呼ばない', async () => {
  let boardsCalls = 0
  let workdirCalls = 0
  let forTasksCalls = 0
  let entryForCalls = 0
  let forTaskCalls = 0

  const ctx = {
    cfg: { rate: { maxWrites: 100, windowMs: 60_000 } },
    auth: { audit: () => {} },
    kanban: {
      boards: () => {
        boardsCalls += 1
        throw new Error('kanban.boards() must not be called when boardWorkdir exists')
      },
      boardWorkdir: (slug) => {
        workdirCalls += 1
        assert.equal(slug, 'mobile')
        return '/tmp/mobile-repo'
      },
      tasks: () => [
        { id: 't_1', status: 'done', title: 'Matched task' },
        { id: 't_2', status: 'done', title: 'Plain task' },
      ],
      statusCounts: () => ({ counts: { done: 2, archived: 3 }, archivedCount: 3 }),
    },
    discord: {
      forAnchor: (anchor) => (anchor ? { url: `https://discord.example/${anchor.message_id}` } : null),
    },
    gitinfo: {
      entryFor: () => {
        entryForCalls += 1
        return null
      },
      forTask: async () => {
        forTaskCalls += 1
        return null
      },
      forTasks: async (tasks, opts) => {
        forTasksCalls += 1
        assert.equal(tasks.length, 2)
        assert.equal(opts.board, 'mobile')
        assert.equal(opts.boardWorkdir, '/tmp/mobile-repo')
        return new Map([
          [
            't_1',
            {
              git: { repo: '/tmp/mobile-repo', branch: 'main', head: 'abc1234', dirty: false, changedCount: 0, subject: 'feat: one' },
              anchor: { message_id: 'm42' },
            },
          ],
          ['t_2', { git: null, anchor: null }],
        ])
      },
    },
    sendJson,
    sendError,
    sendFailure,
    readJson: async () => ({}),
    langOf,
    writeAllowed: () => true,
    BULK_ARCHIVE_MAX: 50,
    TASK_ID_RE: /^t_[0-9a-z]+$/i,
    sendOutcome: (res, out) => sendJson(res, 200, out),
    getPilotProfile: () => 'mobile',
    ensureWatchersFresh: async () => {},
    nudgeWatchers: () => {},
  }

  const api = createBoardsApi(ctx)
  const url = new URL('http://127.0.0.1/api/boards/mobile/tasks?limit=60')
  const res = mockRes()
  await api.handleBoards({ method: 'GET', headers: {} }, res, url, ['api', 'boards', 'mobile', 'tasks'])

  assert.equal(res.status, 200)
  assert.equal(boardsCalls, 0)
  assert.equal(workdirCalls, 1)
  assert.equal(forTasksCalls, 1)
  assert.equal(entryForCalls, 0)
  assert.equal(forTaskCalls, 0)

  const body = res.json()
  assert.equal(body.archivedCount, 3)
  assert.equal(body.tasks.length, 2)
  assert.equal(body.tasks[0].git.head, 'abc1234')
  assert.equal(body.tasks[0].discord.url, 'https://discord.example/m42')
  assert.equal('git' in body.tasks[1], false)
  assert.equal('discord' in body.tasks[1], false)
})

test('GET /api/boards/:slug/tasks は boardWorkdir / forTasks が無いモックへフォールバックする', async () => {
  const ctx = {
    cfg: { rate: { maxWrites: 100, windowMs: 60_000 } },
    auth: { audit: () => {} },
    kanban: {
      boards: () => [{ slug: 'mobile', workdir: '/tmp/fallback-repo' }],
      tasks: () => [{ id: 't_1', status: 'done', title: 'Fallback task' }],
      statusCounts: () => ({ counts: { done: 1 }, archivedCount: 0 }),
    },
    discord: {
      forAnchor: (a) => (a ? { id: a.message_id } : null),
    },
    gitinfo: {
      entryFor: (id) => (id === 't_1' ? { anchor: { message_id: 'm9' } } : null),
      forTask: async (_id, opts) => ({
        repo: opts.boardWorkdir,
        branch: 'main',
        head: 'def5678',
        dirty: false,
        changedCount: 0,
        subject: 'fallback',
      }),
    },
    sendJson,
    sendError,
    sendFailure,
    readJson: async () => ({}),
    langOf,
    writeAllowed: () => true,
    BULK_ARCHIVE_MAX: 50,
    TASK_ID_RE: /^t_[0-9a-z]+$/i,
    sendOutcome: (res, out) => sendJson(res, 200, out),
    getPilotProfile: () => 'mobile',
    ensureWatchersFresh: async () => {},
    nudgeWatchers: () => {},
  }

  const api = createBoardsApi(ctx)
  const url = new URL('http://127.0.0.1/api/boards/mobile/tasks?limit=60')
  const res = mockRes()
  await api.handleBoards({ method: 'GET', headers: {} }, res, url, ['api', 'boards', 'mobile', 'tasks'])

  assert.equal(res.status, 200)
  const body = res.json()
  assert.equal(body.tasks[0].git.repo, '/tmp/fallback-repo')
  assert.equal(body.tasks[0].git.head, 'def5678')
  assert.equal(body.tasks[0].discord.id, 'm9')
})

test('POST /api/boards/:slug/tasks/bulk-archive runs eligible closes with bounded concurrency, preserves order, and deduplicates IDs', async () => {
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  const audits = []
  const closeCalls = []
  let nudges = 0
  let inFlight = 0
  let maxInFlight = 0

  const knownTasks = [
    { id: 't_1', status: 'done', title: 'One' },
    { id: 't_2', status: 'running', title: 'Running' },
    { id: 't_3', status: 'archived', title: 'Already archived' },
    { id: 't_4', status: 'done', title: 'Four (noop)' },
    { id: 't_5', status: 'blocked', title: 'Five (throw)' },
    { id: 't_6', status: 'done', title: 'Six' },
    { id: 't_7', status: 'done', title: 'Seven' },
    { id: 't_8', status: 'done', title: 'Eight' },
    { id: 't_9', status: 'done', title: 'Nine' },
  ]

  const delays = new Map([
    ['t_1', 60],
    ['t_4', 45],
    ['t_5', 30],
    ['t_6', 25],
    ['t_7', 20],
    ['t_8', 15],
    ['t_9', 10],
  ])

  const api = createBoardsApi({
    cfg: { rate: { maxWrites: 100, windowMs: 60_000 } },
    auth: { audit: (e) => audits.push(e) },
    kanban: {
      tasks: () => knownTasks,
      task: (_b, id) => {
        const hit = knownTasks.find((t) => t.id === id)
        if (!hit) throw new Error('not found')
        return hit
      },
    },
    inbox: {
      close: async (_b, id) => {
        closeCalls.push(id)
        inFlight += 1
        if (inFlight > maxInFlight) maxInFlight = inFlight
        try {
          await sleep(delays.get(id) ?? 20)
          if (id === 't_4') return { ok: true, id, status: 'archived_before', noop: true }
          if (id === 't_5') {
            const err = new Error('close failed')
            err.code = 'CLI_FAILED'
            throw err
          }
          return { ok: true, id, status: 'archived' }
        } finally {
          inFlight -= 1
        }
      },
    },
    sendJson,
    sendError,
    sendFailure,
    readJson: async (req) => req._body,
    langOf,
    writeAllowed: () => true,
    BULK_ARCHIVE_MAX: 50,
    TASK_ID_RE: /^t_[0-9a-z]+$/i,
    nudgeWatchers: () => {
      nudges += 1
    },
  })

  // Include duplicate task IDs ('t_1', 't_2') and a missing ID ('t_missing').
  const taskIds = ['t_1', 't_2', 't_3', 't_missing', 't_4', 't_5', 't_1', 't_6', 't_7', 't_8', 't_9', 't_2']
  const res = mockRes()
  await api.handleBoards(
    { method: 'POST', headers: {}, _body: { taskIds, reason: 'cleanup', by: 'tester' } },
    res,
    new URL('http://127.0.0.1/api/boards/mobile/tasks/bulk-archive'),
    ['api', 'boards', 'mobile', 'tasks', 'bulk-archive'],
  )

  assert.equal(res.status, 200)
  // Must execute concurrently (> 1) and respect the default pool cap (<= 4).
  assert.ok(maxInFlight > 1, `expected concurrent close execution, got maxInFlight=${maxInFlight}`)
  assert.ok(maxInFlight <= 4, `expected maxInFlight <= 4, got ${maxInFlight}`)
  // Duplicate IDs must not trigger duplicate inbox.close calls.
  assert.deepEqual(closeCalls, ['t_1', 't_4', 't_5', 't_6', 't_7', 't_8', 't_9'])

  const body = res.json()
  assert.equal(body.ok, true)
  assert.equal(body.board, 'mobile')
  assert.deepEqual(body.archived, ['t_1', 't_6', 't_7', 't_8', 't_9'])
  assert.deepEqual(body.skippedRunning, ['t_2'])
  assert.deepEqual(body.skippedArchived, ['t_3', 't_4'])
  assert.deepEqual(body.failed, [
    { id: 't_missing', code: 'TASK_NOT_FOUND' },
    { id: 't_5', code: 'CLI_FAILED' },
  ])
  assert.equal(nudges, 1)
  assert.equal(audits.length, 1)
  assert.deepEqual(audits[0], {
    kind: 'kanban.bulk_archive',
    board: 'mobile',
    requested: taskIds.length,
    archived: 5,
    skippedRunning: 1,
    skippedArchived: 2,
    failed: 2,
    by: 'tester',
  })
})

test('POST /api/review/:id/approve は不正な image= パスや非画像拡張子に HTTP 400 を返し外部ファイルを作らない', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'api-approve-'))
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-approve-outside-'))
  const boardDir = path.join(root, 'kanban', 'boards', 'mobile')
  const workdir = path.join(root, 'work')
  fs.mkdirSync(boardDir, { recursive: true })
  fs.mkdirSync(path.join(workdir, 'shots'), { recursive: true })
  fs.writeFileSync(path.join(boardDir, 'board.json'), JSON.stringify({ slug: 'mobile', default_workdir: workdir }))

  const db = new DatabaseSync(path.join(boardDir, 'kanban.db'))
  db.exec(`CREATE TABLE tasks (
    id TEXT PRIMARY KEY, title TEXT, body TEXT, status TEXT NOT NULL, assignee TEXT,
    priority INTEGER DEFAULT 0, created_at INTEGER, started_at INTEGER, completed_at INTEGER, result TEXT,
    last_heartbeat_at INTEGER)`)
  const insert = db.prepare('INSERT INTO tasks (id,title,body,status,assignee,created_at) VALUES (?,?,?,?,?,?)')
  const now = Math.floor(Date.now() / 1000)
  const absCanary = path.join(outsideDir, 'canary-abs.txt')
  insert.run('t_abs', 'abs', `[review] label=canary-abs image=${absCanary}`, 'blocked', 'mobile', now)
  insert.run('t_rel', 'rel', '[review] label=canary-rel image=../../../../../outside/canary-rel.png', 'blocked', 'mobile', now)
  insert.run('t_ext', 'ext', '[review] label=canary-ext image=shots/canary.txt', 'blocked', 'mobile', now)
  db.close()

  const review = createReview(
    { kanbanRoot: path.join(root, 'kanban') },
    { runKanban: async () => ({ code: 0, out: 'ok' }) },
  )
  const audits = []
  const api = createBoardsApi({
    cfg: { rate: { maxWrites: 100, windowMs: 60_000 } },
    auth: { audit: (e) => audits.push(e) },
    review,
    sendJson,
    sendError,
    sendFailure,
    readJson: async (req) => req._body ?? {},
    langOf,
    writeAllowed: () => true,
    nudgeWatchers: () => {},
  })

  for (const [id, expectedCode] of [
    ['t_abs', 'NO_IMAGE'],
    ['t_rel', 'NO_IMAGE'],
    ['t_ext', 'INVALID_IMAGE'],
  ]) {
    const res = mockRes()
    await api.handleReview(
      { method: 'POST', headers: { 'x-client': 'mobile' }, _body: {} },
      res,
      new URL(`http://127.0.0.1/api/review/${id}/approve`),
      ['api', 'review', id, 'approve'],
    )
    assert.equal(res.status, 400, `${id} should return 400, got ${res.status}: ${res.body}`)
    assert.equal(res.json().ok, false)
    assert.equal(res.json().code, expectedCode)
  }
  assert.deepEqual(fs.readdirSync(outsideDir), [], 'outsideDir にファイルが作成されない')
})

test('GET /api/boards/:slug/tasks/:id/worker は kanban.task を呼ばず taskSession の status を返す', async () => {
  let taskCalls = 0
  let sessionCalls = 0
  let sessionStub = { sessionId: 'sess_w1', db: '/tmp/state.db', status: 'running' }

  const api = createBoardsApi({
    cfg: { rate: { maxWrites: 100, windowMs: 60_000 } },
    auth: { audit: () => {} },
    kanban: {
      taskSession: (b, id) => {
        sessionCalls += 1
        assert.equal(b, 'mobile')
        assert.equal(id, 't_1')
        return sessionStub
      },
      task: () => {
        taskCalls += 1
        throw new Error('kanban.task() must not be called by the worker handler')
      },
    },
    readWorkerFeed: async (sid, info, limit) => {
      assert.equal(sid, sessionStub.sessionId)
      assert.equal(info, sessionStub)
      assert.equal(limit, 30)
      return { feed: { messages: [{ role: 'assistant', text: 'working' }] }, db: '/tmp/state.db', profile: 'mobile' }
    },
    sendJson,
    sendError,
    sendFailure,
    readJson: async () => ({}),
    langOf,
    writeAllowed: () => true,
    nudgeWatchers: () => {},
  })

  const runWorker = async () => {
    const res = mockRes()
    await api.handleBoards(
      { method: 'GET', headers: {} },
      res,
      new URL('http://127.0.0.1/api/boards/mobile/tasks/t_1/worker?limit=30'),
      ['api', 'boards', 'mobile', 'tasks', 't_1', 'worker'],
    )
    return res
  }

  // 1. status が taskSession から返る
  const res1 = await runWorker()
  assert.equal(res1.status, 200)
  assert.equal(taskCalls, 0)
  assert.equal(sessionCalls, 1)
  assert.deepEqual(res1.json(), {
    taskId: 't_1',
    status: 'running',
    sessionId: 'sess_w1',
    db: '/tmp/state.db',
    profile: 'mobile',
    feed: { messages: [{ role: 'assistant', text: 'working' }] },
  })

  // 2. スタブが status を省略しても status: null を保持する
  sessionStub = { sessionId: 'sess_w2' }
  const res2 = await runWorker()
  assert.equal(res2.status, 200)
  assert.equal(taskCalls, 0)
  const body2 = res2.json()
  assert.equal('status' in body2, true)
  assert.equal(body2.status, null)
  assert.equal(body2.sessionId, 'sess_w2')

  // 3. セッション無しは 404 NO_SESSION
  sessionStub = null
  const res3 = await runWorker()
  assert.equal(res3.status, 404)
  assert.equal(res3.json().code, 'NO_SESSION')
  assert.equal(taskCalls, 0)
})

test('GET /api/boards/:slug/preview と preview-files/* は boardMeta を使い kanban.boards() を呼ばない', async () => {
  const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-prev-meta-'))
  const distDir = path.join(repoDir, 'dist')
  const assetsDir = path.join(distDir, 'assets')
  fs.mkdirSync(assetsDir, { recursive: true })
  fs.writeFileSync(path.join(distDir, 'index.html'), '<html><head></head><body><script src="/assets/app.js"></script></body></html>')
  fs.writeFileSync(path.join(assetsDir, 'app.js'), 'window.__ok = true')

  let boardsCalls = 0
  let metaCalls = 0
  const api = createBoardsApi({
    cfg: { rate: { maxWrites: 100, windowMs: 60_000 } },
    auth: { audit: () => {} },
    kanban: {
      boards: () => {
        boardsCalls += 1
        throw new Error('kanban.boards() must not be called when boardMeta exists')
      },
      boardMeta: (slug) => {
        metaCalls += 1
        if (slug === 'demo') return { slug: 'demo', name: 'Demo', workdir: repoDir }
        if (slug === 'nowd') return { slug: 'nowd', name: 'NoWD', workdir: null }
        return null
      },
    },
    sendJson,
    sendError,
    sendFailure,
    readJson: async () => ({}),
    langOf,
    writeAllowed: () => true,
    nudgeWatchers: () => {},
  })

  const run = async (pathname) => {
    const url = new URL(`http://127.0.0.1${pathname}`)
    const seg = url.pathname.split('/').filter(Boolean)
    const res = mockRes()
    await api.handleBoards({ method: 'GET', headers: {} }, res, url, seg)
    return res
  }

  const prevRes = await run('/api/boards/demo/preview')
  assert.equal(prevRes.status, 200)
  assert.equal(prevRes.json().kind, 'static')

  const redirRes = await run('/api/boards/demo/preview-files')
  assert.equal(redirRes.status, 302)
  assert.equal(redirRes.headers.location, '/api/boards/demo/preview-files/')

  const htmlRes = await run('/api/boards/demo/preview-files/')
  assert.equal(htmlRes.status, 200)
  assert.match(htmlRes.body, /preview-files\/assets\/app\.js/)
  assert.equal(htmlRes.headers['content-security-policy'], "sandbox allow-scripts allow-forms; frame-ancestors 'self'")

  const jsRes = await run('/api/boards/demo/preview-files/assets/app.js')
  assert.equal(jsRes.status, 200)
  assert.equal(jsRes.body, 'window.__ok = true')

  const badUriRes = await run('/api/boards/demo/preview-files/%E0%A4%A')
  assert.equal(badUriRes.status, 400)
  assert.equal(badUriRes.json().code, 'BAD_REQUEST')

  const missingPrevRes = await run('/api/boards/missing/preview')
  assert.equal(missingPrevRes.status, 404)
  assert.equal(missingPrevRes.json().code, 'BOARD_NOT_FOUND')

  const missingFilesRes = await run('/api/boards/missing/preview-files/')
  assert.equal(missingFilesRes.status, 404)
  assert.equal(missingFilesRes.json().code, 'BOARD_NOT_FOUND')

  const noWdPrevRes = await run('/api/boards/nowd/preview')
  assert.equal(noWdPrevRes.status, 200)
  assert.equal(noWdPrevRes.json().kind, 'none')

  const noWdFilesRes = await run('/api/boards/nowd/preview-files/')
  assert.equal(noWdFilesRes.status, 404)
  assert.equal(noWdFilesRes.json().code, 'NOT_FOUND')

  assert.equal(boardsCalls, 0)
  assert.equal(metaCalls, 9)
})

test('GET /api/boards/:slug/preview と preview-files/* は boardMeta が無いモックで boardWorkdir / boards へフォールバックする', async () => {
  const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-prev-fb-'))
  fs.mkdirSync(path.join(repoDir, 'dist'), { recursive: true })
  fs.writeFileSync(path.join(repoDir, 'dist', 'index.html'), '<html><body>fallback</body></html>')

  // 1. boardWorkdir のみ持つモックでは boards() を呼ばない
  let boardsCalls = 0
  const apiWorkdir = createBoardsApi({
    cfg: { rate: { maxWrites: 100, windowMs: 60_000 } },
    auth: { audit: () => {} },
    kanban: {
      boardWorkdir: (slug) => (slug === 'demo' ? repoDir : null),
      boards: () => {
        boardsCalls += 1
        throw new Error('boards() must not be called when boardWorkdir exists')
      },
    },
    sendJson,
    sendError,
    sendFailure,
    readJson: async () => ({}),
    langOf,
    writeAllowed: () => true,
    nudgeWatchers: () => {},
  })
  const resWd = mockRes()
  await apiWorkdir.handleBoards(
    { method: 'GET', headers: {} },
    resWd,
    new URL('http://127.0.0.1/api/boards/demo/preview-files/'),
    ['api', 'boards', 'demo', 'preview-files'],
  )
  assert.equal(resWd.status, 200)
  assert.equal(boardsCalls, 0)

  // 2. boards() のみ持つモックへフォールバックする
  const apiBoards = createBoardsApi({
    cfg: { rate: { maxWrites: 100, windowMs: 60_000 } },
    auth: { audit: () => {} },
    kanban: {
      boards: () => [{ slug: 'demo', workdir: repoDir }],
    },
    sendJson,
    sendError,
    sendFailure,
    readJson: async () => ({}),
    langOf,
    writeAllowed: () => true,
    nudgeWatchers: () => {},
  })
  const resBoardsPrev = mockRes()
  await apiBoards.handleBoards(
    { method: 'GET', headers: {} },
    resBoardsPrev,
    new URL('http://127.0.0.1/api/boards/demo/preview'),
    ['api', 'boards', 'demo', 'preview'],
  )
  assert.equal(resBoardsPrev.status, 200)
  assert.equal(resBoardsPrev.json().kind, 'static')

  const resBoardsFile = mockRes()
  await apiBoards.handleBoards(
    { method: 'GET', headers: {} },
    resBoardsFile,
    new URL('http://127.0.0.1/api/boards/demo/preview-files/'),
    ['api', 'boards', 'demo', 'preview-files'],
  )
  assert.equal(resBoardsFile.status, 200)
  assert.match(resBoardsFile.body, /fallback/)
})

test('GET /api/boards/:slug/preview-files/* は実 kanban で SQLite DB を開かず package.json も読まない', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'api-prev-nosql-'))
  const kanbanRoot = path.join(tmp, 'kanban')
  const repoDir = path.join(tmp, 'repo')
  fs.mkdirSync(path.join(repoDir, 'dist', 'assets'), { recursive: true })
  fs.writeFileSync(path.join(repoDir, 'package.json'), JSON.stringify({ scripts: { dev: 'vite' } }))
  fs.writeFileSync(path.join(repoDir, 'dist', 'index.html'), '<html><body>hi</body></html>')
  fs.writeFileSync(path.join(repoDir, 'dist', 'assets', 'app.js'), 'console.log(1)')

  for (const slug of ['target', 'other-1', 'other-2']) {
    const bDir = path.join(kanbanRoot, 'boards', slug)
    fs.mkdirSync(bDir, { recursive: true })
    fs.writeFileSync(
      path.join(bDir, 'board.json'),
      JSON.stringify({ slug, name: slug, default_workdir: slug === 'target' ? repoDir : path.join(tmp, slug) }),
    )
    const db = new DatabaseSync(path.join(bDir, 'kanban.db'))
    db.exec('CREATE TABLE tasks (id TEXT PRIMARY KEY, status TEXT, created_at INTEGER, started_at INTEGER, completed_at INTEGER)')
    db.close()
  }

  const realKanban = createKanban({ kanbanRoot, kanbanDb: path.join(kanbanRoot, 'kanban.db') })
  const boardsSpy = t.mock.method(realKanban, 'boards')
  const existsSpy = t.mock.method(fs, 'existsSync')
  const readdirSpy = t.mock.method(fs, 'readdirSync')
  const readSyncSpy = t.mock.method(fs, 'readFileSync')
  const readAsyncSpy = t.mock.method(fs.promises, 'readFile')

  const api = createBoardsApi({
    cfg: { rate: { maxWrites: 100, windowMs: 60_000 } },
    auth: { audit: () => {} },
    kanban: realKanban,
    sendJson,
    sendError,
    sendFailure,
    readJson: async () => ({}),
    langOf,
    writeAllowed: () => true,
    nudgeWatchers: () => {},
  })

  for (const pathname of ['/api/boards/target/preview-files/', '/api/boards/target/preview-files/assets/app.js']) {
    const url = new URL(`http://127.0.0.1${pathname}`)
    const seg = url.pathname.split('/').filter(Boolean)
    const res = mockRes()
    await api.handleBoards({ method: 'GET', headers: {} }, res, url, seg)
    assert.equal(res.status, 200)
  }

  assert.equal(boardsSpy.mock.callCount(), 0, 'kanban.boards() must not be called')
  assert.equal(
    existsSpy.mock.calls.filter((c) => String(c.arguments[0]).endsWith('kanban.db')).length,
    0,
    'no board SQLite database should be probed or opened',
  )
  assert.equal(
    readdirSpy.mock.calls.filter((c) => String(c.arguments[0]) === path.join(kanbanRoot, 'boards')).length,
    0,
    'boards directory must not be scanned',
  )
  assert.equal(
    readSyncSpy.mock.calls.filter((c) => String(c.arguments[0]).endsWith('package.json')).length,
    0,
    'package.json must not be read synchronously during preview-files',
  )
  assert.equal(
    readAsyncSpy.mock.calls.filter((c) => String(c.arguments[0]).endsWith('package.json')).length,
    0,
    'package.json must not be read asynchronously during preview-files',
  )
})



