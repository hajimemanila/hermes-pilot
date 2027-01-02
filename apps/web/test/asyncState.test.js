/**
 * Shared AsyncState / ErrorRetry primitives and adoption across
 * LiveSheet, InboxSheet, UsageSheet, SettingsPane, and TermPane
 * (loading, error-with-retry, empty, success, per-log loading, and terminal reconnect).
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { transformWithEsbuild } from 'vite'

const ROOT = path.resolve(import.meta.dirname, '../../..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const en = JSON.parse(read('apps/web/src/i18n/en.json'))
const ja = JSON.parse(read('apps/web/src/i18n/ja.json'))

async function loadJsxModule(relPath, resolver) {
  const fullPath = path.join(ROOT, relPath)
  const src = fs.readFileSync(fullPath, 'utf8')
  const { code } = await transformWithEsbuild(src, fullPath, {
    loader: 'jsx',
    format: 'cjs',
    jsx: 'transform',
  })
  const module = { exports: {} }
  vm.runInNewContext(code, {
    React,
    require: resolver,
    module,
    exports: module.exports,
  })
  return module.exports
}

async function loadUiComponents() {
  return loadJsxModule('apps/web/src/components/Ui.jsx', (id) => {
    if (id === 'react') return React
    if (id === 'react-dom') return { createPortal: (el) => el }
    if (id === '../i18n/index.js') return { useI18n: () => ({ t: (k) => en[k] ?? k, lang: 'en' }) }
    if (id === '../lib/haptic.js') return { haptic: () => {} }
    if (id === '../lib/useModalDialog.js') return { useModalDialog: () => ({ dialogRef: { current: null }, modalId: 'm1' }) }
    if (id === '../lib/format.js') return { fmtNumber: (n) => String(n), relTime: () => '1m ago' }
    return {}
  })
}

test('ErrorRetry renders InlineError live region with accessible Retry button', async () => {
  const { ErrorRetry } = await loadUiComponents()

  const html = renderToStaticMarkup(
    React.createElement(ErrorRetry, {
      message: 'Network timeout',
      onRetry: () => {},
    }),
  )
  assert.match(html, /class="hm-error-retry"/)
  assert.match(html, /role="alert"/)
  assert.match(html, /aria-live="assertive"/)
  assert.match(html, /aria-atomic="true"/)
  assert.match(html, />Network timeout<\/div>/)
  assert.match(html, /<button type="button" class="btn hm-btn-inner hm-error-retry-btn"[^>]*><span>Retry<\/span><\/button>/)

  const retryingHtml = renderToStaticMarkup(
    React.createElement(ErrorRetry, {
      message: 'Still failing',
      onRetry: () => {},
      retrying: true,
      polite: true,
      retryLabel: 'Try again',
    }),
  )
  assert.match(retryingHtml, /role="status"/)
  assert.match(retryingHtml, /aria-live="polite"/)
  assert.match(retryingHtml, /disabled=""/)
  assert.match(retryingHtml, /aria-busy="true"/)
  assert.match(retryingHtml, /hm-spin/)
  assert.match(retryingHtml, />Try again<\/span>/)

  const noRetryHtml = renderToStaticMarkup(
    React.createElement(ErrorRetry, { message: 'Fatal error' }),
  )
  assert.match(noRetryHtml, /role="alert"/)
  assert.ok(!noRetryHtml.includes('<button'), 'should omit Retry button when onRetry is not provided')

  const emptyRetryHtml = renderToStaticMarkup(
    React.createElement(ErrorRetry, { message: null, onRetry: () => {}, className: 'extra', style: { marginTop: 8 } }),
  )
  assert.match(emptyRetryHtml, /class="sr-only"/)
  assert.match(emptyRetryHtml, /role="alert" aria-live="assertive" aria-atomic="true" class="sr-only"><\/div>/)
  assert.ok(!emptyRetryHtml.includes('hm-error-retry'), 'inactive ErrorRetry must omit visual wrapper class')
  assert.ok(!emptyRetryHtml.includes('margin-top'), 'inactive ErrorRetry must omit inline style')
  assert.ok(!emptyRetryHtml.includes('<button'), 'inactive ErrorRetry must omit Retry button')
})

test('Loader keeps an empty .sr-only status live region mounted when inactive', async () => {
  const { Loader } = await loadUiComponents()

  const activeHtml = renderToStaticMarkup(React.createElement(Loader, { label: 'Loading items…' }))
  assert.match(activeHtml, /class="hm-loader" role="status" aria-live="polite"/)
  assert.match(activeHtml, /hm-spin/)
  assert.match(activeHtml, />Loading items…<\/span>/)

  const inactiveHtml = renderToStaticMarkup(React.createElement(Loader, { active: false, label: 'Loading items…' }))
  assert.equal(inactiveHtml, '<div class="sr-only" role="status" aria-live="polite"></div>')
})

test('AsyncState renders loading, error-with-retry, empty, and success states with persistent live regions', async () => {
  const { AsyncState } = await loadUiComponents()
  const emptyStatusPattern = /<div class="sr-only" role="status" aria-live="polite"><\/div>/
  const emptyAlertPattern = /<div role="alert" aria-live="assertive" aria-atomic="true" class="sr-only"><\/div>/

  const loadingHtml = renderToStaticMarkup(
    React.createElement(
      AsyncState,
      { loading: true, error: 'ignored', onRetry: () => {} },
      React.createElement('div', null, 'Loaded content'),
    ),
  )
  assert.match(loadingHtml, /class="hm-loader"/)
  assert.match(loadingHtml, /role="status"/)
  assert.match(loadingHtml, /aria-live="polite"/)
  assert.match(loadingHtml, /Loading…/)
  assert.match(loadingHtml, emptyAlertPattern, 'loading state must keep empty alert live region mounted')
  assert.ok(!loadingHtml.includes('hm-error-retry'), 'loading state must not render visible error wrapper')
  assert.ok(!loadingHtml.includes('Loaded content'), 'loading state must hide children')
  assert.ok(!loadingHtml.includes('ignored'), 'loading state must take precedence over error')

  const errorHtml = renderToStaticMarkup(
    React.createElement(
      AsyncState,
      { loading: false, error: 'Fetch failed', onRetry: () => {} },
      React.createElement('div', null, 'Loaded content'),
    ),
  )
  assert.match(errorHtml, emptyStatusPattern, 'error state must keep empty status live region mounted')
  assert.match(errorHtml, /role="alert"/)
  assert.match(errorHtml, /Fetch failed/)
  assert.match(errorHtml, />Retry<\/span>/)
  assert.ok(!errorHtml.includes('hm-loader'), 'error state must not render visible loader')
  assert.ok(!errorHtml.includes('Loaded content'), 'error state must hide children')

  const emptyHtml = renderToStaticMarkup(
    React.createElement(
      AsyncState,
      { loading: false, error: null, empty: true, emptyLabel: 'Nothing here' },
      React.createElement('div', null, 'Loaded content'),
    ),
  )
  assert.match(emptyHtml, emptyStatusPattern, 'empty state must keep empty status live region mounted')
  assert.match(emptyHtml, emptyAlertPattern, 'empty state must keep empty alert live region mounted')
  assert.match(emptyHtml, /<div class="empty">Nothing here<\/div>/)
  assert.ok(!emptyHtml.includes('Loaded content'), 'empty state must hide children')

  const successHtml = renderToStaticMarkup(
    React.createElement(
      AsyncState,
      { loading: false, error: null, empty: false },
      React.createElement('div', { className: 'ok-body' }, 'Loaded content'),
    ),
  )
  assert.match(successHtml, emptyStatusPattern, 'success state must keep empty status live region mounted')
  assert.match(successHtml, emptyAlertPattern, 'success state must keep empty alert live region mounted')
  assert.match(successHtml, /<div class="ok-body">Loaded content<\/div>/)
  assert.ok(!successHtml.includes('hm-loader'), 'success state must omit visible loader class')
  assert.ok(!successHtml.includes('hm-error-retry'), 'success state must omit visible error wrapper class')

  const politeSuccessHtml = renderToStaticMarkup(
    React.createElement(
      AsyncState,
      { loading: false, error: null, empty: false, polite: true },
      React.createElement('div', { className: 'ok-body' }, 'Loaded content'),
    ),
  )
  assert.match(
    politeSuccessHtml,
    /<div role="status" aria-live="polite" aria-atomic="true" class="sr-only"><\/div>/,
    'polite AsyncState must keep empty polite status error region mounted',
  )
})

test('LiveSheet renders Loader on initial mount instead of zero counts and empty banners', async () => {
  const ui = await loadUiComponents()
  const { LiveSheet } = await loadJsxModule('apps/web/src/features/LiveSheet.jsx', (id) => {
    if (id === 'react') return React
    if (id === '../api.js') return { api: () => Promise.resolve({ ok: true }) }
    if (id === '../components/Ui.jsx') return ui
    if (id === '../i18n/lang.js') return { localizeError: (e) => e?.error || e?.reason || '' }
    if (id === '../i18n/index.js') return { useI18n: () => ({ t: (k) => en[k] ?? k }) }
    if (id === '../lib/format.js') return { sep: () => '·' }
    if (id === '../contracts/events.js') return { HM_EVENTS: {}, emitHmEvent: () => {} }
    if (id === '../lib/syncSources.js') {
      return { refreshSync: () => Promise.resolve({}), subscribeSync: () => () => {}, tickSync: () => {} }
    }
    return {}
  })

  const html = renderToStaticMarkup(React.createElement(LiveSheet, { onClose: () => {} }))
  assert.match(html, /class="hm-loader" role="status" aria-live="polite"/)
  assert.ok(!html.includes('class="strip"'), 'initial LiveSheet must not show zero-count stats strip')
  assert.ok(!html.includes(en['live.noTurns']), 'initial LiveSheet must not show empty turns banner')
  assert.ok(!html.includes(en['live.noTasks']), 'initial LiveSheet must not show empty tasks banner')
})

test('InboxSheet renders Loader on initial mount instead of a blank body', async () => {
  const ui = await loadUiComponents()
  const { InboxSheet } = await loadJsxModule('apps/web/src/features/InboxSheet.jsx', (id) => {
    if (id === 'react') return React
    if (id === '../api.js') return { api: () => Promise.resolve({ ok: true }) }
    if (id === '../components/CloseActions.jsx') return { CloseActions: () => null }
    if (id === '../components/Ui.jsx') return ui
    if (id === '../lib/haptic.js') return { haptic: () => {} }
    if (id === '../lib/reviewView.js') return { isAnswered: () => false }
    if (id === '../i18n/lang.js') return { localizeError: (e) => e?.error || e?.reason || '' }
    if (id === '../i18n/index.js') return { useI18n: () => ({ t: (k) => en[k] ?? k }) }
    if (id === '../lib/format.js') return { sep: () => '·' }
    if (id === '../lib/syncSources.js') {
      return { refreshSync: () => Promise.resolve({}), subscribeSync: () => () => {}, tickSync: () => {} }
    }
    return {}
  })

  const html = renderToStaticMarkup(React.createElement(InboxSheet, { onClose: () => {} }))
  assert.match(html, /class="hm-loader" role="status" aria-live="polite"/)
  assert.ok(!html.includes(en['inbox.empty']), 'initial InboxSheet must not show empty banner while loading')
})

test('UsageSheet renders Loader while loading, ErrorRetry on failure, and metrics on success', async () => {
  const ui = await loadUiComponents()
  const { UsageSheet } = await loadJsxModule('apps/web/src/features/UsageSheet.jsx', (id) => {
    if (id === 'react') return React
    if (id === '../components/Ui.jsx') return ui
    if (id === '../lib/format.js') {
      return { fmtCost: (v) => `$${v}`, fmtPct: (v) => `${v}%`, fmtTokens: (v) => String(v), sep: () => '·' }
    }
    if (id === '../i18n/lang.js') return { localizeError: (e) => e?.error || e?.message || '' }
    if (id === '../i18n/index.js') return { useI18n: () => ({ t: (k) => en[k] ?? k }) }
    if (id === '../lib/haptic.js') return { haptic: () => {} }
    if (id === './MissionReceiptSheet.jsx') return { MissionReceiptSheet: () => null }
    return {}
  })

  const loadingHtml = renderToStaticMarkup(
    React.createElement(UsageSheet, { data: null, loading: true, onRetry: () => {}, onClose: () => {} }),
  )
  assert.match(loadingHtml, /class="hm-loader" role="status" aria-live="polite"/)

  const errHtml = renderToStaticMarkup(
    React.createElement(UsageSheet, {
      data: { ok: false, error: 'DB unavailable' },
      loading: false,
      onRetry: () => {},
      onClose: () => {},
    }),
  )
  assert.match(errHtml, /role="alert"/)
  assert.match(errHtml, /DB unavailable/)
  assert.match(errHtml, />Retry<\/span>/)

  const okHtml = renderToStaticMarkup(
    React.createElement(UsageSheet, {
      data: {
        ok: true,
        cacheHitRate: 0.8,
        totals: { cost: 1.23, input: 100, output: 50, cacheRead: 80, calls: 3, sessions: 1, messages: 4, tools: 2 },
        models: [],
        topSessions: [],
      },
      loading: false,
      onRetry: () => {},
      onClose: () => {},
    }),
  )
  assert.match(okHtml, /\$1\.23/)
  assert.ok(!okHtml.includes('hm-error-retry'))
})

test('App.jsx, SettingsPane.jsx, and TermPane.jsx wire AsyncState, per-log loading, and manual reconnect', () => {
  const app = read('apps/web/src/App.jsx')
  assert.match(app, /const \[usageLoading, setUsageLoading\] = useState\(true\)/)
  assert.match(app, /const \[usageError, setUsageError\] = useState\(null\)/)
  assert.match(app, /scheduler\.refresh\('usage'\)/)
  assert.match(app, /<UsageSheet[\s\S]*?loading=\{usageLoading\}[\s\S]*?error=\{usageError\}[\s\S]*?onRetry=\{retryUsage\}/)

  const settings = read('apps/web/src/features/SettingsPane.jsx')
  assert.match(settings, /loading=\{!cur && Boolean\(loadingByKind\[kind\]\)\}/)
  assert.match(settings, /error=\{!cur \? errorByKind\[kind\] : null\}/)
  assert.match(settings, /loading=\{sessions === null && sessionsLoading\}/)
  assert.match(settings, /error=\{sessions === null \? sessionsError : null\}/)
  assert.doesNotMatch(settings, /api\('\/api\/sessions\?limit=5'\)\.then\([\s\S]*?\.catch\(\(\) => \{\}\)/)
  assert.match(settings, /if \(loadingLogs\[name\]\) return/)
  assert.match(settings, /disabled=\{isBusy\}[\s\S]*?aria-busy=\{isBusy\}/)
  assert.match(settings, /\{isBusy \? <Spinner size=\{12\} \/> : null\}/)

  const term = read('apps/web/src/features/TermPane.jsx')
  assert.match(term, /state === 'closed' \|\| state === 'error'/)
  assert.match(term, /className="link term-reconnect-btn"/)
  assert.match(term, /connectRef\.current\?\.\(\)/)
  assert.match(term, /t\('term\.reconnect'\)/)
  assert.match(term, /<AsyncState[\s\S]*?loading=\{snippetsLoading && !snippets\.length\}[\s\S]*?error=\{!snippets\.length \? snippetsError : null\}[\s\S]*?onRetry=\{loadSnippets\}/)
  assert.doesNotMatch(term, /\/api\/snippets\/term[\s\S]{0,200}\.catch\(\(\) => \{\}\)/)

  assert.equal(en['term.reconnect'], 'Reconnect')
  assert.equal(ja['term.reconnect'], '再接続')
  assert.ok(en['term.snippetsEmpty'], 'en.json must define term.snippetsEmpty')
  assert.ok(ja['term.snippetsEmpty'], 'ja.json must define term.snippetsEmpty')
  assert.ok(!ja['term.snippetsEmpty'].includes('端末'), 'ja.json must not use 端末')
})
