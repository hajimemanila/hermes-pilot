/**
 * ログイン画面（`server.js` から切り出し）。静的な HTML 1 枚と、言語別の文言だけを持つ。
 *
 * 文言は英語が既定（PWA 本体の既定言語と揃える）。CLI / Bridge のログ・エラーは
 * 英語単一言語（SPEC-EN-ZERO-LEAK）だが、この画面は *UI* なので ja を持つ。
 */

import { langOf } from './respond.js'

/**
 * ログイン画面の文言（`Accept-Language` / `?lang=` で切り替える）。
 * 既定は英語 — PWA 本体の既定言語（`en`）と揃える。
 */
const LOGIN_TEXT = {
  en: {
    title: 'Hermes Pilot — Sign in',
    label: 'Pairing code or app token',
    placeholder: '8-character code or app token',
    submit: 'Enter',
    hint: 'Enter an 8-character pairing code from a signed-in device, or find the app token in <code>~/.hermes/plugin-data/hermes-pilot/token</code>.',
    invalid: 'Invalid token. Please try again.',
    rate_limited: 'Too many sign-in attempts. Wait a minute and try again.',
  },
  ja: {
    title: 'Hermes Pilot — ログイン',
    label: 'ペアリングコード / アプリトークン',
    placeholder: '8 文字コードまたはアプリトークン',
    submit: '入る',
    hint: 'ログイン済み端末の 8 文字ペアリングコードを入力するか、<code>~/.hermes/plugin-data/hermes-pilot/token</code>（トークンファイル）を確認してください。',
    invalid: 'トークンが一致しません。もう一度確認してください。',
    rate_limited: 'ログイン試行が多すぎます。1 分ほど待ってからやり直してください。',
  },
}

const LOGIN_HTML = `<!doctype html><html lang="__LANG__"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>__TITLE__</title>
<style>body{background:#07171b;color:#e6f4f1;font:0.9375rem/1.6 system-ui;margin:0;padding:1rem;box-sizing:border-box;display:grid;place-items:center;min-height:100vh}
main{width:min(100%,360px)}
form{background:#0d242a;padding:1.5rem;border-radius:16px;border:1px solid #1d3a41;box-sizing:border-box;width:100%}
h1{font-size:1rem;margin:0 0 0.75rem}
label{display:block;font-size:0.875rem;font-weight:600;color:#c8e4e0;margin:0 0 0.375rem}
input{width:100%;padding:0.75rem;border-radius:10px;border:1px solid #4f8793;background:#081e23;color:#e6f4f1;font-size:0.9375rem;box-sizing:border-box}
button{margin-top:0.75rem;width:100%;padding:0.75rem;border-radius:10px;border:0;background:#13807f;color:#fff;font-size:0.9375rem;cursor:pointer}
input:focus-visible,button:focus-visible{outline:2px solid #5eead4;outline-offset:2px}
.err{color:#f87171;font-size:0.8125rem;margin:0.625rem 0 0}
p{color:#7fa6a3;font-size:0.75rem;margin:0.625rem 0 0}
code{overflow-wrap:anywhere}</style></head><body><main>
<form method="post" action="/auth"><h1>Hermes Pilot</h1>
<label for="token">__LABEL__</label>
<input type="password" name="t" id="token" placeholder="__PLACEHOLDER__" autocomplete="off" autocapitalize="off" spellcheck="false"__INPUT_ARIA__>
<button type="submit">__SUBMIT__</button>__ERROR__
<p id="token-hint">__HINT__</p></form></main></body></html>`

/**
 * ログイン画面の HTML を要求言語で組み立てる。
 * @param {import('node:http').IncomingMessage} req 要求
 * @param {{ error?: 'invalid' | 'rate_limited' }} [opts] エラー表示オプション
 * @returns {string} HTML
 */
export function loginPage(req, opts = {}) {
  // 言語判定は `langOf()`（`?lang=` → `Accept-Language` → en）に一本化する
  let url
  try {
    url = new URL(String(req?.url ?? '/'), 'http://x')
  } catch {
    url = new URL('/', 'http://x')
  }
  const resolved = langOf(req, url)
  const lang = resolved in LOGIN_TEXT ? resolved : 'en'
  const L = LOGIN_TEXT[lang]
  const hasError = Boolean(opts?.error && L[opts.error])
  const errMsg = hasError ? `\n<p id="token-error" class="err" role="alert">${L[opts.error]}</p>` : ''
  const inputAria = hasError
    ? ' aria-invalid="true" aria-describedby="token-error token-hint"'
    : ' aria-describedby="token-hint"'
  return LOGIN_HTML
    .replace('__LANG__', lang)
    .replace('__TITLE__', L.title)
    .replace('__LABEL__', L.label)
    .replace('__PLACEHOLDER__', L.placeholder)
    .replace('__INPUT_ARIA__', inputAria)
    .replace('__SUBMIT__', L.submit)
    .replace('__ERROR__', errMsg)
    .replace('__HINT__', L.hint)
}
