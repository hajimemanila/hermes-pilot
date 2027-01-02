/**
 * Bridge login page WCAG 2.2 Level A & AA regression tests.
 *
 * Verifies:
 * - SC 3.1.1: <html lang="en"> / <html lang="ja"> matching resolved copy
 * - SC 1.3.1: <main> landmark wrapping the POST /auth form, aria-describedby wiring
 * - SC 3.3.2 & SC 4.1.2: <label for="token"> associated with <input type="password" name="t" id="token">
 * - SC 3.3.1: id="token-error" alert and aria-invalid="true" + aria-describedby when opts.error is set
 * - SC 1.4.11: input border contrast (#4f8793 >= 3:1 against #0d242a and #081e23)
 * - SC 2.4.7: :focus-visible outline using #5eead4
 * - SC 1.4.4 & SC 1.4.10: min-height:100vh, box-sizing:border-box, padding:1rem, rem font sizes
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { loginPage } from '../src/http/login-page.js'

function fakeReq(url = '/auth', acceptLanguage = '') {
  return {
    url,
    headers: acceptLanguage ? { 'accept-language': acceptLanguage } : {},
  }
}

test('loginPage emits <html lang="en"> and <html lang="ja"> matching resolved copy', () => {
  const enHtml = loginPage(fakeReq('/auth'))
  assert.match(enHtml, /^<!doctype html><html lang="en">/i)
  assert.match(enHtml, /<title>Hermes Pilot — Sign in<\/title>/)
  assert.match(enHtml, /<label for="token">Pairing code or app token<\/label>/)

  const jaQueryHtml = loginPage(fakeReq('/auth?lang=ja'))
  assert.match(jaQueryHtml, /^<!doctype html><html lang="ja">/i)
  assert.match(jaQueryHtml, /<title>Hermes Pilot — ログイン<\/title>/)
  assert.match(jaQueryHtml, /<label for="token">ペアリングコード \/ アプリトークン<\/label>/)

  const jaHeaderHtml = loginPage(fakeReq('/auth', 'ja-JP,ja;q=0.9,en;q=0.8'))
  assert.match(jaHeaderHtml, /^<!doctype html><html lang="ja">/i)

  const fallbackHtml = loginPage(fakeReq('/auth?lang=fr', 'de-DE,de;q=0.9'))
  assert.match(fallbackHtml, /^<!doctype html><html lang="en">/i)
  assert.match(fallbackHtml, /<title>Hermes Pilot — Sign in<\/title>/)
})

test('loginPage wraps POST /auth form in <main> and associates label and hint with password input', () => {
  const html = loginPage(fakeReq('/auth'))
  assert.match(html, /<main>\s*<form method="post" action="\/auth">[\s\S]*?<\/form><\/main>/)
  assert.match(html, /<label for="token">Pairing code or app token<\/label>/)
  assert.match(html, /<input type="password" name="t" id="token"[^>]*aria-describedby="token-hint"/)
  assert.ok(!html.includes('aria-invalid='), 'default login page without error must not set aria-invalid')
  assert.match(html, /<p id="token-hint">/)
  assert.ok(!html.includes('id="token-error"'), 'default login page without error must not render token-error')
})

test('loginPage wires aria-invalid and aria-describedby to token-error on error states', () => {
  const invalidHtml = loginPage(fakeReq('/auth'), { error: 'invalid' })
  assert.match(invalidHtml, /<p id="token-error" class="err" role="alert">Invalid token\. Please try again\.<\/p>/)
  assert.match(
    invalidHtml,
    /<input type="password" name="t" id="token"[^>]*aria-invalid="true"[^>]*aria-describedby="token-error token-hint"/,
  )

  const rateLimitedHtml = loginPage(fakeReq('/auth?lang=ja'), { error: 'rate_limited' })
  assert.match(rateLimitedHtml, /^<!doctype html><html lang="ja">/i)
  assert.match(rateLimitedHtml, /<p id="token-error" class="err" role="alert">ログイン試行が多すぎます。/)
  assert.match(
    rateLimitedHtml,
    /<input type="password" name="t" id="token"[^>]*aria-invalid="true"[^>]*aria-describedby="token-error token-hint"/,
  )

  const unknownErrHtml = loginPage(fakeReq('/auth'), { error: 'nonexistent' })
  assert.ok(!unknownErrHtml.includes('aria-invalid='), 'unknown error key must not set aria-invalid')
  assert.ok(!unknownErrHtml.includes('id="token-error"'), 'unknown error key must not render token-error')
})

test('loginPage styles meet WCAG 2.2 contrast, focus-visible, text resize, and reflow requirements', () => {
  const html = loginPage(fakeReq('/auth'))
  const styleMatch = html.match(/<style>([\s\S]*?)<\/style>/)
  assert.ok(styleMatch, 'login page must include inline <style>')
  const css = styleMatch[1]

  // SC 1.4.11 Non-text Contrast: #4f8793 border (4.01:1 vs #0d242a, 4.28:1 vs #081e23)
  assert.match(css, /border:1px solid #4f8793/)
  assert.ok(!css.includes('#24515a'), 'low-contrast #24515a border must be removed')

  // SC 2.4.7 Focus Visible: #5eead4 focus ring matching --focus-ring token
  assert.match(css, /input:focus-visible,button:focus-visible\{outline:2px solid #5eead4;outline-offset:2px\}/)

  // SC 1.4.4 Resize Text & SC 1.4.10 Reflow: min-height:100vh, padding, box-sizing, rem font sizes
  assert.match(css, /min-height:100vh/)
  assert.ok(!/(?:^|[;{])height:100vh/.test(css), 'fixed height:100vh must be replaced with min-height:100vh')
  assert.match(css, /padding:1rem/)
  assert.match(css, /box-sizing:border-box/)
  assert.ok(!/font(?:-size)?:\s*\d+(?:\.\d+)?px/.test(css), 'font sizes must use rem instead of px')
  assert.match(css, /font:0\.9375rem\/1\.6/)
  assert.match(css, /font-size:1rem/)
  assert.match(css, /font-size:0\.9375rem/)
  assert.match(css, /font-size:0\.8125rem/)
  assert.match(css, /font-size:0\.75rem/)
})

test('loginPage falls back to English HTML when req.url is missing or malformed', () => {
  const missingUrlHtml = loginPage({ headers: {} })
  assert.match(missingUrlHtml, /^<!doctype html><html lang="en">/i)
  assert.match(missingUrlHtml, /<title>Hermes Pilot — Sign in<\/title>/)

  const malformedUrlHtml = loginPage({ url: 'http://[::1', headers: {} })
  assert.match(malformedUrlHtml, /^<!doctype html><html lang="en">/i)
  assert.match(malformedUrlHtml, /<title>Hermes Pilot — Sign in<\/title>/)
})
