/**
 * Regression guard for authentication, rate-limiting, and pairing source comments.
 *
 * Ensures comment and docstring blocks in bridge, dashboard, and audit files
 * stay aligned with live behavior and never reintroduce removed query-string
 * auth claims (`/auth?t=`, `accepts ``?t=<token>```), stale pairing formats
 * (`?token=<64hex>`, `?pair=<one-time token>`), or outdated `10`/min rate-limit
 * descriptions.
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(HERE, '..', '..', '..')

/**
 * Extract the leading JSDoc block comment (`/** ... *\/`) from a JS/MJS file.
 * @param {string} content
 * @returns {string}
 */
function extractLeadingJsDoc(content) {
  const m = content.match(/\/\*\*[\s\S]*?\*\//)
  return m ? m[0] : ''
}

/**
 * Extract the leading Python module docstring (`"""..."""`).
 * @param {string} content
 * @returns {string}
 */
function extractPyDocstring(content) {
  const m = content.match(/^\s*"""[\s\S]*?"""/)
  return m ? m[0] : ''
}

/**
 * Extract the contiguous line-comment block immediately preceding a marker line.
 * @param {string} content
 * @param {RegExp} markerRe
 * @returns {string}
 */
function extractCommentAbove(content, markerRe) {
  const lines = content.split(/\r?\n/)
  const idx = lines.findIndex((line) => markerRe.test(line))
  if (idx === -1) return ''
  const block = []
  for (let i = idx - 1; i >= 0; i -= 1) {
    if (/^\s*\/\//.test(lines[i])) {
      block.unshift(lines[i])
    } else {
      break
    }
  }
  return block.join('\n')
}

/**
 * Extract the JSDoc block comment immediately preceding a declaration marker.
 * @param {string} content
 * @param {RegExp} markerRe
 * @returns {string}
 */
function extractJsDocBefore(content, markerRe) {
  const lines = content.split(/\r?\n/)
  const idx = lines.findIndex((line) => markerRe.test(line))
  if (idx === -1) return ''
  let end = idx - 1
  while (end >= 0 && !/\*\//.test(lines[end])) end -= 1
  if (end < 0) return ''
  let start = end
  while (start >= 0 && !/\/\*\*/.test(lines[start])) start -= 1
  if (start < 0) return ''
  return lines.slice(start, end + 1).join('\n')
}

/**
 * Extract the first `console.log(...)` line following a marker line.
 * @param {string} content
 * @param {RegExp} markerRe
 * @returns {string}
 */
function extractConsoleLogAfter(content, markerRe) {
  const lines = content.split(/\r?\n/)
  const idx = lines.findIndex((line) => markerRe.test(line))
  if (idx === -1) return ''
  for (let i = idx + 1; i < lines.length; i += 1) {
    if (/^\s*console\.log\(/.test(lines[i])) {
      return lines[i]
    }
  }
  return ''
}

/**
 * Extract the `npm run revoke` fenced bash block (and any immediately following
 * explanation paragraph) from `docs/OPERATIONS.md`.
 * @param {string} content
 * @returns {string}
 */
function extractRevokeDocBlock(content) {
  const m = content.match(/```(?:bash|sh)\r?\n[^\n]*npm run revoke[\s\S]*?```(?:\r?\n\r?\n(?!##\s)[^\r\n]+(?:\r?\n(?!##\s)[^\r\n]+)*)?/)
  return m ? m[0] : ''
}

const TARGET_CHECKS = [
  {
    file: 'apps/bridge/src/auth.js',
    extract: extractLeadingJsDoc,
    forbidden: [/\/auth\?t=/],
    required: [/POST \/auth/, /POST \/api\/auth\/login/],
  },
  {
    file: 'apps/bridge/src/server.js',
    extract: (content) => extractCommentAbove(content, /url\.pathname === '\/api\/auth\/login'/),
    forbidden: [/\?token=/],
    required: [/\{\s*token\s*\}/],
  },
  {
    file: 'apps/dashboard/pilot_dashboard.py',
    extract: extractPyDocstring,
    forbidden: [/accepts\s+`{1,2}\?t=<token>`{1,2}/, /\?t=<token>/],
    required: [/Authorization:\s*Bearer <token>/],
  },
  {
    file: 'dashboard/pilot_dashboard.py',
    extract: extractPyDocstring,
    forbidden: [/accepts\s+`{1,2}\?t=<token>`{1,2}/, /\?t=<token>/],
    required: [/Authorization:\s*Bearer <token>/],
  },
  {
    file: 'scripts/audit-responsive.mjs',
    extract: extractLeadingJsDoc,
    forbidden: [/\/auth\?t=/],
    required: [/POST \/api\/auth\/login/],
  },
  {
    file: 'apps/bridge/src/http/rate-limit.js',
    extract: (content) => extractJsDocBefore(content, /export function loginAllowed\b/),
    forbidden: [/\b10\s*(?:回|\/min\b|per\b)/i],
    required: [/\b12\b/, /POST \/auth\b/, /POST \/api\/auth\/login/],
  },
  {
    file: 'apps/bridge/src/qr.js',
    extract: extractLeadingJsDoc,
    forbidden: [/\?token=<64hex>/, /<64hex>/],
    required: [/\?token=<code>/],
  },
  {
    file: 'apps/bridge/src/pair-codes.js',
    extract: extractLeadingJsDoc,
    forbidden: [/\?pair=<one-time token>/, /\?pair=/],
    required: [/\?token=<code>/],
  },
  {
    id: 'scripts/revoke.mjs#jsdoc',
    file: 'scripts/revoke.mjs',
    extract: extractLeadingJsDoc,
    forbidden: [/再起動は不要/],
    required: [/メモリ/, /hermes-pilot service restart/, /停止・再起動/],
  },
  {
    id: 'scripts/revoke.mjs#output',
    file: 'scripts/revoke.mjs',
    extract: (content) => extractConsoleLogAfter(content, /store\.sessions\s*=\s*\{\}/),
    forbidden: [/再起動は不要/],
    required: [/hermes-pilot service restart/, /停止・再起動/],
  },
  {
    id: 'docs/OPERATIONS.md#revoke',
    file: 'docs/OPERATIONS.md',
    extract: extractRevokeDocBlock,
    forbidden: [/再起動不要/],
    required: [/hermes-pilot service restart/, /停止・再起動/],
  },
  {
    file: 'apps/bridge/src/hermes.js',
    extract: extractLeadingJsDoc,
    forbidden: [/2\.[^\n]*env\s*も(?:このファイル|`?hermes-token`?)も無い場合だけ/],
    required: [
      /2\.[^\n]*hermes-token[^\n]*HERMES_DASHBOARD_SESSION_TOKEN/,
      /3\.[^\n]*SPA HTML[^\n]*env\s*も\s*`?hermes-token`?\s*も無い場合だけ/,
    ],
  },
  {
    id: 'apps/bridge/src/server/api-boards.js#feed',
    file: 'apps/bridge/src/server/api-boards.js',
    extract: (content) => extractCommentAbove(content, /b === 'feed' && req\.method === 'GET'/),
    forbidden: [/監視\s*cron/],
    required: [/review-watcher/],
  },
  {
    id: 'apps/bridge/src/server/api-boards.js#chat-report',
    file: 'apps/bridge/src/server/api-boards.js',
    extract: (content) => extractCommentAbove(content, /b === 'chat-report' && req\.method === 'GET'/),
    forbidden: [/監視\s*cron/],
    required: [/review-watcher/],
  },
]

/**
 * Validate a single target spec against file content.
 * @param {{ id?: string, file: string, extract: (c: string) => string, forbidden: RegExp[], required: RegExp[] }} spec
 * @param {string} content
 * @returns {string[]}
 */
function checkCommentSpec(spec, content) {
  const violations = []
  const label = spec.id ?? spec.file
  const block = spec.extract(content)
  if (!block) {
    violations.push(`${label}: target comment/docstring block not found`)
    return violations
  }
  for (const re of spec.forbidden) {
    if (re.test(block)) {
      violations.push(`${label}: comment block matches forbidden pattern ${re}`)
    }
  }
  for (const re of spec.required) {
    if (!re.test(block)) {
      violations.push(`${label}: comment block missing expected pattern ${re}`)
    }
  }
  return violations
}

test('auth, rate-limit, and pairing source comments match live behavior', () => {
  const violations = []
  for (const spec of TARGET_CHECKS) {
    const abs = path.join(REPO_ROOT, spec.file)
    const content = fs.readFileSync(abs, 'utf8')
    violations.push(...checkCommentSpec(spec, content))
  }
  assert.deepEqual(violations, [], `Found stale auth/pairing comments:\n  - ${violations.join('\n  - ')}`)
})

test('checkCommentSpec flags stale auth, pairing, and rate-limit comment regressions', () => {
  const samples = [
    ['apps/bridge/src/auth.js', '/**\n * - 最初の 1 回だけ `/auth?t=<token>` を踏ませて HttpOnly Cookie にする\n */'],
    ['apps/bridge/src/server.js', "// `?token=` を交換する\nif (url.pathname === '/api/auth/login') {"],
    ['apps/dashboard/pilot_dashboard.py', '"""The bridge accepts ``?t=<token>`` for GET requests."""'],
    ['scripts/audit-responsive.mjs', '/**\n * `/auth?t=…` は CDP の中だけで使う\n */'],
    ['apps/bridge/src/http/rate-limit.js', '/**\n * 混ぜると通常操作が 10 回で詰まる。\n */\nconst x = []\nexport function loginAllowed() {}'],
    ['apps/bridge/src/qr.js', '/**\n * `https://<host>/?token=<64hex>`\n */'],
    ['apps/bridge/src/pair-codes.js', '/**\n * SPEC §8.2 の `?pair=<one-time token>`\n */'],
    ['scripts/revoke.mjs#jsdoc', '/**\n * 全端末をログアウト（ブリッジの再起動は不要）\n */'],
    [
      'scripts/revoke.mjs#output',
      "store.sessions = {}\nfs.writeFileSync(file, '{}')\nconsole.log('[revoke] 1 台の端末セッションを失効させました（ブリッジの再起動は不要）')",
    ],
    [
      'docs/OPERATIONS.md#revoke',
      '```bash\nnpm run revoke -- --list   # 発行済み端末の一覧\nnpm run revoke             # 全端末をログアウト（トークンはそのまま、再起動不要）\n```',
    ],
    [
      'apps/bridge/src/hermes.js',
      '/**\n * 2. plugin 所有の `hermes-token`（`hermes-pilot token set` が 0600 で書く。env もこのファイルも無い場合だけ）\n * 3. ダッシュボードの SPA HTML（フォールバック）\n */',
    ],
    [
      'apps/bridge/src/server/api-boards.js#feed',
      "// /api/review/feed … 作業フィード（監視 cron が書く 1 行ログ）\nif (b === 'feed' && req.method === 'GET') {",
    ],
    [
      'apps/bridge/src/server/api-boards.js#chat-report',
      "// /api/review/chat-report … 完了報告\n// （監視 cron が起票元の会話へ返す 1 行）\nif (b === 'chat-report' && req.method === 'GET') {",
    ],
  ]

  for (const [key, sample] of samples) {
    const spec = TARGET_CHECKS.find((s) => (s.id ?? s.file) === key)
    assert.ok(spec, `spec should exist for ${key}`)
    const violations = checkCommentSpec(spec, sample)
    assert.ok(violations.length > 0, `expected stale comment violation for ${key}`)
  }
})

test('checkCommentSpec ignores runtime code references outside comment blocks', () => {
  const serverSpec = TARGET_CHECKS.find((s) => s.file === 'apps/bridge/src/server.js')
  const serverSample = [
    "if (url.pathname === '/auth' && url.searchParams.has('t')) {}",
    '// JSON ボディ `{ token }` を HttpOnly Cookie に交換する',
    "if (url.pathname === '/api/auth/login') { const q = '?token=' }",
  ].join('\n')
  assert.deepEqual(checkCommentSpec(serverSpec, serverSample), [])

  const qrSpec = TARGET_CHECKS.find((s) => s.file === 'apps/bridge/src/qr.js')
  const qrSample = [
    '/**',
    ' * ペアリング URL（`https://<host>/?token=<code>`）',
    ' */',
    "export function pairingTargets({ token }) { return `?token=${token}` }",
  ].join('\n')
  assert.deepEqual(checkCommentSpec(qrSpec, qrSample), [])

  const revokeOutSpec = TARGET_CHECKS.find((s) => s.id === 'scripts/revoke.mjs#output')
  const revokeOutSample = [
    "const unrelated = '再起動は不要'",
    'store.sessions = {}',
    'fs.writeFileSync(file, JSON.stringify(store))',
    'console.log(`[revoke] 1 台の端末セッションを消去しました。反映するには \\`hermes-pilot service restart\\`（手動起動の場合はブリッジを停止・再起動）を実行してください`)',
  ].join('\n')
  assert.deepEqual(checkCommentSpec(revokeOutSpec, revokeOutSample), [])

  const boardsFeedSpec = TARGET_CHECKS.find((s) => s.id === 'apps/bridge/src/server/api-boards.js#feed')
  const boardsFeedSample = [
    "const legacyNote = '監視 cron'",
    '// /api/review/feed … 作業フィード（ブリッジ内蔵の review-watcher が書く 1 行ログ）',
    "if (b === 'feed' && req.method === 'GET') { const x = '監視 cron' }",
  ].join('\n')
  assert.deepEqual(checkCommentSpec(boardsFeedSpec, boardsFeedSample), [])

  const opsRevokeSpec = TARGET_CHECKS.find((s) => s.id === 'docs/OPERATIONS.md#revoke')
  const opsRevokeSample = [
    '## 別の節',
    'ここは再起動不要の説明。',
    '',
    '```bash',
    'npm run revoke -- --list',
    'npm run revoke             # 反映には hermes-pilot service restart または手動停止・再起動が必要',
    '```',
  ].join('\n')
  assert.deepEqual(checkCommentSpec(opsRevokeSpec, opsRevokeSample), [])
})
