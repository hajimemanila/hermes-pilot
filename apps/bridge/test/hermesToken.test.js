import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { createHermesClient } from '../src/hermes.js'

/**
 * Hermes v1.0.0（2026.9.24）で認証ゲートが有効なとき、ダッシュボードは SPA の HTML に
 * `window.__HERMES_SESSION_TOKEN__` を注入しない（`/login` へ 302 する）。
 * そのときは `HERMES_HOME/.env` の値を拾わないと再解決が永久に 503 になる（実測 2026-12-10）。
 */

function tempHome(envText) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hm-hermes-token-'))
  if (envText !== undefined) fs.writeFileSync(path.join(dir, '.env'), envText, 'utf8')
  return dir
}

/** fetch を差し替え、送られた `x-hermes-session-token` を記録する。 */
function stubFetch({ html = '', apiStatus = 200 } = {}) {
  const seen = []
  const prev = globalThis.fetch
  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url)
    if (u.endsWith('/')) {
      return { status: 302, text: async () => html }
    }
    seen.push({ url: u, token: opts.headers?.['x-hermes-session-token'] })
    return { status: apiStatus, text: async () => JSON.stringify({ sessions: [] }) }
  }
  return { seen, restore: () => { globalThis.fetch = prev } }
}

test('HTML にトークンが無いときは .env の HERMES_DASHBOARD_SESSION_TOKEN へ落ちる', async () => {
  const prev = process.env.HERMES_DASHBOARD_SESSION_TOKEN
  delete process.env.HERMES_DASHBOARD_SESSION_TOKEN
  const envHome = tempHome('OTHER=1\nHERMES_DASHBOARD_SESSION_TOKEN=env-file-token\n')
  const stub = stubFetch({ html: '<html>sign in</html>' })
  try {
    const client = createHermesClient({ hermesBase: 'http://127.0.0.1:9119', hermesHome: envHome })
    const r = await client.call('/api/sessions')
    assert.equal(r.status, 200)
    assert.equal(stub.seen.at(-1).token, 'env-file-token')
  } finally {
    stub.restore()
    if (prev !== undefined) process.env.HERMES_DASHBOARD_SESSION_TOKEN = prev
  }
})

test('HTML 側のトークンが優先（.env より先に読む）', async () => {
  const prev = process.env.HERMES_DASHBOARD_SESSION_TOKEN
  delete process.env.HERMES_DASHBOARD_SESSION_TOKEN
  const envHome = tempHome('HERMES_DASHBOARD_SESSION_TOKEN=env-file-token\n')
  const stub = stubFetch({ html: 'window.__HERMES_SESSION_TOKEN__="from-html";' })
  try {
    const client = createHermesClient({ hermesBase: 'http://127.0.0.1:9119', hermesHome: envHome })
    await client.call('/api/sessions')
    assert.equal(stub.seen.at(-1).token, 'from-html')
  } finally {
    stub.restore()
    if (prev !== undefined) process.env.HERMES_DASHBOARD_SESSION_TOKEN = prev
  }
})

test('どこにもトークンが無ければ HERMES_TOKEN_MISSING（503）', async () => {
  const prev = process.env.HERMES_DASHBOARD_SESSION_TOKEN
  delete process.env.HERMES_DASHBOARD_SESSION_TOKEN
  const envHome = tempHome(undefined)
  const stub = stubFetch({ html: '<html>sign in</html>' })
  try {
    const client = createHermesClient({ hermesBase: 'http://127.0.0.1:9119', hermesHome: envHome })
    await assert.rejects(
      () => client.call('/api/sessions'),
      (e) => e.code === 'HERMES_TOKEN_MISSING' && e.statusCode === 503,
    )
  } finally {
    stub.restore()
    if (prev !== undefined) process.env.HERMES_DASHBOARD_SESSION_TOKEN = prev
  }
})
