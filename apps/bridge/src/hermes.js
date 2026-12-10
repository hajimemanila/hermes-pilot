import fs from 'node:fs'
import path from 'node:path'
import { ApiError } from './api-errors.js'

/**
 * 既存 Hermes サーバ（127.0.0.1:9119）への薄いクライアント。
 *
 * セッショントークンは起動時に env か SPA の HTML から解決し、**端末には返さない**。
 * ダッシュボードが再起動してトークンが変わった場合は 401 を見て 1 回だけ再解決する。
 *
 * v1.0.0（2026.9.24）の変更（実測 2026-12-10）: 認証ゲートが有効なとき、ダッシュボードは
 * SPA の HTML に `window.__HERMES_SESSION_TOKEN__` を**注入しない**（auth_required の画面へ
 * 302 するため、そもそも HTML 中に token が無い）。今は `~/.hermes/.env` の
 * `HERMES_DASHBOARD_SESSION_TOKEN` が gateway の credential になっているので、
 * scrape が失敗したらその値へ落ちる（無いと再解決が永久に 503 になり、チャットも会話一覧も死ぬ）。
 *
 * 失敗は `ApiError('HERMES_TOKEN_MISSING')` で返す（日本語の `new Error('…')` を投げると
 * `sendFailure` の `detail` として画面にそのまま出る＝i18n の穴。`test/i18nLeak.test.js` が検出）。
 *
 * @param {object} cfg 設定
 * @returns {object} クライアント
 */
export function createHermesClient(cfg) {
  let token = process.env.HERMES_DASHBOARD_SESSION_TOKEN || ''
  let resolving = null

  /** `HERMES_HOME/.env` の `HERMES_DASHBOARD_SESSION_TOKEN`（無ければ空文字）。 */
  function tokenFromEnvFile() {
    const home = cfg.hermesHome
    if (!home) return ''
    try {
      const txt = fs.readFileSync(path.join(home, '.env'), 'utf8')
      const m = /^\s*(?:export\s+)?HERMES_DASHBOARD_SESSION_TOKEN\s*=\s*(.*)$/m.exec(txt)
      if (!m) return ''
      const raw = m[1].trim()
      const val = raw.replace(/^(['"])(.*)\1$/, '$2')
      return val
    } catch {
      return ''
    }
  }

  /** SPA の HTML からトークンを拾う（取れなければ `.env` へ落ちる）。 */
  async function scrape() {
    try {
      const res = await fetch(`${cfg.hermesBase}/`, { signal: AbortSignal.timeout(5000), redirect: 'manual' })
      const html = await res.text()
      const m = /window\.__HERMES_SESSION_TOKEN__\s*=\s*"([^"]+)"/.exec(html)
      if (m && m[1]) return m[1]
    } catch {
      /* 落ちても .env を見る */
    }
    const fromEnv = tokenFromEnvFile()
    if (fromEnv) return fromEnv
    throw new ApiError('HERMES_TOKEN_MISSING', {}, 503)
  }

  /**
   * トークンを保証する。
   * @param {boolean} force 強制再解決
   * @returns {Promise<string>} トークン
   */
  async function ensureToken(force = false) {
    if (process.env.HERMES_DASHBOARD_SESSION_TOKEN) return process.env.HERMES_DASHBOARD_SESSION_TOKEN
    if (token && !force) return token
    if (!resolving) {
      resolving = scrape()
        .then((t) => {
          token = t
          return t
        })
        .finally(() => {
          resolving = null
        })
    }
    return resolving
  }

  /**
   * REST を叩く。
   * @param {string} pathname `/api/...`
   * @param {{method?: string, body?: any, timeoutMs?: number}} [opts] オプション
   * @returns {Promise<{status: number, data: any}>} 応答
   */
  async function call(pathname, opts = {}) {
    const { method = 'GET', body, timeoutMs = 15000 } = opts
    const run = async (tok) => {
      const res = await fetch(`${cfg.hermesBase}${pathname}`, {
        method,
        headers: {
          'x-hermes-session-token': tok,
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      })
      const text = await res.text()
      let data = text
      try {
        data = text ? JSON.parse(text) : null
      } catch {
        /* テキストのまま */
      }
      return { status: res.status, data }
    }
    let out = await run(await ensureToken())
    // gateway を再起動するとセッショントークンが回る。401/403 のどちらでも1回だけ取り直す
    if (out.status === 401 || out.status === 403) out = await run(await ensureToken(true))
    return out
  }

  /** WS の上流 URL（トークンはサーバ側で付ける）。 */
  async function wsUrl(pathname = '/api/ws', { fresh = false } = {}) {
    // fresh: gateway 再起動でトークンが回っても、次に繋ぐときに拾い直す
    const tok = await ensureToken(fresh)
    return `${cfg.hermesBase.replace(/^http/, 'ws')}${pathname}?token=${encodeURIComponent(tok)}`
  }

  return {
    ensureToken,
    call,
    wsUrl,
    get cached() {
      return Boolean(token)
    },
  }
}
