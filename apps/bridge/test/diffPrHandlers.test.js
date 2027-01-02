/**
 * Handler tests for `GET /api/boards/:board/tasks/:id/diff?file=...&full=1`
 * and `POST /api/boards/:board/tasks/:id/pr` in `api-boards.js`.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createBoardsApi } from '../src/server/api-boards.js'
import { runPullRequestFlow } from '../src/git-pr.js'
import { langOf, sendError, sendFailure, sendJson } from '../src/http/respond.js'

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

test('GET /api/boards/:board/tasks/:id/diff passes full=1 to gitinfo.filePatch', async () => {
  const calls = []
  const api = createBoardsApi({
    cfg: { rate: { maxWrites: 100, windowMs: 60_000 } },
    auth: { audit: () => {} },
    gitinfo: {
      filePatch: async (id, file, opts) => {
        calls.push({ id, file, opts })
        return { ok: true, path: file, text: '+ok\n', lines: 1, truncated: false, full: Boolean(opts?.full) }
      },
      diffSummary: async () => ({ ok: true, files: [], total: { add: 0, del: 0 } }),
    },
    sendJson,
    sendError,
    sendFailure,
    readJson: async (req) => req._body ?? {},
    langOf,
    writeAllowed: () => true,
  })

  const runDiff = async (query) => {
    const url = new URL(`http://127.0.0.1/api/boards/mobile/tasks/t_1/diff${query}`)
    const seg = url.pathname.split('/').filter(Boolean)
    const res = mockRes()
    await api.handleBoards({ method: 'GET', headers: {} }, res, url, seg)
    return res
  }

  const r1 = await runDiff('?file=src/a.js')
  assert.equal(r1.status, 200)
  assert.equal(calls[0].opts.full, false)

  const r2 = await runDiff('?file=src/a.js&full=1')
  assert.equal(r2.status, 200)
  assert.equal(calls[1].opts.full, true)
  assert.equal(r2.json().full, true)
})

test('POST /api/boards/:board/tasks/:id/pr enforces writeAllowed, audits kanban.pr, and maps error statuses', async () => {
  const audits = []
  const prCalls = []
  let allowed = true
  let nextResult = { ok: true, url: 'https://github.com/org/repo/pull/7', branch: 'feat/x', title: 'Add PR' }

  const api = createBoardsApi({
    cfg: { rate: { maxWrites: 100, windowMs: 60_000 } },
    auth: { audit: (e) => audits.push(e) },
    kanban: {
      task: (_b, id) => ({ id, title: 'Task title', branch: 'feat/x', status: 'done' }),
    },
    gitinfo: {
      createPullRequest: async (id, opts) => {
        prCalls.push({ id, opts })
        return nextResult
      },
    },
    sendJson,
    sendError,
    sendFailure,
    readJson: async (req) => req._body ?? {},
    langOf,
    writeAllowed: () => allowed,
  })

  const postPr = async (body = {}) => {
    const url = new URL('http://127.0.0.1/api/boards/mobile/tasks/t_1/pr')
    const seg = url.pathname.split('/').filter(Boolean)
    const res = mockRes()
    await api.handleBoards({ method: 'POST', headers: {}, _body: body }, res, url, seg)
    return res
  }

  // Rate limited
  allowed = false
  const limited = await postPr({ branch: 'feat/x', title: 'Add PR' })
  assert.equal(limited.status, 429)
  assert.equal(limited.json().code, 'RATE_LIMITED')
  assert.equal(prCalls.length, 0)

  // Success
  allowed = true
  const ok = await postPr({ branch: 'feat/x', title: 'Add PR', body: 'Details' })
  assert.equal(ok.status, 200)
  assert.equal(ok.json().url, 'https://github.com/org/repo/pull/7')
  assert.equal(audits.at(-1).kind, 'kanban.pr')
  assert.equal(audits.at(-1).ok, true)
  assert.equal(audits.at(-1).url, 'https://github.com/org/repo/pull/7')

  // Missing gh CLI -> 503
  nextResult = { ok: false, code: 'GH_CLI_MISSING', reason: 'gh not installed', branch: 'feat/x' }
  const missing = await postPr({ branch: 'feat/x' })
  assert.equal(missing.status, 503)
  assert.equal(missing.json().code, 'GH_CLI_MISSING')

  // Auth required -> 401
  nextResult = { ok: false, code: 'GH_AUTH_REQUIRED', reason: 'run gh auth login', branch: 'feat/x' }
  const unauth = await postPr({ branch: 'feat/x' })
  assert.equal(unauth.status, 401)
  assert.equal(unauth.json().code, 'GH_AUTH_REQUIRED')

  // Invalid branch -> 400
  nextResult = { ok: false, code: 'PR_BRANCH_REQUIRED', reason: 'branch required' }
  const bad = await postPr({})
  assert.equal(bad.status, 400)
  assert.equal(bad.json().code, 'PR_BRANCH_REQUIRED')
})

test('runPullRequestFlow blocks protected/malformed refs, pins refs/heads push, and uses = option syntax', async () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'hm-git-pr-guard-'))
  try {
    const calls = []
    const runImpl = async (bin, args) => {
      calls.push({ bin, args })
      if (bin === 'gh') {
        return { ok: true, code: 0, stdout: 'https://github.com/org/repo/pull/42\n', stderr: '', timedOut: false, bin, args }
      }
      return { ok: true, code: 0, stdout: '', stderr: '', timedOut: false, bin, args }
    }

    const rejected = [
      '',
      'main',
      'MAIN',
      'master',
      'HEAD',
      'head',
      '+feat/test',
      '-feat/test',
      'feat/test:main',
      'feat..test',
      'feat@{0}',
      'feat test',
      'feat/test/',
      'feat/test.lock',
    ]
    for (const branch of rejected) {
      const res = await runPullRequestFlow({ repo, branch, title: 'T', body: '', runImpl })
      assert.equal(res.ok, false, `expected branch "${branch}" to be rejected`)
      assert.equal(res.code, 'PR_BRANCH_REQUIRED', `expected PR_BRANCH_REQUIRED for "${branch}"`)
    }
    assert.equal(calls.length, 0, 'rejected branches must never invoke git or gh')

    // Protected base branch (main) is allowed when pushing a valid feature branch;
    // leading -- title/body must be bound via --title=... / --body=... to prevent option injection.
    const ok = await runPullRequestFlow({
      repo,
      branch: 'feat/safe-branch',
      base: 'main',
      title: '--draft injected title',
      body: '--web injected body',
      runImpl,
    })
    assert.equal(ok.ok, true)
    assert.equal(ok.url, 'https://github.com/org/repo/pull/42')
    assert.equal(calls.length, 2)
    assert.deepEqual(calls[0], {
      bin: 'git',
      args: ['-C', repo, 'push', '-u', 'origin', '--', 'refs/heads/feat/safe-branch'],
    })
    assert.deepEqual(calls[1], {
      bin: 'gh',
      args: [
        'pr',
        'create',
        '--head=feat/safe-branch',
        '--title=--draft injected title',
        '--body=--web injected body',
        '--base=main',
      ],
    })
  } finally {
    fs.rmSync(repo, { recursive: true, force: true })
  }
})
