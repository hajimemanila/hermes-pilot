import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  AUTH_TEST_FILES,
  MODULE_FLOORS,
  collectTestFiles,
  evaluateCoverage,
  formatCoverageReport,
  normalizeSourcePath,
  parseLcov,
} from '../../../scripts/check-auth-coverage.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const SCRIPT = path.join(ROOT, 'scripts', 'check-auth-coverage.mjs')

function makeRecord(sf, { brf, brh, lf, lh }) {
  return [
    'TN:',
    `SF:${sf}`,
    `BRF:${brf}`,
    `BRH:${brh}`,
    `LF:${lf}`,
    `LH:${lh}`,
    'end_of_record',
  ].join('\n')
}

function makePassingLcov(overrides = {}) {
  const defaults = {
    'apps/bridge/src/auth.js': { brf: 100, brh: 90, lf: 100, lh: 95 },
    'apps/bridge/src/pair-codes.js': { brf: 40, brh: 36, lf: 100, lh: 95 },
    'apps/bridge/src/lib/path-containment.js': { brf: 50, brh: 45, lf: 100, lh: 95 },
    'apps/web/src/lib/pairing.js': { brf: 60, brh: 54, lf: 100, lh: 95 },
    'apps/bridge/src/http/login-page.js': { brf: 20, brh: 17, lf: 100, lh: 95 },
    'apps/bridge/src/http/rate-limit.js': { brf: 20, brh: 18, lf: 44, lh: 44 },
  }
  const merged = { ...defaults, ...overrides }
  return Object.entries(merged)
    .filter(([, stats]) => stats !== null)
    .map(([sf, stats]) => makeRecord(sf, stats))
    .join('\n')
}

test('MODULE_FLOORS covers all 6 auth/pairing/rate-limit/path modules and AUTH_TEST_FILES exist', () => {
  assert.equal(MODULE_FLOORS.length, 6)
  const paths = MODULE_FLOORS.map((m) => m.path)
  assert.deepEqual(paths, [
    'apps/bridge/src/auth.js',
    'apps/bridge/src/pair-codes.js',
    'apps/bridge/src/lib/path-containment.js',
    'apps/web/src/lib/pairing.js',
    'apps/bridge/src/http/login-page.js',
    'apps/bridge/src/http/rate-limit.js',
  ])
  const { existing, missing } = collectTestFiles(ROOT)
  assert.deepEqual(missing, [])
  assert.deepEqual(existing, AUTH_TEST_FILES)
  assert.equal(AUTH_TEST_FILES.length, 8)
})

test('normalizeSourcePath normalizes relative, absolute, and Windows-style paths', () => {
  assert.equal(normalizeSourcePath('./apps/bridge/src/auth.js', ROOT), 'apps/bridge/src/auth.js')
  assert.equal(normalizeSourcePath(path.join(ROOT, 'apps/bridge/src/auth.js'), ROOT), 'apps/bridge/src/auth.js')
  assert.equal(normalizeSourcePath('apps\\web\\src\\lib\\pairing.js', ROOT), 'apps/web/src/lib/pairing.js')
})

test('parseLcov extracts SF, BRF, BRH, LF, LH and handles trailing record without end_of_record', () => {
  const sample = [
    makeRecord('apps/bridge/src/auth.js', { brf: 106, brh: 104, lf: 242, lh: 242 }),
    'SF:apps/web/src/lib/pairing.js',
    'BRF:62',
    'BRH:60',
    'LF:136',
    'LH:130',
  ].join('\n')

  const records = parseLcov(sample, { rootDir: ROOT })
  assert.equal(records.size, 2)
  assert.deepEqual(records.get('apps/bridge/src/auth.js'), {
    path: 'apps/bridge/src/auth.js',
    branchesFound: 106,
    branchesHit: 104,
    linesFound: 242,
    linesHit: 242,
  })
  assert.deepEqual(records.get('apps/web/src/lib/pairing.js'), {
    path: 'apps/web/src/lib/pairing.js',
    branchesFound: 62,
    branchesHit: 60,
    linesFound: 136,
    linesHit: 130,
  })
})

test('evaluateCoverage passes when all 6 target modules meet thresholds regardless of unrelated files', () => {
  const lcov = [
    makePassingLcov(),
    makeRecord('apps/web/src/features/UnrelatedPane.jsx', { brf: 1000, brh: 100, lf: 1000, lh: 200 }),
    makeRecord('apps/bridge/test/auth-branches.test.js', { brf: 1000, brh: 0, lf: 1000, lh: 0 }),
  ].join('\n')

  const result = evaluateCoverage(parseLcov(lcov, { rootDir: ROOT }))
  assert.equal(result.passed, true)
  assert.equal(result.failures.length, 0)
  assert.equal(result.modules.length, 6)
})

test('evaluateCoverage fails when any of the 6 target modules drops below its branch floor', () => {
  for (const mod of MODULE_FLOORS) {
    const belowFloor =
      mod.minBranches === 90
        ? { brf: 10000, brh: 8999, lf: 100, lh: 100 }
        : { brf: 100, brh: 84, lf: 100, lh: 100 }
    const lcov = makePassingLcov({ [mod.path]: belowFloor })
    const result = evaluateCoverage(parseLcov(lcov, { rootDir: ROOT }))
    assert.equal(result.passed, false, `expected failure for ${mod.path}`)
    const match = result.failures.find((f) => f.target === mod.path && f.metric === 'branches')
    assert.ok(match, `expected failure entry for ${mod.path}`)
    assert.equal(match.missing, false)
    assert.equal(match.floor, mod.minBranches)
    assert.ok(match.gap > 0)
  }
})

test('evaluateCoverage fails when a target module is missing from LCOV output', () => {
  const lcov = makePassingLcov({ 'apps/bridge/src/http/rate-limit.js': null })
  const result = evaluateCoverage(parseLcov(lcov, { rootDir: ROOT }))
  assert.equal(result.passed, false)
  const match = result.failures.find((f) => f.target === 'apps/bridge/src/http/rate-limit.js')
  assert.ok(match)
  assert.equal(match.missing, true)
  const report = formatCoverageReport(result)
  assert.match(report, /apps\/bridge\/src\/http\/rate-limit\.js/)
  assert.match(report, /missing from LCOV output/)
  assert.match(report, /90\.00%/)
})

test('CLI exits 0 on passing LCOV and non-zero with detailed failure output on failing LCOV', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'check-auth-cov-test-'))
  try {
    const passFile = path.join(tmpDir, 'pass.lcov')
    fs.writeFileSync(passFile, makePassingLcov())
    const passRun = spawnSync(process.execPath, [SCRIPT, '--lcov-file', passFile], { encoding: 'utf8' })
    assert.equal(passRun.status, 0, passRun.stderr)
    assert.match(passRun.stdout, /check-auth-coverage: OK/)
    assert.match(passRun.stdout, /apps\/bridge\/src\/http\/rate-limit\.js/)

    const failFile = path.join(tmpDir, 'fail.lcov')
    fs.writeFileSync(
      failFile,
      makePassingLcov({
        'apps/bridge/src/http/rate-limit.js': { brf: 20, brh: 15, lf: 44, lh: 44 },
      }),
    )
    const failRun = spawnSync(process.execPath, [SCRIPT, '--lcov-file', failFile], { encoding: 'utf8' })
    assert.notEqual(failRun.status, 0)
    assert.match(failRun.stderr, /apps\/bridge\/src\/http\/rate-limit\.js/)
    assert.match(failRun.stderr, /75\.00%/)
    assert.match(failRun.stderr, /90\.00%/)
    assert.match(failRun.stderr, /gap 15\.00%/)
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})
