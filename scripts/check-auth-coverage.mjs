#!/usr/bin/env node
/**
 * Zero-dependency per-module V8 LCOV coverage gate for auth & pairing modules.
 *
 * Runs the Node 22 built-in test runner with `--experimental-test-coverage`
 * and `--test-reporter=lcov` against the targeted auth/pairing test suite,
 * scopes reporting to the 6 security-critical auth/pairing/rate-limit/path
 * modules, parses LCOV records (`SF:`, `BRF:`, `BRH:`, `LF:`, `LH:`), and
 * enforces per-module branch coverage floors.
 */

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

export const SOURCE_PREFIXES = ['apps/bridge/src/', 'apps/web/src/']

export const MODULE_FLOORS = [
  { path: 'apps/bridge/src/auth.js', minBranches: 90 },
  { path: 'apps/bridge/src/pair-codes.js', minBranches: 90 },
  { path: 'apps/bridge/src/lib/path-containment.js', minBranches: 90 },
  { path: 'apps/web/src/lib/pairing.js', minBranches: 90 },
  { path: 'apps/bridge/src/http/login-page.js', minBranches: 85 },
  { path: 'apps/bridge/src/http/rate-limit.js', minBranches: 90 },
]

export const COVERAGE_INCLUDE = MODULE_FLOORS.map((mod) => mod.path)

export const AUTH_TEST_FILES = [
  'apps/bridge/test/core.test.js',
  'apps/bridge/test/auth-branches.test.js',
  'apps/bridge/test/auth-route.test.js',
  'apps/bridge/test/pair-codes.test.js',
  'apps/bridge/test/login-page.test.js',
  'apps/bridge/test/rate-limit.test.js',
  'apps/bridge/test/path-containment.test.js',
  'apps/web/test/pairing.test.js',
]

/**
 * Normalize an LCOV `SF:` path into a POSIX relative path from `rootDir`.
 */
export function normalizeSourcePath(rawPath, rootDir = ROOT) {
  const trimmed = String(rawPath ?? '').trim()
  if (!trimmed) return ''
  const unified = trimmed.replaceAll('\\', '/')
  const normalizedRoot = path.resolve(rootDir).replaceAll('\\', '/').replace(/\/+$/, '')
  if (unified.startsWith(`${normalizedRoot}/`)) {
    return unified.slice(normalizedRoot.length + 1)
  }
  if (path.isAbsolute(trimmed)) {
    return path.relative(rootDir, trimmed).replaceAll('\\', '/')
  }
  return unified.replace(/^\.\//, '')
}

/**
 * Return true if `relPath` is within the scoped source directories.
 */
export function isMeasuredSourcePath(relPath) {
  return SOURCE_PREFIXES.some((prefix) => relPath.startsWith(prefix))
}

/**
 * Compute exact percentage `(hit / found) * 100`.
 */
export function computePercent(hit, found, { emptyValue = 100 } = {}) {
  if (!Number.isFinite(found) || found <= 0) return emptyValue
  return (hit / found) * 100
}

/**
 * Parse LCOV text into a Map keyed by normalized POSIX relative path.
 * Extracts `SF:`, `BRF:`, `BRH:`, `LF:`, and `LH:` records.
 */
export function parseLcov(lcovText, { rootDir = ROOT } = {}) {
  const records = new Map()
  let current = null

  const commit = () => {
    if (!current || !current.path) {
      current = null
      return
    }
    const existing = records.get(current.path)
    if (existing) {
      existing.branchesFound += current.branchesFound
      existing.branchesHit += current.branchesHit
      existing.linesFound += current.linesFound
      existing.linesHit += current.linesHit
    } else {
      records.set(current.path, current)
    }
    current = null
  }

  for (const rawLine of String(lcovText ?? '').split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    if (line.startsWith('SF:')) {
      if (current) commit()
      const relPath = normalizeSourcePath(line.slice(3), rootDir)
      current = {
        path: relPath,
        branchesFound: 0,
        branchesHit: 0,
        linesFound: 0,
        linesHit: 0,
      }
      continue
    }
    if (!current) continue
    if (line === 'end_of_record') {
      commit()
    } else if (line.startsWith('BRF:')) {
      current.branchesFound = Number.parseInt(line.slice(4), 10) || 0
    } else if (line.startsWith('BRH:')) {
      current.branchesHit = Number.parseInt(line.slice(4), 10) || 0
    } else if (line.startsWith('LF:')) {
      current.linesFound = Number.parseInt(line.slice(3), 10) || 0
    } else if (line.startsWith('LH:')) {
      current.linesHit = Number.parseInt(line.slice(3), 10) || 0
    }
  }
  if (current) commit()

  return records
}

/**
 * Evaluate parsed LCOV records against per-module branch coverage floors.
 */
export function evaluateCoverage(records, { moduleFloors = MODULE_FLOORS } = {}) {
  const failures = []
  const modules = []

  for (const rule of moduleFloors) {
    const record = records.get(rule.path)
    if (!record || !isMeasuredSourcePath(record.path)) {
      modules.push({
        path: rule.path,
        minBranches: rule.minBranches,
        missing: true,
        branchesHit: 0,
        branchesFound: 0,
        branchPct: null,
        linesHit: 0,
        linesFound: 0,
        linePct: null,
        passed: false,
      })
      failures.push({
        target: rule.path,
        metric: 'branches',
        measured: null,
        floor: rule.minBranches,
        gap: rule.minBranches,
        missing: true,
      })
      continue
    }

    const branchPct = computePercent(record.branchesHit, record.branchesFound, { emptyValue: 100 })
    const linePct = computePercent(record.linesHit, record.linesFound, { emptyValue: 100 })
    const passed = branchPct >= rule.minBranches

    modules.push({
      path: rule.path,
      minBranches: rule.minBranches,
      missing: false,
      branchesHit: record.branchesHit,
      branchesFound: record.branchesFound,
      branchPct,
      linesHit: record.linesHit,
      linesFound: record.linesFound,
      linePct,
      passed,
    })

    if (!passed) {
      failures.push({
        target: rule.path,
        metric: 'branches',
        measured: branchPct,
        floor: rule.minBranches,
        gap: rule.minBranches - branchPct,
        missing: false,
      })
    }
  }

  return {
    passed: failures.length === 0,
    modules,
    failures,
  }
}

function fmtPct(value) {
  if (value === null || value === undefined) return 'MISSING'
  return `${value.toFixed(2)}%`
}

/**
 * Format a human-readable coverage summary table and failure list.
 */
export function formatCoverageReport(evaluation) {
  const lines = []
  const pathWidth = Math.max(
    44,
    ...evaluation.modules.map((m) => m.path.length),
  )

  const header = [
    'Target'.padEnd(pathWidth),
    'Branches'.padStart(10),
    'Floor'.padStart(8),
    'Lines'.padStart(10),
    'Status'.padStart(8),
  ].join('  ')
  const rule = '-'.repeat(header.length)

  lines.push('check-auth-coverage: V8 LCOV auth/pairing module coverage summary')
  lines.push(rule)
  lines.push(header)
  lines.push(rule)

  for (const mod of evaluation.modules) {
    const status = mod.passed ? 'PASS' : 'FAIL'
    lines.push(
      [
        mod.path.padEnd(pathWidth),
        fmtPct(mod.branchPct).padStart(10),
        fmtPct(mod.minBranches).padStart(8),
        fmtPct(mod.linePct).padStart(10),
        status.padStart(8),
      ].join('  '),
    )
  }

  lines.push(rule)

  if (evaluation.failures.length > 0) {
    lines.push(`check-auth-coverage: FAILED (${evaluation.failures.length} threshold violation(s))`)
    for (const fail of evaluation.failures) {
      if (fail.missing) {
        lines.push(
          `  FAIL ${fail.target} [${fail.metric}]: missing from LCOV output (required >= ${fail.floor.toFixed(2)}%, gap ${fail.gap.toFixed(2)}%)`,
        )
      } else {
        lines.push(
          `  FAIL ${fail.target} [${fail.metric}]: measured ${fail.measured.toFixed(2)}% < required ${fail.floor.toFixed(2)}% (gap ${fail.gap.toFixed(2)}%)`,
        )
      }
    }
  } else {
    lines.push(`check-auth-coverage: OK - all ${evaluation.modules.length} auth/pairing module coverage floors met`)
  }

  return lines.join('\n')
}

/**
 * Resolve the targeted auth/pairing test files and verify they exist under `rootDir`.
 */
export function collectTestFiles(rootDir = ROOT, testFiles = AUTH_TEST_FILES) {
  const missing = []
  const existing = []
  for (const relPath of testFiles) {
    const absPath = path.join(rootDir, relPath)
    if (fs.existsSync(absPath)) {
      existing.push(relPath)
    } else {
      missing.push(relPath)
    }
  }
  return { existing, missing }
}

function parseCliArgs(argv) {
  let lcovFile = null
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--lcov-file' && argv[i + 1]) {
      lcovFile = argv[i + 1]
      i += 1
    } else if (arg.startsWith('--lcov-file=')) {
      lcovFile = arg.slice('--lcov-file='.length)
    }
  }
  return { lcovFile }
}

/**
 * Execute the coverage gate (either by running `node --test` with V8 LCOV
 * coverage on the auth/pairing test suite or by reading a pre-generated LCOV
 * file via `--lcov-file`).
 */
export function runCoverageGate({ rootDir = ROOT, lcovFile = null } = {}) {
  let lcovText = ''
  let testExitCode = 0

  if (lcovFile) {
    const resolved = path.resolve(lcovFile)
    if (!fs.existsSync(resolved)) {
      console.error(`check-auth-coverage: LCOV file not found: ${resolved}`)
      return 1
    }
    lcovText = fs.readFileSync(resolved, 'utf8')
  } else {
    const { existing: testFiles, missing } = collectTestFiles(rootDir)
    if (missing.length > 0) {
      console.error(`check-auth-coverage: missing required auth test file(s): ${missing.join(', ')}`)
      return 1
    }
    if (testFiles.length === 0) {
      console.error('check-auth-coverage: no auth test files configured')
      return 1
    }

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-pilot-cov-'))
    const tmpLcov = path.join(tmpDir, 'lcov.info')

    try {
      const args = [
        '--test',
        '--experimental-test-coverage',
        ...COVERAGE_INCLUDE.map((pattern) => `--test-coverage-include=${pattern}`),
        '--test-reporter=lcov',
        `--test-reporter-destination=${tmpLcov}`,
        '--test-reporter=dot',
        '--test-reporter-destination=stderr',
        ...testFiles,
      ]

      const result = spawnSync(process.execPath, args, {
        cwd: rootDir,
        stdio: ['ignore', 'ignore', 'inherit'],
      })

      if (result.error) {
        console.error(`check-auth-coverage: failed to launch node --test: ${result.error.message}`)
        return 1
      }

      testExitCode = typeof result.status === 'number' ? result.status : 1

      if (!fs.existsSync(tmpLcov)) {
        console.error('check-auth-coverage: node --test did not produce LCOV output')
        return 1
      }

      lcovText = fs.readFileSync(tmpLcov, 'utf8')
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  }

  const records = parseLcov(lcovText, { rootDir })
  const evaluation = evaluateCoverage(records)
  const report = formatCoverageReport(evaluation)

  if (evaluation.passed && testExitCode === 0) {
    console.log(report)
    return 0
  }

  console.error(report)
  if (testExitCode !== 0) {
    console.error(`check-auth-coverage: underlying test run exited with code ${testExitCode}`)
  }
  return 1
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  const { lcovFile } = parseCliArgs(process.argv.slice(2))
  process.exit(runCoverageGate({ lcovFile }))
}
