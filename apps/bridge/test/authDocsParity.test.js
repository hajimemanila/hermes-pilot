/**
 * Regression guard for user-facing authentication documentation.
 *
 * Ensures active docs (`README.md`, `README.ja.md`, `docs/OPERATIONS.md`, and
 * `docs/wiki/ja/*.md`) never reintroduce removed query-string token auth
 * (`?t=$(`, `&t=$(`, `/auth?t=`) or unauthenticated `curl` examples targeting
 * protected `/api/*` endpoints.
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(HERE, '..', '..', '..')

const FORBIDDEN_PATTERNS = ['?t=$(', '&t=$(', '/auth?t=']
const PUBLIC_API_RE = /\/api\/auth\/login(?:[/?'"\s`]|$)/
const AUTH_HEADER_RE = /authorization:\s*bearer\b/i
const COOKIE_FLAG_RE = /(?:^|\s)(?:-b|--cookie)(?:\s|=)|cookie:/i

/**
 * Return the list of active user-facing documentation files (repo-relative paths).
 * @param {string} root
 * @returns {string[]}
 */
function activeDocFiles(root = REPO_ROOT) {
  const files = ['README.md', 'README.ja.md', 'docs/OPERATIONS.md']
  const wikiJaDir = path.join(root, 'docs', 'wiki', 'ja')
  if (fs.existsSync(wikiJaDir)) {
    const wikiFiles = fs
      .readdirSync(wikiJaDir)
      .filter((name) => name.endsWith('.md'))
      .sort()
      .map((name) => `docs/wiki/ja/${name}`)
    files.push(...wikiFiles)
  }
  return files
}

/**
 * Check a single curl command string targeting `/api/` for valid authentication.
 * @param {string} command
 * @returns {boolean} true if valid (either non-/api/, public /api/auth/login, or authenticated)
 */
function isAuthenticatedApiCurl(command) {
  if (!/\/api\//.test(command)) return true
  if (PUBLIC_API_RE.test(command)) return true
  return AUTH_HEADER_RE.test(command) || COOKIE_FLAG_RE.test(command)
}

/**
 * Scan a documentation file's text for broken authentication examples.
 * @param {string} content
 * @param {string} fileLabel
 * @returns {Array<{ file: string, line: number, kind: string, detail: string }>}
 */
function scanAuthDoc(content, fileLabel) {
  const violations = []
  const lines = content.split(/\r?\n/)

  // 1) Forbidden query-string token patterns on any line
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    for (const pattern of FORBIDDEN_PATTERNS) {
      if (line.includes(pattern)) {
        violations.push({
          file: fileLabel,
          line: i + 1,
          kind: 'forbidden-query-token',
          detail: `contains forbidden pattern "${pattern}"`,
        })
      }
    }
  }

  // 2) Single-line and multi-line curl commands targeting /api/*
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]

    if (/^\s*(?:\$\s+)?curl\b/.test(line)) {
      const startLine = i + 1
      let combined = line
      while (/\\\s*$/.test(lines[i]) && i + 1 < lines.length) {
        i += 1
        combined += ' ' + lines[i].trim()
      }
      if (!isAuthenticatedApiCurl(combined)) {
        violations.push({
          file: fileLabel,
          line: startLine,
          kind: 'unauthenticated-api-curl',
          detail: 'curl targeting /api/ without Authorization: Bearer header or cookie flag',
        })
      }
      continue
    }

    // Also inspect inline backticked `curl ...` snippets in prose or tables
    for (const match of line.matchAll(/`(curl\b[^`]+)`/g)) {
      if (!isAuthenticatedApiCurl(match[1])) {
        violations.push({
          file: fileLabel,
          line: i + 1,
          kind: 'unauthenticated-api-curl',
          detail: 'inline curl targeting /api/ without Authorization: Bearer header or cookie flag',
        })
      }
    }
  }

  return violations
}

test('active user-facing docs have no query-string token auth or unauthenticated /api/* curl examples', () => {
  const files = activeDocFiles(REPO_ROOT)
  assert.ok(files.includes('README.md'))
  assert.ok(files.includes('README.ja.md'))
  assert.ok(files.includes('docs/OPERATIONS.md'))
  assert.ok(files.includes('docs/wiki/ja/Manual-Installation-and-Setup.md'))

  const allViolations = []
  for (const rel of files) {
    const abs = path.join(REPO_ROOT, rel)
    const content = fs.readFileSync(abs, 'utf8')
    allViolations.push(...scanAuthDoc(content, rel))
  }

  assert.deepEqual(
    allViolations,
    [],
    `Found broken auth doc examples:\n${allViolations.map((v) => `  - ${v.file}:${v.line} [${v.kind}] ${v.detail}`).join('\n')}`,
  )
})

test('scanAuthDoc flags removed query-string token patterns', () => {
  const badSamples = [
    ['?t=$(', 'curl -s "http://127.0.0.1:4097/api/specs/launch?t=$(cat ~/.hermes/plugin-data/hermes-pilot/token)"'],
    ['&t=$(', 'curl -s "http://127.0.0.1:4097/api/specs?board=demo&t=$(cat ~/.hermes/plugin-data/hermes-pilot/token)"'],
    ['/auth?t=', 'Open `/auth?t=<token>` in your browser to set a session cookie.'],
  ]

  for (const [pattern, sample] of badSamples) {
    const violations = scanAuthDoc(sample, 'fixture.md')
    assert.ok(
      violations.some((v) => v.kind === 'forbidden-query-token' && v.detail.includes(pattern)),
      `Expected scanner to flag "${pattern}" in: ${sample}`,
    )
  }
})

test('scanAuthDoc flags unauthenticated single-line, multi-line, and inline /api/* curl commands', () => {
  const singleLine = '  curl -s -H "x-client: mobile" "http://127.0.0.1:4097/api/snippets?lang=en"'
  assert.equal(scanAuthDoc(singleLine, 'fixture.md').length, 1)
  assert.equal(scanAuthDoc(singleLine, 'fixture.md')[0].kind, 'unauthenticated-api-curl')

  const multiLine = [
    'curl -s -X POST -H "x-client: mobile" \\',
    '     -H "content-type: application/json" \\',
    '     -d \'{"board":"demo"}\' \\',
    '     "http://127.0.0.1:4097/api/architect/seed"',
  ].join('\n')
  const multiViolations = scanAuthDoc(multiLine, 'fixture.md')
  assert.equal(multiViolations.length, 1)
  assert.equal(multiViolations[0].line, 1)
  assert.equal(multiViolations[0].kind, 'unauthenticated-api-curl')

  const inlineSnippet = 'Run `curl -s "http://127.0.0.1:4097/api/me"` to check status.'
  assert.equal(scanAuthDoc(inlineSnippet, 'fixture.md').length, 1)
  assert.equal(scanAuthDoc(inlineSnippet, 'fixture.md')[0].kind, 'unauthenticated-api-curl')
})

test('scanAuthDoc allows Bearer headers, cookie flags, public /api/auth/login, and non-/api/ curl commands', () => {
  const validDoc = [
    '```bash',
    'curl -s -H "Authorization: Bearer $(cat ~/.hermes/plugin-data/hermes-pilot/token)" \\',
    '     -H "x-client: mobile" \\',
    '     "http://127.0.0.1:4097/api/architect/jobs?board=<board>"',
    '',
    'curl -s -b cookies.txt "http://127.0.0.1:4097/api/me"',
    'curl -s --cookie "hm_session=abc" "http://127.0.0.1:4097/api/me"',
    'curl -s -X POST -H "content-type: application/json" -d \'{"token":"abc"}\' "http://127.0.0.1:4097/api/auth/login"',
    '$ curl -s -o /dev/null -w "%{http_code}\\n" https://<host>:8444/manifest.webmanifest',
    '```',
  ].join('\n')

  assert.deepEqual(scanAuthDoc(validDoc, 'valid.md'), [])
})
