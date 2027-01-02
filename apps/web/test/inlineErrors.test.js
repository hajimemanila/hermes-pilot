/**
 * インラインエラーのライブリージョン通知（WCAG 2.2 SC 4.1.3 / ARIA19, ARIA22）と
 * フォーム入力エラーの関連付け（WCAG 2.2 SC 3.3.1 / ARIA21, ARIA1）の回帰防止テスト。
 *
 * - `Ui.jsx` が常時マウント型の `InlineError`（assertive / polite 両対応）をエクスポートしている
 * - `FormField` が `error` / `errorClassName` を受け取り、`aria-invalid="true"`・
 *   `aria-describedby` のマージ・`InlineError` への `id` 紐付けを行う
 * - 監査対象コンポーネントにライブリージョンなしの素のエラー `<div>` が残っていない
 * - `App.jsx` の `TabError` が `role="alert"` を持つ
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { transformWithEsbuild } from 'vite'

const here = import.meta.dirname
const root = path.resolve(here, '../../..')
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8')

/** Ui.jsx をインメモリで CJS 変換して InlineError / FormField を実描画検証する。 */
async function loadUiComponents() {
  const uiPath = path.join(root, 'apps/web/src/components/Ui.jsx')
  const src = fs.readFileSync(uiPath, 'utf8')
  const { code } = await transformWithEsbuild(src, uiPath, {
    loader: 'jsx',
    format: 'cjs',
    jsx: 'transform',
  })
  const module = { exports: {} }
  const fakeRequire = (id) => {
    if (id === 'react') return React
    if (id === 'react-dom') return { createPortal: (el) => el }
    if (id === '../i18n/index.js') return { useI18n: () => ({ t: (k) => k, lang: 'en' }) }
    if (id === '../lib/haptic.js') return { haptic: () => {} }
    if (id === '../lib/useModalDialog.js') return { useModalDialog: () => ({ dialogRef: { current: null } }) }
    return {}
  }
  vm.runInNewContext(code, {
    React,
    require: fakeRequire,
    module,
    exports: module.exports,
  })
  return module.exports
}

test('Ui.jsx exports InlineError with assertive/polite live regions and FormField error wiring', () => {
  const ui = read('apps/web/src/components/Ui.jsx')
  assert.match(ui, /export function InlineError\s*\(/)
  assert.match(ui, /role=\{polite \? 'status' : 'alert'\}/)
  assert.match(ui, /aria-live=\{polite \? 'polite' : 'assertive'\}/)
  assert.match(ui, /aria-atomic="true"/)
  assert.match(ui, /export function FormField\s*\([\s\S]*?error,\s*errorClassName/)
  assert.match(ui, /nextProps\['aria-invalid'\] = 'true'/)
  assert.match(ui, /nextProps\['aria-describedby'\] = describedBy/)
  assert.match(ui, /<InlineError id=\{errorId\} message=\{error\} className=\{errorClassName\} \/>/)
})

test('InlineError renders persistent empty live region without visual error classes or inline styles', async () => {
  const { InlineError } = await loadUiComponents()

  const emptyHtml = renderToStaticMarkup(
    React.createElement(InlineError, { message: null, className: 'seed-error', style: { marginTop: 8 } }),
  )
  assert.match(emptyHtml, /role="alert"/)
  assert.match(emptyHtml, /aria-live="assertive"/)
  assert.match(emptyHtml, /aria-atomic="true"/)
  assert.match(emptyHtml, /class="sr-only"/)
  assert.ok(!emptyHtml.includes('seed-error'), 'empty InlineError must not apply visual error class')
  assert.ok(!emptyHtml.includes('margin-top'), 'empty InlineError must not apply inline style')

  const errorHtml = renderToStaticMarkup(
    React.createElement(InlineError, {
      id: 'err-1',
      message: 'Request failed',
      className: 'seed-error',
      style: { marginTop: 8 },
    }),
  )
  assert.match(errorHtml, /id="err-1"/)
  assert.match(errorHtml, /role="alert"/)
  assert.match(errorHtml, /aria-live="assertive"/)
  assert.match(errorHtml, /aria-atomic="true"/)
  assert.match(errorHtml, /class="seed-error"/)
  assert.match(errorHtml, /margin-top:8px/)
  assert.match(errorHtml, />Request failed<\/div>/)

  const politeHtml = renderToStaticMarkup(
    React.createElement(InlineError, { message: 'Background load failed', polite: true }),
  )
  assert.match(politeHtml, /role="status"/)
  assert.match(politeHtml, /aria-live="polite"/)
  assert.match(politeHtml, /aria-atomic="true"/)
  assert.match(politeHtml, /class="ak-error"/)
  assert.match(politeHtml, />Background load failed<\/div>/)
})

test('FormField wires aria-invalid, merges aria-describedby, and links InlineError by id', async () => {
  const { FormField } = await loadUiComponents()

  const invalidHtml = renderToStaticMarkup(
    React.createElement(
      FormField,
      { label: 'Reply', error: 'Submit failed', errorClassName: 'ak-error' },
      React.createElement('textarea', { 'aria-describedby': 'hint-1' }),
    ),
  )
  const errorIdMatch = invalidHtml.match(/<div id="([^"]+)" role="alert" aria-live="assertive" aria-atomic="true" class="ak-error">Submit failed<\/div>/)
  assert.ok(errorIdMatch, `Expected InlineError in FormField output, got: ${invalidHtml}`)
  const errorId = errorIdMatch[1]
  assert.match(invalidHtml, /aria-invalid="true"/)
  assert.match(invalidHtml, new RegExp(`aria-describedby="hint-1 ${errorId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`))

  const clearHtml = renderToStaticMarkup(
    React.createElement(
      FormField,
      { label: 'Reply', error: null, errorClassName: 'ak-error' },
      React.createElement('textarea', { 'aria-describedby': 'hint-1' }),
    ),
  )
  assert.ok(!clearHtml.includes('aria-invalid'), 'cleared FormField should not set aria-invalid')
  assert.match(clearHtml, /aria-describedby="hint-1"/, 'cleared FormField should preserve existing aria-describedby')
  assert.match(clearHtml, /role="alert" aria-live="assertive" aria-atomic="true" class="sr-only"><\/div>/)
})

test('all audited feature components use InlineError or FormField error wiring with no plain error divs', () => {
  const auditedFiles = [
    'apps/web/src/features/review/ReviewForms.jsx',
    'apps/web/src/components/WorkerFeed.jsx',
    'apps/web/src/features/ReviewPane.jsx',
    'apps/web/src/features/SpecSeedSheet.jsx',
    'apps/web/src/features/PipelinePanel.jsx',
    'apps/web/src/features/TaskToolSheets.jsx',
    'apps/web/src/features/review/AnnotationCreate.jsx',
    'apps/web/src/features/AnnotationEditor.jsx',
    'apps/web/src/components/SpecMarkdownSheet.jsx',
    'apps/web/src/features/MissionReceiptSheet.jsx',
  ]

  for (const file of auditedFiles) {
    const src = read(file)
    assert.ok(
      src.includes('<InlineError') || /<FormField[^>]*\berror=/.test(src),
      `${file} should render errors through InlineError or FormField`,
    )
    assert.ok(
      !/<div\s+className="[^"]*(?:ak-error|seed-error|spec-md-error)[^"]*"/.test(src),
      `${file} should not contain plain unannounced error <div> elements`,
    )
  }

  // WorkerFeed uses polite status mode for background feed errors
  assert.match(read('apps/web/src/components/WorkerFeed.jsx'), /<InlineError\s+message=\{error\}\s+polite\s*\/>/)

  // IframeForm wires paste textarea error through FormField
  assert.match(
    read('apps/web/src/features/review/ReviewForms.jsx'),
    /<FormField\s+label=\{t\('review\.pasteLabel'\)\}\s+error=\{error\}\s+errorClassName="ak-error">/,
  )

  // SpecSeedSheet links seed textarea to InlineError via aria-invalid and aria-describedby
  const specSeed = read('apps/web/src/features/SpecSeedSheet.jsx')
  assert.match(specSeed, /aria-invalid=\{error \? 'true' : undefined\}/)
  assert.match(specSeed, /aria-describedby=\{error \? errorId : undefined\}/)
  assert.match(specSeed, /<InlineError\s+id=\{errorId\}\s+message=\{error\}\s+className="seed-error"\s*\/>/)

  // CoherenceSheet in TaskToolSheets links target input to InlineError via aria-invalid and aria-describedby
  const taskTools = read('apps/web/src/features/TaskToolSheets.jsx')
  assert.match(taskTools, /aria-invalid=\{error \? 'true' : undefined\}/)
  assert.match(taskTools, /aria-describedby=\{error \? errorId : undefined\}/)
  assert.match(taskTools, /<InlineError\s+id=\{errorId\}\s+message=\{error\}\s+className="seed-error"/)

  // MissionReceiptSheet pre-mounts InlineError outside loading ternary and has no plain error empty div
  const receipt = read('apps/web/src/features/MissionReceiptSheet.jsx')
  assert.match(receipt, /<InlineError\s+message=\{!loading \? error : null\}\s+className="empty"\s*\/>/)
  assert.ok(!receipt.includes('<div className="empty">{error}</div>'))
})

test('TabError in App.jsx includes role="alert"', () => {
  const app = read('apps/web/src/App.jsx')
  assert.match(app, /function TabError\s*\([\s\S]*?<div className="card" role="alert">/)
})

test('App.jsx authNeeded login fallback wraps form in <main> and wires loginError via FormField', () => {
  const app = read('apps/web/src/App.jsx')
  const authStart = app.indexOf('if (authNeeded)')
  const authEnd = app.indexOf('const connLabel =', authStart)
  assert.ok(authStart !== -1 && authEnd > authStart, 'authNeeded branch should exist in App.jsx')
  const authBlock = app.slice(authStart, authEnd)

  assert.match(authBlock, /<main>\s*<form className="login" onSubmit=\{submitLogin\}>[\s\S]*?<\/form>\s*<\/main>/)
  assert.match(
    authBlock,
    /<FormField\s+label=\{t\('app\.loginTokenLabel'\)\}\s+error=\{loginError\}\s+errorClassName="login-error">/,
  )
  assert.ok(
    !authBlock.includes('<p className="login-error"'),
    'loginError should be rendered via FormField InlineError rather than a detached <p>',
  )
})

test('AlertBanner keeps persistent empty live region when inactive and renders styled banner with retry when active', async () => {
  const { AlertBanner } = await loadUiComponents()

  const emptyHtml = renderToStaticMarkup(
    React.createElement(AlertBanner, {
      message: null,
      className: 'memos-load-error',
      textClassName: 'memos-load-error-text',
      onRetry: () => {},
      style: { marginTop: 8 },
    }),
  )
  assert.match(emptyHtml, /role="alert" aria-live="assertive" aria-atomic="true" class="sr-only"><\/div>/)
  assert.ok(!emptyHtml.includes('memos-load-error'), 'inactive AlertBanner must omit visual banner classes')
  assert.ok(!emptyHtml.includes('margin-top'), 'inactive AlertBanner must omit inline styles')
  assert.ok(!emptyHtml.includes('<button'), 'inactive AlertBanner must omit Retry button')

  const activeHtml = renderToStaticMarkup(
    React.createElement(AlertBanner, {
      message: 'Failed to load memos',
      className: 'memos-load-error',
      textClassName: 'memos-load-error-text',
      onRetry: () => {},
    }),
  )
  assert.match(activeHtml, /class="memos-load-error"/)
  assert.match(
    activeHtml,
    /<div role="alert" aria-live="assertive" aria-atomic="true" class="memos-load-error-text">Failed to load memos<\/div>/,
  )
  assert.match(activeHtml, /<button type="button" class="btn">common\.retry<\/button>/)

  const appBannerHtml = renderToStaticMarkup(
    React.createElement(AlertBanner, {
      message: 'Bridge offline',
      className: 'banner',
      buttonClassName: '',
      onRetry: () => {},
    }),
  )
  assert.match(appBannerHtml, /class="banner"/)
  assert.match(appBannerHtml, /<div role="alert" aria-live="assertive" aria-atomic="true">Bridge offline<\/div>/)
  assert.match(appBannerHtml, /<button type="button">common\.retry<\/button>/)

  const politeHtml = renderToStaticMarkup(
    React.createElement(AlertBanner, {
      message: 'Reconnecting',
      className: 'banner',
      polite: true,
    }),
  )
  assert.match(politeHtml, /role="status" aria-live="polite" aria-atomic="true"/)
  assert.ok(!politeHtml.includes('<button'), 'AlertBanner without onRetry must omit Retry button')
})

test('MemosPane, AutopilotView, and App offline banner use persistent AlertBanner and Loader primitives', () => {
  const memos = read('apps/web/src/features/MemosPane.jsx')
  assert.match(memos, /<Loader\s+active=\{loading\}\s+label=\{t\('common\.loading'\)\}\s*\/>/)
  assert.match(
    memos,
    /<AlertBanner[\s\S]*?message=\{!loading \? loadError : null\}[\s\S]*?className="memos-load-error"[\s\S]*?textClassName="memos-load-error-text"[\s\S]*?onRetry=\{loadAll\}/,
  )
  assert.ok(!memos.includes('<div className="memos-load-error" role="alert">'))

  const autopilot = read('apps/web/src/features/autopilot/AutopilotView.jsx')
  assert.match(
    autopilot,
    /<AlertBanner[\s\S]*?message=\{boardsError\}[\s\S]*?className="ap-boards-error"[\s\S]*?textClassName="ap-boards-error-text"[\s\S]*?onRetry=\{loadBoards\}/,
  )
  assert.ok(!autopilot.includes('<div className="ap-boards-error" role="alert">'))

  const app = read('apps/web/src/App.jsx')
  assert.match(
    app,
    /<AlertBanner[\s\S]*?message=\{shouldShowBanner\(httpConn\) \? t\('app\.bridgeOffline'\) : null\}[\s\S]*?className="banner"[\s\S]*?buttonClassName=""[\s\S]*?onRetry=\{resyncAll\}/,
  )
  assert.ok(!app.includes('<div className="banner" role="alert">'))
})
