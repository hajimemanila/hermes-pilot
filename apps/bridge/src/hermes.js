import fs from 'node:fs'
import { ApiError } from './api-errors.js'

/**
 * 既存 Hermes サーバ（127.0.0.1:9119）への薄いクライアント。
 *
 * セッショントークンはこの順で解決し、**端末には返さない**:
 *   1. `HERMES_DASHBOARD_SESSION_TOKEN`（利用者・サービスが設定する正式な経路）
 *   2. plugin 所有の `hermes-token`（`HERMES_DASHBOARD_SESSION_TOKEN` 未設定時に読む。`hermes-pilot token set` が 0600 で書く）
 *   3. ダッシュボードの SPA HTML（env も `hermes-token` も無い場合だけスクレイプ。ゲート無効時のみ注入されるフォールバック）
 *
 * **Hermes の `.env` は読まない**（プラグインが Hermes の設定ファイルを覗く経路を作らない・PR #167253 レビュー）。
 * ダッシュボードが再起動してトークンが変わった場合は 401 を見て 1 回だけ再解決する。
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

  /** plugin 所有ファイル（`~/.hermes/plugin-data/hermes-pilot/hermes-token`）の値。 */
  function tokenFromFile() {
    const p = cfg.hermesTokenPath
    if (!p) return ''
    try {
      return fs.readFileSync(p, 'utf8').trim()
    } catch {
      return ''
    }
  }

  /** plugin 所有ファイル → ダッシュボード HTML の順に解決する（どちらも無ければ 503）。 */
  async function scrape() {
    const fromFile = tokenFromFile()
    if (fromFile) return fromFile
    try {
      const res = await fetch(`${cfg.hermesBase}/`, { signal: AbortSignal.timeout(5000), redirect: 'manual' })
      const html = await res.text()
      const m = /window\.__HERMES_SESSION_TOKEN__\s*=\s*"([^"]+)"/.exec(html)
      if (m && m[1]) return m[1]
    } catch {
      /* 落ちたら下で 503 */
    }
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
