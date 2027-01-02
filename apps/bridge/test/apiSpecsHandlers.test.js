/**
 * `createSpecsApi`（`apps/bridge/src/server/api-specs.js`）の実ハンドラ結合テスト。
 *
 * RefactorSheet や Spec Launchpad などの `/api/repos` / `/api/specs` / `/api/coherence` /
 * `/api/pipeline` / `/api/architect` 各エンドポイントを実際に実行し、分割時の
 * destructure 漏れ・応答コード・ウォッチャー同期の呼び出しを検証する。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createSpecsApi } from '../src/server/api-specs.js'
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

function makeHarness({ throwCoherence = false, pluginDataDir = '/tmp/plugin-data', repoPath = '/tmp/demo', allowReads = true, allowWrites = true, writeSpecContentImpl = null } = {}) {
  let nudges = 0
  let watcherSyncs = 0
  let pilotProfile = 'mobile'
  let coherenceRuns = 0
  const audits = []
  const launchCalls = []
  const seedCalls = []
  const profileEnsureCalls = []
  const skillOptCalls = []
  let profileCacheInvalidations = 0

  const targetRepo = {
    repo: 'demo',
    label: 'Demo',
    path: repoPath,
    board: 'mobile',
  }

  const ctx = {
    cfg: {
      hermesHome: '/tmp/.hermes',
      pluginDataDir,
      home: '/tmp',
      configPath: '/tmp/config.json',
      reviewDir: '/tmp/review',
      rate: { maxWrites: 100, windowMs: 60_000 },
    },
    auth: { audit: (e) => audits.push(e) },
    repos: {
      list: () => [{ id: 'demo', label: 'Demo', path: '/tmp/demo' }],
      scanDirs: () => ['/tmp'],
      setScanDirs: (dirs) => ({ ok: true, scanDirs: dirs }),
      add: (b) => (b?.path ? { ok: true, id: 'demo', path: b.path } : { ok: false, code: 'BAD_PATH' }),
      scan: () => ({ ok: true, repos: [{ id: 'demo' }] }),
      createBoard: async (id) => ({ ok: true, board: { slug: `${id}-board` } }),
      remove: (id) => ({ ok: true, removed: id, hidden: false }),
    },
    specs: {
      listSpecs: () => [
        { path: 'docs/SPEC-ACTIVE.md', status: 'active' },
        { path: 'docs/SPEC-DONE.md', status: 'archived' },
      ],
      launchSpec: async (opts) => {
        launchCalls.push(opts)
        return { ok: true, created: ['t_1'], skipped: [], failed: [], dryRun: opts.dryRun }
      },
    },
    architect: {
      getConfig: () => ({ runner: 'hermes-native' }),
      setConfig: ({ runner }) =>
        runner === 'invalid' ? { ok: false, code: 'INVALID_RUNNER' } : { ok: true, runner: runner || 'hermes-native' },
      seed: async (opts) => {
        seedCalls.push(opts)
        return { ok: true, jobId: 'j_1', runner: opts.runner || 'hermes-native', executionPolicy: 'review' }
      },
      dismiss: (id) => (id === 'j_1' ? { ok: true, jobId: id, persisted: true } : { ok: false, code: 'JOB_NOT_FOUND' }),
      jobs: async (opts) => ({ ok: true, jobs: [{ id: 'j_1', board: opts.board || 'mobile' }], strictBoard: opts.strictBoard }),
    },
    readPipelineReports: (_dir, { board, limit }) => [{ board: board || 'mobile', limit, ok: true }],
    getPilotProfile: () => pilotProfile,
    writePilotProfile: (_cfgPath, p) => {
      pilotProfile = String(p || 'mobile')
      return pilotProfile
    },
    ensurePilotProfile: (opts) => {
      profileEnsureCalls.push(opts)
      return { ok: true, copiedConfig: false, soul: { mode: 'pilot', changed: false }, profiles: [{ name: opts.profile, changed: false }] }
    },
    DEFAULT_SKILLS_SRC: '/tmp/skills',
    getOptimizeStatus: ({ pilotProfile: p }) => ({ ok: true, pilotProfile: p, skillsReady: true }),
    optimizeAgentSkills: (opts) => {
      skillOptCalls.push(opts)
      return { ok: true, targets: ['/tmp/.hermes/skills'] }
    },
    invalidateProfilesCache: () => {
      profileCacheInvalidations += 1
    },
    sendJson,
    sendError,
    sendFailure,
    readJson: async (req) => req._body ?? {},
    langOf,
    readAllowed: () => allowReads,
    writeAllowed: () => allowWrites,
    repoFiles: {
      list: async (_p, { q = '', limit = 50 } = {}) => ({
        files: ['README.md', 'src/App.jsx'].filter((f) => !q || f.toLowerCase().includes(q.toLowerCase())).slice(0, limit ?? 50),
        total: 2,
        truncated: false,
      }),
    },
    archiveSpec: (_repoPath, p) => ({ ok: true, path: p, noop: false }),
    partitionSpecs: (all) => ({
      active: all.filter((s) => s.status !== 'archived'),
      archived: all.filter((s) => s.status === 'archived'),
    }),
    readRuns: () => [],
    attachRunTaskIds: (s) => s,
    readSpecContent: (_repoPath, p) => ({ ok: true, path: p, bytes: 12, content: '# Demo Spec\n' }),
    writeSpecContent:
      writeSpecContentImpl ??
      ((_repoPath, p, input) => ({
        ok: true,
        path: p,
        title: 'Updated Demo Spec',
        mtime: 99999,
        batchCount: 1,
        batches: [{ id: 'B1', title: 'Updated batch', objective: '', mode: null, recommendedRole: null, section: '' }],
        truncated: false,
        markdown: String(input?.markdown ?? ''),
        bytes: Buffer.byteLength(String(input?.markdown ?? ''), 'utf8'),
        archived: false,
        status: 'active',
      })),
    runsPathFor: () => '/tmp/spec-runs.json',
    analyzeCoherence: async () => {
      coherenceRuns += 1
      if (throwCoherence) throw new Error('boom')
      return { ok: true, hardFails: [], softSignals: [], hotspots: [], summary: { hardFailCount: 0 } }
    },
    resolveSpecRepo: ({ repoId, boardSlug }) => {
      if (repoId === 'missing' || boardSlug === 'missing') return null
      return targetRepo
    },
    coherenceCache: new Map(),
    COHERENCE_TTL_MS: 15_000,
    ensureWatchersFresh: async () => {
      watcherSyncs += 1
    },
    nudgeWatchers: () => {
      nudges += 1
    },
  }

  return {
    api: createSpecsApi(ctx),
    get nudges() {
      return nudges
    },
    get watcherSyncs() {
      return watcherSyncs
    },
    get coherenceRuns() {
      return coherenceRuns
    },
    audits,
    launchCalls,
    seedCalls,
    profileEnsureCalls,
    skillOptCalls,
    get profileCacheInvalidations() {
      return profileCacheInvalidations
    },
  }
}

async function invoke(fn, method, pathname, body = {}) {
  const url = new URL(`http://127.0.0.1${pathname}`)
  const seg = url.pathname.split('/').filter(Boolean)
  const res = mockRes()
  await fn({ method, headers: { 'accept-language': 'ja' }, _body: body }, res, url, seg)
  return res
}

test('handleRepos の全ルートが正常系・異常系とも未定義参照なく応答する', async () => {
  const h = makeHarness()

  assert.equal((await invoke(h.api.handleRepos, 'GET', '/api/repos')).status, 200)
  assert.equal((await invoke(h.api.handleRepos, 'GET', '/api/repos?fresh=1')).status, 200)
  assert.equal((await invoke(h.api.handleRepos, 'POST', '/api/repos', { path: '/tmp/demo' })).status, 201)
  assert.equal((await invoke(h.api.handleRepos, 'POST', '/api/repos', { scanDirs: ['/tmp'] })).status, 201)
  assert.equal((await invoke(h.api.handleRepos, 'POST', '/api/repos', {})).status, 400)
  assert.equal((await invoke(h.api.handleRepos, 'POST', '/api/repos/scan')).status, 200)
  const board = await invoke(h.api.handleRepos, 'POST', '/api/repos/demo/board')
  assert.equal(board.status, 201)
  assert.deepEqual(board.json().repos, [{ id: 'demo', label: 'Demo', path: '/tmp/demo' }])
  assert.deepEqual(board.json().scanDirs, ['/tmp'])

  const removed = await invoke(h.api.handleRepos, 'DELETE', '/api/repos/demo')
  assert.equal(removed.status, 200)
  assert.deepEqual(removed.json().repos, [{ id: 'demo', label: 'Demo', path: '/tmp/demo' }])
  assert.deepEqual(removed.json().scanDirs, ['/tmp'])
  assert.equal((await invoke(h.api.handleRepos, 'GET', '/api/repos/unknown/sub')).status, 404)
})

test('GET /api/repos/:id/files は登録済みリポジトリのファイル一覧を返し、未登録は 404・レート超過は 429', async () => {
  const h = makeHarness()

  const ok = await invoke(h.api.handleRepos, 'GET', '/api/repos/demo/files?q=app&limit=10')
  assert.equal(ok.status, 200)
  assert.equal(ok.json().ok, true)
  assert.equal(ok.json().repo, 'demo')
  assert.deepEqual(ok.json().files, ['src/App.jsx'])

  const missing = await invoke(h.api.handleRepos, 'GET', '/api/repos/unregistered/files')
  assert.equal(missing.status, 404)
  assert.equal(missing.json().code, 'NOT_FOUND')

  const limited = makeHarness({ allowReads: false })
  const rateRes = await invoke(limited.api.handleRepos, 'GET', '/api/repos/demo/files')
  assert.equal(rateRes.status, 429)
  assert.equal(rateRes.json().code, 'RATE_LIMITED')
})

test('handleSpecs の全ルートがフィルタ・起動・ウォッチャー通知を含め動作する', async () => {
  const h = makeHarness()

  const activeOnly = await invoke(h.api.handleSpecs, 'GET', '/api/specs?repo=demo')
  assert.equal(activeOnly.status, 200)
  assert.equal(activeOnly.json().specs.length, 1)
  assert.equal(activeOnly.json().archivedCount, 1)

  const withArchived = await invoke(h.api.handleSpecs, 'GET', '/api/specs?repo=demo&includeArchived=1')
  assert.equal(withArchived.json().specs.length, 2)

  assert.equal((await invoke(h.api.handleSpecs, 'GET', '/api/specs?repo=missing')).status, 404)
  assert.equal((await invoke(h.api.handleSpecs, 'GET', '/api/specs/content?repo=demo&path=docs/SPEC-DEMO.md')).status, 200)

  const putOk = await invoke(h.api.handleSpecs, 'PUT', '/api/specs/content', {
    repo: 'demo',
    path: 'docs/SPEC-DEMO.md',
    markdown: '# Updated Demo Spec\n\n### Batch B1: Updated batch\n',
    expectedMtime: 12345,
  })
  assert.equal(putOk.status, 200)
  assert.equal(putOk.json().ok, true)
  assert.equal(putOk.json().mtime, 99999)
  assert.equal(putOk.json().batches.length, 1)
  assert.ok(h.audits.some((a) => a.kind === 'specs.content.write' && a.path === 'docs/SPEC-DEMO.md'))

  assert.equal(
    (await invoke(h.api.handleSpecs, 'PUT', '/api/specs/content', { repo: 'missing', path: 'docs/SPEC-DEMO.md', markdown: '# x', expectedMtime: 1 })).status,
    404,
  )

  const limited = makeHarness({ allowWrites: false })
  const putLimited = await invoke(limited.api.handleSpecs, 'PUT', '/api/specs/content', {
    repo: 'demo',
    path: 'docs/SPEC-DEMO.md',
    markdown: '# x',
    expectedMtime: 1,
  })
  assert.equal(putLimited.status, 429)
  assert.equal(putLimited.json().code, 'RATE_LIMITED')

  const reports = await invoke(h.api.handleSpecs, 'GET', '/api/specs/reports?board=mobile&limit=5')
  assert.equal(reports.status, 200)
  assert.equal(h.watcherSyncs, 1)

  assert.equal((await invoke(h.api.handleSpecs, 'POST', '/api/specs/archive', { repo: 'demo', path: 'docs/SPEC-ACTIVE.md' })).status, 200)

  const dry = await invoke(h.api.handleSpecs, 'POST', '/api/specs/launch', { repo: 'demo', specRelPath: 'docs/SPEC-ACTIVE.md', dryRun: true })
  assert.equal(dry.status, 201)
  assert.equal(h.nudges, 0)

  const live = await invoke(h.api.handleSpecs, 'POST', '/api/specs/launch', { repo: 'demo', specRelPath: 'docs/SPEC-ACTIVE.md' })
  assert.equal(live.status, 201)
  assert.equal(h.nudges, 1)
  assert.equal(h.launchCalls[1].assignee, 'mobile')

  assert.equal((await invoke(h.api.handleSpecs, 'GET', '/api/specs/unknown')).status, 404)
})

test('handleCoherence はキャッシュ・fresh・失敗フォールバックを正しく処理する', async () => {
  const h = makeHarness()

  const first = await invoke(h.api.handleCoherence, 'GET', '/api/coherence/report?repo=demo')
  assert.equal(first.status, 200)
  assert.equal(first.json().cached, false)
  assert.equal(h.coherenceRuns, 1)

  const second = await invoke(h.api.handleCoherence, 'GET', '/api/coherence/report?repo=demo')
  assert.equal(second.status, 200)
  assert.equal(second.json().cached, true)
  assert.equal(h.coherenceRuns, 1)

  const fresh = await invoke(h.api.handleCoherence, 'GET', '/api/coherence/report?repo=demo&fresh=1')
  assert.equal(fresh.status, 200)
  assert.equal(fresh.json().cached, false)
  assert.equal(h.coherenceRuns, 2)

  const errHarness = makeHarness({ throwCoherence: true })
  const degraded = await invoke(errHarness.api.handleCoherence, 'GET', '/api/coherence/report?repo=demo')
  assert.equal(degraded.status, 200)
  assert.equal(degraded.json().ok, false)
  assert.deepEqual(degraded.json().hardFails, [])
})

test('handlePipeline と handleArchitect の全ルートが応答する', async () => {
  const h = makeHarness()

  assert.equal((await invoke(h.api.handlePipeline, 'GET', '/api/pipeline/status')).status, 200)
  const prof = await invoke(h.api.handlePipeline, 'POST', '/api/pipeline/profile', { profile: 'pilot-alt' })
  assert.equal(prof.status, 200)
  assert.equal(prof.json().pilotProfile, 'pilot-alt')
  assert.equal((await invoke(h.api.handlePipeline, 'POST', '/api/pipeline/optimize', {})).status, 200)
  assert.equal((await invoke(h.api.handlePipeline, 'GET', '/api/pipeline/unknown')).status, 404)

  assert.equal((await invoke(h.api.handleArchitect, 'GET', '/api/architect/config')).status, 200)
  assert.equal((await invoke(h.api.handleArchitect, 'PUT', '/api/architect/config', { runner: 'hermes-native' })).status, 200)
  assert.equal((await invoke(h.api.handleArchitect, 'PUT', '/api/architect/config', { runner: 'invalid' })).status, 400)
  assert.equal((await invoke(h.api.handleArchitect, 'POST', '/api/architect/seed', { repo: 'demo', seedText: 'seed' })).status, 202)
  assert.equal((await invoke(h.api.handleArchitect, 'GET', '/api/architect/jobs?board=mobile&strictBoard=1')).status, 200)
  assert.equal((await invoke(h.api.handleArchitect, 'POST', '/api/architect/jobs/j_1/dismiss')).status, 200)
  assert.equal((await invoke(h.api.handleArchitect, 'POST', '/api/architect/jobs/missing/dismiss')).status, 404)
  assert.equal((await invoke(h.api.handleArchitect, 'GET', '/api/architect/unknown')).status, 404)
})

test('POST /api/pipeline/profile は ensurePilotProfile / optimizeAgentSkills / invalidateProfilesCache を呼ぶ', async () => {
  const h = makeHarness()

  const on = await invoke(h.api.handlePipeline, 'POST', '/api/pipeline/profile', { profile: 'pilot-alt' })
  assert.equal(on.status, 200)
  assert.equal(on.json().pilotProfile, 'pilot-alt')
  assert.equal(h.profileEnsureCalls.length, 1)
  assert.equal(h.profileEnsureCalls[0].profile, 'pilot-alt')
  assert.equal(h.skillOptCalls.length, 1)
  assert.equal(h.skillOptCalls[0].pilotProfile, 'pilot-alt')
  assert.equal(h.profileCacheInvalidations, 1)

  const off = await invoke(h.api.handlePipeline, 'POST', '/api/pipeline/profile', { profile: 'mobile', optimize: false })
  assert.equal(off.status, 200)
  assert.equal(off.json().pilotProfile, 'mobile')
  assert.equal(h.profileEnsureCalls.length, 1, 'optimize: false ならプロファイル準備とスキル配置を飛ばす')
  assert.equal(h.skillOptCalls.length, 1)
  assert.equal(h.profileCacheInvalidations, 2, 'optimize: false でもキャッシュは無効化する')
})

test('POST /api/coherence/approve と /revoke はチェッカーの承認を切り替えキャッシュを消す', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hm-coh-api-'))
  try {
    const repoDir = path.join(dir, 'repo')
    const pluginDataDir = path.join(dir, 'plugin-data')
    fs.mkdirSync(path.join(repoDir, 'scripts'), { recursive: true })
    fs.mkdirSync(pluginDataDir, { recursive: true })
    fs.writeFileSync(path.join(repoDir, 'scripts/check.mjs'), 'console.log("{}")\n')
    fs.writeFileSync(path.join(repoDir, '.hermes-coherence.json'), JSON.stringify({ checker: 'scripts/check.mjs' }))

    const h = makeHarness({ pluginDataDir, repoPath: repoDir })

    const app = await invoke(h.api.handleCoherence, 'POST', '/api/coherence/approve', { repo: 'demo' })
    assert.equal(app.status, 200)
    assert.equal(app.json().approval.ok, true)
    assert.equal(app.json().approval.checker, 'scripts/check.mjs')
    assert.match(app.json().approval.sha256, /^[0-9a-f]{64}$/)

    const rev = await invoke(h.api.handleCoherence, 'POST', '/api/coherence/revoke', { repo: 'demo' })
    assert.equal(rev.status, 200)
    assert.equal(rev.json().ok, true)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('GET /api/specs は既定で軽量メタデータのみ返し、includeArchived=1 / includeSections=1 で展開する', async () => {
  const h = makeHarness()
  // batches[].section を持つ SPEC で上書き
  const baseList = [
    {
      path: 'docs/SPEC-ACTIVE.md',
      status: 'active',
      archived: false,
      batches: [{ id: 'A1', title: 'Active batch', objective: 'obj', section: '## Long markdown section A' }],
    },
    {
      path: 'docs/SPEC-DONE.md',
      status: 'archived',
      archived: true,
      batches: [{ id: 'D1', title: 'Archived batch', objective: 'obj', section: '## Long markdown section D' }],
    },
  ]
  const slimApi = createSpecsApi({
    cfg: { reviewDir: '/tmp/review', rate: { maxWrites: 100, windowMs: 60_000 } },
    auth: { audit: () => {} },
    specs: { listSpecs: () => baseList },
    partitionSpecs: (all) => ({
      active: all.filter((s) => !s.archived),
      archived: all.filter((s) => s.archived),
    }),
    readRuns: () => [],
    attachRunTaskIds: (s) => s,
    readSpecContent: (_repoPath, p) => ({
      ok: true,
      path: p,
      bytes: 42,
      markdown: '# Spec\n',
      batches: [{ id: 'A1', title: 'Active batch', section: '## Long markdown section A' }],
    }),
    runsPathFor: () => '/tmp/runs.json',
    resolveSpecRepo: () => ({ repo: 'demo', label: 'Demo', path: '/tmp/demo', board: 'mobile' }),
    sendJson,
    sendError,
    sendFailure,
    langOf,
  })

  // 1. 既定: アクティブのみ・batches[].section 省略・archivedSpecs は空配列・archivedCount は正確
  const def = (await invoke(slimApi.handleSpecs, 'GET', '/api/specs?board=mobile')).json()
  assert.equal(def.specs.length, 1)
  assert.equal(def.specs[0].path, 'docs/SPEC-ACTIVE.md')
  assert.equal('section' in def.specs[0].batches[0], false, '既定では batches[].section を省略')
  assert.deepEqual(def.archivedSpecs, [], '既定では archivedSpecs を空配列にする')
  assert.equal(def.archivedCount, 1, 'archivedCount は正確な件数を保つ')

  // 2. includeArchived=1: specs に全件、archivedSpecs にアーカイブ分（section はまだ省略）
  const withArch = (await invoke(slimApi.handleSpecs, 'GET', '/api/specs?board=mobile&includeArchived=1')).json()
  assert.equal(withArch.specs.length, 2)
  assert.equal(withArch.archivedSpecs.length, 1)
  assert.equal(withArch.archivedSpecs[0].path, 'docs/SPEC-DONE.md')
  assert.equal('section' in withArch.archivedSpecs[0].batches[0], false)

  // 3. includeSections=1: batches[].section を含める
  const withSec = (await invoke(slimApi.handleSpecs, 'GET', '/api/specs?board=mobile&includeSections=1')).json()
  assert.equal(withSec.specs[0].batches[0].section, '## Long markdown section A')
  assert.deepEqual(withSec.archivedSpecs, [])

  // 4. 両方指定: 全件 + section
  const both = (await invoke(slimApi.handleSpecs, 'GET', '/api/specs?board=mobile&includeArchived=1&includeSections=1')).json()
  assert.equal(both.specs.length, 2)
  assert.equal(both.archivedSpecs[0].batches[0].section, '## Long markdown section D')

  // 5. GET /api/specs/content は batches を返す
  const content = (await invoke(slimApi.handleSpecs, 'GET', '/api/specs/content?board=mobile&path=docs/SPEC-ACTIVE.md')).json()
  assert.equal(content.ok, true)
  assert.equal(content.batches[0].section, '## Long markdown section A')
  assert.ok(h.api)
})

