import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { createHermesClient } from '../src/hermes.js'

/**
 * トークンの解決順（PR #167253 レビュー2）:
 *   1. `HERMES_DASHBOARD_SESSION_TOKEN`（env）
 *   2. plugin 所有の `hermes-token`（`hermes-pilot token set` が 0600 で書く）
 *   3. ダッシュボードの SPA HTML
 * Hermes の `.env` は**読まない**。この禁止をここで固定する。
 */

function tempHome({ envFile, tokenFile } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hm-hermes-token-'))
  if (envFile !== undefined) fs.writeFileSync(path.join(dir, '.env'), envFile, 'utf8')
  if (tokenFile !== undefined) fs.writeFileSync(path.join(dir, 'hermes-token'), tokenFile, { mode: 0o600 })
  return dir
}

/** fetch を差し替え、送られた `x-hermes-session-token` を記録する。 */
function stubFetch({ html = '' } = {}) {
  const seen = []
  const prev = globalThis.fetch
  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url)
    if (u.endsWith('/')) return { status: 302, text: async () => html }
    seen.push({ url: u, token: opts.headers?.['x-hermes-session-token'] })
    return { status: 200, text: async () => JSON.stringify({ sessions: [] }) }
  }
  return { seen, restore: () => { globalThis.fetch = prev } }
}

/** env を差し替えて本体を実行し、必ず元へ戻す。 */
async function withEnv(value, fn) {
  const prev = process.env.HERMES_DASHBOARD_SESSION_TOKEN
  if (value === undefined) delete process.env.HERMES_DASHBOARD_SESSION_TOKEN
  else process.env.HERMES_DASHBOARD_SESSION_TOKEN = value
  try {
    await fn()
  } finally {
    if (prev === undefined) delete process.env.HERMES_DASHBOARD_SESSION_TOKEN
    else process.env.HERMES_DASHBOARD_SESSION_TOKEN = prev
  }
}

function clientFor(dir) {
  return createHermesClient({
    hermesBase: 'http://127.0.0.1:9119',
    hermesHome: dir,
    dataDir: dir,
    hermesTokenPath: path.join(dir, 'hermes-token'),
  })
}

test('env のトークンが最優先', async () => {
  await withEnv('env-token', async () => {
    const dir = tempHome({ tokenFile: 'file-token\n' })
    const stub = stubFetch({ html: 'window.__HERMES_SESSION_TOKEN__="html-token";' })
    try {
      await clientFor(dir).call('/api/sessions')
      assert.equal(stub.seen.at(-1).token, 'env-token')
    } finally {
      stub.restore()
    }
  })
})

test('env が無ければ plugin 所有の hermes-token を使う（HTML より優先）', async () => {
  await withEnv(undefined, async () => {
    const dir = tempHome({ tokenFile: 'file-token\n' })
    const stub = stubFetch({ html: 'window.__HERMES_SESSION_TOKEN__="html-token";' })
    try {
      await clientFor(dir).call('/api/sessions')
      assert.equal(stub.seen.at(-1).token, 'file-token')
    } finally {
      stub.restore()
    }
  })
})

test('env もファイルも無く、HTML にトークンがあれば HTML から取る', async () => {
  await withEnv(undefined, async () => {
    const dir = tempHome({})
    const stub = stubFetch({ html: 'window.__HERMES_SESSION_TOKEN__="from-html";' })
    try {
      await clientFor(dir).call('/api/sessions')
      assert.equal(stub.seen.at(-1).token, 'from-html')
    } finally {
      stub.restore()
    }
  })
})

test('Hermes の .env は読まない（レビュー2の禁止事項）', async () => {
  await withEnv(undefined, async () => {
    const dir = tempHome({ envFile: 'HERMES_DASHBOARD_SESSION_TOKEN=from-dotenv\n' })
    const stub = stubFetch({ html: '<html>sign in</html>' })
    try {
      await assert.rejects(
        () => clientFor(dir).call('/api/sessions'),
        (e) => e.code === 'HERMES_TOKEN_MISSING' && e.statusCode === 503,
      )
      assert.equal(stub.seen.length, 0, '.env の値で API を叩いてはいけない')
    } finally {
      stub.restore()
    }
  })
})

test('どこにも無ければ HERMES_TOKEN_MISSING（503）', async () => {
  await withEnv(undefined, async () => {
    const dir = tempHome({})
    const stub = stubFetch({ html: '<html>sign in</html>' })
    try {
      await assert.rejects(
        () => clientFor(dir).call('/api/sessions'),
        (e) => e.code === 'HERMES_TOKEN_MISSING' && e.statusCode === 503,
      )
    } finally {
      stub.restore()
    }
  })
})
