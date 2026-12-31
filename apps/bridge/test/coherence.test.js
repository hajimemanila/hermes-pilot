/**
 * コヒーレンス診断エンジン（`apps/bridge/src/coherence.js`）の統合テスト。SPEC-COHERENCE §3.3 / D80・D83。
 *
 * **要点**: Layer 1 は設定ゼロ・言語非依存（このテストは Python / Markdown だけの擬似リポジトリで
 * 検証する＝ Node/npm を仮定していない証明）。Layer 2 は `.hermes-coherence.json` がある時だけ効き、
 * 境界外の `checker` は実行しない。
 *
 * 一時ディレクトリだけを使い、実リポジトリもカンバンも汚さない。
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  CONFIG_MAX_BYTES,
  analyzeCoherence,
  approveChecker,
  clearCoherenceCache,
  coherenceAlertFrom,
  duplicateBatchIds,
  gitHotspots,
  isArchivedSpecText,
  listSourceFiles,
  minimalCheckerEnv,
  readRepoConfig,
  resolveInsideRepo,
  revokeChecker,
  runRepoChecker,
} from '../src/coherence.js'
import {
  RULES,
  analyzeRepo,
  baselineRatchet,
  cliInvocationProblems,
  containsCJK,
  createParityProblems,
  namespaceMatches,
  normalizeApiPath,
  pathMatches,
  silentServerProblems,
  stripComments,
  syncScopeProblems,
  transitionOwnerProblems,
  transportOwnerProblems,
  unusedErrorDetails,
  updateBaseline,
} from '../../../scripts/check-coherence.mjs'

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

/** N 行のダミーソース。 */
function lines(n, prefix = '# line') {
  return Array.from({ length: n }, (_, i) => `${prefix} ${i + 1}`).join('\n') + '\n'
}

/** git を呼ばない Layer 1 単体用（ホットスポット無し）。 */
const noGit = async () => []

test('Layer 1 は Node を仮定しない（Python/markdown だけのリポジトリで file-bloat と spec-sprawl を返す）', async () => {
  const root = tempDir()
  write(root, 'pkg/big.py', lines(900))
  write(root, 'pkg/small.py', lines(20))
  write(root, 'docs/SPEC-A.md', '# SPEC: A\n')
  write(root, 'docs/SPEC-B.md', '# SPEC: B\n')
  for (let i = 0; i < 6; i += 1) write(root, `docs/SPEC-X${i}.md`, `# SPEC: X${i}\n`)
  write(root, 'docs/SPEC-OLD.md', '# SPEC: OLD\n\n- **Status**: archived\n')

  const report = await analyzeCoherence(root, { gitHotspots: noGit })
  assert.equal(report.layers.universal, true)
  assert.equal(report.layers.repoConfig, false)
  assert.equal(report.layers.repoChecker, false)
  // 900 行 > 既定 800 行
  const bloat = report.softSignals.filter((s) => s.rule === 'file-bloat')
  assert.equal(bloat.length, 1)
  assert.equal(bloat[0].file, 'pkg/big.py')
  assert.equal(bloat[0].value, 900)
  // アクティブ SPEC は 8 件（> 6）で sprawl、アーカイブ済みは数えない
  const sprawl = report.softSignals.find((s) => s.rule === 'spec-sprawl')
  assert.ok(sprawl, 'spec-sprawl が soft signal に出る')
  assert.equal(sprawl.value, 8)
  assert.equal(report.summary.archivedSpecCount, 1)
  assert.equal(report.summary.activeSpecCount, 8)
  // Hard Fail は無い（設定ゼロなら ok=true）
  assert.equal(report.ok, true)
  assert.equal(report.hardFails.length, 0)
  assert.equal(report.recommendedSweep, 'docs-specs')
})

test('生成物・依存ディレクトリ・ignoreGlobs は走査しない', async () => {
  const root = tempDir()
  write(root, 'node_modules/pkg/i.js', lines(2000))
  write(root, 'dist/bundle.js', lines(2000))
  write(root, 'vendor/lib.go', lines(2000))
  write(root, 'src/keep.js', lines(10))
  write(root, 'src/generated.js', lines(2000))

  const rels = listSourceFiles(root, { ignoreGlobs: ['src/generated.js'] }).map((f) => f.rel)
  assert.deepEqual(rels, ['src/keep.js'])
})

test('Layer 2 の forbiddenPatterns は Hard Fail（ok=false）になり、recommendedSweep は contracts', async () => {
  const root = tempDir()
  write(root, 'src/keep.js', 'export const ok = 1\n')
  write(root, 'src/bad.js', 'const x = optimizeAntigravitySkills()\n')
  write(
    root,
    '.hermes-coherence.json',
    JSON.stringify({ forbiddenPatterns: [{ pattern: 'optimizeAntigravitySkills', message: 'legacy alias is gone' }] }),
  )

  const report = await analyzeCoherence(root, { gitHotspots: noGit })
  assert.equal(report.ok, false)
  assert.equal(report.hardFails.length, 1)
  assert.equal(report.hardFails[0].rule, 'forbidden-pattern')
  assert.equal(report.hardFails[0].files[0].file, 'src/bad.js')
  assert.equal(report.recommendedSweep, 'contracts')
})

test('checker はリポジトリ外・絶対パス・`..` を実行しない（soft signal に落とす）', async () => {
  const root = tempDir()
  write(root, 'src/keep.js', 'export const ok = 1\n')
  write(root, '.hermes-coherence.json', JSON.stringify({ checker: '../evil.mjs' }))

  const report = await analyzeCoherence(root, { gitHotspots: noGit })
  assert.equal(report.layers.repoChecker, false)
  const soft = report.softSignals.find((s) => s.rule === 'repo-checker')
  assert.ok(soft)
  assert.match(soft.message, /relative/)

  const direct = await runRepoChecker(root, '/tmp/evil.mjs')
  assert.equal(direct.ok, false)
})

test('checker は未承認なら実行せず、repoPath + SHA-256 承認後に実行し、変更で再停止する', async () => {
  const root = tempDir()
  const allowlistPath = path.join(tempDir(), 'allowlist.json')
  write(root, 'src/keep.js', 'export const ok = 1\n')
  write(
    root,
    'scripts/checker.mjs',
    [
      'const out = { ok: false, hardFails: [{ rule: "api-parity", message: "missing /api/demo" }], softSignals: [{ rule: "akapen", message: "2 leftovers" }] }',
      'process.stdout.write(JSON.stringify(out))',
      '',
    ].join('\n'),
  )
  write(root, '.hermes-coherence.json', JSON.stringify({ checker: 'scripts/checker.mjs' }))

  // 1) 未承認（既定 OFF）: 実行されない
  const unapproved = await analyzeCoherence(root, { gitHotspots: noGit, allowlistPath })
  assert.equal(unapproved.layers.repoChecker, false)
  assert.equal(unapproved.checkerApproval.required, true)
  assert.equal(unapproved.checkerApproval.approved, false)
  assert.equal(unapproved.hardFails.length, 0)
  assert.ok(unapproved.softSignals.some((s) => s.rule === 'repo-checker-approval'))

  // 2) 承認後: 実行されて hardFails / softSignals が併合される
  const abs = path.join(root, 'scripts/checker.mjs')
  const app = approveChecker({ allowlistPath, repoRoot: root, rel: 'scripts/checker.mjs', absPath: abs })
  assert.equal(app.ok, true)
  const report = await analyzeCoherence(root, { gitHotspots: noGit, allowlistPath })
  assert.equal(report.layers.repoChecker, true)
  assert.equal(report.checkerApproval.approved, true)
  assert.equal(report.hardFails.length, 1)
  assert.equal(report.hardFails[0].rule, 'api-parity')
  assert.ok(report.softSignals.some((s) => s.rule === 'akapen'))
  assert.equal(report.ok, false)

  // 3) チェッカーが書き換わったら（ハッシュ不一致）再承認が必要になる
  write(root, 'scripts/checker.mjs', 'process.stdout.write(JSON.stringify({ ok: true, hardFails: [], softSignals: [] }))\n')
  const tampered = await analyzeCoherence(root, { gitHotspots: noGit, allowlistPath })
  assert.equal(tampered.layers.repoChecker, false)
  assert.equal(tampered.checkerApproval.approved, false)

  // 4) 承認取消（revoke）で再び OFF になる
  approveChecker({ allowlistPath, repoRoot: root, rel: 'scripts/checker.mjs', absPath: abs })
  revokeChecker({ allowlistPath, repoRoot: root })
  const revoked = await analyzeCoherence(root, { gitHotspots: noGit, allowlistPath })
  assert.equal(revoked.layers.repoChecker, false)
})

test('runRepoChecker は最小環境変数（PATH / HOME / LANG）のみを渡す', async () => {
  const min = minimalCheckerEnv({ PATH: '/usr/bin', HOME: '/home/u', LANG: 'en_US.UTF-8', SECRET_TOKEN: 'xyz' })
  assert.deepEqual(min, { PATH: '/usr/bin', HOME: '/home/u', LANG: 'en_US.UTF-8' })
  const root = tempDir()
  write(
    root,
    'scripts/env-probe.mjs',
    'process.stdout.write(JSON.stringify({ ok: true, hardFails: [], softSignals: [{ rule: "env-keys", message: Object.keys(process.env).sort().join(",") }] }))\n',
  )
  const prev = process.env.HP_SECRET_LEAK_TEST
  process.env.HP_SECRET_LEAK_TEST = 'secret'
  try {
    const res = await runRepoChecker(root, 'scripts/env-probe.mjs')
    assert.equal(res.ok, true)
    assert.equal(res.softSignals[0].message.includes('HP_SECRET_LEAK_TEST'), false)
  } finally {
    if (prev === undefined) delete process.env.HP_SECRET_LEAK_TEST
    else process.env.HP_SECRET_LEAK_TEST = prev
  }
})

test('checker の異常終了・非 JSON は soft signal で吸収し、本体は落とさない', async () => {
  const root = tempDir()
  const allowlistPath = path.join(tempDir(), 'allowlist.json')
  write(root, 'src/keep.js', 'export const ok = 1\n')
  write(root, 'scripts/broken.mjs', 'process.exit(3)\n')
  write(root, '.hermes-coherence.json', JSON.stringify({ checker: 'scripts/broken.mjs' }))
  approveChecker({ allowlistPath, repoRoot: root, rel: 'scripts/broken.mjs', absPath: path.join(root, 'scripts/broken.mjs') })
  const report = await analyzeCoherence(root, { gitHotspots: noGit, allowlistPath })
  assert.equal(report.layers.repoChecker, false)
  assert.ok(report.softSignals.some((s) => s.rule === 'repo-checker'))
})

test('hotspot は閾値以上のファイルだけを lines 付きで返し、削除済み・ignoreGlobs を除外する', async () => {
  const root = tempDir()
  write(root, 'src/a.js', lines(30))
  write(root, 'src/b.js', lines(10))
  write(root, 'demo/index.html', lines(200))
  write(root, '.hermes-coherence.json', JSON.stringify({ ignoreGlobs: ['demo/**'] }))
  const git = async () => [
    { file: 'src/a.js', touches: 7 },
    { file: 'src/b.js', touches: 2 },
    { file: 'src/deleted.js', touches: 12 },
    { file: 'demo/index.html', touches: 9 },
  ]
  const report = await analyzeCoherence(root, { gitHotspots: git, hotspotTouches: 5 })
  assert.deepEqual(report.hotspots, [{ file: 'src/a.js', touches: 7, lines: 30 }])
  assert.equal(report.summary.hotspotCount, 1)
})

test('git が無い・存在しないディレクトリでも落ちない', async () => {
  const root = tempDir()
  const report = await analyzeCoherence(root)
  assert.equal(report.hotspots.length, 0)
  assert.equal(report.ok, true)

  const missing = await analyzeCoherence(path.join(root, 'nope'), { gitHotspots: noGit })
  assert.equal(missing.layers.repoConfig, false)
  assert.deepEqual(missing.hotspots, [])

  // `.git` の無いディレクトリで git を直接呼んでも空配列（例外を投げない）
  assert.deepEqual(await gitHotspots(root, { days: 1 }), [])
})

test('壊れた・巨大な `.hermes-coherence.json` は無効（例外を投げない）', async () => {
  const root = tempDir()
  write(root, 'src/keep.js', 'export const ok = 1\n')
  write(root, '.hermes-coherence.json', '{ not json')
  assert.equal(readRepoConfig(root), null)
  const broken = await analyzeCoherence(root, { gitHotspots: noGit })
  assert.equal(broken.layers.repoConfig, false)

  write(root, '.hermes-coherence.json', JSON.stringify({ pad: 'x'.repeat(CONFIG_MAX_BYTES + 10) }))
  assert.equal(readRepoConfig(root), null)
})

test('resolveInsideRepo は `..`・絶対パス・外側を拒否する', () => {
  const root = '/tmp/repo'
  assert.equal(resolveInsideRepo(root, 'scripts/a.mjs'), '/tmp/repo/scripts/a.mjs')
  assert.equal(resolveInsideRepo(root, '../a.mjs'), null)
  assert.equal(resolveInsideRepo(root, 'a/../../b.mjs'), null)
  assert.equal(resolveInsideRepo(root, '/etc/passwd'), null)
  assert.equal(resolveInsideRepo(root, ''), null)
})

test('isArchivedSpecText は EN / JA のアーカイブ宣言を先頭 40 行から読む', () => {
  assert.equal(isArchivedSpecText('# SPEC: X\n\n- **Status**: archived\n'), true)
  assert.equal(isArchivedSpecText('# SPEC: X\n\n- **状態**: アーカイブ（2026-11）\n'), true)
  assert.equal(isArchivedSpecText('# SPEC: X\n\n- **状態**: 仕様確定\n'), false)
  assert.equal(isArchivedSpecText(`# SPEC: X\n${'\n'.repeat(60)}- **Status**: archived\n`), false)
})

test('duplicate-batch-id: アクティブ SPEC 間の同名バッチ ID を検知する（アーカイブは除外・D91）', async () => {
  const root = tempDir()
  write(root, 'docs/SPEC-A.md', '# SPEC: A\n\n### Batch RG-1: one\n\nbody\n### RG-1: same id inside one file\n')
  write(root, 'docs/SPEC-B.md', '# SPEC: B\n\n### Batch RG-1: one again\n\n### Batch RG-2: two\n')
  // 退避済み（宣言・置き場）は履歴なので数えない
  write(root, 'docs/SPEC-OLD.md', '# SPEC: OLD\n\n- **Status**: archived\n\n### Batch RG-2: old\n')
  write(root, 'docs/archive/SPEC-MOVED.md', '# SPEC: moved\n\n### Batch RG-1: moved\n')

  assert.deepEqual(duplicateBatchIds(root), [
    { batchId: 'RG-1', files: ['docs/SPEC-A.md', 'docs/SPEC-B.md'] },
  ])

  const report = await analyzeCoherence(root, { gitHotspots: noGit })
  const signal = report.softSignals.find((s) => s.rule === 'duplicate-batch-id')
  assert.ok(signal, 'duplicate-batch-id が soft signal に出る')
  assert.equal(signal.batchId, 'RG-1')
  assert.equal(signal.value, 2)
  assert.deepEqual(signal.files, ['docs/SPEC-A.md', 'docs/SPEC-B.md'])
  assert.equal(report.summary.duplicateBatchIdCount, 1)
  // 汎用 Layer 1 のシグナルなので Hard Fail にはしない（ok は保つ）
  assert.equal(report.ok, true)
  assert.equal(report.hardFails.length, 0)

  // 衝突が無ければシグナルは出ない
  const clean = tempDir()
  write(clean, 'docs/SPEC-A.md', '# SPEC: A\n\n### Batch AA-1: one\n')
  write(clean, 'docs/SPEC-B.md', '# SPEC: B\n\n### Batch BB-1: one\n')
  const cleanReport = await analyzeCoherence(clean, { gitHotspots: noGit })
  assert.equal(cleanReport.softSignals.some((s) => s.rule === 'duplicate-batch-id'), false)
  assert.equal(cleanReport.summary.duplicateBatchIdCount, 0)
})

test('coherenceAlertFrom は閾値超過だけ alert=true（D83・自動起票しない）', () => {
  const base = { summary: { hardFailCount: 0, softSignalCount: 2, hotspotCount: 0 }, recommendedSweep: null, layers: {} }
  assert.equal(coherenceAlertFrom(base).alert, false)

  const hard = { ...base, summary: { ...base.summary, hardFailCount: 1 } }
  assert.equal(coherenceAlertFrom(hard).alert, true)

  const hotspot = { ...base, summary: { ...base.summary, hotspotCount: 1 } }
  assert.equal(coherenceAlertFrom(hotspot).alert, true)

  const soft = { ...base, summary: { ...base.summary, softSignalCount: 3 } }
  assert.equal(coherenceAlertFrom(soft).alert, true)

  const withIssues = {
    summary: { hardFailCount: 1, softSignalCount: 0, hotspotCount: 0 },
    hardFails: [{ rule: 'api-parity', message: 'missing /api/demo' }],
    recommendedSweep: 'contracts',
    layers: { universal: true, repoConfig: true, repoChecker: false },
  }
  const alert = coherenceAlertFrom(withIssues)
  assert.deepEqual(alert.highlights, ['missing /api/demo'])
  assert.equal(alert.recommendedSweep, 'contracts')
  assert.equal(alert.layers.repoConfig, true)
})

/* -------------------------------------------------------------------------- *
 * Layer 2 repository checker (`scripts/check-coherence.mjs`, Batch COH-3)
 *
 * The checker prints English only, so the assertions below stay ASCII.
 * -------------------------------------------------------------------------- */

/** Repository root of this checkout (apps/bridge/test -> ../../..). */
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const CHECKER = new URL('../../../scripts/check-coherence.mjs', import.meta.url).pathname

test('Layer 2 integration: the real repository wires the checker and passes it', async () => {
  const allowlistPath = path.join(tempDir(), 'allowlist.json')
  approveChecker({ allowlistPath, repoRoot: REPO_ROOT, rel: 'scripts/check-coherence.mjs', absPath: CHECKER })
  const report = await analyzeCoherence(REPO_ROOT, { withRepoConfig: true, allowlistPath })
  assert.equal(report.layers.repoConfig, true)
  assert.equal(report.layers.repoChecker, true)
  assert.equal(report.ok, true)
  assert.equal(report.hardFails.length, 0)
  // Soft signals never flip report.ok to false when all Hard Fails are zero.
  assert.equal(Array.isArray(report.softSignals), true)
  assert.equal(report.softSignals.every((signal) => signal.severity === 'soft'), true)
})

test('Layer 2 CLI: --json contract, exit code and English-only output', () => {
  const out = execFileSync(process.execPath, [CHECKER, '--json'], { cwd: REPO_ROOT, encoding: 'utf8' })
  const parsed = JSON.parse(out)
  assert.equal(parsed.ok, true)
  assert.ok(Array.isArray(parsed.hardFails))
  assert.ok(Array.isArray(parsed.softSignals))
  // Acceptance: nothing printed by the checker may contain CJK / full width text.
  const cjk = /[\u3000-\u303f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uff00-\uffef]/
  assert.equal(cjk.test(out), false)

  const source = fs.readFileSync(CHECKER, 'utf8')
  assert.equal(cjk.test(source), false, 'check-coherence.mjs must stay ASCII')
})

test('analyzeCoherence は同期 fs 呼び出しゼロ・各ファイル最大 1 回の非同期単一パスで同一結果を返す', async () => {
  const root = tempDir()
  write(root, 'src/a.js', 'const ok = 1\n// TODO: clean\n// FIXME: check\nBAD_ONE()\n')
  write(root, 'src/b.js', 'const ok = 2\nBAD_ONE()\nBAD_TWO()\n')
  write(root, 'src/c.js', 'FORBIDDEN_START_LINE\n' + lines(25, '// TODO line'))
  write(root, 'src/ignored-rule.js', 'BAD_ONE()\n')
  // maxDepth (12) を超える深いファイル（git-hotspot フォールバック確認用）
  const deepRel = `${Array.from({ length: 14 }, (_, i) => `d${i}`).join('/')}/deep.js`
  write(root, deepRel, '// HACK deep\nexport const deep = 1\n')
  // SPEC（アクティブ 2 件でバッチ ID 重複 + status:archived 1 件 + docs/archive 1 件）
  write(root, 'docs/SPEC-ONE.md', '# SPEC: ONE\n\n### Batch DUP-1: first\n')
  write(root, 'docs/SPEC-TWO.md', '# SPEC: TWO\n\n### Batch DUP-1: second\n')
  write(root, 'docs/SPEC-OLD.md', '# SPEC: OLD\n\n- **Status**: archived\n\n### Batch DUP-1: old\n')
  write(root, 'docs/archive/SPEC-ARCHIVED.md', '# SPEC: ARCHIVED\n\n### Batch DUP-1: archived\n')
  write(root, 'baseline.json', JSON.stringify({ files: { 'src/c.js': 20 } }))
  write(
    root,
    '.hermes-coherence.json',
    JSON.stringify({
      maxLines: 50,
      hotspotTouches: 5,
      baselineFile: 'baseline.json',
      forbiddenPatterns: [
        { pattern: 'BAD_ONE', ignore: ['src/ignored-rule.js'], message: 'no bad one' },
        { pattern: '[invalid' },
        { pattern: 'BAD_TWO', files: ['src/*.js'] },
        { pattern: '^FORBIDDEN_START_LINE$' },
      ],
    }),
  )

  const syncCalls = { readdirSync: 0, statSync: 0, readFileSync: 0, existsSync: 0 }
  const asyncReadCounts = new Map()
  const origReaddirSync = fs.readdirSync
  const origStatSync = fs.statSync
  const origReadFileSync = fs.readFileSync
  const origExistsSync = fs.existsSync
  const origReadFileAsync = fs.promises.readFile

  fs.readdirSync = function (...args) {
    syncCalls.readdirSync += 1
    return origReaddirSync.apply(this, args)
  }
  fs.statSync = function (...args) {
    syncCalls.statSync += 1
    return origStatSync.apply(this, args)
  }
  fs.readFileSync = function (...args) {
    syncCalls.readFileSync += 1
    return origReadFileSync.apply(this, args)
  }
  fs.existsSync = function (...args) {
    syncCalls.existsSync += 1
    return origExistsSync.apply(this, args)
  }
  fs.promises.readFile = function (target, ...args) {
    const key = path.relative(root, path.resolve(String(target))).split(path.sep).join('/')
    asyncReadCounts.set(key, (asyncReadCounts.get(key) ?? 0) + 1)
    return origReadFileAsync.call(this, target, ...args)
  }

  let report
  try {
    report = await analyzeCoherence(root, {
      debtSpikeLimit: 5,
      gitHotspots: async () => [
        { file: 'src/a.js', touches: 8 },
        { file: 'src/deleted.js', touches: 9 },
        { file: deepRel, touches: 6 },
      ],
    })
  } finally {
    fs.readdirSync = origReaddirSync
    fs.statSync = origStatSync
    fs.readFileSync = origReadFileSync
    fs.existsSync = origExistsSync
    fs.promises.readFile = origReadFileAsync
  }

  // 1) 同期 fs 呼び出しは一切発生しない
  assert.deepEqual(syncCalls, { readdirSync: 0, statSync: 0, readFileSync: 0, existsSync: 0 })

  // 2) 各ソースファイルとアクティブ SPEC は最大 1 回だけ読まれ、docs/archive/ は読まれない
  for (const rel of ['src/a.js', 'src/b.js', 'src/c.js', 'src/ignored-rule.js', deepRel, 'docs/SPEC-ONE.md', 'docs/SPEC-TWO.md']) {
    assert.equal(asyncReadCounts.get(rel), 1, `${rel} must be read exactly once`)
  }
  assert.equal(asyncReadCounts.get('docs/archive/SPEC-ARCHIVED.md') ?? 0, 0, 'archived spec dir must not be read')

  // 3) 出力契約とシグナル順序が維持される
  assert.equal(report.ok, false)
  assert.equal(report.recommendedSweep, 'contracts')
  assert.equal(report.summary.activeSpecCount, 2)
  assert.equal(report.summary.archivedSpecCount, 2)
  assert.equal(report.summary.duplicateBatchIdCount, 1)
  assert.equal(report.summary.hotspotCount, 2)
  assert.deepEqual(
    report.hotspots.map((h) => h.file),
    ['src/a.js', deepRel],
  )
  assert.deepEqual(
    report.hardFails.map((h) => ({ pattern: h.pattern, files: h.files })),
    [
      {
        pattern: 'BAD_ONE',
        files: [
          { file: 'src/a.js', line: 4 },
          { file: 'src/b.js', line: 2 },
        ],
      },
      { pattern: 'BAD_TWO', files: [{ file: 'src/b.js', line: 3 }] },
      { pattern: '^FORBIDDEN_START_LINE$', files: [{ file: 'src/c.js', line: 1 }] },
    ],
  )
  assert.deepEqual(
    report.softSignals.map((s) => s.rule),
    ['file-bloat', 'git-hotspot', 'git-hotspot', 'duplicate-batch-id', 'debt-spike', 'forbidden-pattern'],
  )
})

test('coherence helpers はリポジトリ外への symlink と dangling symlink を拒否し内部 symlink は許可する', async () => {
  const root = tempDir()
  const outside = tempDir()

  // External targets that must never be read or executed
  const outsideCfg = write(outside, 'outside-config.json', JSON.stringify({ maxLines: 5 }))
  const outsideBaseline = write(outside, 'outside-baseline.json', JSON.stringify({ files: { 'src/app.js': 1 } }))
  const outsideChecker = write(
    outside,
    'outside-checker.mjs',
    'process.stdout.write(JSON.stringify({ ok: false, hardFails: [{ rule: "escaped", message: "ran outside" }], softSignals: [] }))\n',
  )
  const outsideSpec = write(outside, 'SPEC-OUTSIDE.md', '# SPEC: OUTSIDE\n\n### Batch DUP-X: outside\n')
  const outsideDocs = path.join(outside, 'ext-docs')
  fs.mkdirSync(outsideDocs, { recursive: true })
  write(outsideDocs, 'SPEC-DIR-OUT.md', '# SPEC: DIR OUT\n\n### Batch DUP-X: dir out\n')

  // Repo files + valid internal symlinks
  write(root, 'src/app.js', lines(10))
  const realBaseline = write(root, 'scripts/real-baseline.json', JSON.stringify({ files: { 'src/app.js': 5 } }))
  const realChecker = write(
    root,
    'scripts/real-checker.mjs',
    'process.stdout.write(JSON.stringify({ ok: true, hardFails: [], softSignals: [] }))\n',
  )
  const realSpec = write(root, 'SPEC-LOCAL.md', '# SPEC: LOCAL\n\n### Batch DUP-X: local\n')
  fs.mkdirSync(path.join(root, 'docs'), { recursive: true })

  fs.symlinkSync(realBaseline, path.join(root, 'baseline-inside.json'))
  fs.symlinkSync(outsideBaseline, path.join(root, 'baseline-outside.json'))
  fs.symlinkSync(realChecker, path.join(root, 'scripts/checker-inside.mjs'))
  fs.symlinkSync(outsideChecker, path.join(root, 'scripts/checker-outside.mjs'))
  fs.symlinkSync(outsideDocs, path.join(root, 'ext-dir'))
  fs.symlinkSync(path.join(outside, 'missing-out.json'), path.join(root, 'dangling-out.json'))
  fs.symlinkSync(path.join(root, 'missing-in.json'), path.join(root, 'dangling-in.json'))
  fs.symlinkSync(outsideSpec, path.join(root, 'docs/SPEC-OUTSIDE-LINK.md'))
  fs.symlinkSync(realSpec, path.join(root, 'docs/SPEC-INSIDE-LINK.md'))

  // 1) resolveInsideRepo rejects external file symlink, external dir symlink, and dangling symlinks; allows internal symlink
  assert.equal(resolveInsideRepo(root, 'baseline-outside.json'), null)
  assert.equal(resolveInsideRepo(root, 'scripts/checker-outside.mjs'), null)
  assert.equal(resolveInsideRepo(root, 'ext-dir/SPEC-DIR-OUT.md'), null)
  assert.equal(resolveInsideRepo(root, 'ext-dir/nonexistent.mjs'), null)
  assert.equal(resolveInsideRepo(root, 'dangling-out.json'), null)
  assert.equal(resolveInsideRepo(root, 'dangling-in.json'), null)
  assert.equal(resolveInsideRepo(root, 'baseline-inside.json'), path.join(root, 'baseline-inside.json'))
  assert.equal(resolveInsideRepo(root, 'scripts/checker-inside.mjs'), path.join(root, 'scripts/checker-inside.mjs'))

  // 2) runRepoChecker refuses symlinked external checker
  const checkerRes = await runRepoChecker(root, 'scripts/checker-outside.mjs')
  assert.equal(checkerRes.ok, false)
  assert.match(checkerRes.softSignals[0].message, /relative/)
  const insideCheckerRes = await runRepoChecker(root, 'scripts/checker-inside.mjs')
  assert.equal(insideCheckerRes.ok, true)

  // 3) duplicateBatchIds and analyzeCoherence ignore external symlinked SPEC files
  assert.deepEqual(duplicateBatchIds(root), [
    { batchId: 'DUP-X', files: ['SPEC-LOCAL.md', 'docs/SPEC-INSIDE-LINK.md'] },
  ])

  // 4) analyzeCoherence ignores external baselineFile symlink (does not apply limit 1 -> no file-bloat for 10-line app.js)
  write(root, '.hermes-coherence.json', JSON.stringify({ maxLines: 50, baselineFile: 'baseline-outside.json' }))
  const reportOutsideBase = await analyzeCoherence(root, { gitHotspots: noGit })
  assert.equal(reportOutsideBase.softSignals.some((s) => s.rule === 'file-bloat'), false)
  assert.equal(reportOutsideBase.summary.activeSpecCount, 2)

  // Valid internal baselineFile symlink IS applied (limit 5 < 10 lines -> file-bloat)
  write(root, '.hermes-coherence.json', JSON.stringify({ maxLines: 50, baselineFile: 'baseline-inside.json' }))
  const reportInsideBase = await analyzeCoherence(root, { gitHotspots: noGit })
  assert.equal(reportInsideBase.softSignals.some((s) => s.rule === 'file-bloat' && s.file === 'src/app.js'), true)

  // 5) readRepoConfig & analyzeCoherence reject symlinked .hermes-coherence.json pointing outside
  const repoSymCfg = tempDir()
  write(repoSymCfg, 'src/a.js', lines(10))
  fs.symlinkSync(outsideCfg, path.join(repoSymCfg, '.hermes-coherence.json'))
  assert.equal(readRepoConfig(repoSymCfg), null)
  const cfgReport = await analyzeCoherence(repoSymCfg, { gitHotspots: noGit })
  assert.equal(cfgReport.layers.repoConfig, false)

  // 6) Symlinked docs directory pointing outside is ignored by duplicateBatchIds & analyzeCoherence
  const repoSymDocs = tempDir()
  fs.symlinkSync(outsideDocs, path.join(repoSymDocs, 'docs'))
  assert.deepEqual(duplicateBatchIds(repoSymDocs), [])
  const docsReport = await analyzeCoherence(repoSymDocs, { gitHotspots: noGit })
  assert.equal(docsReport.summary.activeSpecCount, 0)

  // 7) Repo root itself reached via a symlinked parent works normally
  const aliasDir = tempDir()
  const repoAlias = path.join(aliasDir, 'repo-alias')
  fs.symlinkSync(root, repoAlias)
  assert.equal(resolveInsideRepo(repoAlias, 'baseline-inside.json'), path.join(repoAlias, 'baseline-inside.json'))
  assert.equal(resolveInsideRepo(repoAlias, 'baseline-outside.json'), null)
})

test('per-file metadata cache: warm runs skip fs.promises.readFile for unchanged files and invalidate on content, rule, deletion, and clearCoherenceCache', async () => {
  clearCoherenceCache()
  const root = tempDir()
  const deepRel = `${Array.from({ length: 14 }, (_, i) => `d${i}`).join('/')}/deep.js`
  const aAbs = write(root, 'src/a.js', 'const ok = 1\n// TODO: one\nBAD_ONE()\n')
  const bAbs = write(root, 'src/b.js', 'const ok = 2\n// FIXME: two\n')
  write(root, 'src/c.js', lines(30))
  write(root, deepRel, '// HACK: deep\nexport const deep = 1\n')
  write(
    root,
    '.hermes-coherence.json',
    JSON.stringify({
      maxLines: 25,
      hotspotTouches: 5,
      forbiddenPatterns: [{ pattern: 'BAD_ONE', message: 'no bad one' }],
    }),
  )

  const git = async () => [
    { file: 'src/a.js', touches: 8 },
    { file: deepRel, touches: 6 },
  ]
  const stripTime = (r) => {
    const { generatedAt: _ignored, ...rest } = r
    return rest
  }
  const runMeasured = async (extraOpts = {}) => {
    const readCounts = new Map()
    const syncCalls = { readdirSync: 0, statSync: 0, readFileSync: 0, existsSync: 0 }
    const origReaddirSync = fs.readdirSync
    const origStatSync = fs.statSync
    const origReadFileSync = fs.readFileSync
    const origExistsSync = fs.existsSync
    const origReadFileAsync = fs.promises.readFile
    fs.readdirSync = function (...args) {
      syncCalls.readdirSync += 1
      return origReaddirSync.apply(this, args)
    }
    fs.statSync = function (...args) {
      syncCalls.statSync += 1
      return origStatSync.apply(this, args)
    }
    fs.readFileSync = function (...args) {
      syncCalls.readFileSync += 1
      return origReadFileSync.apply(this, args)
    }
    fs.existsSync = function (...args) {
      syncCalls.existsSync += 1
      return origExistsSync.apply(this, args)
    }
    fs.promises.readFile = function (target, ...args) {
      const key = path.relative(root, path.resolve(String(target))).split(path.sep).join('/')
      readCounts.set(key, (readCounts.get(key) ?? 0) + 1)
      return origReadFileAsync.call(this, target, ...args)
    }
    try {
      const report = await analyzeCoherence(root, { debtSpikeLimit: 3, gitHotspots: git, ...extraOpts })
      return { report, readCounts, syncCalls }
    } finally {
      fs.readdirSync = origReaddirSync
      fs.statSync = origStatSync
      fs.readFileSync = origReadFileSync
      fs.existsSync = origExistsSync
      fs.promises.readFile = origReadFileAsync
    }
  }

  try {
    // 1) Cold run reads every source file (including deep hotspot fallback) once
    const cold = await runMeasured()
    assert.deepEqual(cold.syncCalls, { readdirSync: 0, statSync: 0, readFileSync: 0, existsSync: 0 })
    for (const rel of ['src/a.js', 'src/b.js', 'src/c.js', deepRel]) {
      assert.equal(cold.readCounts.get(rel), 1, `cold run should read ${rel} once`)
    }

    // 2) Warm run skips fs.promises.readFile for all unchanged source files and returns deep-equal report
    const warm = await runMeasured()
    assert.deepEqual(warm.syncCalls, { readdirSync: 0, statSync: 0, readFileSync: 0, existsSync: 0 })
    for (const rel of ['src/a.js', 'src/b.js', 'src/c.js', deepRel]) {
      assert.equal(warm.readCounts.get(rel) ?? 0, 0, `warm run must skip readFile for unchanged ${rel}`)
    }
    assert.deepEqual(stripTime(warm.report), stripTime(cold.report))

    // 3) Modifying a single source file re-reads only that file and matches a cold scan
    write(root, 'src/a.js', 'const ok = 1\n// TODO: one\n// TODO: two\n// TODO: three\n')
    const afterEdit = await runMeasured()
    assert.equal(afterEdit.readCounts.get('src/a.js'), 1, 'edited file must be re-read')
    for (const rel of ['src/b.js', 'src/c.js', deepRel]) {
      assert.equal(afterEdit.readCounts.get(rel) ?? 0, 0, `untouched ${rel} must stay cached`)
    }
    clearCoherenceCache()
    const coldAfterEdit = await runMeasured()
    assert.deepEqual(stripTime(afterEdit.report), stripTime(coldAfterEdit.report))

    // 4) Modifying forbiddenPatterns in .hermes-coherence.json invalidates pattern cache and matches cold scan
    write(
      root,
      '.hermes-coherence.json',
      JSON.stringify({
        maxLines: 25,
        hotspotTouches: 5,
        forbiddenPatterns: [{ pattern: 'const ok = 2', message: 'no ok 2' }],
      }),
    )
    const afterRuleEdit = await runMeasured()
    assert.equal(afterRuleEdit.report.ok, false)
    assert.equal(afterRuleEdit.report.hardFails[0].files[0].file, 'src/b.js')
    clearCoherenceCache()
    const coldAfterRuleEdit = await runMeasured()
    assert.deepEqual(stripTime(afterRuleEdit.report), stripTime(coldAfterRuleEdit.report))

    // 5) Passing withRepoConfig: false invalidates pattern signature and matches cold scan
    const noCfgWarm = await runMeasured({ withRepoConfig: false })
    clearCoherenceCache()
    const noCfgCold = await runMeasured({ withRepoConfig: false })
    assert.deepEqual(stripTime(noCfgWarm.report), stripTime(noCfgCold.report))

    // 6) clearCoherenceCache(absPath) invalidates only the specified file
    await runMeasured() // re-warm with default config
    clearCoherenceCache(bAbs)
    const afterSingleClear = await runMeasured()
    assert.equal(afterSingleClear.readCounts.get('src/b.js'), 1, 'cleared path must be re-read')
    assert.equal(afterSingleClear.readCounts.get('src/a.js') ?? 0, 0, 'other paths must stay cached')
    assert.equal(afterSingleClear.readCounts.get('src/c.js') ?? 0, 0, 'other paths must stay cached')

    // 7) Deleting a file prunes its cache entry and matches cold scan
    fs.unlinkSync(aAbs)
    const afterDelete = await runMeasured()
    clearCoherenceCache()
    const coldAfterDelete = await runMeasured()
    assert.deepEqual(stripTime(afterDelete.report), stripTime(coldAfterDelete.report))
    assert.equal(afterDelete.report.hotspots.some((h) => h.file === 'src/a.js'), false)

    // 8) Oversized file (> 2 MiB) is skipped without reading and matches cold scan
    write(root, 'src/huge.js', 'x'.repeat(2 * 1024 * 1024 + 10))
    const withHuge = await runMeasured()
    assert.equal(withHuge.readCounts.get('src/huge.js') ?? 0, 0, 'oversized file must not be read')
    clearCoherenceCache()
    const coldWithHuge = await runMeasured()
    assert.deepEqual(stripTime(withHuge.report), stripTime(coldWithHuge.report))

    // 9) Transient readFile error is not cached so the next scan retries cleanly
    clearCoherenceCache()
    const origRead = fs.promises.readFile
    let failOnce = true
    fs.promises.readFile = function (target, ...args) {
      if (failOnce && path.resolve(String(target)) === bAbs) {
        failOnce = false
        return Promise.reject(Object.assign(new Error('transient EIO'), { code: 'EIO' }))
      }
      return origRead.call(this, target, ...args)
    }
    let failedRun
    try {
      failedRun = await analyzeCoherence(root, { debtSpikeLimit: 3, gitHotspots: git })
    } finally {
      fs.promises.readFile = origRead
    }
    assert.equal(failedRun.hardFails.length, 0, 'transient read failure skips unreadable file')
    const recoveredRun = await runMeasured()
    assert.equal(recoveredRun.readCounts.get('src/b.js'), 1, 'next scan must retry after transient read failure')
    assert.equal(recoveredRun.report.ok, false)
    assert.equal(recoveredRun.report.hardFails[0].files[0].file, 'src/b.js')
  } finally {
    clearCoherenceCache()
  }
})


