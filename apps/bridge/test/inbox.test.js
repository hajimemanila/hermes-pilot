import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createInbox, normalizeComment } from '../src/inbox.js'
import { createKanban } from '../src/kanban.js'

/** 2ボードの一時 kanban ルートを作る。 */
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hm-inbox-'))
  const boardsRoot = path.join(root, 'kanban', 'boards')
  const mk = (slug, rows) => {
    const dir = path.join(boardsRoot, slug)
    fs.mkdirSync(dir, { recursive: true })
    const db = new DatabaseSync(path.join(dir, 'kanban.db'))
    db.exec(`
      CREATE TABLE tasks (id TEXT PRIMARY KEY, title TEXT, status TEXT, block_kind TEXT,
        block_recurrences INTEGER DEFAULT 0, last_failure_error TEXT, worker_pid INTEGER,
        created_at INTEGER, started_at INTEGER, completed_at INTEGER, session_id TEXT, body TEXT);
      CREATE TABLE task_comments (id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT, author TEXT, body TEXT, created_at INTEGER);
      CREATE TABLE task_events (id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT, kind TEXT, payload TEXT, created_at INTEGER);
    `)
    const ins = db.prepare('INSERT INTO tasks VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
    for (const r of rows) ins.run(...r.slice(0, 11), r[11] ?? null)
    db.close()
    return path.join(dir, 'kanban.db')
  }
  const now = Math.floor(Date.now() / 1000)
  mk('b1', [
    ['t_a1', '質問のあるタスク', 'blocked', 'needs_input', 0, null, null, now - 600, now - 500, now - 100, 's1'],
    ['t_a2', '完了', 'done', null, 0, null, null, now - 600, null, now - 300, null],
    ['t_a3', '失敗したタスク', 'blocked', 'failure', 2, 'boom: exit 1', 123, now - 900, now - 800, now - 50, null],
  ])
  const b2Path = mk('b2', [['t_b1', '別ボードの停止', 'blocked', null, 0, null, null, now - 400, null, null, null]])
  void b2Path
  // コメントとイベントを b1 に入れる
  const db = new DatabaseSync(path.join(boardsRoot, 'b1', 'kanban.db'))
  db.prepare('INSERT INTO task_comments (task_id, author, body, created_at) VALUES (?,?,?,?)').run(
    't_a1', 'hermes', '本番に反映してよいですか？', now - 90,
  )
  db.prepare('INSERT INTO task_events (task_id, kind, payload, created_at) VALUES (?,?,?,?)').run(
    't_a1', 'blocked', JSON.stringify({ message: 'デプロイ可否の確認が必要' }), now - 95,
  )
  db.close()
  return { root, b2Path }
}

const fakeKanban = {
  boards: () => [
    { slug: 'b1', name: 'ボード1', archived: false },
    { slug: 'b2', name: 'ボード2', archived: false },
    { slug: 'gone', name: '存在しない', archived: false },
    { slug: 'old', name: 'アーカイブ', archived: true },
  ],
}

test('normalizeComment は空を拒否し、長すぎる本文を切る', () => {
  assert.throws(() => normalizeComment('   '), (e) => e.code === 'COMMENT_REQUIRED')
  assert.equal(normalizeComment('  ok  '), 'ok')
  assert.equal(normalizeComment('x'.repeat(3000)).length, 2000)
})

test('ボード横断で blocked を集め、理由と直近コメントを付ける', () => {
  const { root } = fixture()
  const inbox = createInbox({ kanbanRoot: path.join(root, 'kanban') }, fakeKanban)
  const r = inbox.list()
  assert.equal(r.ok, true)
  assert.equal(r.items.length, 3) // t_a1, t_a3, t_b1

  const a1 = r.items.find((x) => x.id === 't_a1')
  assert.equal(a1.board, 'b1')
  assert.equal(a1.boardName, 'ボード1')
  assert.equal(a1.blockKind, 'needs_input')
  assert.equal(a1.reason, 'デプロイ可否の確認が必要')
  assert.equal(a1.lastComment.body, '本番に反映してよいですか？')
  assert.equal(a1.lastComment.author, 'hermes')

  const a3 = r.items.find((x) => x.id === 't_a3')
  assert.equal(a3.blockKind, 'failure')
  assert.equal(a3.recurrences, 2)
  assert.equal(a3.reason, 'boom: exit 1')

  const b1 = r.items.find((x) => x.id === 't_b1')
  assert.equal(b1.boardName, 'ボード2')
  assert.equal(b1.blockKind, null)
})

test('並び順は新しいブロックが先頭', () => {
  const { root } = fixture()
  const r = createInbox({ kanbanRoot: path.join(root, 'kanban') }, fakeKanban).list()
  assert.equal(r.items[0].id, 't_a3') // now-50 が最新
})

test('件数の集計は blockKind ごと', () => {
  const { root } = fixture()
  const r = createInbox({ kanbanRoot: path.join(root, 'kanban') }, fakeKanban).list()
  assert.equal(r.counts.needs_input, 1)
  assert.equal(r.counts.failure, 1)
  assert.equal(r.counts.untyped, 1)
})

test('レビュー待ち（本文に [review]）は承認待ちに混ぜない', () => {
  const { root } = fixture()
  // レビューのシート待ちを b1 に足す（blocked + [review] 行）
  const db = new DatabaseSync(path.join(root, 'kanban', 'boards', 'b1', 'kanban.db'))
  db.prepare('INSERT INTO tasks VALUES (?,?,?,?,?,?,?,?,?,?,?,?)').run(
    't_ak1', 'レビュー: 帯の形', 'blocked', 'needs_input', 0, null, null,
    Math.floor(Date.now() / 1000) - 10, null, null, null,
    '[review] label=band-01 round=1 mode=standard sheet=sheets/band-01-1.html',
  )
  db.close()

  const r = createInbox({ kanbanRoot: path.join(root, 'kanban') }, fakeKanban).list()
  assert.equal(r.items.some((x) => x.id === 't_ak1'), false, '一覧に出さない（レビュータブが受け持つ）')
  assert.equal(r.counts.needs_input, 1, '件数にも数えない（承認待ちの数字を混ぜない）')
  assert.equal(r.items.length, 3)
})

test('comment は CLI を正しい引数で呼ぶ', async () => {
  const calls = []
  const inbox = createInbox(
    {
      kanbanRoot: '/nonexistent',
      runner: async (args) => {
        calls.push(args)
        return { code: 0, out: 'ok' }
      },
    },
    fakeKanban,
  )
  const r = await inbox.comment('b1', 't_a1', '反映OKです', 'mobile')
  assert.equal(r.ok, true)
  assert.deepEqual(calls[0], ['kanban', '--board', 'b1', 'comment', 't_a1', '反映OKです', '--author', 'mobile'])
})

test('comment は不正なIDと CLI 失敗を弾く', async () => {
  const inbox = createInbox({ kanbanRoot: '/nonexistent', runner: async () => ({ code: 1, out: 'no such task' }) }, fakeKanban)
  await assert.rejects(() => inbox.comment('b1', '../../etc', 'x'), (e) => e.statusCode === 400)
  await assert.rejects(() => inbox.comment('b1', 't_a1', 'x'), (e) => e.statusCode === 502)
})

test('close(done) は complete を理由つきで呼び、status を読み戻す', async () => {
  const { root } = fixture()
  const calls = []
  const inbox = createInbox(
    {
      kanbanRoot: path.join(root, 'kanban'),
      runner: async (args) => {
        calls.push(args)
        return { code: 0, out: 'Completed t_a1' }
      },
    },
    fakeKanban,
  )
  const r = await inbox.close('b1', 't_a1', 'done', 'もう不要', 'mobile', 'ja')
  assert.equal(r.ok, true)
  assert.equal(r.action, 'done')
  assert.equal(calls.length, 1)
  assert.equal(calls[0][3], 'complete')
  assert.equal(calls[0][4], 't_a1')
  assert.ok(calls[0].includes('もう不要'))
  const meta = JSON.parse(calls[0][calls[0].indexOf('--metadata') + 1])
  assert.equal(meta.closed_from, 'mobile')
})

test('close(cancel) は理由をコメントしてから archive する', async () => {
  const { root } = fixture()
  const calls = []
  const inbox = createInbox(
    {
      kanbanRoot: path.join(root, 'kanban'),
      runner: async (args) => {
        calls.push(args)
        return { code: 0, out: 'ok' }
      },
    },
    fakeKanban,
  )
  const r = await inbox.close('b1', 't_a3', 'cancel', '別Issueで扱う', 'mobile', 'ja')
  assert.equal(r.ok, true)
  assert.equal(r.action, 'cancel')
  assert.equal(calls.length, 2)
  assert.equal(calls[0][3], 'comment')
  assert.match(calls[0][5], /取消（アーカイブ）: 別Issueで扱う/)
  assert.deepEqual(calls[1], ['kanban', '--board', 'b1', 'archive', 't_a3'])
})

test('close は閉じ済みなら CLI を呼ばず noop を返す（連打の吸収）', async () => {
  const { root } = fixture()
  const calls = []
  const inbox = createInbox(
    { kanbanRoot: path.join(root, 'kanban'), runner: async (args) => (calls.push(args), { code: 0, out: 'ok' }) },
    fakeKanban,
  )
  const r = await inbox.close('b1', 't_a2', 'done', '', 'mobile') // t_a2 は done
  assert.equal(r.ok, true)
  assert.equal(r.noop, true)
  assert.equal(calls.length, 0)
})

test('close は不正な入力・存在しないタスク・CLI 失敗を弾く', async () => {
  const { root } = fixture()
  const inbox = createInbox(
    { kanbanRoot: path.join(root, 'kanban'), runner: async () => ({ code: 1, out: 'boom' }) },
    fakeKanban,
  )
  await assert.rejects(() => inbox.close('../etc', 't_a1', 'done'), (e) => e.statusCode === 400)
  await assert.rejects(() => inbox.close('b1', '../../etc', 'done'), (e) => e.statusCode === 400)
  await assert.rejects(() => inbox.close('b1', 't_a1', 'delete'), (e) => e.statusCode === 400)
  await assert.rejects(() => inbox.close('b1', 't_ffff', 'done'), (e) => e.statusCode === 404)
  await assert.rejects(() => inbox.close('b1', 't_a1', 'cancel'), (e) => e.statusCode === 502)
})

test('unblock はメモをコメントしてから unblock CLI を呼ぶ', async () => {
  const { root } = fixture()
  const calls = []
  const inbox = createInbox(
    {
      kanbanRoot: path.join(root, 'kanban'),
      runner: async (args) => {
        calls.push(args)
        return { code: 0, out: 'Unblocked t_a1' }
      },
    },
    fakeKanban,
  )
  const r = await inbox.unblock('b1', 't_a1', 'そのまま進めて', 'mobile')
  assert.equal(r.ok, true)
  assert.equal(r.noop, undefined)
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[0], ['kanban', '--board', 'b1', 'comment', 't_a1', 'そのまま進めて', '--author', 'mobile'])
  assert.deepEqual(calls[1], ['kanban', '--board', 'b1', 'unblock', 't_a1', '--reason', 'そのまま進めて'])
})

test('unblock はメモなしでも unblock CLI を呼ぶ', async () => {
  const { root } = fixture()
  const calls = []
  const inbox = createInbox(
    {
      kanbanRoot: path.join(root, 'kanban'),
      runner: async (args) => {
        calls.push(args)
        return { code: 0, out: 'Unblocked t_a3' }
      },
    },
    fakeKanban,
  )
  const r = await inbox.unblock('b1', 't_a3', '', 'mobile', 'ja')
  assert.equal(r.ok, true)
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0], ['kanban', '--board', 'b1', 'unblock', 't_a3', '--reason', 'PWAから再開'])
})

test('unblock は既に ready なら CLI を呼ばず noop を返す', async () => {
  const { root } = fixture()
  const db = new DatabaseSync(path.join(root, 'kanban', 'boards', 'b1', 'kanban.db'))
  db.prepare('UPDATE tasks SET status = ? WHERE id = ?').run('ready', 't_a1')
  db.close()
  const calls = []
  const inbox = createInbox(
    { kanbanRoot: path.join(root, 'kanban'), runner: async (args) => (calls.push(args), { code: 0, out: 'ok' }) },
    fakeKanban,
  )
  const r = await inbox.unblock('b1', 't_a1', '', 'mobile')
  assert.equal(r.ok, true)
  assert.equal(r.noop, true)
  assert.equal(calls.length, 0)
})

test('unblock は不正な入力・存在しないタスク・done タスク・CLI 失敗を弾く', async () => {
  const { root } = fixture()
  const inbox = createInbox(
    { kanbanRoot: path.join(root, 'kanban'), runner: async () => ({ code: 1, out: 'boom' }) },
    fakeKanban,
  )
  await assert.rejects(() => inbox.unblock('../etc', 't_a1', ''), (e) => e.statusCode === 400)
  await assert.rejects(() => inbox.unblock('b1', '../../etc', ''), (e) => e.statusCode === 400)
  await assert.rejects(() => inbox.unblock('b1', 't_ffff', ''), (e) => e.statusCode === 404)
  await assert.rejects(() => inbox.unblock('b1', 't_a2', ''), (e) => e.statusCode === 409) // t_a2 は done
  await assert.rejects(() => inbox.unblock('b1', 't_a1', ''), (e) => e.statusCode === 502)
})

test('close(cancel) は ready（Queued）タスクでも archive CLI を呼び、inbox.js は lib/cli.js 経由で hermes を起動する', async () => {
  const { root } = fixture()
  const db = new DatabaseSync(path.join(root, 'kanban', 'boards', 'b1', 'kanban.db'))
  db.prepare('UPDATE tasks SET status = ? WHERE id = ?').run('ready', 't_a1')
  db.close()

  const calls = []
  const inbox = createInbox(
    {
      kanbanRoot: path.join(root, 'kanban'),
      runner: async (args) => {
        calls.push(args)
        return { code: 0, out: 'Archived t_a1' }
      },
    },
    fakeKanban,
  )
  const res = await inbox.close('b1', 't_a1', 'cancel', 'no longer needed', 'mobile', 'en')
  assert.equal(res.ok, true)
  assert.deepEqual(calls[0], ['kanban', '--board', 'b1', 'comment', 't_a1', 'Archived from PWA: no longer needed', '--author', 'mobile'])
  assert.deepEqual(calls[1], ['kanban', '--board', 'b1', 'archive', 't_a1'])

  const src = fs.readFileSync(new URL('../src/inbox.js', import.meta.url), 'utf8')
  // D102: spawn は `lib/cli.js` だけが持つ。inbox.js は `runHermes()` を呼ぶだけ。
  assert.match(src, /from '\.\/lib\/cli\.js'/)
  assert.doesNotMatch(src, /execFile\(/)
  const boundary = fs.readFileSync(new URL('../src/lib/cli.js', import.meta.url), 'utf8')
  assert.match(boundary, /resolveHermesBin\(\)/)
  assert.match(boundary, /buildAugmentedPath\(\)/)
})

test('複数コメント・複数イベントがある場合は各タスクの最大 id を選び、対象外イベントは無視する', () => {
  const { root } = fixture()
  const now = Math.floor(Date.now() / 1000)
  const db = new DatabaseSync(path.join(root, 'kanban', 'boards', 'b1', 'kanban.db'))
  // t_a1 に新しいコメントとイベントを追加（対象外 kind のイベントが最大 id でも無視される）
  db.prepare('INSERT INTO task_comments (task_id, author, body, created_at) VALUES (?,?,?,?)').run(
    't_a1', 'operator', '最新のコメント', now - 10,
  )
  db.prepare('INSERT INTO task_events (task_id, kind, payload, created_at) VALUES (?,?,?,?)').run(
    't_a1', 'needs_input', JSON.stringify({ summary: '最新のブロック理由' }), now - 20,
  )
  db.prepare('INSERT INTO task_events (task_id, kind, payload, created_at) VALUES (?,?,?,?)').run(
    't_a1', 'heartbeat', JSON.stringify({ message: '無視すべきイベント' }), now - 5,
  )
  // t_a3 にも複数コメントと複数イベントを追加
  db.prepare('INSERT INTO task_comments (task_id, author, body, created_at) VALUES (?,?,?,?)').run(
    't_a3', 'hermes', '古いコメント', now - 80,
  )
  db.prepare('INSERT INTO task_comments (task_id, author, body, created_at) VALUES (?,?,?,?)').run(
    't_a3', 'hermes', 't_a3 の最新コメント', now - 30,
  )
  db.prepare('INSERT INTO task_events (task_id, kind, payload, created_at) VALUES (?,?,?,?)').run(
    't_a3', 'failed', JSON.stringify({ reason: '最初の失敗' }), now - 70,
  )
  db.prepare('INSERT INTO task_events (task_id, kind, payload, created_at) VALUES (?,?,?,?)').run(
    't_a3', 'failed', JSON.stringify({ reason: '2回目の失敗' }), now - 25,
  )
  db.close()

  const r = createInbox({ kanbanRoot: path.join(root, 'kanban') }, fakeKanban).list()
  const a1 = r.items.find((x) => x.id === 't_a1')
  assert.equal(a1.lastComment.author, 'operator')
  assert.equal(a1.lastComment.body, '最新のコメント')
  assert.equal(a1.reason, '最新のブロック理由')
  assert.equal(a1.blockedAt, (now - 20) * 1000)

  const a3 = r.items.find((x) => x.id === 't_a3')
  assert.equal(a3.lastComment.body, 't_a3 の最新コメント')
  assert.equal(a3.reason, '2回目の失敗')
  assert.equal(a3.blockedAt, (now - 25) * 1000)
})

test('アーカイブ済みボードと blocked 0 件のボードは再オープンをスキップする', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hm-inbox-skip-'))
  const kanbanRoot = path.join(root, 'kanban')
  const boardsRoot = path.join(kanbanRoot, 'boards')
  const now = Math.floor(Date.now() / 1000)

  const mkBoard = (slug, { archived = false, tasks = [] }) => {
    const dir = path.join(boardsRoot, slug)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'board.json'), JSON.stringify({ slug, name: slug, archived }))
    const db = new DatabaseSync(path.join(dir, 'kanban.db'))
    db.exec(`
      CREATE TABLE tasks (id TEXT PRIMARY KEY, title TEXT, status TEXT, block_kind TEXT,
        block_recurrences INTEGER DEFAULT 0, last_failure_error TEXT, worker_pid INTEGER,
        created_at INTEGER, started_at INTEGER, completed_at INTEGER, session_id TEXT, body TEXT);
      CREATE TABLE task_comments (id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT, author TEXT, body TEXT, created_at INTEGER);
      CREATE TABLE task_events (id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT, kind TEXT, payload TEXT, created_at INTEGER);
    `)
    const ins = db.prepare('INSERT INTO tasks VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
    for (const t of tasks) ins.run(...t)
    db.close()
  }

  mkBoard('active', {
    tasks: [['t_1', '要確認', 'blocked', 'needs_input', 0, 'need ok', null, now - 100, null, null, null, '']],
  })
  mkBoard('empty', {
    tasks: [['t_2', '完了済み', 'done', null, 0, null, null, now - 200, null, now - 150, null, '']],
  })
  mkBoard('archived', {
    archived: true,
    tasks: [['t_3', 'アーカイブ内ブロック', 'blocked', 'needs_input', 0, 'old', null, now - 300, null, null, null, '']],
  })

  const cfg = { kanbanRoot, kanbanDb: path.join(kanbanRoot, 'kanban.db') }
  const kanban = createKanban(cfg)
  const inbox = createInbox(cfg, kanban)

  // 既定の kanban.boards() はアーカイブを含める
  assert.equal(kanban.boards().some((b) => b.slug === 'archived'), true)
  assert.equal(kanban.boards({ includeArchived: false }).some((b) => b.slug === 'archived'), false)

  // inbox.list() で DB オープン回数とクエリ実行回数を計測
  // active: boards で 1 回 (2 queries) + boardItems で 1 回 (3 queries)
  // empty: boards で 1 回 (2 queries) のみ（boardItems はスキップ）
  // archived: 0 回（boards でもスキップ）
  const origPrepare = DatabaseSync.prototype.prepare
  const origClose = DatabaseSync.prototype.close
  let opens = 0
  let queries = 0
  DatabaseSync.prototype.prepare = function (...args) {
    const stmt = origPrepare.apply(this, args)
    const origGet = stmt.get.bind(stmt)
    const origAll = stmt.all.bind(stmt)
    stmt.get = (...a) => {
      queries += 1
      return origGet(...a)
    }
    stmt.all = (...a) => {
      queries += 1
      return origAll(...a)
    }
    return stmt
  }
  DatabaseSync.prototype.close = function (...args) {
    opens += 1
    return origClose.apply(this, args)
  }
  try {
    const res = inbox.list()
    assert.equal(res.items.length, 1)
    assert.equal(res.items[0].id, 't_1')
    assert.equal(opens, 3, 'active(2) + empty(1) + archived(0) = 3 opens')
    assert.equal(queries, 7, 'boards(active:2 + empty:2) + boardItems(active:3) = 7 queries')
  } finally {
    DatabaseSync.prototype.prepare = origPrepare
    DatabaseSync.prototype.close = origClose
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('boardItems は blocked タスク数に関わらずボードあたり最大 3 クエリ、レビューのみなら 1 クエリで終了する', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hm-inbox-batch-'))
  const kanbanRoot = path.join(root, 'kanban')
  const boardsRoot = path.join(kanbanRoot, 'boards')
  const now = Math.floor(Date.now() / 1000)

  const mkDb = (slug) => {
    const dir = path.join(boardsRoot, slug)
    fs.mkdirSync(dir, { recursive: true })
    const db = new DatabaseSync(path.join(dir, 'kanban.db'))
    db.exec(`
      CREATE TABLE tasks (id TEXT PRIMARY KEY, title TEXT, status TEXT, block_kind TEXT,
        block_recurrences INTEGER DEFAULT 0, last_failure_error TEXT, worker_pid INTEGER,
        created_at INTEGER, started_at INTEGER, completed_at INTEGER, session_id TEXT, body TEXT);
      CREATE TABLE task_comments (id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT, author TEXT, body TEXT, created_at INTEGER);
      CREATE TABLE task_events (id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT, kind TEXT, payload TEXT, created_at INTEGER);
    `)
    return db
  }

  const dbMany = mkDb('many')
  const insTask = dbMany.prepare('INSERT INTO tasks VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
  const insComment = dbMany.prepare('INSERT INTO task_comments (task_id, author, body, created_at) VALUES (?,?,?,?)')
  const insEvent = dbMany.prepare('INSERT INTO task_events (task_id, kind, payload, created_at) VALUES (?,?,?,?)')
  for (let i = 0; i < 10; i++) {
    const tid = `t_m${i}`
    insTask.run(tid, `Task ${i}`, 'blocked', 'needs_input', 0, null, null, now - 500 + i, null, null, null, '')
    insComment.run(tid, 'hermes', `old-${i}`, now - 100 + i)
    insComment.run(tid, 'hermes', `latest-${i}`, now - 50 + i)
    insEvent.run(tid, 'blocked', JSON.stringify({ message: `reason-${i}` }), now - 60 + i)
  }
  dbMany.close()

  const dbReviewOnly = mkDb('review-only')
  dbReviewOnly
    .prepare('INSERT INTO tasks VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
    .run('t_r1', 'Review task', 'blocked', 'needs_input', 0, null, null, now - 10, null, null, null, '[review] sheet=x')
  dbReviewOnly.close()

  const origPrepare = DatabaseSync.prototype.prepare
  let queries = 0
  DatabaseSync.prototype.prepare = function (...args) {
    const stmt = origPrepare.apply(this, args)
    const origGet = stmt.get.bind(stmt)
    const origAll = stmt.all.bind(stmt)
    stmt.get = (...a) => {
      queries += 1
      return origGet(...a)
    }
    stmt.all = (...a) => {
      queries += 1
      return origAll(...a)
    }
    return stmt
  }
  try {
    const inboxMany = createInbox(
      { kanbanRoot },
      { boards: () => [{ slug: 'many', name: 'Many', archived: false, counts: { blocked: 10 } }] },
    )
    queries = 0
    const rMany = inboxMany.list()
    assert.equal(rMany.items.length, 10)
    assert.ok(queries <= 3, `expected at most 3 queries for 10 blocked tasks, got ${queries}`)
    assert.equal(rMany.items.find((x) => x.id === 't_m5').lastComment.body, 'latest-5')
    assert.equal(rMany.items.find((x) => x.id === 't_m5').reason, 'reason-5')

    const inboxReviewOnly = createInbox(
      { kanbanRoot },
      { boards: () => [{ slug: 'review-only', name: 'Review', archived: false, counts: { blocked: 1 } }] },
    )
    queries = 0
    const rReview = inboxReviewOnly.list()
    assert.equal(rReview.items.length, 0)
    assert.equal(queries, 1, 'rows.length === 0 なら comments/events クエリを実行しない')
  } finally {
    DatabaseSync.prototype.prepare = origPrepare
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('task_comments や task_events テーブルが無くても null にフォールバックしてタスクを返す', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hm-inbox-notables-'))
  const kanbanRoot = path.join(root, 'kanban')
  const dir = path.join(kanbanRoot, 'boards', 'legacy')
  fs.mkdirSync(dir, { recursive: true })
  const db = new DatabaseSync(path.join(dir, 'kanban.db'))
  const now = Math.floor(Date.now() / 1000)
  db.exec(`
    CREATE TABLE tasks (id TEXT PRIMARY KEY, title TEXT, status TEXT, block_kind TEXT,
      block_recurrences INTEGER DEFAULT 0, last_failure_error TEXT, worker_pid INTEGER,
      created_at INTEGER, started_at INTEGER, completed_at INTEGER, session_id TEXT, body TEXT);
  `)
  db.prepare('INSERT INTO tasks VALUES (?,?,?,?,?,?,?,?,?,?,?,?)').run(
    't_leg1', '古い板のタスク', 'blocked', 'failure', 1, 'fallback error', null, now - 100, null, now - 20, null, '',
  )
  db.close()

  try {
    const inbox = createInbox(
      { kanbanRoot },
      { boards: () => [{ slug: 'legacy', name: 'Legacy', archived: false }] },
    )
    const r = inbox.list()
    assert.equal(r.items.length, 1)
    assert.equal(r.items[0].id, 't_leg1')
    assert.equal(r.items[0].lastComment, null)
    assert.equal(r.items[0].reason, 'fallback error')
    assert.equal(r.items[0].blockedAt, (now - 20) * 1000)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('retry は failed タスクを ready へ遷移させ、任意メモを 2000 字上限でコメントしてから unblock する', async () => {
  const { root } = fixture()
  const dbPath = path.join(root, 'kanban', 'boards', 'b1', 'kanban.db')
  const db = new DatabaseSync(dbPath)
  db.prepare('UPDATE tasks SET status = ? WHERE id = ?').run('failed', 't_a3')
  db.close()

  const calls = []
  const inbox = createInbox(
    {
      kanbanRoot: path.join(root, 'kanban'),
      runner: async (args) => {
        calls.push(args)
        if (args[3] === 'unblock') {
          const wdb = new DatabaseSync(dbPath)
          wdb.prepare('UPDATE tasks SET status = ? WHERE id = ?').run('ready', args[4])
          wdb.close()
        }
        return { code: 0, out: 'Unblocked t_a3' }
      },
    },
    fakeKanban,
  )

  const longNote = `  ${'a'.repeat(2500)}  `
  const r = await inbox.retry('b1', 't_a3', longNote, 'mobile', 'en')
  assert.equal(r.ok, true)
  assert.equal(r.status, 'ready')
  assert.equal(r.changed, true)
  assert.equal(r.noop, undefined)
  assert.equal(calls.length, 2)
  assert.equal(calls[0][3], 'comment')
  assert.equal(calls[0][4], 't_a3')
  assert.equal(calls[0][5].length, 2000)
  assert.deepEqual(calls[0].slice(6), ['--author', 'mobile'])
  assert.equal(calls[1][3], 'unblock')
  assert.equal(calls[1][4], 't_a3')
  assert.equal(calls[1][5], '--reason')
  assert.equal(calls[1][6].length, 400)
})

test('retry はメモなしなら comment を呼ばず unblock のみ呼び、既定文言を言語別に使う', async () => {
  const { root } = fixture()
  const dbPath = path.join(root, 'kanban', 'boards', 'b1', 'kanban.db')
  const db = new DatabaseSync(dbPath)
  db.prepare('UPDATE tasks SET status = ? WHERE id = ?').run('failed', 't_a3')
  db.close()

  const calls = []
  const inbox = createInbox(
    {
      kanbanRoot: path.join(root, 'kanban'),
      runner: async (args) => {
        calls.push(args)
        if (args[3] === 'unblock') {
          const wdb = new DatabaseSync(dbPath)
          wdb.prepare('UPDATE tasks SET status = ? WHERE id = ?').run('ready', args[4])
          wdb.close()
        }
        return { code: 0, out: 'Unblocked t_a3' }
      },
    },
    fakeKanban,
  )

  const r = await inbox.retry('b1', 't_a3', '   ', 'mobile', 'ja')
  assert.equal(r.ok, true)
  assert.equal(r.status, 'ready')
  assert.equal(r.changed, true)
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0], ['kanban', '--board', 'b1', 'unblock', 't_a3', '--reason', 'PWAから再実行'])
})

test('retry は ready / running を CLI なしで noop とし、done / archived / blocked は 409 TASK_STATE_LOCKED で弾く', async () => {
  const { root } = fixture()
  const dbPath = path.join(root, 'kanban', 'boards', 'b1', 'kanban.db')
  const calls = []
  const inbox = createInbox(
    {
      kanbanRoot: path.join(root, 'kanban'),
      runner: async (args) => {
        calls.push(args)
        return { code: 0, out: 'ok' }
      },
    },
    fakeKanban,
  )

  for (const status of ['ready', 'running']) {
    const db = new DatabaseSync(dbPath)
    db.prepare('UPDATE tasks SET status = ? WHERE id = ?').run(status, 't_a3')
    db.close()
    const r = await inbox.retry('b1', 't_a3', 'follow-up', 'mobile', 'en')
    assert.equal(r.ok, true)
    assert.equal(r.noop, true)
    assert.equal(r.status, status)
  }
  assert.equal(calls.length, 0, 'noop では comment も unblock も呼ばない')

  for (const status of ['done', 'archived', 'blocked']) {
    const db = new DatabaseSync(dbPath)
    db.prepare('UPDATE tasks SET status = ? WHERE id = ?').run(status, 't_a3')
    db.close()
    await assert.rejects(
      () => inbox.retry('b1', 't_a3', '', 'mobile', 'en'),
      (e) => e.statusCode === 409 && e.code === 'TASK_STATE_LOCKED',
    )
  }
  assert.equal(calls.length, 0)

  await assert.rejects(() => inbox.retry('b1', 't_missing', ''), (e) => e.statusCode === 404 && e.code === 'TASK_NOT_FOUND')
})

