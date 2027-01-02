import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { createGitInfo } from '../src/gitinfo.js'
import { run as cliRun } from '../src/lib/cli.js'

/** ひらがな・カタカナ・漢字・全角形（`reason` は英語のみ・SPEC-EN-ZERO-LEAK D74）。 */
const CJK = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff01-\uff60]/

/** 一時的な git リポジトリと history.jsonl を作る。 */
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hm-git-'))
  const repo = path.join(root, 'repo')
  fs.mkdirSync(repo)
  const run = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' })
  run('init', '-q', '-b', 'main')
  run('config', 'user.email', 't@example.com')
  run('config', 'user.name', 'T')
  fs.writeFileSync(path.join(repo, 'a.txt'), 'one\ntwo\n')
  run('add', '-A')
  run('commit', '-q', '-m', 'first')
  fs.writeFileSync(path.join(repo, 'a.txt'), 'one\ntwo\nthree\nfour\n')
  fs.writeFileSync(path.join(repo, 'b.txt'), 'new\n')
  run('add', '-A')
  run('commit', '-q', '-m', 'feat: add lines')
  const head = run('rev-parse', '--short', 'HEAD').trim()

  const history = path.join(root, 'history.jsonl')
  const rows = [
    { event: 'start', task_id: 't_1' },
    {
      event: 'done',
      task_id: 't_1',
      metadata: {
        git: { repo, branch: 'main', head, dirty: false, changed_count: 0 },
        session_anchor: { chat_id: '123', message_id: '456', session_id: 'sess-1' },
        changed_files: ['a.txt', 'b.txt'],
      },
    },
  ]
  fs.writeFileSync(history, rows.map((r) => JSON.stringify(r)).join('\n') + '\n')
  return { root, repo, head, history }
}

test('履歴から head/branch/サマリを引ける', async () => {
  const { history } = fixture()
  const gi = createGitInfo({ home: '/nonexistent', sopHistory: history })
  const info = await gi.forTask('t_1')
  assert.equal(info.head.length >= 7, true)
  assert.equal(info.branch, 'main')
  assert.equal(info.subject, 'feat: add lines')
  assert.equal(info.dirty, false)
})

test('履歴に無いタスクは null（推測で埋めない）', async () => {
  const { history } = fixture()
  const gi = createGitInfo({ home: '/nonexistent', sopHistory: history })
  assert.equal(await gi.forTask('t_unknown'), null)
})

test('diffSummary はファイル毎の +add −del と合計を返す', async () => {
  const { history } = fixture()
  const gi = createGitInfo({ home: '/nonexistent', sopHistory: history })
  const d = await gi.diffSummary('t_1')
  assert.equal(d.ok, true)
  assert.equal(d.subject, 'feat: add lines')
  const a = d.files.find((f) => f.path === 'a.txt')
  const b = d.files.find((f) => f.path === 'b.txt')
  assert.equal(a.add, 2)
  assert.equal(a.del, 0)
  assert.equal(b.add, 1)
  assert.equal(d.total.add, 3)
  assert.equal(d.total.del, 0)
})

test('diffSummary は git 記録が無いタスクで理由を返す', async () => {
  const { history } = fixture()
  const gi = createGitInfo({ home: '/nonexistent', sopHistory: history })
  const d = await gi.diffSummary('t_none')
  assert.equal(d.ok, false)
  assert.match(d.reason, /no Git record/i)
  assert.equal(CJK.test(d.reason), false, `reason が英語になっていません: ${d.reason}`)
})

test('filePatch はコミットに含まれるファイルだけ返す', async () => {
  const { history } = fixture()
  const gi = createGitInfo({ home: '/nonexistent', sopHistory: history })
  const ok = await gi.filePatch('t_1', 'b.txt')
  assert.equal(ok.ok, true)
  assert.match(ok.text, /\+new/)
  const ng = await gi.filePatch('t_1', 'package.json')
  assert.equal(ng.ok, false)
  assert.match(ng.reason, /not part of this commit/i)
  assert.equal(CJK.test(ng.reason), false, `reason が英語になっていません: ${ng.reason}`)
})

test('filePatch はパストラバーサルを拒否する', async () => {
  const { history } = fixture()
  const gi = createGitInfo({ home: '/nonexistent', sopHistory: history })
  for (const bad of ['../../etc/passwd', '/etc/passwd', '--upload-pack=/bin/sh']) {
    const r = await gi.filePatch('t_1', bad)
    assert.equal(r.ok, false, bad)
  }
})

test('Kanban ネイティブ解決: branch / grep=<taskId> / 明示 SHA で解決し、無関係 HEAD は推測しない', async () => {
  const { root, repo } = fixture()
  try {
    const run = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' })
    // t_branch 用ブランチにコミットを作る
    run('checkout', '-q', '-b', 'feat/t-branch')
    fs.writeFileSync(path.join(repo, 'c.txt'), 'branch-work\n')
    run('add', '-A')
    run('commit', '-q', '-m', 'feat: branch commit')
    const branchHead = run('rev-parse', '--short', 'HEAD').trim()

    // t_grep123 用コミットをメッセージに ID 付きで作る
    run('checkout', '-q', 'main')
    fs.writeFileSync(path.join(repo, 'd.txt'), 'grep-work\n')
    run('add', '-A')
    run('commit', '-q', '-m', 'fix(t_grep123): resolve by task id grep')
    const grepHead = run('rev-parse', '--short', 'HEAD').trim()

    // main 上に別コミットを作り result 中の明示 SHA で参照できるようにする
    fs.writeFileSync(path.join(repo, 'e.txt'), 'sha-work\n')
    run('add', '-A')
    run('commit', '-q', '-m', 'chore: explicit sha commit')
    const shaHead = run('rev-parse', '--short', 'HEAD').trim()

    const tasks = {
      t_branch: { id: 't_branch', status: 'done', branch: 'feat/t-branch', workspace: repo },
      t_grep123: { id: 't_grep123', status: 'done', branch: '', result: 'done', workspace: '' },
      t_sha: { id: 't_sha', status: 'done', branch: '', result: `Committed at commit ${shaHead}`, workspace: repo },
      t_miss: { id: 't_miss', status: 'done', branch: '', result: 'unrelated text without commit', workspace: repo },
    }
    const gi = createGitInfo(
      { home: root, sopHistory: path.join(root, 'missing-history.jsonl') },
      {
        kanban: {
          boards: () => [{ slug: 'my-app', archived: false, workdir: repo }],
          task: (_board, id) => {
            if (!tasks[id]) throw new Error('TASK_NOT_FOUND')
            return tasks[id]
          },
        },
      },
    )

    const bInfo = await gi.forTask('t_branch', { board: 'my-app' })
    assert.equal(bInfo.head, branchHead)
    assert.equal(bInfo.branch, 'feat/t-branch')

    const gInfo = await gi.forTask('t_grep123')
    assert.equal(gInfo.head, grepHead)
    assert.match(gInfo.subject, /t_grep123/)

    const sInfo = await gi.forTask('t_sha', { board: 'my-app' })
    assert.equal(sInfo.head, shaHead)
    const sDiff = await gi.diffSummary('t_sha', { board: 'my-app' })
    assert.equal(sDiff.ok, true)
    assert.ok(sDiff.files.some((f) => f.path === 'e.txt'))

    // 無関係なタスクには HEAD を当てない
    assert.equal(await gi.forTask('t_miss', { board: 'my-app' }), null)
    const missDiff = await gi.diffSummary('t_miss', { board: 'my-app' })
    assert.equal(missDiff.ok, false)
    assert.equal(missDiff.code, 'NO_GIT_RECORD')
    assert.equal(CJK.test(missDiff.reason), false)
    assert.equal(/kanban-sop/i.test(missDiff.reason), false)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('履歴の dirty:true は実ツリーがクリーン化または別 HEAD へ進んだら自動で落ちる', async () => {
  const { root, repo, head } = fixture()
  try {
    const run = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' })
    const history = path.join(root, 'dirty-history.jsonl')
    const writeHist = (rows) =>
      fs.writeFileSync(history, rows.map((r) => JSON.stringify(r)).join('\n') + '\n')

    writeHist([
      {
        event: 'done',
        task_id: 't_dirty_head',
        metadata: { git: { repo, branch: 'main', head, dirty: true, changed_count: 3 } },
      },
      {
        event: 'done',
        task_id: 't_dirty_nohead',
        metadata: { git: { repo, branch: 'main', head: '', dirty: true, changed_count: 2 } },
      },
    ])

    // 1) 現 HEAD 上で実際に未コミット変更がある間だけ dirty: true
    fs.writeFileSync(path.join(repo, 'wip.txt'), 'uncommitted\n')
    const giDirty = createGitInfo({ home: root, sopHistory: history })
    const d1 = await giDirty.forTask('t_dirty_head')
    assert.equal(d1.dirty, true)
    assert.equal(d1.changedCount, 3)
    assert.equal((await giDirty.diffSummary('t_dirty_head')).dirty, true)
    assert.equal((await giDirty.forTask('t_dirty_nohead')).dirty, true)

    // 2) コミットしてクリーンになり HEAD が進むと dirty / changedCount ともに落ちる
    run('add', '-A')
    run('commit', '-q', '-m', 'chore: commit wip')
    const giClean = createGitInfo({ home: root, sopHistory: history })
    const d2 = await giClean.forTask('t_dirty_head')
    assert.equal(d2.dirty, false)
    assert.equal(d2.changedCount, 0)
    assert.equal((await giClean.diffSummary('t_dirty_head')).dirty, false)
    assert.equal((await giClean.forTask('t_dirty_nohead')).dirty, false)

    // 3) 別コミット（新 HEAD）上で新たに未コミットファイルができても旧コミットのタスクは dirty に戻らない
    fs.writeFileSync(path.join(repo, 'later-wip.txt'), 'later work\n')
    const giLater = createGitInfo({ home: root, sopHistory: history })
    const d3 = await giLater.forTask('t_dirty_head')
    assert.equal(d3.dirty, false)
    assert.equal(d3.changedCount, 0)
    assert.equal((await giLater.diffSummary('t_dirty_head')).dirty, false)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('forTasks は history/branch/SHA/grep/別リポ/空リポ/未一致を厳密に一致させ、repo あたり git log を最大 1 回・HEAD 不変時は 0 回に抑える', async () => {
  const { root, repo, history } = fixture()
  try {
    const runGit = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' })

    // branch 用コミット
    runGit(repo, 'checkout', '-q', '-b', 'feat/batch-br')
    fs.writeFileSync(path.join(repo, 'br.txt'), 'branch\n')
    runGit(repo, 'add', '-A')
    runGit(repo, 'commit', '-q', '-m', 'feat: batch branch')
    const branchHead = runGit(repo, 'rev-parse', '--short', 'HEAD').trim()

    // main に戻して grep 用コミット 2 件と明示 SHA 用コミット 1 件を作成
    runGit(repo, 'checkout', '-q', 'main')
    fs.writeFileSync(path.join(repo, 'g1.txt'), 'g1\n')
    runGit(repo, 'add', '-A')
    runGit(repo, 'commit', '-q', '-m', 'fix(t_grep_a): older commit for a')
    fs.writeFileSync(path.join(repo, 'g1b.txt'), 'g1b\n')
    runGit(repo, 'add', '-A')
    runGit(repo, 'commit', '-q', '-m', 'fix(t_grep_a): newest commit for a')
    const grepAHead = runGit(repo, 'rev-parse', '--short', 'HEAD').trim()

    fs.writeFileSync(path.join(repo, 'g2.txt'), 'g2\n')
    runGit(repo, 'add', '-A')
    runGit(repo, 'commit', '-q', '-m', 'feat: resolve t_grep_b in body')
    const grepBHead = runGit(repo, 'rev-parse', '--short', 'HEAD').trim()

    fs.writeFileSync(path.join(repo, 'sha.txt'), 'sha\n')
    runGit(repo, 'add', '-A')
    runGit(repo, 'commit', '-q', '-m', 'chore: explicit sha target')
    const shaHead = runGit(repo, 'rev-parse', '--short', 'HEAD').trim()

    // 別リポジトリ（task.workspace 経由）
    const repo2 = path.join(root, 'repo2')
    fs.mkdirSync(repo2)
    runGit(repo2, 'init', '-q', '-b', 'main')
    runGit(repo2, 'config', 'user.email', 't@example.com')
    runGit(repo2, 'config', 'user.name', 'T')
    fs.writeFileSync(path.join(repo2, 'r2.txt'), 'r2\n')
    runGit(repo2, 'add', '-A')
    runGit(repo2, 'commit', '-q', '-m', 'feat(t_repo2): separate workspace commit')
    const repo2Head = runGit(repo2, 'rev-parse', '--short', 'HEAD').trim()

    // 空リポジトリ（unborn HEAD）
    const emptyRepo = path.join(root, 'empty-repo')
    fs.mkdirSync(emptyRepo)
    runGit(emptyRepo, 'init', '-q', '-b', 'main')

    const calls = []
    let now = 1_700_000_000_000
    let boardsCalled = 0
    const gi = createGitInfo(
      { home: root, sopHistory: history },
      {
        kanban: {
          boards: () => {
            boardsCalled += 1
            throw new Error('kanban.boards() must not be called when boardWorkdir exists')
          },
          boardWorkdir: (slug) => (slug === 'my-app' ? repo : null),
          task: () => null,
        },
        run: (bin, args, opts) => {
          calls.push({ bin, args })
          return cliRun(bin, args, opts)
        },
        now: () => now,
      },
    )

    const tasks = [
      { id: 't_1', status: 'done', branch: '', result: '', workspace: '' },
      { id: 't_branch', status: 'done', branch: 'feat/batch-br', result: '', workspace: repo },
      { id: 't_sha', status: 'done', branch: '', result: `Done at commit ${shaHead}`, workspace: repo },
      { id: 't_grep_a', status: 'done', branch: '', result: '', workspace: '' },
      { id: 't_grep_b', status: 'done', branch: '', result: '', workspace: repo },
      { id: 't_miss', status: 'done', branch: '', result: 'no sha here', workspace: repo },
      { id: 't_repo2', status: 'done', branch: '', result: '', workspace: repo2 },
      { id: 't_empty', status: 'done', branch: '', result: '', workspace: emptyRepo },
      { id: '-t_dash', status: 'done', branch: '', result: '', workspace: repo },
      { id: 't_ready', status: 'ready', branch: '', result: '', workspace: repo },
    ]

    const batch = await gi.forTasks(tasks, { board: 'my-app' })
    assert.equal(boardsCalled, 0)

    // 1. history.jsonl
    assert.equal(batch.get('t_1').git.subject, 'feat: add lines')
    assert.equal(batch.get('t_1').anchor.message_id, '456')
    // 2. branch
    assert.equal(batch.get('t_branch').git.head, branchHead)
    assert.equal(batch.get('t_branch').git.branch, 'feat/batch-br')
    assert.equal(batch.get('t_branch').git.subject, 'feat: batch branch')
    // 3. explicit SHA
    assert.equal(batch.get('t_sha').git.head, shaHead)
    assert.equal(batch.get('t_sha').git.subject, 'chore: explicit sha target')
    // 4. grep (newest commit wins)
    assert.equal(batch.get('t_grep_a').git.head, grepAHead)
    assert.equal(batch.get('t_grep_a').git.subject, 'fix(t_grep_a): newest commit for a')
    assert.equal(batch.get('t_grep_b').git.head, grepBHead)
    assert.equal(batch.get('t_grep_b').git.subject, 'feat: resolve t_grep_b in body')
    // 5. separate repo via task.workspace
    assert.equal(batch.get('t_repo2').git.repo, repo2)
    assert.equal(batch.get('t_repo2').git.head, repo2Head)
    assert.equal(batch.get('t_repo2').git.subject, 'feat(t_repo2): separate workspace commit')
    // 6. unmatched / empty repo / invalid dash ID / ready task -> null
    assert.equal(batch.get('t_miss').git, null)
    assert.equal(batch.get('t_empty').git, null)
    assert.equal(batch.get('-t_dash').git, null)
    assert.equal(batch.get('t_ready').git, null)

    // git log --grep は repo ごとに最大 1 回、空リポは 0 回
    const grepLogsFor = (r) => calls.filter((c) => c.args[1] === r && c.args[2] === 'log' && c.args.includes('--fixed-strings'))
    assert.equal(grepLogsFor(repo).length, 1)
    assert.equal(grepLogsFor(repo2).length, 1)
    assert.equal(grepLogsFor(emptyRepo).length, 0)
    // grep で解決したタスクは %s で subjectCache が温まるため、追加の subject git log を呼ばない
    const subjectLogsForGrep = calls.filter(
      (c) =>
        c.args[2] === 'log' &&
        c.args.includes('--format=%s') &&
        (c.args.includes(grepAHead) || c.args.includes(grepBHead) || c.args.includes(repo2Head)),
    )
    assert.equal(subjectLogsForGrep.length, 0)

    // forTask との完全一致を別インスタンスで検証
    const giSingle = createGitInfo(
      { home: root, sopHistory: history },
      { kanban: { boardWorkdir: (slug) => (slug === 'my-app' ? repo : null) } },
    )
    for (const t of tasks) {
      const single = await giSingle.forTask(t.id, { board: 'my-app', task: t })
      assert.deepEqual(batch.get(t.id).git, single, `parity mismatch for ${t.id}`)
    }

    // RESOLVED_TTL_MS(30s) と REPO_STATE_TTL_MS(5s) を超過しても HEAD 不変なら git log は 0 回
    calls.length = 0
    now += 35_000
    const batchAfterExpiry = await gi.forTasks(tasks, { board: 'my-app' })
    assert.equal(
      calls.filter((c) => c.args[2] === 'log' && c.args.includes('--fixed-strings')).length,
      0,
    )
    assert.equal(batchAfterExpiry.get('t_grep_a').git.head, grepAHead)
    assert.equal(batchAfterExpiry.get('t_miss').git, null)

    // 新しいコミットで HEAD が進めば t_miss を再検出する
    fs.writeFileSync(path.join(repo, 'miss-now-found.txt'), 'found\n')
    runGit(repo, 'add', '-A')
    runGit(repo, 'commit', '-q', '-m', 'feat(t_miss): landed later')
    const newMissHead = runGit(repo, 'rev-parse', '--short', 'HEAD').trim()
    calls.length = 0
    now += 35_000
    const batchAfterCommit = await gi.forTasks(tasks, { board: 'my-app' })
    assert.equal(batchAfterCommit.get('t_miss').git.head, newMissHead)
    assert.equal(batchAfterCommit.get('t_miss').git.subject, 'feat(t_miss): landed later')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('forTasks はバッチ git log 失敗時に単発 grep へフォールバックし、hasComments のキャッシュバイパスを維持する', async () => {
  const { root, repo } = fixture()
  try {
    const runGit = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' })
    fs.writeFileSync(path.join(repo, 'f1.txt'), 'f1\n')
    runGit('add', '-A')
    runGit('commit', '-q', '-m', 'fix(t_fb1): fallback commit')
    const fbHead = runGit('rev-parse', '--short', 'HEAD').trim()

    fs.writeFileSync(path.join(repo, 'c1.txt'), 'c1\n')
    runGit('add', '-A')
    runGit('commit', '-q', '-m', 'chore: mentioned only in comments')
    const commentHead = runGit('rev-parse', '--short', 'HEAD').trim()

    let batchAttempts = 0
    let fallbackAttempts = 0
    const gi = createGitInfo(
      { home: root, sopHistory: path.join(root, 'missing-history.jsonl') },
      {
        kanban: { boardWorkdir: () => repo },
        run: (bin, args, opts) => {
          if (args.includes('--format=%h%x1f%s%x1f%B%x1e')) {
            batchAttempts += 1
            return Promise.resolve({ ok: false, code: null, stdout: '', stderr: 'maxBuffer exceeded', timedOut: false, bin, args })
          }
          if (args.includes('--format=%h%x1f%s')) {
            fallbackAttempts += 1
          }
          return cliRun(bin, args, opts)
        },
      },
    )

    const first = await gi.forTasks(
      [
        { id: 't_fb1', status: 'done', branch: '', result: '', workspace: repo },
        { id: 't_comment', status: 'done', branch: '', result: '', workspace: repo },
      ],
      { board: 'my-app' },
    )
    assert.equal(batchAttempts, 1)
    assert.equal(fallbackAttempts, 2)
    assert.equal(first.get('t_fb1').git.head, fbHead)
    assert.equal(first.get('t_fb1').git.subject, 'fix(t_fb1): fallback commit')
    assert.equal(first.get('t_comment').git, null)

    // 詳細リクエストでコメント付きタスクが渡されたら null キャッシュをバイパスして明示 SHA を解決する
    const detailResolved = await gi.forTask('t_comment', {
      board: 'my-app',
      task: {
        id: 't_comment',
        status: 'done',
        branch: '',
        result: '',
        workspace: repo,
        comments: [{ body: `Verified commit ${commentHead}` }],
      },
    })
    assert.equal(detailResolved.head, commentHead)
    assert.equal(detailResolved.subject, 'chore: mentioned only in comments')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('filePatch は既定 200 行で切り詰め、full: true で全文展開する', async () => {
  const { root, repo, history } = fixture()
  try {
    const runGit = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' })
    const big = Array.from({ length: 260 }, (_, i) => `const line_${i + 1} = ${i + 1}`).join('\n') + '\n'
    fs.writeFileSync(path.join(repo, 'large.js'), big)
    runGit('add', '-A')
    runGit('commit', '-q', '-m', 'feat: add large file')
    const head = runGit('rev-parse', '--short', 'HEAD').trim()
    fs.appendFileSync(
      history,
      JSON.stringify({
        event: 'done',
        task_id: 't_large',
        metadata: {
          git: { repo, branch: 'feat/large-diff', head, dirty: false, changed_count: 0 },
          changed_files: ['large.js'],
        },
      }) + '\n',
    )

    const gi = createGitInfo({ home: '/nonexistent', sopHistory: history })
    const clipped = await gi.filePatch('t_large', 'large.js')
    assert.equal(clipped.ok, true)
    assert.equal(clipped.truncated, true)
    assert.equal(clipped.full, false)
    assert.equal(clipped.text.split('\n').length <= 200, true)

    const expanded = await gi.filePatch('t_large', 'large.js', { full: true })
    assert.equal(expanded.ok, true)
    assert.equal(expanded.truncated, false)
    assert.equal(expanded.full, true)
    assert.match(expanded.text, /const line_260 = 260/)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('createPullRequest は配列引数で git push と gh pr create を実行し、PR URL と各種エラーを返す', async () => {
  const { root, repo, history } = fixture()
  try {
    const calls = []
    let ghResponse = { ok: true, code: 0, stdout: 'https://github.com/org/repo/pull/99\n', stderr: '', timedOut: false, bin: 'gh', args: [] }
    let pushResponse = { ok: true, code: 0, stdout: '', stderr: '', timedOut: false, bin: 'git', args: [] }

    const gi = createGitInfo(
      { home: '/nonexistent', sopHistory: history },
      {
        run: async (bin, args, opts) => {
          calls.push({ bin, args, opts })
          if (bin === 'git' && args.includes('push')) return pushResponse
          if (bin === 'gh') return ghResponse
          return cliRun(bin, args, opts)
        },
      },
    )

    const ok = await gi.createPullRequest('t_1', {
      branch: 'feat/diff-pr',
      title: 'Add diff viewer',
      body: 'Implements colored diffs and PR actions',
    })
    assert.equal(ok.ok, true)
    assert.equal(ok.url, 'https://github.com/org/repo/pull/99')
    assert.equal(ok.branch, 'feat/diff-pr')
    const pushCall = calls.find((c) => c.bin === 'git' && c.args.includes('push'))
    assert.deepEqual(pushCall.args, ['-C', repo, 'push', '-u', 'origin', 'feat/diff-pr'])
    const ghCall = calls.find((c) => c.bin === 'gh')
    assert.deepEqual(ghCall.args, [
      'pr',
      'create',
      '--head',
      'feat/diff-pr',
      '--title',
      'Add diff viewer',
      '--body',
      'Implements colored diffs and PR actions',
    ])

    // 不正ブランチ名は拒否
    const badBranch = await gi.createPullRequest('t_1', { branch: '--upload-pack=evil' })
    assert.equal(badBranch.ok, false)
    assert.equal(badBranch.code, 'PR_BRANCH_REQUIRED')

    // gh 未インストール
    ghResponse = { ok: false, code: null, stdout: '', stderr: 'spawn gh ENOENT', timedOut: false, bin: 'gh', args: [] }
    const missing = await gi.createPullRequest('t_1', { branch: 'feat/diff-pr', title: 'Test' })
    assert.equal(missing.ok, false)
    assert.equal(missing.code, 'GH_CLI_MISSING')

    // gh 未認証
    ghResponse = { ok: false, code: 1, stdout: '', stderr: 'To get started with GitHub CLI, please run: gh auth login', timedOut: false, bin: 'gh', args: [] }
    const unauth = await gi.createPullRequest('t_1', { branch: 'feat/diff-pr', title: 'Test' })
    assert.equal(unauth.ok, false)
    assert.equal(unauth.code, 'GH_AUTH_REQUIRED')

    // git push 失敗
    pushResponse = { ok: false, code: 1, stdout: '', stderr: 'rejected non-fast-forward', timedOut: false, bin: 'git', args: [] }
    const pushErr = await gi.createPullRequest('t_1', { branch: 'feat/diff-pr', title: 'Test' })
    assert.equal(pushErr.ok, false)
    assert.equal(pushErr.code, 'GIT_PUSH_FAILED')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

