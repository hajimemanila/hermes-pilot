/**
 * Layer 2 ルール（`scripts/check-coherence.mjs`）の単体テスト。SPEC-COHERENCE §5 / D94。
 *
 * **要点**: Layer 1 は設定ゼロ・言語非依存（このテストは Python / Markdown だけの擬似リポジトリで
 * 検証する＝ Node/npm を仮定していない証明）。Layer 2 は `.hermes-coherence.json` がある時だけ効き、
 * 境界外の `checker` は実行しない。
 *
 * 一時ディレクトリだけを使い、実リポジトリもカンバンも汚さない。
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  BOARD_TICK_OWNER_FILE, RULES, analyzeRepo, boardTickOwnerProblems, cliInvocationProblems,
  containsCJK, createParityProblems, isBoardWatcherFile, namespaceMatches, normalizeApiPath,
  pathMatches, silentServerProblems, stripComments, syncScopeProblems, transitionOwnerProblems,
  transportOwnerProblems, unusedErrorDetails, writeOwnerProblems,
} from '../../../scripts/check-coherence.mjs'
import { deadExportProblems } from '../../../scripts/lib/coherence-guards.mjs'
import { analyzeCoherence } from '../src/coherence.js'
import {
  MAX_FORBIDDEN_PATTERNS,
  MAX_PATTERN_LENGTH,
  globToRegExp,
  validateSafeRegex,
} from '../src/coherence/pattern-safety.js'

/** 一時ディレクトリを作る。 */
function tempDir(prefix = 'hm-coherence-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

/** ファイルを書く（親ディレクトリは作る）。 */
function write(root, rel, body) {
  const abs = path.join(root, rel)
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  fs.writeFileSync(abs, body)
  return abs
}

/** Repository root of this checkout (apps/bridge/test -> ../../..). */
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')

/** Build a throw-away repository that only contains what a single rule needs. */
function ruleFixture(files) {
  const root = tempDir('hm-checker-')
  for (const [rel, body] of Object.entries(files)) write(root, rel, body)
  return root
}

/** Rule ids present in the hard fail list. */
function hardRules(report) {
  return report.hardFails.map((issue) => issue.rule)
}

/** Minimal server.js that serves one namespace (`a === 'new'`). */
const MINI_SERVER = [
  'const url = new URL(req.url, "http://x")',
  'const a = url.pathname',
  "if (a === 'new') {",
  "  if (req.method === 'GET') return sendJson(res, 200, {})",
  '}',
  '',
].join('\n')

test('api-parity: deprecated call sites and unregistered web paths are hard fails', async () => {
  const root = ruleFixture({
    'apps/bridge/src/contracts/routes.js': [
      'export const API_ROUTES = [',
      "  { method: 'GET', pattern: '/api/old', demo: 'deprecated', deprecatedBy: '/api/new' },",
      "  { method: 'GET', pattern: '/api/new', demo: 'mocked' },",
      ']',
      '',
    ].join('\n'),
    'apps/bridge/src/server.js': MINI_SERVER,
    'apps/web/src/demo/mockApi.js': "export const paths = ['/api/new']\n",
    'apps/web/src/caller.js': [
      "export const legacy = () => fetch('/api/old')",
      "export const ghost = () => fetch('/api/ghost')",
      '',
    ].join('\n'),
  })
  const report = await analyzeRepo(root)
  assert.equal(report.ok, false)
  assert.ok(hardRules(report).includes('api-parity'))
  const issues = report.hardFails.filter((issue) => issue.rule === 'api-parity')
  assert.ok(issues.some((issue) => /deprecated/.test(issue.message)))
  assert.ok(issues.some((issue) => /not present in API_ROUTES/.test(issue.message)))
  // The deprecated route must never be reported as a legitimate call.
  const unregistered = issues.find((issue) => /not present in API_ROUTES/.test(issue.message))
  assert.deepEqual(unregistered.files.map((file) => file.path), ['/api/ghost'])
})

test('api-parity: a missing route registry is itself a hard fail (deleting the contract is drift)', async () => {
  const root = ruleFixture({
    'apps/bridge/src/server.js': MINI_SERVER,
    'apps/web/src/caller.js': "export const ok = () => fetch('/api/new')\n",
  })
  const report = await analyzeRepo(root)
  const issue = report.hardFails.find((entry) => entry.rule === 'api-parity')
  assert.ok(issue)
  assert.match(issue.message, /registry missing/)

  // While the registry is pending, the same finding is only a fatal soft signal.
  const pendingRoot = ruleFixture({
    'apps/bridge/src/server.js': MINI_SERVER,
    'apps/web/src/caller.js': "export const ok = () => fetch('/api/new')\n",
    '.hermes-coherence.json': JSON.stringify({ checkerPending: { 'api-parity': 'COH-2' } }),
  })
  const pending = await analyzeRepo(pendingRoot)
  assert.equal(hardRules(pending).includes('api-parity'), false)
  assert.equal(pending.softSignals.find((entry) => entry.rule === 'api-parity').pending, 'COH-2')
})

test('event-contract: raw literals outside contracts and one sided events are hard fails', async () => {
  const root = ruleFixture({
    'apps/web/src/contracts/events.js': "export const HM_EVENTS = { A: 'hm:a', B: 'hm:b' }\n",
    'apps/web/src/App.jsx': [
      "window.dispatchEvent(new CustomEvent('hm:a'))",
      "window.addEventListener('hm:unknown', () => {})",
      '',
    ].join('\n'),
  })
  const report = await analyzeRepo(root)
  assert.ok(hardRules(report).includes('event-contract'))
  const issues = report.hardFails.filter((issue) => issue.rule === 'event-contract')
  assert.ok(issues.some((issue) => /raw 'hm:\*' literal/.test(issue.message)))
  assert.ok(issues.some((issue) => /one sided event/.test(issue.message)))
})

test('event-contract: a timer relayed hm:open-* event is a hard fail', async () => {
  const root = ruleFixture({
    'apps/web/src/contracts/events.js': "export const HM_EVENTS = { OPEN_INBOX: 'hm:open-inbox' }\n",
    'apps/web/src/App.jsx': [
      "window.addEventListener('hm:open-inbox', () => {})",
      "setTimeout(() => window.dispatchEvent(new CustomEvent('hm:open-inbox')), 0)",
      '',
    ].join('\n'),
  })
  const report = await analyzeRepo(root)
  const issues = report.hardFails.filter((issue) => issue.rule === 'event-contract')
  assert.ok(issues.some((issue) => /timer relay/.test(issue.message)))
})

test('storage-contract: raw hm.* literals outside contracts are hard fails', async () => {
  const root = ruleFixture({
    'apps/web/src/contracts/storage.js': "export const HM_STORAGE = Object.freeze({ BOARD: 'hm.board' })\n",
    'apps/web/src/lib/thing.js': "export const read = () => localStorage.getItem('hm.board')\n",
  })
  const report = await analyzeRepo(root)
  assert.ok(hardRules(report).includes('storage-contract'))
  const issue = report.hardFails.find((entry) => entry.rule === 'storage-contract')
  assert.equal(issue.files[0].file, 'apps/web/src/lib/thing.js')
  // Contract-only spellings are fine.
  const clean = ruleFixture({
    'apps/web/src/contracts/storage.js': "export const HM_STORAGE = Object.freeze({ BOARD: 'hm.board' })\n",
    'apps/web/src/lib/thing.js': "import { HM_STORAGE } from '../contracts/storage.js'\nexport const read = () => localStorage.getItem(HM_STORAGE.BOARD)\n",
  })
  const cleanReport = await analyzeRepo(clean)
  assert.equal(hardRules(cleanReport).includes('storage-contract'), false)
})

test('docs-scripts-parity: i18n key drift and missing npm scripts are hard fails', async () => {
  const root = ruleFixture({
    'apps/web/src/i18n/en.json': JSON.stringify({ nav: { tasks: 'Tasks' } }),
    'apps/web/src/i18n/ja.json': JSON.stringify({ nav: { tasks: 'Tasks', extra: 'Extra' } }),
    'package.json': JSON.stringify({ scripts: { verify: 'echo ok' } }),
    'README.md': 'Run `npm run ghost` before shipping.\n',
    'docs/OPERATIONS.md': 'Run `npm run verify` after every change.\n',
  })
  const report = await analyzeRepo(root)
  const issues = report.hardFails.filter((issue) => issue.rule === 'docs-scripts-parity')
  assert.equal(issues.length, 2)
  assert.ok(issues.some((issue) => /i18n key mismatch/.test(issue.message)))
  const missing = issues.find((issue) => /documented command/.test(issue.message))
  assert.equal(missing.files[0].script, 'ghost')
})

test('legacy-reentry: removed symbols are hard fails unless the file is an allowed owner', async () => {
  const root = ruleFixture({
    'apps/bridge/src/runner.js': 'export const ok = hasAgyCli()\n',
    'apps/bridge/src/pipeline-optimizer.js': 'export const keep = optimizeAntigravitySkills\n',
    'scripts/check-oauth-boundary.mjs': "export const banned = ['hasAgyCli']\n",
  })
  const report = await analyzeRepo(root)
  const issues = report.hardFails.filter((issue) => issue.rule === 'legacy-reentry')
  assert.equal(issues.length, 1)
  assert.equal(issues[0].files[0].file, 'apps/bridge/src/runner.js')
  assert.equal(issues[0].files[0].symbol, 'hasAgyCli')
})

test('pending rules degrade to fatal soft signals, and --strict promotes them again', async () => {
  const root = ruleFixture({
    'apps/web/src/contracts/storage.js': "export const HM_STORAGE = Object.freeze({ BOARD: 'hm.board' })\n",
    'apps/web/src/lib/thing.js': "export const read = () => localStorage.getItem('hm.board')\n",
    '.hermes-coherence.json': JSON.stringify({ checkerPending: { 'storage-contract': 'COH-1' } }),
  })
  const relaxed = await analyzeRepo(root)
  assert.equal(hardRules(relaxed).includes('storage-contract'), false)
  const signal = relaxed.softSignals.find((entry) => entry.rule === 'storage-contract')
  assert.equal(signal.pending, 'COH-1')
  assert.equal(signal.fatal, true)

  const strict = await analyzeRepo(root, { strict: true })
  const promoted = strict.hardFails.find((entry) => entry.rule === 'storage-contract')
  assert.ok(promoted)
  assert.equal(promoted.promoted, true)
  assert.equal(strict.ok, false)
})

test('helpers: comment stripping keeps line numbers, template paths normalise, wildcards match', () => {
  const source = ["const a = 'hm.board' // 'hm.commented'", '/* hm.block */', "const b = '/api/x/${id}/y'"].join('\n')
  const stripped = stripComments(source)
  assert.equal(stripped.split('\n').length, 3)
  assert.equal(stripped.includes("hm.commented"), false)
  assert.equal(stripped.includes('hm.block'), false)
  assert.ok(stripped.includes("'hm.board'"))

  assert.equal(normalizeApiPath('/api/architect/jobs${qs}'), '/api/architect/jobs')
  assert.equal(normalizeApiPath('/api/review/${item.id}/answer'), '/api/review/:p/answer')
  assert.equal(normalizeApiPath('/api/review/:id/thumb/*'), '/api/review/:p/thumb/*')
  assert.equal(pathMatches('/api/review/:id/thumb/*', '/api/review/abc/thumb/1'), true)
  assert.equal(pathMatches('/api/boards/:board/tasks', '/api/boards/x/tasks'), true)
  assert.equal(pathMatches('/api/repos', '/api/repos/scan'), false)
  assert.equal(namespaceMatches('/api/boards/:board/tasks', '/api/boards'), true)
  assert.equal(containsCJK('ok'), false)
  assert.equal(containsCJK('\u4e2d\u6587'), true)
})

/* -------------------------------------------------------------------------- *
 * Recurrence guards (SPEC-RELIABILITY-GUARD / D94, Batch RG-5)
 *
 * Three more Layer 2 rules pin the failure modes that unit tests with mocks
 * cannot see: the real CLI boundary, swallowed failures, and filing parity.
 * -------------------------------------------------------------------------- */

/** A hermes CLI spawn that follows the contract (binary resolution + PATH). */
const CLEAN_CLI_RUNNER = [
  "import { execFile } from 'node:child_process'",
  "import { buildAugmentedPath, resolveHermesBin } from './capabilities.js'",
  'export function run(args) {',
  "  return execFile(resolveHermesBin(), ['kanban', '--board', 'mobile', ...args], {",
  '    env: { ...process.env, PATH: buildAugmentedPath() },',
  '  })',
  '}',
  '',
].join('\n')

test('cli-invocation-guard: a bare `execFile("hermes")` without binary resolution is a hard fail', async () => {
  const root = ruleFixture({
    'apps/bridge/src/review.js': [
      "import { execFile } from 'node:child_process'",
      'export function run(args) {',
      "  return execFile('hermes', ['kanban', '--board', 'mobile', ...args], { env: { ...process.env } })",
      '}',
      '',
    ].join('\n'),
  })
  const report = await analyzeRepo(root)
  const issue = report.hardFails.find((entry) => entry.rule === 'cli-invocation-guard')
  assert.ok(issue, 'the hardcoded binary must be reported')
  const reasons = issue.files.map((file) => file.reason)
  assert.ok(reasons.includes('hermes CLI spawn without resolveHermesBin()'))
  assert.ok(reasons.includes('hermes CLI spawn without buildAugmentedPath() in the env PATH'))
  assert.equal(issue.files[0].file, 'apps/bridge/src/review.js')
})

test('cli-invocation-guard: `--board` before `kanban` and a clean runner', () => {
  const wrongOrder = [
    "import { execFile } from 'node:child_process'",
    "import { buildAugmentedPath, resolveHermesBin } from './capabilities.js'",
    'export const run = (args) =>',
    "  execFile(resolveHermesBin(), ['--board', 'mobile', 'kanban', ...args], {",
    '    env: { ...process.env, PATH: buildAugmentedPath() },',
    '  })',
    '',
  ].join('\n')
  const problems = cliInvocationProblems(wrongOrder)
  assert.equal(problems.length, 1)
  assert.match(problems[0].reason, /'--board' placed before 'kanban'/)

  assert.deepEqual(cliInvocationProblems(CLEAN_CLI_RUNNER), [])
  // Non hermes children (node, tailscale, pty) are out of scope.
  assert.deepEqual(cliInvocationProblems("execFile(process.execPath, ['--json'], { cwd })"), [])
})

test('cli-invocation-guard: the whole apps/bridge/src tree is clean', async () => {
  const report = await analyzeRepo(REPO_ROOT)
  const hits = report.hardFails.filter((entry) => entry.rule === 'cli-invocation-guard')
  assert.deepEqual(hits, [])
})

/** server.js where `close` answers HTTP 200 with the bare result object. */
const SILENT_SERVER = [
  'const b = url.pathname',
  "if (b && c === 'tasks' && d && e === 'close' && req.method === 'POST') {",
  '  const out = await inbox.close(b, d, body?.action)',
  '  return sendJson(res, 200, out)',
  '}',
  '',
].join('\n')

test('silent-failure-guard: HTTP 200 on an unchecked write result is a hard fail, a guarded route is not', async () => {
  const silent = silentServerProblems(SILENT_SERVER)
  assert.equal(silent.length, 1)
  assert.equal(silent[0].route, 'close')
  assert.match(silent[0].reason, /without consulting 'out\.ok'/)

  const guarded = SILENT_SERVER.replace(
    '  return sendJson(res, 200, out)',
    '  if (out?.ok === false) return sendFailure(res, 502, out)\n  return sendJson(res, 200, out)',
  )
  assert.deepEqual(silentServerProblems(guarded), [])

  // A non tracked route (e.g. comment) is out of scope on purpose.
  const comment = SILENT_SERVER.replace("e === 'close'", "e === 'comment'")
  assert.deepEqual(silentServerProblems(comment), [])

  const report = await analyzeRepo(ruleFixture({ 'apps/bridge/src/server.js': SILENT_SERVER }))
  assert.ok(hardRules(report).includes('silent-failure-guard'))
})

test('silent-failure-guard: an error detail that is computed and dropped is a hard fail', async () => {
  const dropped = [
    'export function gateway(res) {',
    '  const detail = res.data?.detail ?? `HTTP ${res.status}`',
    "  throw new ApiError('HERMES_REJECTED', { status: res.status }, 502)",
    '}',
    '',
  ].join('\n')
  const problems = unusedErrorDetails(dropped)
  assert.equal(problems.length, 1)
  assert.equal(problems[0].name, 'detail')

  const kept = dropped.replace('{ status: res.status }', '{ status: res.status, detail }')
  assert.deepEqual(unusedErrorDetails(kept), [])

  const report = await analyzeRepo(ruleFixture({ 'apps/bridge/src/ops.js': dropped }))
  const issue = report.hardFails.find((entry) => entry.rule === 'silent-failure-guard')
  assert.ok(issue)
  assert.equal(issue.files[0].file, 'apps/bridge/src/ops.js')
})

test('create-route-parity: a filing route without --assignee or a watcher nudge is a hard fail', async () => {
  const noAssignee = [
    'export function buildCreateArgs(c) {',
    "  const args = ['kanban', '--board', c.board, 'create', c.title, '--json']",
    '  return args',
    '}',
    '',
  ].join('\n')
  const problems = createParityProblems('apps/bridge/src/capture.js', noAssignee)
  assert.equal(problems.length, 1)
  assert.match(problems[0].reason, /--assignee/)

  const withAssignee = noAssignee.replace("  return args", "  if (c.assignee) args.push('--assignee', c.assignee)\n  return args")
  assert.deepEqual(createParityProblems('apps/bridge/src/capture.js', withAssignee), [])

  const noNudge = [
    'const assignee = body?.assignee ?? "mobile"',
    'const r = await capture.create({ ...body, board, assignee })',
    'return r.ok ? sendJson(res, 201, r) : sendFailure(res, 400, r)',
    '',
  ].join('\n')
  const nudgeProblems = createParityProblems('apps/bridge/src/server.js', noNudge)
  assert.equal(nudgeProblems.length, 1)
  assert.match(nudgeProblems[0].reason, /nudgeWatchers/)

  const report = await analyzeRepo(
    ruleFixture({
      'apps/bridge/src/capture.js': noAssignee,
      'apps/bridge/src/server.js': noNudge,
    }),
  )
  assert.ok(hardRules(report).includes('create-route-parity'))
})

test('sync-owner: a raw setInterval anywhere under apps/web/src is a hard fail, a 1s clock is not', async () => {
  const APP_WITH_TIMER = [
    'export function App() {',
    '  useEffect(() => {',
    '    const t = setInterval(() => sync(), 5000)',
    '    return () => clearInterval(t)',
    '  }, [])',
    '}',
    '',
  ].join('\n')
  const APP_WITH_SCHEDULER = [
    "import { createSyncScheduler } from './lib/syncScheduler.js'",
    'const scheduler = createSyncScheduler({ isVisible: () => !document.hidden, currentTab: () => tab })',
    "useEffect(() => scheduler.subscribe('overview', sync), [])",
    '',
  ].join('\n')

  const problems = syncScopeProblems('apps/web/src/App.jsx', APP_WITH_TIMER)
  assert.equal(problems.length, 1)
  assert.equal(problems[0].line, 3)
  assert.match(problems[0].reason, /syncScheduler/)
  assert.match(problems[0].reason, /apps\/web\/src\/App\.jsx/)
  assert.deepEqual(syncScopeProblems('apps/web/src/App.jsx', APP_WITH_SCHEDULER), [])
  // A comment that remembers the old timer is not a call site.
  assert.deepEqual(syncScopeProblems('apps/web/src/App.jsx', '// setInterval( used to live here\n'), [])

  const bad = await analyzeRepo(ruleFixture({ 'apps/web/src/App.jsx': APP_WITH_TIMER }))
  const issue = bad.hardFails.find((entry) => entry.rule === 'sync-owner')
  assert.ok(issue, 'the shell timer must be reported')
  assert.equal(issue.files[0].file, 'apps/web/src/App.jsx')
  assert.equal(issue.files[0].line, 3)
  assert.equal(issue.scanned, 1)

  const good = await analyzeRepo(ruleFixture({ 'apps/web/src/App.jsx': APP_WITH_SCHEDULER }))
  assert.deepEqual(
    hardRules(good).filter((rule) => rule === 'sync-owner'),
    [],
  )
})

test('sync-owner: the clock exception is one rule (1000ms + Date.now), not a file allow list', async () => {
  const CLOCK = 'const id = setInterval(() => setNow(Date.now()), 1000)\n'
  const CLOCK_NORMALISED = 'useEffect(() => setInterval(() => { setNow(Date.now()) }, 1_000), [])\n'
  const FETCH_5S = 'useEffect(() => setInterval(() => load(), 5_000), [])\n'
  const FETCH_1S = 'useEffect(() => setInterval(() => load(), 1000), [])\n'

  // A wall clock in a pane passes without being named anywhere.
  assert.deepEqual(syncScopeProblems('apps/web/src/features/ChatPane.jsx', CLOCK), [])
  assert.deepEqual(syncScopeProblems('apps/web/src/features/ChatPane.jsx', CLOCK_NORMALISED), [])
  // 1000ms alone is not an exception: a 1s data fetch must move to syncSources.
  const oneSecondFetch = syncScopeProblems('apps/web/src/features/TasksPane.jsx', FETCH_1S)
  assert.equal(oneSecondFetch.length, 1)
  assert.equal(oneSecondFetch[0].line, 1)

  // Control experiment: a 5s periodic fetch in a pane is a hard fail at rule level.
  const paneFixture = {
    'apps/web/src/features/TasksPane.jsx': FETCH_5S,
    'apps/web/src/features/ChatPane.jsx': CLOCK,
    'apps/web/src/lib/syncScheduler.js': 'const schedule = setIntervalFn ?? globalThis.setInterval\nsetInterval(tick, 5000)\n',
  }
  const report = await analyzeRepo(ruleFixture(paneFixture))
  const p0 = report.hardFails.filter((entry) => entry.rule === 'sync-owner')
  assert.equal(p0.length, 1)
  assert.equal(p0[0].files[0].file, 'apps/web/src/features/TasksPane.jsx')
  assert.equal(p0[0].scanned, 2, 'syncScheduler.js is excluded, the two panes are scanned')

  // Same fixture without the 5s fetch is green, and the coverage note still reports 2 files.
  const clean = await analyzeRepo(
    ruleFixture({ 'apps/web/src/features/ChatPane.jsx': CLOCK, 'apps/web/src/lib/syncScheduler.js': 'setInterval(tick, 5000)\n' }),
  )
  assert.deepEqual(hardRules(clean).filter((rule) => rule === 'sync-owner'), [])
  const note = clean.notices.find((entry) => entry.rule === 'sync-owner')
  assert.equal(note.value, 1)
  assert.match(note.message, /1 file\(s\) scanned in apps\/web\/src/)
  assert.match(note.message, /2 owner module\(s\) excluded/)
})

test('transport-owner: offlineSince and the backoff formula only live in lib/transport.js', async () => {
  const COPY = [
    'const offlineSince = useRef(Date.now())',
    'const delay = Math.min(15000, 1000 * 2 ** retryRef.current)',
    '',
  ].join('\n')
  const REEXPORT = "export { reconnectDelay } from './transport.js'\n"

  const problems = transportOwnerProblems('apps/web/src/lib/useChatSocket.js', COPY)
  assert.equal(problems.length, 2)
  assert.ok(problems.some((problem) => /offlineSince/.test(problem.reason)))
  assert.ok(problems.some((problem) => /backoff/.test(problem.reason)))
  // The owner keeps both spellings.
  assert.deepEqual(transportOwnerProblems('apps/web/src/lib/transport.js', COPY), [])
  // A permitted re-export is not a second implementation, a copied formula is.
  assert.deepEqual(transportOwnerProblems('apps/web/src/lib/termReconnect.js', REEXPORT), [])
  assert.equal(
    transportOwnerProblems('apps/web/src/lib/termReconnect.js', 'export const d = 1000 * 2 ** n\n').length,
    1,
  )

  const bad = await analyzeRepo(ruleFixture({ 'apps/web/src/lib/useChatSocket.js': COPY }))
  const issue = bad.hardFails.find((entry) => entry.rule === 'transport-owner')
  assert.ok(issue, 'the second connection clock must be reported')
  assert.equal(issue.files[0].file, 'apps/web/src/lib/useChatSocket.js')
  assert.equal(issue.value, 2)

  const good = await analyzeRepo(
    ruleFixture({
      'apps/web/src/lib/transport.js': COPY,
      'apps/web/src/lib/termReconnect.js': REEXPORT,
    }),
  )
  assert.deepEqual(
    hardRules(good).filter((rule) => rule === 'transport-owner'),
    [],
  )
})

test('transition-owner: direct runKanban unblock / complete / request-changes calls in the review modules are hard fails', async () => {
  const DIRECT = [
    'export async function answer(id, ops) {',
    "  return runKanban(['unblock', id, '--reason', ops.answered])",
    '}',
    'export async function approve(id) {',
    "  const done = await runKanban(['complete', id, '--result', 'ok'])",
    '  if (!done.ok) return runKanban(["unblock", id, "--reason", "fallback"])',
    '  return done',
    '}',
    'export async function reopen(id, reason) {',
    "  return runKanban(['request-changes', id, reason])",
    '}',
    '',
  ].join('\n')
  const VIA_TABLE = [
    'export async function answer(id, ops) {',
    "  return transitions.apply('answer.fresh', { id, reason: ops.answered })",
    '}',
    'export async function approve(id, ops) {',
    "  return transitions.apply('approve', { id, reason: ops.approved })",
    '}',
    'export async function reopen(id, ops) {',
    "  return transitions.apply('reopen', { id, reason: ops.defaultReason })",
    '}',
    '',
  ].join('\n')

  const problems = transitionOwnerProblems('apps/bridge/src/review.js', DIRECT)
  assert.equal(problems.length, 4)
  assert.equal(problems.filter((problem) => /unblock/.test(problem.reason)).length, 2)
  assert.equal(problems.filter((problem) => /request-changes/.test(problem.reason)).length, 1)
  assert.deepEqual(transitionOwnerProblems('apps/bridge/src/review.js', VIA_TABLE), [])
  // A comment that names the verb is not a call site.
  assert.deepEqual(transitionOwnerProblems('apps/bridge/src/review/media.js', "// runKanban(['unblock', id]\n"), [])
  assert.deepEqual(transitionOwnerProblems('apps/bridge/src/review/media.js', "// runKanban(['request-changes', id]\n"), [])

  const bad = await analyzeRepo(ruleFixture({ 'apps/bridge/src/review.js': DIRECT }))
  const issue = bad.hardFails.find((entry) => entry.rule === 'transition-owner')
  assert.ok(issue, 'the bypassing transition must be reported')
  assert.equal(issue.files[0].file, 'apps/bridge/src/review.js')
  assert.equal(issue.value, 4)

  // 対照実験（D109）: request-changes の 1 行だけでも RED になる（verb を 4 語へ広げた証拠）
  const control = await analyzeRepo(
    ruleFixture({ 'apps/bridge/src/review.js': "export async function reopen(id) {\n  return runKanban(['request-changes', id, 'x'])\n}\n" }),
  )
  const controlIssue = control.hardFails.find((entry) => entry.rule === 'transition-owner')
  assert.ok(controlIssue, 'request-changes の直叩きが RED にならない')
  assert.equal(controlIssue.value, 1)
  assert.match(controlIssue.files[0].reason, /request-changes/)

  const good = await analyzeRepo(ruleFixture({ 'apps/bridge/src/review/media.js': VIA_TABLE }))
  assert.deepEqual(
    hardRules(good).filter((rule) => rule === 'transition-owner'),
    [],
  )
})

test('write-owner: fs.writeFileSync outside lib/atomic.js is a hard fail', async () => {
  const RAW = ["import fs from 'node:fs'", 'export function save(file, value) {', '  fs.writeFileSync(file, JSON.stringify(value))', '}', ''].join('\n')
  const VIA_ATOMIC = [
    "import { writeJsonAtomic } from './lib/atomic.js'",
    'export function save(file, value) {',
    '  writeJsonAtomic(file, value)',
    '}',
    '',
  ].join('\n')

  const problems = writeOwnerProblems('apps/bridge/src/memos.js', RAW)
  assert.equal(problems.length, 1)
  assert.equal(problems[0].line, 3)
  assert.ok(problems[0].reason.includes('lib/atomic.js'))
  assert.deepEqual(writeOwnerProblems('apps/bridge/src/lib/atomic.js', RAW), [])
  assert.deepEqual(writeOwnerProblems('apps/bridge/src/memos.js', VIA_ATOMIC), [])
  // A comment that remembers the old idiom is not a call site.
  assert.deepEqual(writeOwnerProblems('apps/bridge/src/memos.js', '// fs.writeFileSync(tmp, body)'), [])

  const bad = await analyzeRepo(ruleFixture({ 'apps/bridge/src/memos.js': RAW }))
  const issue = bad.hardFails.find((entry) => entry.rule === 'write-owner')
  assert.ok(issue, 'the raw write must be reported')
  assert.equal(issue.files[0].file, 'apps/bridge/src/memos.js')

  const good = await analyzeRepo(
    ruleFixture({
      'apps/bridge/src/lib/atomic.js': RAW,
      'apps/bridge/src/memos.js': VIA_ATOMIC,
    }),
  )
  assert.deepEqual(
    hardRules(good).filter((rule) => rule === 'write-owner'),
    [],
  )
})

test('board-tick-owner: a watcher that opens the board or keeps a timer is a hard fail', async () => {
  const WATCHER_TIMER = [
    "import { DatabaseSync } from 'node:sqlite'",
    'export function createThingWatcher() {',
    '  const db = new DatabaseSync(cfg.kanbanRoot, { readOnly: true })',
    '  const timer = setInterval(() => db.prepare("SELECT 1").all(), 10_000)',
    '  return { timer, dbPaths: () => [] }',
    '}',
    '',
  ].join('\n')
  const WATCHER_SUBSCRIBER = [
    'export function createThingWatcher(cfg, opts = {}) {',
    '  const detach = opts.boardTick.subscribe((snapshot) => snapshot.changes)',
    '  return { stop: detach }',
    '}',
    '',
  ].join('\n')
  const OWNER = [
    "import { DatabaseSync } from 'node:sqlite'",
    'export function read(dbPath) {',
    '  return new DatabaseSync(dbPath, { readOnly: true, timeout: 3000 })',
    '}',
    'export function start() { return setInterval(() => read("x"), 10_000) }',
    '',
  ].join('\n')

  assert.equal(isBoardWatcherFile('apps/bridge/src/review-watcher.js'), true)
  assert.equal(isBoardWatcherFile('apps/bridge/src/lib/board-watcher.js'), true)
  assert.equal(isBoardWatcherFile('apps/bridge/src/board-tick.js'), false)

  const bad = boardTickOwnerProblems('apps/bridge/src/thing-watcher.js', WATCHER_TIMER)
  assert.equal(bad.length, 3, 'DB 1 件 + タイマー 1 件 + dbPaths 1 件')
  assert.match(bad[0].reason, /opens a board database directly/)
  assert.match(bad[1].reason, /keeps its own timer/)
  assert.match(bad[2].reason, /board path list/)
  assert.deepEqual(boardTickOwnerProblems('apps/bridge/src/thing-watcher.js', WATCHER_SUBSCRIBER), [])

  // A second 10s scan timer outside the owner module is the drift itself.
  const copy = boardTickOwnerProblems('apps/bridge/src/server.js', 'const t = setInterval(run, 10_000)\n')
  assert.equal(copy.length, 1)
  assert.match(copy[0].reason, /only apps\/bridge\/src\/board-tick\.js/)
  // Other periods (websocket keepalive) are not board scans.
  assert.deepEqual(boardTickOwnerProblems('apps/bridge/src/server/ws-handlers.js', 'setInterval(ping, 30_000)\n'), [])

  // The owner must keep readOnly on every handle.
  const writable = boardTickOwnerProblems(BOARD_TICK_OWNER_FILE, "new DatabaseSync(p, { timeout: 3000 })\n")
  assert.equal(writable.length, 1)
  assert.match(writable[0].reason, /readOnly/)

  // Control experiment: the rule is registered and reddens on a watcher timer only if the
  // source drifts -- the same commit's real tree stays clean.
  const red = await analyzeRepo(
    ruleFixture({
      'apps/bridge/src/thing-watcher.js': WATCHER_TIMER,
      [BOARD_TICK_OWNER_FILE]: OWNER,
    }),
  )
  const issue = red.hardFails.find((entry) => entry.rule === 'board-tick-owner')
  assert.ok(issue, 'the watcher timer must be reported')
  assert.equal(issue.files[0].file, 'apps/bridge/src/thing-watcher.js')

  const green = await analyzeRepo(
    ruleFixture({
      'apps/bridge/src/thing-watcher.js': WATCHER_SUBSCRIBER,
      [BOARD_TICK_OWNER_FILE]: OWNER,
    }),
  )
  assert.deepEqual(
    hardRules(green).filter((rule) => rule === 'board-tick-owner'),
    [],
  )
  const note = green.notices.find((entry) => entry.rule === 'board-tick-owner')
  assert.equal(note.value, 2, 'coverage counts the files the rule read')
  assert.deepEqual(note.watchers, ['apps/bridge/src/thing-watcher.js'])
})

test('the recurrence guards are registered rules and stay ASCII', () => {
  assert.equal(RULES.length, 16)
  for (const rule of [
    'cli-invocation-guard',
    'silent-failure-guard',
    'create-route-parity',
    'sync-owner',
    'transport-owner',
    'transition-owner',
    'write-owner',
    'cli-owner',
    'swallow-owner',
    'board-tick-owner',
    'dead-export',
  ]) {
    assert.ok(RULES.includes(rule), `${rule} must be registered`)
    assert.equal(containsCJK(rule), false)
  }
  // The live smoke prints machine output only, so its source stays ASCII.
  const smoke = fs.readFileSync(path.join(REPO_ROOT, 'scripts/smoke-live.mjs'), 'utf8')
  assert.equal(containsCJK(smoke), false)
})

test('silent-failure-guard: non-branching auth.audit({ ok: out.ok }) does not satisfy the guard', () => {
  const auditedButSilent = SILENT_SERVER.replace(
    '  return sendJson(res, 200, out)',
    '  auth.audit({ ok: out.ok })\n  return sendJson(res, 200, out)',
  )
  const problems = silentServerProblems(auditedButSilent)
  assert.equal(problems.length, 1)
  assert.equal(problems[0].route, 'close')
})

/* dead-export (SPEC-COHERENCE-SWEEP-3 / CSW3-1): a name only its own file uses is dead,
 * a barrel is not a reader, and deadExportIgnore is the declared escape hatch. */

/** Dead-export findings of one fixture report. */
function deadHits(report) {
  return report.hardFails.filter((issue) => issue.rule === 'dead-export')
}

test('dead-export: an export no reader module mentions is a hard fail', async () => {
  const report = await analyzeRepo(
    ruleFixture({
      'apps/web/src/lib/x.js': 'export const foo = 1\nexport const used = 2\n',
      'apps/web/src/lib/y.js': "import { used } from './x.js'\nglobalThis.n = used\n",
    }),
  )
  assert.deepEqual(deadHits(report).map((issue) => issue.name), ['foo'])
  assert.equal(deadHits(report)[0].file, 'apps/web/src/lib/x.js')
  assert.equal(deadHits(report)[0].line, 1)
})

test('dead-export: an export another module imports stays alive', async () => {
  const report = await analyzeRepo(
    ruleFixture({
      'apps/web/src/lib/x.js': 'export const foo = 1\n',
      'apps/web/src/lib/y.js': "import { foo } from './x.js'\nglobalThis.n = foo\n",
    }),
  )
  assert.deepEqual(deadHits(report), [])
})

test('dead-export: a barrel is not a reader, so the export behind it stays dead', async () => {
  const report = await analyzeRepo(
    ruleFixture({
      'apps/web/src/lib/x.js': 'export const foo = 1\n',
      'apps/web/src/lib/barrel.js': "export { foo } from './x.js'\n",
    }),
  )
  assert.deepEqual(deadHits(report).map((issue) => issue.name), ['foo'])
  assert.equal(deadHits(report)[0].file, 'apps/web/src/lib/x.js')
})

test('dead-export: deadExportIgnore suppresses one export by path#name', async () => {
  const report = await analyzeRepo(
    ruleFixture({
      'apps/web/src/lib/x.js': 'export const foo = 1\n',
      '.hermes-coherence.json': JSON.stringify({ deadExportIgnore: ['apps/web/src/lib/x.js#foo'] }),
    }),
  )
  assert.deepEqual(deadHits(report), [])
})

test('scan-context: analyzeRepo reads each unique file at most once per run', async () => {
  const root = ruleFixture({
    'apps/bridge/src/server.js': MINI_SERVER,
    'apps/web/src/contracts/events.js': "export const HM_EVENTS = { A: 'hm:a' }\n",
    'apps/web/src/App.jsx': "export const App = () => fetch('/api/new')\n",
    'apps/bridge/src/ops.js': 'export const op = () => 1\n',
  })
  const counts = new Map()
  const orig = fs.readFileSync
  fs.readFileSync = (...args) => {
    const key = path.resolve(String(args[0]))
    counts.set(key, (counts.get(key) ?? 0) + 1)
    return orig(...args)
  }
  try { await analyzeRepo(root) } finally { fs.readFileSync = orig }
  assert.deepEqual([...counts.entries()].filter(([, n]) => n > 1), [])
})

test('dead-export: inverted index scales linearly on 500 readers x 1000 exports and handles barrels, self-only, and ignore', () => {
  const decls = Array.from({ length: 1000 }, (_, i) => `export const sym_${i} = ${i}`).join('\n')
  const sources = [{ rel: 'src/exports.js', text: `${decls}\nexport const selfOnly = 1\nconst useSelf = selfOnly\n` }]
  const readers = [
    ...sources,
    { rel: 'src/barrel.js', text: "export { sym_0, sym_1, selfOnly } from './exports.js'\n" },
    ...Array.from({ length: 500 }, (_, i) => ({ rel: `src/r${i}.js`, text: `const a = sym_${i * 2}; const b = sym_${i * 2 + 1}\n` })),
  ]
  const t0 = performance.now()
  const hits = deadExportProblems(sources, readers, [{ path: /^src\/exports\.js$/, name: 'ignoredSym' }])
  assert.ok(performance.now() - t0 < 500, 'deadExportProblems should stay linear and fast')
  assert.deepEqual(hits.map((h) => h.name), ['selfOnly'])
  assert.deepEqual(deadExportProblems(sources, readers, [{ path: /^src\/exports\.js$/, name: 'selfOnly' }]), [])
})

test('stripComments: preserves exact character length and newline offsets across comment and string forms', () => {
  const nlOffsets = (s) => [...s.matchAll(/\n/g)].map((m) => m.index)
  const samples = [
    'const plain = 1\nconst b = 2\n',
    'const url = "https://example.com/*" // trailing /* comment\nconst esc = \'a\\\'//b\'\n',
    'const tpl = `line1 // keep\nline2 /* keep */`\n/* multi\nline\ncomment */\nconst after = 1\n',
  ]
  for (const src of samples) {
    const out = stripComments(src)
    assert.equal(out.length, src.length)
    assert.deepEqual(nlOffsets(out), nlOffsets(src))
  }
  assert.equal(stripComments(samples[0]), samples[0])
  assert.ok(stripComments(samples[1]).includes('https://example.com/*') && !stripComments(samples[1]).includes('trailing'))
  assert.ok(stripComments(samples[2]).includes('line1 // keep') && !stripComments(samples[2]).includes('comment'))
})

test('forbiddenPatterns safety: rejects ReDoS, backreferences, oversized patterns, and excess lists as soft signals while keeping valid hardFails', async () => {
  // Direct static validator checks
  assert.equal(validateSafeRegex('(a+)+$').ok, false)
  assert.equal(validateSafeRegex('([a-zA-Z]+)*$').ok, false)
  assert.equal(validateSafeRegex('(a|aa)+$').ok, false)
  assert.equal(validateSafeRegex('((a|b))+$').ok, false)
  assert.equal(validateSafeRegex('(a+)\\1').ok, false)
  assert.equal(validateSafeRegex('a+a+').ok, false)
  assert.equal(validateSafeRegex('a'.repeat(MAX_PATTERN_LENGTH + 1)).ok, false)
  assert.equal(validateSafeRegex("spawn(Sync)?\\(\\s*['\"`](agy|gemini|claude|codex)['\"`]").ok, true)
  assert.equal(validateSafeRegex('~/\\.legacy/skills|\\.old/skills').ok, true)

  const root = ruleFixture({
    'src/canary.js': `${'a'.repeat(25)}!\nconst x = spawn('claude')\n`,
    'src/long-line.js': `${'a'.repeat(50000)}!\n`,
    '.hermes-coherence.json': JSON.stringify({
      forbiddenPatterns: [
        { pattern: '(a+)+$', message: 'canary redos' },
        { pattern: '(a|aa)+$', message: 'alt redos' },
        { pattern: '(a+)\\1', message: 'backref' },
        { pattern: 'x'.repeat(MAX_PATTERN_LENGTH + 10), message: 'too long' },
        { pattern: "spawn(Sync)?\\(\\s*['\"`](agy|gemini|claude|codex)['\"`]", message: 'no external cli' },
        { pattern: 'a+_b+_c', message: 'bounded linear-ish check' },
      ],
    }),
  })
  const t0 = performance.now()
  const report = await analyzeCoherence(root, { gitHotspots: async () => [] })
  const elapsedMs = performance.now() - t0
  assert.ok(elapsedMs < 500, `analyzeCoherence must not stall on ReDoS patterns (took ${elapsedMs}ms)`)
  assert.equal(report.ok, false)
  assert.equal(report.hardFails.length, 1)
  assert.equal(report.hardFails[0].message, 'no external cli')
  assert.equal(report.hardFails[0].files[0].file, 'src/canary.js')
  const rejected = report.softSignals.filter((s) => s.rule === 'forbidden-pattern')
  assert.equal(rejected.length, 4)
  assert.ok(rejected.every((s) => s.severity === 'soft' && /unsafe pattern rejected/.test(s.message)))

  // Excessive forbiddenPatterns list is capped and emits a soft signal
  const manyPatterns = Array.from({ length: MAX_FORBIDDEN_PATTERNS + 5 }, (_, i) => ({ pattern: `PAT_${i}` }))
  const excessRoot = ruleFixture({
    'src/app.js': 'const a = PAT_0\nconst b = PAT_68\n',
    '.hermes-coherence.json': JSON.stringify({ forbiddenPatterns: manyPatterns }),
  })
  const excessReport = await analyzeCoherence(excessRoot, { gitHotspots: async () => [] })
  assert.ok(excessReport.hardFails.some((h) => h.pattern === 'PAT_0'))
  assert.equal(excessReport.hardFails.some((h) => h.pattern === 'PAT_68'), false)
  assert.ok(excessReport.softSignals.some((s) => s.rule === 'forbidden-pattern' && /exceeds limit/.test(s.message)))
})

test('globToRegExp hardening: collapses repeated ** wildcards and bounds glob length without backtracking', () => {
  const repeated = globToRegExp('**/**/**/**/**/**/**/**/target.js')
  const t0 = performance.now()
  assert.equal(repeated.test('a/b/c/d/e/f/g/h/i/j/k/l/m/n/o/p/other.ts'), false)
  assert.ok(performance.now() - t0 < 50, 'collapsed glob must fail fast')
  assert.equal(repeated.test('a/b/target.js'), true)
  assert.equal(repeated.test('target.js'), true)

  const deepGlob = globToRegExp('apps/bridge/test/**/*.js')
  assert.equal(deepGlob.test('apps/bridge/test/a/b/c.js'), true)
  assert.equal(deepGlob.test('apps/bridge/test/c.js'), true)
  assert.equal(deepGlob.test('apps/bridge/src/c.js'), false)

  const oversized = globToRegExp(`${'a/'.repeat(150)}x.js`)
  assert.equal(oversized.test(`${'a/'.repeat(150)}x.js`), false)

  const tooManyWildcards = globToRegExp('*a*a*a*a*a*a*a*a*a*b')
  assert.equal(tooManyWildcards.test('aaaaaaaaaaaaaaaaaaaaaaaaac'), false)
})
