/**
 * Spec Launchpad（`apps/bridge/src/specs.js`）のテスト。SPEC §5.4 / D15④
 *
 * カンバンは**一時ディレクトリのダミー**とドライランで検証する（実ボードを汚さない）。
 * `hermes kanban create` は `runner` を差し替えて、渡された引数だけを見る。
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { findHardcodedVerification } from '../src/contracts/verify.js'
import {
  BATCH_ID_RE,
  BODY_MAX,
  CONTRACT_HEADER,
  RECOMMENDED_ROLE_RE,
  SPEC_CONTENT_MAX,
  SPEC_MTIME_SLACK_MS,
  SPEC_ARCHIVE_LINE,
  archiveSpec,
  attachRunTaskIds,
  buildTaskBody,
  buildTaskTitle,
  bodyHeadings,
  clearSpecCache,
  createSpecs,
  extractRecommendedRole,
  extractSpecStatus,
  findOpenBatchTask,
  listSpecs,
  makeRunId,
  normalizeExecutionMode,
  normalizeRecommendedRole,
  parseCreatedTask,
  parseSpec,
  partitionSpecs,
  pruneRuns,
  readRuns,
  readSpecContent,
  resolveSpecPath,
  runTaskIdsForSpec,
  runsPathFor,
  sanitizeSpecChat,
  taskStampMs,
  writeRuns,
} from '../src/specs.js'

import { SPEC } from './helpers/specFixtures.js'
import { tempDir, writeFile } from './helpers/tmpFs.js'

test('parseSpec はタイトルと `### Batch <ID>: <Title>` / `### <ID>: <Title>` を抽出する', () => {
  const parsed = parseSpec(SPEC)
  assert.equal(parsed.title, 'SPEC: Demo (SPEC-DEMO)')
  assert.equal(parsed.valid, true)
  assert.deepEqual(
    parsed.batches.map((b) => b.id),
    ['P1', 'P2'],
  )
  assert.equal(parsed.batches[0].title, 'First batch')
  assert.equal(parsed.batches[0].objective, 'do the first thing')
  assert.equal(parsed.batches[1].objective, 'do the second thing')
})

test('バッチの抜粋は次の見出しで切れ、`####` の小見出しは含む', () => {
  const [p1, p2] = parseSpec(SPEC).batches
  assert.ok(p1.section.includes('**受入条件（Verify）**'), '受入条件が抜粋に入る')
  assert.ok(!p1.section.includes('Second batch'), '次のバッチは混ざらない')
  assert.ok(p2.section.includes('keep me'), '#### の小見出しは本文に含める')
  assert.ok(!p2.section.endsWith('---'), '末尾の区切り線は落とす')
})

test('番号だけの見出し（`### 1.1 …`）はバッチとして拾わない', () => {
  assert.equal(BATCH_ID_RE.test('1.1'), false)
  assert.equal(BATCH_ID_RE.test('P3'), true)
  assert.ok(!parseSpec(SPEC).batches.some((b) => b.id === '1.1'))
})

test('同じ ID の見出しが 2 回出ても 1 件に畳む', () => {
  const text = '### T1: One\n\nbody\n\n### T1: One again\n\nbody2\n'
  assert.equal(parseSpec(text).batches.length, 1)
})

test('listSpecs は docs/SPEC*.md と直下 SPEC*.md を拾い、他の md は無視する', () => {
  const root = tempDir()
  writeFile(root, 'docs/SPEC-A.md', SPEC)
  writeFile(root, 'SPEC-B.md', '# SPEC: B\n\n### T1: alpha\n\nbody\n')
  writeFile(root, 'docs/NOTES.md', '# NOTES\n\n### P9: nope\n')
  writeFile(root, 'docs/sub/SPEC-DEEP.md', '# SPEC: deep\n\n### P1: x\n')
  const specs = listSpecs(root)
  assert.deepEqual(
    specs.map((s) => s.path).sort(),
    ['SPEC-B.md', 'docs/SPEC-A.md'],
  )
  const a = specs.find((s) => s.path === 'docs/SPEC-A.md')
  assert.equal(a.title, 'SPEC: Demo (SPEC-DEMO)')
  assert.deepEqual(
    a.batches.map((b) => b.id),
    ['P1', 'P2'],
  )
  assert.ok(Number.isFinite(a.mtime) && a.mtime > 0, 'mtime は数値')
})

test('listSpecs は存在しないディレクトリでも落ちない（空配列）', () => {
  assert.deepEqual(listSpecs(path.join(tempDir(), 'missing')), [])
})

test('バッチの無い spec は valid のまま batches 0 件、タイトルも無ければ invalid', () => {
  assert.deepEqual(parseSpec('# SPEC: only title\n\ntext\n').batches, [])
  assert.equal(parseSpec('# SPEC: only title\n').valid, true)
  assert.equal(parseSpec('no headings at all').valid, false)
})

test('buildTaskTitle / buildTaskBody は `[ID] Title` と spec・target・抜粋を入れる', () => {
  const batch = parseSpec(SPEC).batches[0]
  assert.equal(buildTaskTitle(batch), '[P1] First batch')
  const body = buildTaskBody({ specRelPath: 'docs/SPEC-A.md', repoPath: '/tmp/repo', board: 'mobile', batch })
  assert.ok(body.includes('Spec: docs/SPEC-A.md'))
  assert.ok(body.includes('Target: /tmp/repo'))
  assert.ok(body.includes('Board: mobile'))
  assert.ok(body.includes('do the first thing'))
  assert.ok(body.includes('受入条件（Verify）'))
})

test('findOpenBatchTask は未完了だけを拾う（done / archived は無視）', () => {
  const tasks = [
    { id: 't_1', title: '[P1] First batch', status: 'done' },
    { id: 't_2', title: '[P2] Second batch', status: 'blocked' },
    { id: 't_3', title: 'unrelated', status: 'ready' },
  ]
  assert.equal(findOpenBatchTask(tasks, 'P1'), null)
  assert.equal(findOpenBatchTask(tasks, 'P2').id, 't_2')
  assert.equal(findOpenBatchTask(tasks, 'P3'), null)
})

test('findOpenBatchTask は無印タスクに時刻ガードを掛け、archived は再起票できる（D91/D92）', () => {
  const specMtime = 1_700_000_000_000
  const tasks = [
    // 過去 SPEC の無印 [P1]（今の SPEC より前）
    { id: 't_old', title: '[P1] Legacy', status: 'running', createdAt: specMtime - 600_000 },
    // 今の SPEC と同時刻に起票された無印（ワーカーが直接起票したケース）
    { id: 't_new', title: '[P2] Fresh', status: 'running', createdAt: specMtime - 1000 },
    // 破棄済み: 同じバッチを再起票できる
    { id: 't_arch', title: '[P3] Dropped', status: 'archived', spec: 'docs/SPEC-DEMO.md' },
    // 別 SPEC の [P4]
    { id: 't_other', title: '[P4] Elsewhere', status: 'running', spec: 'docs/SPEC-OTHER.md' },
  ]
  assert.equal(findOpenBatchTask(tasks, 'P1', 'docs/SPEC-DEMO.md', { specMtime }), null)
  assert.equal(findOpenBatchTask(tasks, 'P2', 'docs/SPEC-DEMO.md', { specMtime }).id, 't_new')
  assert.equal(findOpenBatchTask(tasks, 'P3', 'docs/SPEC-DEMO.md', { specMtime }), null)
  assert.equal(findOpenBatchTask(tasks, 'P4', 'docs/SPEC-DEMO.md', { specMtime }), null)
  // specMtime を渡さなければ従来どおり無印を拾う（後方互換）
  assert.equal(findOpenBatchTask(tasks, 'P1', 'docs/SPEC-DEMO.md').id, 't_old')
  // 猶予の境界は >= （specMtime - 5000ms ちょうどは許可）
  assert.equal(
    findOpenBatchTask(
      [{ id: 't_edge', title: '[P5] Edge', status: 'ready', startedAt: specMtime - SPEC_MTIME_SLACK_MS }],
      'P5',
      'docs/SPEC-DEMO.md',
      { specMtime },
    ).id,
    't_edge',
  )
})

test('runTaskIdsForSpec / attachRunTaskIds は pipeline-runs.json の taskIds を SPEC ごとに集める（D91）', () => {
  const runs = [
    { id: 'run_1', specRelPath: './docs/SPEC-DEMO.md', taskIds: ['t_a', 't_b'] },
    { id: 'run_2', specRelPath: 'docs/SPEC-DEMO.md', taskIds: ['t_b', 't_c'] },
    { id: 'run_3', specRelPath: 'docs/SPEC-OTHER.md', taskIds: ['t_z'] },
    { id: 'run_4', specRelPath: null, taskIds: ['t_none'] },
  ]
  assert.deepEqual(runTaskIdsForSpec(runs, 'docs/SPEC-DEMO.md').sort(), ['t_a', 't_b', 't_c'])
  assert.deepEqual(runTaskIdsForSpec(runs, 'docs/SPEC-OTHER.md'), ['t_z'])
  assert.deepEqual(runTaskIdsForSpec(runs, 'docs/SPEC-MISSING.md'), [])
  assert.deepEqual(runTaskIdsForSpec(null, 'docs/SPEC-DEMO.md'), [])

  const attached = attachRunTaskIds(
    [{ path: 'docs/SPEC-DEMO.md' }, { path: 'docs/SPEC-OTHER.md' }],
    runs,
  )
  assert.deepEqual(attached[0].runTaskIds.sort(), ['t_a', 't_b', 't_c'])
  assert.deepEqual(attached[1].runTaskIds, ['t_z'])
  // ラン記録が無くても各要素は `runTaskIds: []` を持つ（GET /api/specs の応答契約）
  assert.deepEqual(attachRunTaskIds([{ path: 'docs/SPEC-DEMO.md' }], []), [
    { path: 'docs/SPEC-DEMO.md', runTaskIds: [] },
  ])
})

test('taskStampMs は秒 / ms / ISO を ms に揃える', () => {
  assert.equal(taskStampMs({ createdAt: 1_700_000_000_000 }), 1_700_000_000_000)
  assert.equal(taskStampMs({ createdAt: 1_700_000_000 }), 1_700_000_000_000)
  assert.equal(taskStampMs({ createdAt: '2023-11-14T22:13:20.000Z' }), 1_700_000_000_000)
  assert.equal(taskStampMs({}), 0)
})

test('resolveSpecPath はリポジトリの外を指すパスを拒否する', () => {
  const root = tempDir()
  assert.equal(resolveSpecPath(root, 'docs/SPEC-A.md'), path.join(root, 'docs/SPEC-A.md'))
  assert.throws(() => resolveSpecPath(root, '../etc/passwd'), (e) => e.code === 'SPEC_PATH_OUTSIDE')
  assert.throws(() => resolveSpecPath(root, '/abs/SPEC.md'), (e) => e.code === 'SPEC_PATH_NOT_RELATIVE')
  assert.throws(() => resolveSpecPath(root, ''), (e) => e.code === 'SPEC_PATH_REQUIRED')
})

test('parseCreatedTask は --json の出力からも `Created t_x` からも ID を取る', () => {
  assert.equal(parseCreatedTask('{"id":"t_abc","status":"ready"}').id, 't_abc')
  assert.equal(parseCreatedTask('Created t_deadbeef\n').id, 't_deadbeef')
  assert.equal(parseCreatedTask('nothing'), null)
})

test('launchSpec（ドライラン）は CLI を呼ばずに全バッチを返す', async () => {
  const root = tempDir()
  writeFile(root, 'docs/SPEC-A.md', SPEC)
  let calls = 0
  const specs = createSpecs({}, { runner: async () => ((calls += 1), { code: 0, stdout: '{}', stderr: '' }), tasks: () => [] })
  const r = await specs.launchSpec({
    repoPath: root,
    board: 'mobile',
    specRelPath: 'docs/SPEC-A.md',
    batchIds: ['P1', 'P2'],
    dryRun: true,
  })
  assert.equal(r.ok, true)
  assert.equal(r.created.length, 2)
  assert.equal(r.skipped.length, 0)
  assert.equal(calls, 0, 'ドライランでは kanban create を実行しない')
})

test('launchSpec は 2 回目に重複起票しない（未完了があるバッチは skipped）', async () => {
  const root = tempDir()
  writeFile(root, 'docs/SPEC-A.md', SPEC)
  /** @type {Array<{id: string, title: string, status: string}>} 疑似ボード */
  const boardState = []
  /** @type {string[][]} 実行された引数 */
  const calls = []
  const runner = async (args) => {
    calls.push(args)
    const title = args[4]
    const id = `t_${String(boardState.length + 1).padStart(3, '0')}`
    boardState.push({ id, title, status: 'ready', spec: 'docs/SPEC-A.md' })
    return { code: 0, stdout: JSON.stringify({ id, title, status: 'ready' }), stderr: '' }
  }
  const specs = createSpecs({}, { runner, tasks: () => boardState })

  const first = await specs.launchSpec({
    repoPath: root,
    board: 'mobile',
    specRelPath: 'docs/SPEC-A.md',
    batchIds: ['P1', 'P2'],
    assignee: 'mobile',
  })
  assert.equal(first.ok, true)
  assert.deepEqual(
    first.created.map((c) => c.id),
    ['P1', 'P2'],
  )
  assert.equal(calls.length, 2)
  assert.equal(calls[0][0], 'kanban')
  assert.equal(calls[0][2], 'mobile', '--board を渡す')
  assert.equal(calls[0][4], '[P1] First batch')
  assert.ok(calls[0].includes('--assignee'))
  assert.ok(calls[0].includes('mobile'))
  assert.ok(calls[0].includes('--json'))

  const second = await specs.launchSpec({
    repoPath: root,
    board: 'mobile',
    specRelPath: 'docs/SPEC-A.md',
    batchIds: ['P1', 'P2'],
  })
  assert.equal(second.ok, true)
  assert.equal(second.created.length, 0, '2 回目は起票しない')
  assert.deepEqual(
    second.skipped.map((s) => s.id),
    ['P1', 'P2'],
  )
  assert.equal(second.skipped[0].reason, 'exists')
  assert.equal(calls.length, 2, 'CLI 呼び出しも増えない')
})

test('launchSpec は別 SPEC の未完了同名バッチ ID（[C1] 等）でスキップしない', async () => {
  const root = tempDir()
  writeFile(root, 'docs/SPEC-B.md', '# SPEC: B\n\n### Batch P1: First of B\n\n- **目的**: Test\n')
  const boardState = [
    { id: 't_other', title: '[P1] From SPEC-A', status: 'running', spec: 'docs/SPEC-A.md' },
  ]
  const specs = createSpecs(
    {},
    {
      runner: async (args) => ({ code: 0, stdout: JSON.stringify({ id: 't_b1', title: args[4] }), stderr: '' }),
      tasks: () => boardState,
    },
  )
  const res = await specs.launchSpec({
    repoPath: root,
    board: 'mobile',
    specRelPath: 'docs/SPEC-B.md',
    batchIds: ['P1'],
  })
  assert.equal(res.ok, true)
  assert.deepEqual(res.created.map((c) => c.id), ['P1'])
  assert.equal(res.skipped.length, 0)
})

test('launchSpec は完了済み（done）だけなら起票し直す', async () => {
  const root = tempDir()
  writeFile(root, 'docs/SPEC-A.md', SPEC)
  const boardState = [{ id: 't_old', title: '[P1] First batch', status: 'done' }]
  const calls = []
  const runner = async (args) => {
    calls.push(args)
    return { code: 0, stdout: JSON.stringify({ id: 't_new', status: 'ready' }), stderr: '' }
  }
  const specs = createSpecs({}, { runner, tasks: () => boardState })
  const r = await specs.launchSpec({ repoPath: root, board: 'mobile', specRelPath: 'docs/SPEC-A.md', batchIds: ['P1'] })
  assert.equal(r.ok, true)
  assert.equal(r.created.length, 1)
  assert.equal(calls.length, 1)
})

test('launchSpec は batchIds 未指定なら全バッチ、指定ならその分だけ', async () => {
  const root = tempDir()
  writeFile(root, 'docs/SPEC-A.md', SPEC)
  const runner = async () => ({ code: 0, stdout: JSON.stringify({ id: 't_x', status: 'ready' }), stderr: '' })
  const specs = createSpecs({}, { runner, tasks: () => [] })
  const all = await specs.launchSpec({ repoPath: root, board: 'mobile', specRelPath: 'docs/SPEC-A.md' })
  assert.equal(all.created.length, 2)
  const one = await specs.launchSpec({ repoPath: root, board: 'mobile', specRelPath: 'docs/SPEC-A.md', batchIds: ['P2'] })
  assert.deepEqual(
    one.created.map((c) => c.id),
    ['P2'],
  )
})

test('不正 spec・不正ボード・存在しないファイルは ok:false で理由を返す', async () => {
  const root = tempDir()
  writeFile(root, 'docs/EMPTY.md', 'no headings at all')
  const specs = createSpecs({}, { runner: async () => ({ code: 1, stdout: '', stderr: 'boom' }), tasks: () => [] })
  const noBatch = await specs.launchSpec({ repoPath: root, board: 'mobile', specRelPath: 'docs/EMPTY.md' })
  assert.equal(noBatch.ok, false)
  assert.equal(noBatch.code, 'SPEC_BATCH_HEADING_MISSING')
  const missing = await specs.launchSpec({ repoPath: root, board: 'mobile', specRelPath: 'docs/NOPE.md' })
  assert.equal(missing.ok, false)
  assert.equal(missing.code, 'SPEC_READ_FAILED')
  assert.deepEqual(missing.params, { path: 'docs/NOPE.md' })
  const badBoard = await specs.launchSpec({ repoPath: root, board: 'bad board!', specRelPath: 'docs/EMPTY.md' })
  assert.equal(badBoard.ok, false)
  assert.equal(badBoard.code, 'BOARD_NAME_INVALID')
  const escape = await specs.launchSpec({ repoPath: root, board: 'mobile', specRelPath: '../../etc/passwd' })
  assert.equal(escape.ok, false)
})

test('kanban create が失敗したバッチは failed に入り、成功分は created に残る', async () => {
  const root = tempDir()
  writeFile(root, 'docs/SPEC-A.md', SPEC)
  let n = 0
  const runner = async () => {
    n += 1
    if (n === 1) return { code: 0, stdout: JSON.stringify({ id: 't_ok', status: 'ready' }), stderr: '' }
    return { code: 1, stdout: '', stderr: 'kanban: boom' }
  }
  const specs = createSpecs({}, { runner, tasks: () => [] })
  const r = await specs.launchSpec({ repoPath: root, board: 'mobile', specRelPath: 'docs/SPEC-A.md' })
  assert.equal(r.ok, false)
  assert.deepEqual(
    r.created.map((c) => c.id),
    ['P1'],
  )
  assert.deepEqual(
    r.failed.map((f) => f.id),
    ['P2'],
  )
  assert.match(r.error, /boom/)
})

// --- V4-2: 起票元チャットの記録（`Chat:` 行）とラン記録（`pipeline-runs.json`） ----------

test('buildTaskBody は `Batch:` の次行に `Chat:` を入れ、不正な ID は書かない', () => {
  const batch = parseSpec(SPEC).batches[0]
  const body = buildTaskBody({
    specRelPath: 'docs/SPEC-A.md',
    repoPath: '/tmp/repo',
    board: 'mobile',
    batch,
    chat: 'local-abc.def:1',
  })
  const lines = body.split('\n')
  const batchAt = lines.findIndex((l) => l.startsWith('Batch: '))
  assert.equal(lines[batchAt + 1], 'Chat: local-abc.def:1', 'Batch の直後に置く')

  const noChat = buildTaskBody({ specRelPath: 'docs/SPEC-A.md', repoPath: '/tmp/repo', board: 'mobile', batch })
  assert.equal(noChat.includes('Chat:'), false, '未指定なら行を作らない')

  assert.equal(sanitizeSpecChat('ok_id-1.2:x').length > 0, true)
  assert.equal(sanitizeSpecChat('bad id with space'), '', '空白は弾く')
  assert.equal(sanitizeSpecChat('line\nbreak'), '', '改行は弾く')
  assert.equal(sanitizeSpecChat(''), '')
})

test('launchSpec は chat を本文に載せ、ランを記録する（DI 可能）', async () => {
  const root = tempDir()
  writeFile(root, 'docs/SPEC-A.md', SPEC)
  const calls = []
  const runner = async (args) => {
    calls.push(args)
    return { code: 0, stdout: JSON.stringify({ id: `t_${calls.length}`, status: 'ready' }), stderr: '' }
  }
  const recorded = []
  const specs = createSpecs({}, { runner, tasks: () => [], recordRun: (r) => recorded.push(r), now: () => 1794800000000 })

  const r = await specs.launchSpec({
    repoPath: root,
    board: 'mobile',
    specRelPath: 'docs/SPEC-A.md',
    batchIds: ['P1', 'P2'],
    chat: 'ses_chat_1',
  })
  assert.equal(r.ok, true)
  const bodyAt = calls[0].indexOf('--body') + 1
  assert.ok(calls[0][bodyAt].includes('Chat: ses_chat_1'), '--body に Chat: 行が入る')

  assert.equal(recorded.length, 1, '1 ランだけ記録する')
  const run = recorded[0]
  assert.match(run.id, /^run_\d{8}T\d{6}_[a-z0-9]{4}$/)
  assert.equal(run.board, 'mobile')
  assert.equal(run.repoPath, root)
  assert.equal(run.specRelPath, 'docs/SPEC-A.md')
  assert.equal(run.title, 'SPEC: Demo (SPEC-DEMO)')
  assert.deepEqual(run.batchIds, ['P1', 'P2'])
  assert.deepEqual(run.taskIds, ['t_1', 't_2'], '起票したタスク ID を残す')
  assert.equal(run.originSessionId, 'ses_chat_1')
  assert.equal(run.reportedAt, null)
  assert.equal(run.createdAt, 1794800000000)
  assert.equal(r.runId, run.id)
})

test('launchSpec はドライランではランを記録しない', async () => {
  const root = tempDir()
  writeFile(root, 'docs/SPEC-A.md', SPEC)
  const recorded = []
  const specs = createSpecs({}, { runner: async () => ({ code: 0, stdout: '{}', stderr: '' }), tasks: () => [], recordRun: (r) => recorded.push(r) })
  const r = await specs.launchSpec({ repoPath: root, board: 'mobile', specRelPath: 'docs/SPEC-A.md', dryRun: true })
  assert.equal(r.created.length, 2)
  assert.equal(recorded.length, 0)
  assert.equal(r.runId, null)
})

test('既定の recordRun は review/pipeline-runs.json に書く（既存 skip 分も紐づける）', async () => {
  const root = tempDir()
  writeFile(root, 'docs/SPEC-A.md', SPEC)
  const reviewDir = path.join(root, 'plugin-data', 'hermes-pilot', 'review')
  const boardState = [{ id: 't_old', title: '[P1] First batch', status: 'blocked', spec: 'docs/SPEC-A.md' }]
  const runner = async (args) => {
    const title = args[4]
    const id = `t_${title.replace(/[^A-Za-z0-9]/g, '')}`
    boardState.push({ id, title, status: 'ready', spec: 'docs/SPEC-A.md' })
    return { code: 0, stdout: JSON.stringify({ id, status: 'ready' }), stderr: '' }
  }
  const specs = createSpecs({ reviewDir }, { runner, tasks: () => boardState })
  const r = await specs.launchSpec({
    repoPath: root,
    board: 'mobile',
    specRelPath: 'docs/SPEC-A.md',
    batchIds: ['P1', 'P2'],
    chat: 'ses_x',
  })
  assert.equal(r.ok, true)
  const runs = readRuns(path.join(reviewDir, 'pipeline-runs.json'))
  assert.equal(runs.length, 1)
  assert.equal(runsPathFor({ reviewDir }), path.join(reviewDir, 'pipeline-runs.json'))
  assert.deepEqual(
    runs[0].taskIds.sort(),
    ['t_old', ...r.created.map((c) => c.taskId)].sort(),
    '既存の紐づけ（skip）も taskIds に入れる',
  )
  assert.equal(fs.existsSync(path.join(reviewDir, 'pipeline-runs.json.tmp')), false, 'アトミック書込')
})

test('pruneRuns は 50 件上限で古い完了分から落とす（未報告は残す）', () => {
  const runs = []
  for (let i = 0; i < 60; i += 1) {
    runs.push({ id: `run_${i}`, createdAt: i, reportedAt: i < 40 ? 'reported' : null })
  }
  const kept = pruneRuns(runs, 50)
  assert.equal(kept.length, 50)
  assert.equal(kept.some((r) => r.id === 'run_0'), false, '最も古い完了分が落ちる')
  assert.equal(kept.some((r) => r.id === 'run_59'), true, '未報告は残る')
  assert.deepEqual(
    kept.map((r) => r.id),
    runs.filter((r) => kept.includes(r)).map((r) => r.id),
    '元の順序を保つ',
  )
  assert.equal(makeRunId(1794800000000).startsWith('run_202611'), true)
})

// --- Execution Mode 解析 ＆ 行動契約の注入（SPEC-PILOT-V5 §3.2 / Batch V5-1） -------------

test('listSpecs は (path, mtimeMs, size) でキャッシュし、編集・追加・削除・archiveSpec・deps 注入に正しく追従する', () => {
  const root = tempDir()
  const fileA = writeFile(root, 'docs/SPEC-CACHE-A.md', SPEC)
  clearSpecCache()

  const origReadFileSync = fs.readFileSync
  let reads = 0
  fs.readFileSync = function wrappedReadFileSync(p, ...args) {
    if (String(p) === fileA) reads += 1
    return origReadFileSync.call(this, p, ...args)
  }
  try {
    const first = listSpecs(root)
    assert.equal(first.length, 1)
    assert.equal(reads, 1, '初回はディスクから読む')

    const second = listSpecs(root)
    assert.equal(second.length, 1)
    assert.equal(reads, 1, '未変更ファイルの 2 回目はキャッシュヒットして readFileSync をスキップ')
    assert.equal(second[0].title, first[0].title)

    // 編集でサイズ・mtime が変わると再読込される
    fs.writeFileSync(fileA, `${SPEC}\n### P3: Third batch\n\n- **Objective**: third\n`, 'utf8')
    const edited = listSpecs(root)
    assert.equal(reads, 2, '編集後はキャッシュ無効化されて再読込')
    assert.deepEqual(edited[0].batches.map((b) => b.id), ['P1', 'P2', 'P3'])

    // 追加・削除を即時反映する
    const fileB = writeFile(root, 'docs/SPEC-CACHE-B.md', '# SPEC: B\n\n### B1: beta\n\nbody\n')
    assert.equal(listSpecs(root).length, 2)
    fs.unlinkSync(fileB)
    assert.equal(listSpecs(root).length, 1)

    // archiveSpec は書き込み成功後にキャッシュを無効化する
    const archived = archiveSpec(root, 'docs/SPEC-CACHE-A.md')
    assert.equal(archived.ok, true)
    assert.equal(archived.noop, false)
    const afterArchive = listSpecs(root)
    assert.equal(afterArchive[0].archived, true, 'archiveSpec 直後にキャッシュが無効化される')
    assert.equal(afterArchive[0].status, 'archived')

    // カスタム deps を渡したときはキャッシュを使わない
    let customReads = 0
    const custom = listSpecs(root, {
      read: (p) => {
        customReads += 1
        return origReadFileSync.call(fs, p, 'utf8')
      },
    })
    assert.equal(custom.length, 1)
    assert.equal(customReads, 1, 'カスタム deps 注入時はキャッシュをスキップ')
  } finally {
    fs.readFileSync = origReadFileSync
  }
})

test('readRuns は (mtimeMs, size) でキャッシュし、writeRuns で即時無効化する', () => {
  const root = tempDir()
  const runsFile = path.join(root, 'pipeline-runs.json')
  writeRuns(runsFile, [{ id: 'run_1', specRelPath: 'docs/SPEC-A.md', taskIds: ['t_1'], createdAt: 1 }])

  const origReadFileSync = fs.readFileSync
  let reads = 0
  fs.readFileSync = function wrappedReadFileSync(p, ...args) {
    if (path.resolve(String(p)) === path.resolve(runsFile)) reads += 1
    return origReadFileSync.call(this, p, ...args)
  }
  try {
    const first = readRuns(runsFile)
    assert.equal(first.length, 1)
    assert.equal(reads, 1, '初回はディスクから読む')

    const second = readRuns(runsFile)
    assert.equal(second.length, 1)
    assert.equal(reads, 1, '未変更時はキャッシュヒット')

    writeRuns(runsFile, [
      { id: 'run_1', specRelPath: 'docs/SPEC-A.md', taskIds: ['t_1'], createdAt: 1 },
      { id: 'run_2', specRelPath: 'docs/SPEC-B.md', taskIds: ['t_2'], createdAt: 2 },
    ])
    const afterWrite = readRuns(runsFile)
    assert.equal(afterWrite.length, 2, 'writeRuns 後は新しい内容を返す')
    assert.equal(reads, 2, 'writeRuns がキャッシュを無効化する')
  } finally {
    fs.readFileSync = origReadFileSync
  }
})

test('readSpecContent は parsed batches（id / section を含む）を返す', () => {
  const root = tempDir()
  writeFile(root, 'docs/SPEC-CONTENT.md', SPEC)
  const content = readSpecContent(root, 'docs/SPEC-CONTENT.md')
  assert.equal(content.ok, true)
  assert.equal(content.batchCount, 2)
  assert.ok(Array.isArray(content.batches))
  assert.deepEqual(content.batches.map((b) => b.id), ['P1', 'P2'])
  assert.ok(content.batches[0].section.includes('受入条件（Verify）'))
})

test('launchSpec: serial=false runs concurrently up to 4, wave mode runs concurrently within waves with wave barriers, and serial=true stays sequential', async () => {
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  const root = tempDir()
  writeFile(
    root,
    'docs/SPEC-POOL.md',
    `# SPEC: Pool Test

### Batch B1: One
- **Objective**: First
- **Files**:
  - \`src/f1.js\`

### Batch B2: Two
- **Objective**: Second
- **Files**:
  - \`src/f2.js\`

### Batch B3: Three
- **Objective**: Third
- **Files**:
  - \`src/f3.js\`

### Batch B4: Four
- **Objective**: Fourth
- **Files**:
  - \`src/f4.js\`

### Batch B5: Five
- **Objective**: Fifth
- **Files**:
  - \`src/f5.js\`

### Batch B6: Six
- **Objective**: Sixth
- **Files**:
  - \`src/f6.js\`
`,
  )

  // 1. serial: false -> concurrent up to 4, output in input order, no --parent.
  {
    let inFlight = 0
    let maxInFlight = 0
    const calls = []
    const runner = async (args) => {
      calls.push(args)
      inFlight += 1
      if (inFlight > maxInFlight) maxInFlight = inFlight
      try {
        const m = /^\[(B\d+)\]/.exec(args[4])
        const id = m[1]
        const num = Number(id.slice(1))
        await sleep((7 - num) * 15)
        if (id === 'B3') return { code: 1, stdout: '', stderr: 'create boom' }
        return { code: 0, stdout: JSON.stringify({ id: `t_ns_${num}`, status: 'ready' }), stderr: '' }
      } finally {
        inFlight -= 1
      }
    }
    const specs = createSpecs({}, { runner, tasks: () => [] })
    const res = await specs.launchSpec({
      repoPath: root,
      board: 'mobile',
      specRelPath: 'docs/SPEC-POOL.md',
      serial: false,
    })
    assert.ok(maxInFlight > 1, `expected concurrent non-serial launch, got maxInFlight=${maxInFlight}`)
    assert.ok(maxInFlight <= 4, `expected maxInFlight <= 4, got ${maxInFlight}`)
    assert.equal(res.ok, false)
    assert.equal(res.parallelMode, 'none')
    assert.deepEqual(
      res.created.map((c) => c.id),
      ['B1', 'B2', 'B4', 'B5', 'B6'],
    )
    assert.deepEqual(
      res.failed.map((f) => f.id),
      ['B3'],
    )
    assert.ok(calls.every((args) => !args.includes('--parent')))
  }

  // 2. parallelMode: 'wave' (maxParallel: 3) -> concurrent within each wave, barrier between waves.
  {
    let inFlight = 0
    let maxInFlight = 0
    const completedWave0 = new Set()
    const calls = []
    const runner = async (args) => {
      calls.push(args)
      const m = /^\[(B\d+)\]/.exec(args[4])
      const id = m[1]
      const num = Number(id.slice(1))
      if (num >= 4) {
        assert.equal(completedWave0.size, 3, 'wave 1 must wait for all wave 0 creates to finish')
      }
      inFlight += 1
      if (inFlight > maxInFlight) maxInFlight = inFlight
      try {
        await sleep((7 - num) * 15)
        if (num <= 3) completedWave0.add(id)
        return { code: 0, stdout: JSON.stringify({ id: `t_w_${num}`, status: 'ready' }), stderr: '' }
      } finally {
        inFlight -= 1
      }
    }
    const specs = createSpecs({}, { runner, tasks: () => [] })
    const res = await specs.launchSpec({
      repoPath: root,
      board: 'mobile',
      specRelPath: 'docs/SPEC-POOL.md',
      parallelMode: 'wave',
      maxParallel: 3,
    })
    assert.equal(res.ok, true)
    assert.equal(res.parallelMode, 'wave')
    assert.equal(maxInFlight, 3, `expected wave concurrency of 3, got ${maxInFlight}`)
    assert.deepEqual(
      res.created.map((c) => ({ id: c.id, wave: c.wave })),
      [
        { id: 'B1', wave: 0 },
        { id: 'B2', wave: 0 },
        { id: 'B3', wave: 0 },
        { id: 'B4', wave: 1 },
        { id: 'B5', wave: 1 },
        { id: 'B6', wave: 1 },
      ],
    )
    // Wave 0 batches have no --parent; Wave 1 batches chain to B3 (t_w_3).
    for (let i = 0; i < 3; i += 1) assert.equal(calls[i].includes('--parent'), false)
    for (let i = 3; i < 6; i += 1) {
      const parentIdx = calls[i].indexOf('--parent')
      assert.ok(parentIdx > -1)
      assert.equal(calls[i][parentIdx + 1], 't_w_3')
    }
  }

  // 3. serial: true (default) -> strictly sequential (maxInFlight === 1) with --parent chaining.
  {
    let inFlight = 0
    let maxInFlight = 0
    const calls = []
    const runner = async (args) => {
      calls.push(args)
      inFlight += 1
      if (inFlight > maxInFlight) maxInFlight = inFlight
      try {
        const m = /^\[(B\d+)\]/.exec(args[4])
        const num = Number(m[1].slice(1))
        await sleep(10)
        return { code: 0, stdout: JSON.stringify({ id: `t_s_${num}`, status: 'ready' }), stderr: '' }
      } finally {
        inFlight -= 1
      }
    }
    const specs = createSpecs({}, { runner, tasks: () => [] })
    const res = await specs.launchSpec({
      repoPath: root,
      board: 'mobile',
      specRelPath: 'docs/SPEC-POOL.md',
      batchIds: ['B1', 'B2', 'B3'],
    })
    assert.equal(res.ok, true)
    assert.equal(res.parallelMode, 'serial')
    assert.equal(maxInFlight, 1, 'serial mode must stay strictly sequential')
    assert.equal(calls[0].includes('--parent'), false)
    assert.equal(calls[1][calls[1].indexOf('--parent') + 1], 't_s_1')
    assert.equal(calls[2][calls[2].indexOf('--parent') + 1], 't_s_2')
  }
})

test('resolveSpecPath / readSpecContent / listSpecs / launchSpec はリポジトリ外への symlink を拒否し内部 symlink は許可する', async () => {
  const root = tempDir()
  const outside = tempDir()
  const externalSpec = writeFile(outside, 'SPEC-SECRET.md', '# SECRET SPEC\n\n### X1: leak\n\nsecret body\n')
  const externalDir = path.join(outside, 'ext-docs')
  fs.mkdirSync(externalDir, { recursive: true })
  writeFile(externalDir, 'SPEC-DIR-SECRET.md', '# DIR SECRET\n\n### X2: dir leak\n')

  // Normal spec and valid internal symlink
  const realInside = writeFile(root, 'SPEC-REAL.md', '# SPEC: Real\n\n### R1: real batch\n\ninside\n')
  fs.mkdirSync(path.join(root, 'docs'), { recursive: true })
  fs.symlinkSync(realInside, path.join(root, 'docs/SPEC-INSIDE-LINK.md'))

  // External file symlink, external dir symlink, and dangling symlinks
  fs.symlinkSync(externalSpec, path.join(root, 'docs/SPEC-OUTSIDE-LINK.md'))
  fs.symlinkSync(externalDir, path.join(root, 'docs/ext'))
  fs.symlinkSync(path.join(outside, 'missing-outside.md'), path.join(root, 'docs/SPEC-DANGLING-OUT.md'))
  fs.symlinkSync(path.join(root, 'docs/missing-inside.md'), path.join(root, 'docs/SPEC-DANGLING-IN.md'))

  // resolveSpecPath rejects external file symlink, external dir symlink (existing & missing), and dangling external symlink
  assert.throws(() => resolveSpecPath(root, 'docs/SPEC-OUTSIDE-LINK.md'), (e) => e.code === 'SPEC_PATH_OUTSIDE' && e.statusCode === 400)
  assert.throws(() => resolveSpecPath(root, 'docs/ext/SPEC-DIR-SECRET.md'), (e) => e.code === 'SPEC_PATH_OUTSIDE' && e.statusCode === 400)
  assert.throws(() => resolveSpecPath(root, 'docs/ext/SPEC-MISSING.md'), (e) => e.code === 'SPEC_PATH_OUTSIDE' && e.statusCode === 400)
  assert.throws(() => resolveSpecPath(root, 'docs/SPEC-DANGLING-OUT.md'), (e) => e.code === 'SPEC_PATH_OUTSIDE' && e.statusCode === 400)

  // Valid internal symlink is allowed
  assert.equal(resolveSpecPath(root, 'docs/SPEC-INSIDE-LINK.md'), path.join(root, 'docs/SPEC-INSIDE-LINK.md'))
  const insideContent = readSpecContent(root, 'docs/SPEC-INSIDE-LINK.md')
  assert.equal(insideContent.ok, true)
  assert.equal(insideContent.title, 'SPEC: Real')

  // readSpecContent rejects external symlinks with 400, preserves 404 for missing regular files & dangling internal symlink
  assert.throws(() => readSpecContent(root, 'docs/SPEC-OUTSIDE-LINK.md'), (e) => e.code === 'SPEC_PATH_OUTSIDE' && e.statusCode === 400)
  assert.throws(() => readSpecContent(root, 'docs/ext/SPEC-DIR-SECRET.md'), (e) => e.code === 'SPEC_PATH_OUTSIDE' && e.statusCode === 400)
  assert.throws(() => readSpecContent(root, 'docs/SPEC-NONEXISTENT.md'), (e) => e.code === 'SPEC_READ_FAILED' && e.statusCode === 404)
  assert.throws(() => readSpecContent(root, 'docs/SPEC-DANGLING-IN.md'), (e) => e.code === 'SPEC_READ_FAILED' && e.statusCode === 404)

  // listSpecs skips external symlinks and dangling symlinks, keeps valid internal specs
  const listed = listSpecs(root).map((s) => s.path).sort()
  assert.deepEqual(listed, ['SPEC-REAL.md', 'docs/SPEC-INSIDE-LINK.md'])

  // Symlinked docs directory pointing outside is skipped by listSpecs
  const repoWithSymDocs = tempDir()
  fs.symlinkSync(externalDir, path.join(repoWithSymDocs, 'docs'))
  assert.deepEqual(listSpecs(repoWithSymDocs), [])

  // launchSpec rejects external symlink with SPEC_PATH_OUTSIDE
  const specs = createSpecs({}, { runner: async () => ({ code: 0, stdout: '{}', stderr: '' }), tasks: () => [] })
  const launched = await specs.launchSpec({ repoPath: root, board: 'mobile', specRelPath: 'docs/SPEC-OUTSIDE-LINK.md', dryRun: true })
  assert.equal(launched.ok, false)
  assert.equal(launched.code, 'SPEC_PATH_OUTSIDE')

  // Repo root itself reached through a symlinked parent works normally
  const aliasParent = tempDir()
  const repoAlias = path.join(aliasParent, 'repo-link')
  fs.symlinkSync(root, repoAlias)
  assert.equal(resolveSpecPath(repoAlias, 'SPEC-REAL.md'), path.join(repoAlias, 'SPEC-REAL.md'))
  assert.equal(readSpecContent(repoAlias, 'SPEC-REAL.md').title, 'SPEC: Real')
  assert.throws(() => readSpecContent(repoAlias, 'docs/SPEC-OUTSIDE-LINK.md'), (e) => e.code === 'SPEC_PATH_OUTSIDE')
})




