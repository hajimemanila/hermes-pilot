/**
 * 共通ボードスラッグ検証（`lib/board-slug.js`）と、API / review / inbox / kanban での
 * 防御的強制（パストラバーサル・CLI オプション注入の遮断）の単体・結合テスト。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { assertBoardSlug, isSafeBoardSlug, resolveBoardDir } from '../src/lib/board-slug.js'
import { createBoardsApi } from '../src/server/api-boards.js'
import { createInbox } from '../src/inbox.js'
import { createKanban } from '../src/kanban.js'
import { createReview } from '../src/review.js'
import { errorBody } from '../src/api-errors.js'
import { langOf, sendError, sendFailure, sendJson } from '../src/http/respond.js'

const TINY_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

const INVALID_SLUGS = [
  '',
  '.',
  '..',
  '../escaped-board',
  'a/b',
  'a\\b',
  '--help',
  '-x',
  '.hidden',
  '_under',
  'board name',
  'a\0b',
  'a'.repeat(65),
]

function makeBoardDb(dbPath, rows = []) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true })
  const db = new DatabaseSync(dbPath)
  db.exec(`
    CREATE TABLE tasks (
      id TEXT PRIMARY KEY, title TEXT, body TEXT, status TEXT, priority INTEGER DEFAULT 0,
      assignee TEXT, created_at INTEGER, started_at INTEGER, completed_at INTEGER,
      workspace_path TEXT, branch_name TEXT, worker_pid INTEGER, last_heartbeat_at INTEGER,
      result TEXT, consecutive_failures INTEGER DEFAULT 0, session_id TEXT, current_step_key TEXT,
      block_kind TEXT, block_recurrences INTEGER DEFAULT 0, last_failure_error TEXT
    );
    CREATE TABLE task_events (id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT, kind TEXT, payload TEXT, created_at INTEGER);
    CREATE TABLE task_runs (id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT, status TEXT, started_at INTEGER, ended_at INTEGER);
    CREATE TABLE task_comments (id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT, author TEXT, body TEXT, created_at INTEGER);
  `)
  const ins = db.prepare(
    'INSERT INTO tasks (id, title, body, status, created_at, worker_pid, session_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
  )
  const now = Math.floor(Date.now() / 1000)
  for (const r of rows) {
    ins.run(r.id, r.title ?? 'Task', r.body ?? '', r.status ?? 'running', now, r.workerPid ?? 4242, r.sessionId ?? 'sess_1')
  }
  db.close()
}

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

test('lib/board-slug: 有効スラッグを許可し、相対パス・スラッシュ・先頭ハイフン・非文字列を拒否する', () => {
  for (const valid of ['mobile', 'app-v2', 'App_2.0', 'a', '0', 'a'.repeat(64)]) {
    assert.equal(isSafeBoardSlug(valid), true, `expected valid: ${valid}`)
    assert.equal(assertBoardSlug(valid), valid)
  }

  for (const bad of [...INVALID_SLUGS, null, undefined, 123, {}, ['mobile']]) {
    assert.equal(isSafeBoardSlug(bad), false, `expected invalid: ${String(bad)}`)
    assert.throws(
      () => assertBoardSlug(bad),
      (e) => e.code === 'BOARD_NAME_INVALID' && e.statusCode === 400 && Object.keys(e.params).length === 0,
    )
  }

  const boardsRoot = path.join(os.tmpdir(), 'hm-slug-root', 'boards')
  assert.equal(resolveBoardDir(boardsRoot, 'app-v2'), path.resolve(boardsRoot, 'app-v2'))
  for (const bad of INVALID_SLUGS) {
    assert.throws(
      () => resolveBoardDir(boardsRoot, bad),
      (e) =>
        e.code === 'BOARD_NAME_INVALID' &&
        e.statusCode === 400 &&
        !String(e.message).includes(boardsRoot),
    )
  }
})

test('inbox: comment / close / unblock は不正ボードスラッグを 400 BOARD_NAME_INVALID で弾き CLI を呼ばない', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hm-inbox-slug-'))
  const kanbanRoot = path.join(root, 'kanban')
  makeBoardDb(path.join(kanbanRoot, 'boards', 'app-v2', 'kanban.db'), [
    { id: 't_0001', status: 'blocked', workerPid: null },
  ])
  const calls = []
  const inbox = createInbox(
    {
      kanbanRoot,
      runner: async (args) => {
        calls.push(args)
        return { code: 0, stdout: 'ok', stderr: '' }
      },
    },
    { boards: () => [] },
  )

  for (const bad of ['--help', '../escaped-board', 'a/b', '.', '..']) {
    await assert.rejects(
      () => inbox.comment(bad, 't_0001', 'hello'),
      (e) => e.code === 'BOARD_NAME_INVALID' && e.statusCode === 400,
    )
    await assert.rejects(
      () => inbox.close(bad, 't_0001', 'done'),
      (e) => e.code === 'BOARD_NAME_INVALID' && e.statusCode === 400,
    )
    await assert.rejects(
      () => inbox.unblock(bad, 't_0001', 'go'),
      (e) => e.code === 'BOARD_NAME_INVALID' && e.statusCode === 400,
    )
  }
  assert.equal(calls.length, 0, 'CLI must not be invoked for invalid board slugs')

  const ok = await inbox.comment('app-v2', 't_0001', 'looks good', 'mobile')
  assert.equal(ok.ok, true)
  assert.deepEqual(calls[0], ['kanban', '--board', 'app-v2', 'comment', 't_0001', 'looks good', '--author', 'mobile'])
})

test('kanban: dbFor / boardWorkdir / abort は defaultDb が存在しても不正スラッグを 400 BOARD_NAME_INVALID で弾く', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hm-kanban-slug-'))
  const kanbanRoot = path.join(root, 'kanban')
  const defaultDb = path.join(kanbanRoot, 'kanban.db')
  makeBoardDb(defaultDb, [{ id: 't_0001', status: 'running', workerPid: 9999, sessionId: 'sess_default' }])
  makeBoardDb(path.join(kanbanRoot, 'boards', 'mobile', 'kanban.db'), [
    { id: 't_0001', status: 'running', workerPid: 1234, sessionId: 'sess_mobile' },
  ])
  // boards 配下の外に脱出先 board.json と kanban.db を置く
  const escapedDir = path.join(kanbanRoot, 'escaped-board')
  fs.mkdirSync(escapedDir, { recursive: true })
  fs.writeFileSync(path.join(escapedDir, 'board.json'), JSON.stringify({ default_workdir: '/tmp/escaped-wd' }))
  makeBoardDb(path.join(escapedDir, 'kanban.db'), [{ id: 't_0001', status: 'running', workerPid: 8888 }])

  const cliCalls = []
  const kanban = createKanban(
    { kanbanRoot, kanbanDb: defaultDb },
    {
      runKanban: async (slug, args) => {
        cliCalls.push({ slug, args })
        return { code: 0, stdout: 'ok', stderr: '' }
      },
    },
  )

  for (const bad of ['../escaped-board', '--help', 'a/b', '.', '..']) {
    assert.equal(kanban.boardWorkdir(bad), null)
    assert.throws(
      () => kanban.tasks(bad),
      (e) => e.code === 'BOARD_NAME_INVALID' && e.statusCode === 400,
    )
    assert.throws(
      () => kanban.statusCounts(bad),
      (e) => e.code === 'BOARD_NAME_INVALID' && e.statusCode === 400,
    )
    assert.throws(
      () => kanban.task(bad, 't_0001'),
      (e) => e.code === 'BOARD_NAME_INVALID' && e.statusCode === 400,
    )
    assert.throws(
      () => kanban.taskSession(bad, 't_0001'),
      (e) => e.code === 'BOARD_NAME_INVALID' && e.statusCode === 400,
    )
    await assert.rejects(
      () => kanban.abort(bad, 't_0001', 'stop'),
      (e) => e.code === 'BOARD_NAME_INVALID' && e.statusCode === 400,
    )
  }
  assert.equal(cliCalls.length, 0, 'runKanban must not be invoked for invalid board slugs')

  // 正常スラッグはそのまま動く
  assert.equal(kanban.tasks('mobile').length, 1)
  assert.equal(kanban.taskSession('mobile', 't_0001')?.sessionId, 'sess_mobile')
  const aborted = await kanban.abort('mobile', 't_0001', 'stop')
  assert.equal(aborted.ok, true)
  assert.equal(cliCalls.length, 2)
  assert.equal(cliCalls[0].slug, 'mobile')
})

test('review.createFromImage: 不正 board を BOARD_NAME_INVALID で弾き、脱出先へ書き込まず CLI も呼ばない', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hm-review-slug-'))
  const kanbanRoot = path.join(root, 'kanban')
  const pluginDataDir = path.join(root, 'plugin-data')
  const repoDir = path.join(root, 'repo')
  const escapedWorkdir = path.join(root, 'escaped-workdir')
  fs.mkdirSync(repoDir, { recursive: true })
  fs.mkdirSync(escapedWorkdir, { recursive: true })
  fs.mkdirSync(path.join(kanbanRoot, 'boards', 'mobile'), { recursive: true })
  fs.writeFileSync(path.join(kanbanRoot, 'boards', 'mobile', 'board.json'), JSON.stringify({ default_workdir: repoDir }))
  // 脱出先ボード（../escaped-board）に default_workdir を仕込む
  fs.mkdirSync(path.join(kanbanRoot, 'escaped-board'), { recursive: true })
  fs.writeFileSync(
    path.join(kanbanRoot, 'escaped-board', 'board.json'),
    JSON.stringify({ default_workdir: escapedWorkdir }),
  )

  const cliCalls = []
  const review = createReview(
    { kanbanRoot, pluginDataDir },
    {
      targets: () => [{ id: 'repo', label: 'Repo', path: repoDir }],
      runKanban: async (args, b) => {
        cliCalls.push({ board: b, args })
        return { code: 0, stdout: 'Created t_12345678', stderr: '' }
      },
    },
  )

  for (const badBoard of ['../escaped-board', '--help', 'a/b', '..']) {
    const r = await review.createFromImage({
      source: 'upload',
      image: TINY_PNG,
      title: 'verify-marker',
      target: repoDir,
      board: badBoard,
    })
    assert.equal(r.ok, false)
    assert.equal(r.code, 'BOARD_NAME_INVALID')
  }
  assert.equal(cliCalls.length, 0, 'runKanban must not be called for invalid board')
  assert.equal(fs.existsSync(path.join(escapedWorkdir, 'shots')), false, 'must not write PNG to escaped workdir')
  assert.equal(fs.existsSync(path.join(pluginDataDir, 'review', 'shots')), false, 'must not write PNG on invalid board')

  // 正常なボードでは起票できる
  const ok = await review.createFromImage({
    source: 'upload',
    image: TINY_PNG,
    title: 'valid-marker',
    target: repoDir,
    board: 'mobile',
  })
  assert.equal(ok.ok, true)
  assert.equal(ok.board, 'mobile')
  assert.equal(cliCalls.length, 2)
  assert.equal(cliCalls[0].board, 'mobile')
})

test('api-boards: 全 boards/:slug ルートと review annotation/from-image が不正スラッグを HTTP 400 BOARD_NAME_INVALID で弾く', async () => {
  const dispatched = []
  const api = createBoardsApi({
    cfg: { rate: { maxWrites: 100, windowMs: 60_000 } },
    auth: { audit: () => {} },
    kanban: {
      boards: () => [{ slug: 'mobile', name: 'Mobile', workdir: '/tmp/mobile' }],
      boardWorkdir: (b) => {
        dispatched.push(['boardWorkdir', b])
        return null
      },
      tasks: (b) => {
        dispatched.push(['tasks', b])
        return []
      },
      statusCounts: (b) => {
        dispatched.push(['statusCounts', b])
        return { counts: {}, archivedCount: 0 }
      },
      task: (b, id) => {
        dispatched.push(['task', b, id])
        return { id, status: 'running' }
      },
      taskSession: (b, id) => {
        dispatched.push(['taskSession', b, id])
        return { sessionId: 's1' }
      },
      abort: async (b, id) => {
        dispatched.push(['abort', b, id])
        return { ok: true }
      },
    },
    inbox: {
      comment: async (b, id) => {
        dispatched.push(['comment', b, id])
        return { ok: true }
      },
      close: async (b, id) => {
        dispatched.push(['close', b, id])
        return { ok: true, status: 'archived' }
      },
      unblock: async (b, id) => {
        dispatched.push(['unblock', b, id])
        return { ok: true, status: 'ready' }
      },
    },
    capture: {
      create: async (input) => {
        dispatched.push(['capture', input.board])
        return { ok: true, created: true }
      },
    },
    gitinfo: {
      entryFor: () => null,
      forTask: async () => null,
      forTasks: async () => new Map(),
      diffSummary: async (id, opts) => {
        dispatched.push(['diffSummary', opts?.board, id])
        return { ok: true }
      },
    },
    discord: { forAnchor: () => null },
    readWorkerFeed: async () => ({ feed: [] }),
    review: {
      createFromImage: async (body) => {
        dispatched.push(['createFromImage', body?.board])
        return { ok: true, taskId: 't_12345678' }
      },
    },
    sendJson,
    sendError,
    sendFailure,
    readJson: async (req) => req._body ?? {},
    langOf,
    writeAllowed: () => true,
    BULK_ARCHIVE_MAX: 50,
    TASK_ID_RE: /^t_[0-9a-z]+$/i,
    sendOutcome: (res, out) => sendJson(res, 200, out),
    getPilotProfile: () => 'mobile',
    ensureWatchersFresh: async () => {},
    nudgeWatchers: () => {},
  })

  const run = async (fn, method, pathname, body = {}) => {
    const url = new URL(`http://127.0.0.1${pathname}`)
    const seg = url.pathname.split('/').filter(Boolean)
    const res = mockRes()
    await fn({ method, headers: {}, _body: body }, res, url, seg)
    return res
  }

  // boards/:slug 各エンドポイント
  const boardChecks = [
    ['POST', '/api/boards/--help/tasks/t_0001/comment', { body: 'test-marker' }],
    ['GET', '/api/boards/--help/tasks', {}],
    ['GET', '/api/boards/..%2Fescaped-board/tasks', {}],
    ['GET', '/api/boards/--help/tasks/t_0001', {}],
    ['GET', '/api/boards/--help/tasks/t_0001/worker', {}],
    ['POST', '/api/boards/--help/tasks/t_0001/abort', {}],
    ['POST', '/api/boards/--help/tasks/bulk-archive', { taskIds: ['t_0001'] }],
    ['POST', '/api/boards/--help/tasks', { title: 'x' }],
    ['GET', '/api/boards/--help/tasks/t_0001/diff', {}],
  ]
  for (const [method, pathname, body] of boardChecks) {
    const res = await run(api.handleBoards, method, pathname, body)
    assert.equal(res.status, 400, `${method} ${pathname} expected 400, got ${res.status}: ${res.body}`)
    assert.equal(res.json().code, 'BOARD_NAME_INVALID')
  }

  // review annotation/new & from-image
  for (const endpoint of ['/api/review/annotation/new', '/api/review/from-image']) {
    for (const badBoard of ['../escaped-board', '--help', 'a/b']) {
      const res = await run(api.handleReview, 'POST', endpoint, {
        source: 'upload',
        image: TINY_PNG,
        title: 'verify-marker',
        board: badBoard,
      })
      assert.equal(res.status, 400, `${endpoint} board=${badBoard} expected 400, got ${res.status}`)
      assert.equal(res.json().code, 'BOARD_NAME_INVALID')
    }
  }

  assert.equal(dispatched.length, 0, `no handler should have been dispatched, got: ${JSON.stringify(dispatched)}`)
})
