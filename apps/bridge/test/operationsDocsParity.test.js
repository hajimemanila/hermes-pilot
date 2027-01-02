/**
 * Operations guide parity regression guard (`docs/OPERATIONS.md`).
 *
 * Ensures every non-deprecated HTTP route in `apps/bridge/src/contracts/routes.js`
 * (excluding `/api/ws`) and every app `process.env.*` key in `apps/bridge/src/config.js`
 * is documented in `docs/OPERATIONS.md`.
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { API_ROUTES } from '../src/contracts/routes.js'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const IGNORED_ENV_KEYS = new Set(['HOME'])
const HTTP_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'])
const EXTRA_OPS_ENV_VARS = ['HP_TAILSCALE_BIN']
const REQUIRED_README_ENV_VARS = ['HERMES_BASE', 'HERMES_DASHBOARD_SESSION_TOKEN']

function normalizeRoutePattern(raw) {
  return String(raw ?? '')
    .trim()
    .split(/[?#]/)[0]
    .replace(/\/+$/, '')
    .split('/')
    .map((seg) => (seg.startsWith(':') || seg === '*' ? ':*' : seg))
    .join('/')
}

function extractDocumentedRoutes(content) {
  const routes = new Set()
  for (const line of content.split(/\r?\n/)) {
    const row = line.match(/^\|\s*([^|]+)\|\s*([^|]+)\|/)
    if (!row) continue
    const methods = row[1].match(/\b(?:GET|POST|PUT|PATCH|DELETE)\b/g)
    const paths = row[2].match(/\/api\/[A-Za-z0-9_/:*-]+/g)
    if (!methods || !paths) continue
    for (const method of methods) {
      for (const p of paths) routes.add(`${method} ${normalizeRoutePattern(p)}`)
    }
  }
  return routes
}

function extractConfigEnvVars(configSource) {
  const keys = new Set()
  for (const m of configSource.matchAll(/\bprocess\.env\.([A-Z][A-Z0-9_]*)\b/g)) {
    if (!IGNORED_ENV_KEYS.has(m[1])) keys.add(m[1])
  }
  return [...keys].sort()
}

function checkOperationsDocsParity(opsContent, routes, configSource, extraEnvVars = EXTRA_OPS_ENV_VARS) {
  const violations = []
  const documented = extractDocumentedRoutes(opsContent)
  for (const route of routes) {
    if (route.demo === 'deprecated' || !HTTP_METHODS.has(route.method) || route.pattern === '/api/ws') continue
    if (!documented.has(`${route.method} ${normalizeRoutePattern(route.pattern)}`)) {
      violations.push({
        kind: 'missing-api-route',
        detail: `docs/OPERATIONS.md is missing route: ${route.method} ${route.pattern}`,
      })
    }
  }
  const envKeys = [...new Set([...extractConfigEnvVars(configSource), ...extraEnvVars])].sort()
  for (const envKey of envKeys) {
    if (!opsContent.includes(`\`${envKey}\``)) {
      violations.push({
        kind: 'missing-env-var',
        detail: `docs/OPERATIONS.md is missing env var: ${envKey}`,
      })
    }
  }
  return violations
}

function checkReadmeEnvParity(docs, requiredEnvVars = REQUIRED_README_ENV_VARS) {
  const violations = []
  for (const [label, content] of docs) {
    for (const envKey of requiredEnvVars) {
      if (!content.includes(`\`${envKey}\``)) {
        violations.push({
          kind: 'missing-readme-env-var',
          file: label,
          envVar: envKey,
          detail: `${label} is missing env var: ${envKey}`,
        })
      }
    }
  }
  return violations
}

test('docs/OPERATIONS.md documents every active HTTP API route, config.js env var, and HP_TAILSCALE_BIN', () => {
  const ops = fs.readFileSync(path.join(REPO_ROOT, 'docs', 'OPERATIONS.md'), 'utf8')
  const configSrc = fs.readFileSync(path.join(REPO_ROOT, 'apps', 'bridge', 'src', 'config.js'), 'utf8')
  const qrSrc = fs.readFileSync(path.join(REPO_ROOT, 'apps', 'bridge', 'src', 'qr.js'), 'utf8')
  assert.ok(qrSrc.includes('HP_TAILSCALE_BIN'), 'Expected apps/bridge/src/qr.js to reference HP_TAILSCALE_BIN')

  const violations = checkOperationsDocsParity(ops, API_ROUTES, configSrc)
  assert.deepEqual(
    violations,
    [],
    `OPERATIONS.md parity drift detected:\n${violations.map((v) => `  - [${v.kind}] ${v.detail}`).join('\n')}`,
  )
})

test('README.md and README.ja.md document HERMES_BASE and HERMES_DASHBOARD_SESSION_TOKEN', () => {
  const docs = [
    ['README.md', fs.readFileSync(path.join(REPO_ROOT, 'README.md'), 'utf8')],
    ['README.ja.md', fs.readFileSync(path.join(REPO_ROOT, 'README.ja.md'), 'utf8')],
  ]
  const violations = checkReadmeEnvParity(docs)
  assert.deepEqual(
    violations,
    [],
    `README env parity drift detected:\n${violations.map((v) => `  - [${v.kind}] ${v.detail}`).join('\n')}`,
  )
})

test('checkOperationsDocsParity flags a missing route, config.js env var, and HP_TAILSCALE_BIN', () => {
  const ops = fs.readFileSync(path.join(REPO_ROOT, 'docs', 'OPERATIONS.md'), 'utf8')
  const configSrc = fs.readFileSync(path.join(REPO_ROOT, 'apps', 'bridge', 'src', 'config.js'), 'utf8')

  const missingRoute = checkOperationsDocsParity(
    ops.replaceAll('/api/emergency/stop-all', '/api/emergency/removed'),
    API_ROUTES,
    configSrc,
  )
  assert.ok(missingRoute.some((v) => v.kind === 'missing-api-route' && v.detail.includes('/api/emergency/stop-all')))

  const missingEnv = checkOperationsDocsParity(
    ops.replaceAll('HP_REPOS_JSON', 'HP_REMOVED_ENV'),
    API_ROUTES,
    configSrc,
  )
  assert.ok(missingEnv.some((v) => v.kind === 'missing-env-var' && v.detail.includes('HP_REPOS_JSON')))

  const missingTailscaleBin = checkOperationsDocsParity(
    ops.replaceAll('HP_TAILSCALE_BIN', 'HP_REMOVED_BIN'),
    API_ROUTES,
    configSrc,
  )
  assert.ok(missingTailscaleBin.some((v) => v.kind === 'missing-env-var' && v.detail.includes('HP_TAILSCALE_BIN')))
})

test('checkReadmeEnvParity flags missing HERMES_BASE and HERMES_DASHBOARD_SESSION_TOKEN in README.md and README.ja.md', () => {
  const en = fs.readFileSync(path.join(REPO_ROOT, 'README.md'), 'utf8')
  const ja = fs.readFileSync(path.join(REPO_ROOT, 'README.ja.md'), 'utf8')

  const missingBaseEn = checkReadmeEnvParity([
    ['README.md', en.replaceAll('HERMES_BASE', 'HERMES_REMOVED')],
    ['README.ja.md', ja],
  ])
  assert.ok(
    missingBaseEn.some((v) => v.kind === 'missing-readme-env-var' && v.file === 'README.md' && v.envVar === 'HERMES_BASE'),
  )

  const missingBaseJa = checkReadmeEnvParity([
    ['README.md', en],
    ['README.ja.md', ja.replaceAll('HERMES_BASE', 'HERMES_REMOVED')],
  ])
  assert.ok(
    missingBaseJa.some((v) => v.kind === 'missing-readme-env-var' && v.file === 'README.ja.md' && v.envVar === 'HERMES_BASE'),
  )

  const missingTokenEn = checkReadmeEnvParity([
    ['README.md', en.replaceAll('HERMES_DASHBOARD_SESSION_TOKEN', 'HERMES_REMOVED_TOKEN')],
    ['README.ja.md', ja],
  ])
  assert.ok(
    missingTokenEn.some(
      (v) =>
        v.kind === 'missing-readme-env-var' &&
        v.file === 'README.md' &&
        v.envVar === 'HERMES_DASHBOARD_SESSION_TOKEN',
    ),
  )

  const missingTokenJa = checkReadmeEnvParity([
    ['README.md', en],
    ['README.ja.md', ja.replaceAll('HERMES_DASHBOARD_SESSION_TOKEN', 'HERMES_REMOVED_TOKEN')],
  ])
  assert.ok(
    missingTokenJa.some(
      (v) =>
        v.kind === 'missing-readme-env-var' &&
        v.file === 'README.ja.md' &&
        v.envVar === 'HERMES_DASHBOARD_SESSION_TOKEN',
    ),
  )
})
