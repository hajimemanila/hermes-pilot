/**
 * Regression guard for pairing, migration, rate-limit, and public-path docs.
 *
 * Anchors active guides (`README.md`, `README.ja.md`, `docs/OPERATIONS.md`,
 * `docs/wiki/ja/Manual-Installation-and-Setup.md`) against live bridge defaults
 * in `apps/bridge/src/http/rate-limit.js` and `apps/bridge/src/server.js` so
 * stale `120/min` read limits, QR permanent-token claims, `kanban.db` tag
 * rewrite claims, and omitted `POST /api/auth/login` exceptions cannot creep back.
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(HERE, '..', '..', '..')

const RATE_LIMIT_SRC = fs.readFileSync(path.join(REPO_ROOT, 'apps/bridge/src/http/rate-limit.js'), 'utf8')
const SERVER_SRC = fs.readFileSync(path.join(REPO_ROOT, 'apps/bridge/src/server.js'), 'utf8')

/** Extract live numeric defaults from rate-limit.js and server.js. */
function readLiveRateDefaults() {
  const readMatch = RATE_LIMIT_SRC.match(/export function readAllowed\([^)]*max\s*=\s*(\d+)/)
  const writeMatch = RATE_LIMIT_SRC.match(/export function writeAllowed\([^)]*max\s*=\s*(\d+)/)
  const loginMatch = RATE_LIMIT_SRC.match(/export function loginAllowed\([^)]*max\s*=\s*(\d+)/)
  assert.ok(readMatch, 'Expected readAllowed default max in rate-limit.js')
  assert.ok(writeMatch, 'Expected writeAllowed default max in rate-limit.js')
  assert.ok(loginMatch, 'Expected loginAllowed default max in rate-limit.js')

  const serverReadDefaults = [...SERVER_SRC.matchAll(/cfg\.rate\.maxReads\s*\?\?\s*(\d+)/g)].map((m) => Number(m[1]))
  assert.ok(serverReadDefaults.length > 0, 'Expected readAllowed calls with cfg.rate.maxReads ?? <n> in server.js')
  for (const val of serverReadDefaults) {
    assert.equal(val, Number(readMatch[1]), 'server.js read fallback must match rate-limit.js readAllowed default')
  }

  return {
    reads: Number(readMatch[1]),
    writes: Number(writeMatch[1]),
    logins: Number(loginMatch[1]),
  }
}

const STALE_RULES = [
  {
    kind: 'stale-read-rate-limit',
    re: /(?:Reads\s+120\/min|読み取り\s*120\s*回\/分)/i,
    detail: 'reverted to stale 120/min read rate limit',
  },
  {
    kind: 'stale-qr-app-token',
    re: /(?:The QR contains the app token|QR\s*にはアプリトークンが入っています)/i,
    detail: 'claims QR contains the permanent app token instead of a one-time pairing code',
  },
  {
    kind: 'stale-kanban-rewrite',
    re: /(?:kanban\s+`?\[akapen\]`?\s+tags?\s+rewritten\s+to\s+`?\[review\]`?|カンバンの\s*`?\[akapen\]`?\s*タグを\s*`?\[review\]`?\s*に書換)/i,
    detail: 'claims migration rewrites [akapen] tags in kanban.db',
  },
]

/**
 * Scan a documentation string for stale pairing, migration, rate-limit, or
 * public-path claims.
 * @param {string} content
 * @param {string} fileLabel
 * @param {{
 *   rates?: { reads: number, writes: number, logins: number },
 *   requireRates?: boolean,
 *   requirePublicLogin?: boolean,
 *   requirePairingCode?: boolean,
 *   requireMigrationConsent?: boolean,
 * }} [opts]
 */
function scanSecurityDoc(content, fileLabel, opts = {}) {
  const violations = []
  const lines = content.split(/\r?\n/)

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    for (const rule of STALE_RULES) {
      if (rule.re.test(line)) {
        violations.push({ file: fileLabel, line: i + 1, kind: rule.kind, detail: rule.detail })
      }
    }
  }

  if (opts.requireRates && opts.rates) {
    const { reads, writes, logins } = opts.rates
    const hasReads = new RegExp(`(?:Reads\\s+${reads}\\/min|読み取り\\s*${reads}\\s*回\\/分)`, 'i').test(content)
    const hasWrites = new RegExp(`(?:writes\\s+${writes}\\/min|書き込み\\s*${writes}\\s*回\\/分)`, 'i').test(content)
    const hasLogins = new RegExp(`(?:logins\\s+${logins}\\/min|ログイン\\s*${logins}\\s*回\\/分)`, 'i').test(content)
    if (!hasReads) violations.push({ file: fileLabel, line: 0, kind: 'missing-read-rate', detail: `missing ${reads}/min read rate limit` })
    if (!hasWrites) violations.push({ file: fileLabel, line: 0, kind: 'missing-write-rate', detail: `missing ${writes}/min write rate limit` })
    if (!hasLogins) violations.push({ file: fileLabel, line: 0, kind: 'missing-login-rate', detail: `missing ${logins}/min login rate limit` })
  }

  if (opts.requirePublicLogin) {
    const loginLine = lines.find((line) => /POST \/api\/auth\/login/.test(line) && /\/api\/\*/.test(line))
    if (!loginLine) {
      violations.push({
        file: fileLabel,
        line: 0,
        kind: 'missing-public-login-exception',
        detail: 'missing POST /api/auth/login exception alongside /api/* auth rule',
      })
    }
  }

  if (opts.requirePairingCode) {
    if (!/\?token=<code>/.test(content)) {
      violations.push({
        file: fileLabel,
        line: 0,
        kind: 'missing-pairing-code-url',
        detail: 'pairing section should document ?token=<code> one-time pairing code URL',
      })
    }
  }

  if (opts.requireMigrationConsent) {
    if (!/--yes/.test(content) || !/hermes-pilot migrate/.test(content)) {
      violations.push({
        file: fileLabel,
        line: 0,
        kind: 'missing-migration-consent',
        detail: 'init migration docs must mention --yes and hermes-pilot migrate',
      })
    }
  }

  return violations
}

test('live bridge code matches documented rate limits and public POST /api/auth/login guard order', () => {
  const rates = readLiveRateDefaults()
  assert.deepEqual(rates, { reads: 240, writes: 60, logins: 12 })

  const loginIdx = SERVER_SRC.indexOf("url.pathname === '/api/auth/login'")
  const authGuardIdx = SERVER_SRC.indexOf('!isPublicPath(url.pathname) && !auth.authorized(req)')
  assert.ok(loginIdx > 0 && authGuardIdx > loginIdx, 'POST /api/auth/login must be handled before the auth guard')
})

test('active EN/JA guides match live pairing, migration, rate-limit, and public-path behavior', () => {
  const rates = readLiveRateDefaults()
  const checks = [
    ['README.md', { rates, requireRates: true, requirePublicLogin: true, requirePairingCode: true, requireMigrationConsent: true }],
    ['README.ja.md', { rates, requireRates: true, requirePublicLogin: true, requirePairingCode: true, requireMigrationConsent: true }],
    ['docs/OPERATIONS.md', { rates, requireRates: true, requirePublicLogin: true }],
    ['docs/wiki/ja/Manual-Installation-and-Setup.md', { requirePublicLogin: true }],
  ]

  const allViolations = []
  for (const [rel, opts] of checks) {
    const content = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8')
    allViolations.push(...scanSecurityDoc(content, rel, opts))
  }

  assert.deepEqual(
    allViolations,
    [],
    `Found doc drift:\n${allViolations.map((v) => `  - ${v.file}:${v.line} [${v.kind}] ${v.detail}`).join('\n')}`,
  )
})

test('scanSecurityDoc fails if docs revert to 120/min reads, QR app-token claims, or kanban.db rewrites', () => {
  const rates = { reads: 240, writes: 60, logins: 12 }

  const staleRateEn = '| Rate limits | Reads 120/min per endpoint bucket, writes 60/min. |'
  assert.ok(scanSecurityDoc(staleRateEn, 'README.md', { rates, requireRates: true }).some((v) => v.kind === 'stale-read-rate-limit'))

  const staleRateJa = '- レート制限: 読み取り 120 回/分（エンドポイント別バケット）/ 書き込み 60 回/分'
  assert.ok(scanSecurityDoc(staleRateJa, 'OPERATIONS.md', { rates, requireRates: true }).some((v) => v.kind === 'stale-read-rate-limit'))

  const staleQrEn = '> The QR contains the app token. Anyone who scans it can control this Hermes.'
  assert.ok(scanSecurityDoc(staleQrEn, 'README.md').some((v) => v.kind === 'stale-qr-app-token'))

  const staleQrJa = '> QR にはアプリトークンが入っています。読み取った人はこの Hermes を操作できます。'
  assert.ok(scanSecurityDoc(staleQrJa, 'README.ja.md').some((v) => v.kind === 'stale-qr-app-token'))

  const staleKanbanEn = 'files are copied, mtime preserved, kanban `[akapen]` tags rewritten to `[review]`'
  assert.ok(scanSecurityDoc(staleKanbanEn, 'README.md').some((v) => v.kind === 'stale-kanban-rewrite'))

  const staleKanbanJa = '（コピーのみ・mtime 保持・カンバンの `[akapen]` タグを `[review]` に書換）'
  assert.ok(scanSecurityDoc(staleKanbanJa, 'README.ja.md').some((v) => v.kind === 'stale-kanban-rewrite'))

  const missingLogin = 'Everything under `/api/*` and `/ws/*` is behind auth.'
  assert.ok(scanSecurityDoc(missingLogin, 'README.md', { requirePublicLogin: true }).some((v) => v.kind === 'missing-public-login-exception'))
})
