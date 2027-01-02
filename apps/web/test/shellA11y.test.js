/**
 * 共通シェルのランドマーク・スキップリンク・ライブアナウンサー・言語属性の回帰防止テスト
 * （WCAG 2.2 SC 1.1.1, 1.3.1, 2.4.1, 2.4.3, 2.4.6, 3.1.2, 4.1.3）。
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const here = import.meta.dirname
const root = path.resolve(here, '../../..')
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8')

test('Ui.jsx exports SkipLink and LiveAnnouncer, and upgrades Sheet title to h2', () => {
  const ui = read('apps/web/src/components/Ui.jsx')
  assert.match(ui, /export function SkipLink\s*\(/)
  assert.match(ui, /href = '#main-content'/)
  assert.match(ui, /export function LiveAnnouncer\s*\(/)
  assert.match(ui, /role="status" aria-live="polite" aria-atomic="true"/)
  assert.match(ui, /role="alert" aria-live="assertive" aria-atomic="true"/)
  assert.match(ui, /<h2 id=\{titleId\} className="sheet-title">\{title\}<\/h2>/)
})

test('shell.css defines .skip-link focus styles and suppresses only programmatic .panes focus outline', () => {
  const css = read('apps/web/src/styles/shell.css')
  assert.match(css, /\.skip-link\s*\{/)
  assert.match(css, /\.skip-link:focus,\s*\.skip-link:focus-visible\s*\{/)
  assert.match(css, /\.panes:focus\s*\{\s*outline:\s*none;/)
})

test('App.jsx renders SkipLink, #main-content, sr-only h1, labeled primary nav, alert banner, LiveAnnouncer, and accessible connection dot', () => {
  const app = read('apps/web/src/App.jsx')
  assert.ok(app.includes('<SkipLink />'))
  assert.ok(app.includes('<main className="panes" id="main-content" tabIndex={-1}>'))
  assert.ok(app.includes('<h1 className="sr-only">{activeViewTitle}</h1>'))
  assert.ok(app.includes('<span\n          className="brand"'))
  assert.ok(app.includes('<nav className="nav" ref={navRef} aria-label={t(\'app.primaryNav\')}>'))
  assert.ok(!app.includes('<div className="telemetry" role="status"'))
  assert.ok(app.includes('<div className="telemetry">'))
  assert.match(
    app,
    /<AlertBanner[\s\S]*?message=\{shouldShowBanner\(httpConn\) \? t\('app\.bridgeOffline'\) : null\}[\s\S]*?className="banner"/,
  )
  assert.ok(app.includes('<LiveAnnouncerProvider>'))
  assert.ok(app.includes('<span aria-hidden="true">{conn === \'ready\' ? \'●\' : \'○\'}</span>'))
  assert.ok(app.includes('<span className="sr-only">{connLabel}</span>'))
})

test('SettingsPane.jsx uses h2 for CardHead and adds role=group, aria-label, and lang on LANG_CHOICES', () => {
  const src = read('apps/web/src/features/SettingsPane.jsx')
  assert.ok(src.includes('<h2 className="settings-card-title">{title}</h2>'))
  assert.ok(src.includes('role="group" aria-label={t(\'settings.language\')}'))
  assert.ok(src.includes("lang={o.value === 'auto' ? undefined : o.value}"))
})

test('MemosPane.jsx checklist delete button has localized aria-label and hides decorative ✕', () => {
  const src = read('apps/web/src/features/MemosPane.jsx')
  assert.ok(src.includes("aria-label={t('notes.removeChecklistItem', { text: c.text })}"))
  assert.ok(src.includes('<span aria-hidden="true">✕</span>'))
})

test('apps/dashboard/index.js moves focus in jumpTo, sets lang on .hp-root, and adds live roles to .hp-error and persistent StatusRegion nodes', () => {
  const dash = read('apps/dashboard/index.js')
  const css = read('apps/dashboard/style.css')
  assert.match(dash, /function focusSection\(el\)/)
  assert.ok(dash.includes('el.setAttribute("tabindex", "-1")'))
  assert.ok(dash.includes('el.focus({ preventScroll: true })'))
  assert.ok(dash.includes('{ className: "hp-root", lang: lang }'))

  assert.match(css, /\.hp-card:focus:not\(:focus-visible\)\s*\{\s*outline:\s*none;\s*\}/)
  assert.doesNotMatch(css, /\.hp-card:focus\s*\{\s*outline:\s*none;\s*\}/)

  const errorNodes = dash.match(/className:\s*"hp-error"[^}]*\}/g) || []
  assert.equal(errorNodes.length, 6, 'all 6 .hp-error elements should be present')
  for (const node of errorNodes) {
    assert.ok(node.includes('role: "alert"'), `.hp-error should carry role="alert": ${node}`)
  }

  const noteStatusRegions = dash.match(/h\(StatusRegion,\s*\{[^}]*className:\s*"hp-note"[^}]*\},\s*note\)/g) || []
  assert.equal(noteStatusRegions.length, 3, 'all 3 .hp-note elements should use persistent StatusRegion')
  assert.equal(
    (dash.match(/note\s*\?\s*h\([^)]*role:\s*"status"/g) || []).length,
    0,
    'status notes should not conditionally mount/unmount role="status" nodes',
  )

  const pipeline = dash.slice(dash.indexOf('function PipelineSection(props)'), dash.indexOf('function StatusBar(props)'))
  assert.match(pipeline, /h\(StatusRegion,\s*\{\s*as:\s*"p",\s*className:\s*"hp-hint"\s*\},\s*note\)/)
})

test('apps/dashboard/index.js uses SegmentedGroup with role=group and aria-pressed in Snippets, Logs, and Pipeline', () => {
  const dash = read('apps/dashboard/index.js')
  assert.match(dash, /function SegmentedGroup\(props\)/)
  assert.match(dash, /role:\s*"group"/)
  assert.match(dash, /"aria-pressed":\s*active/)

  const pipeline = dash.slice(dash.indexOf('function PipelineSection(props)'), dash.indexOf('function StatusBar(props)'))
  assert.match(pipeline, /h\(SegmentedGroup,\s*\{[\s\S]*?label:\s*t\.pipelineProfile/)
  assert.doesNotMatch(pipeline, /disabled:\s*busy \|\| !data \|\| data\.source === "offline" \|\| on/)

  const snippets = dash.slice(dash.indexOf('function SnippetsSection(props)'), dash.indexOf('var LOG_FILES'))
  assert.match(snippets, /h\(SegmentedGroup,\s*\{[\s\S]*?label:\s*t\.snippetsKindLabel/)
  assert.match(snippets, /h\(SegmentedGroup,\s*\{[\s\S]*?label:\s*t\.snippetsLangLabel/)

  const logs = dash.slice(dash.indexOf('function LogsSection(props)'), dash.indexOf('function App()'))
  assert.match(logs, /h\(SegmentedGroup,\s*\{[\s\S]*?label:\s*t\.logSourceLabel/)
  assert.match(logs, /h\(SegmentedGroup,\s*\{[\s\S]*?label:\s*t\.auditViewLabel/)
})

test('apps/dashboard/index.js mounts polite StatusRegion and LiveAnnouncer, and makes scrollable pre blocks keyboard focusable', () => {
  const dash = read('apps/dashboard/index.js')
  assert.match(dash, /function StatusRegion\(props\)/)
  assert.match(dash, /function LiveAnnouncer\(props\)/)
  assert.match(dash, /role:\s*"status",\s*"aria-live":\s*"polite",\s*"aria-atomic":\s*"true"/)

  const statusRegionFn = dash.slice(dash.indexOf('function StatusRegion(props)'), dash.indexOf('function LiveAnnouncer(props)'))
  assert.match(statusRegionFn, /hp-sr-only/, 'StatusRegion should hide empty status regions with hp-sr-only')

  const pairing = dash.slice(dash.indexOf('function PairingSection(props)'), dash.indexOf('function SettingsSection(props)'))
  assert.match(pairing, /h\(LiveAnnouncer,\s*\{\s*message:\s*liveMsg\s*\}\)/)
  assert.match(pairing, /setLiveMsg\(t\.copied\)/)
  assert.match(pairing, /if \(isExpired && !wasExpired\.current\) setLiveMsg\(t\.expired\)/)

  const settings = dash.slice(dash.indexOf('function SettingsSection(props)'), dash.indexOf('function ServiceSection(props)'))
  assert.match(settings, /h\(StatusRegion,\s*\{\s*as:\s*"span",\s*className:\s*"hp-note"\s*\},\s*note\)/)

  const service = dash.slice(dash.indexOf('function ServiceSection(props)'), dash.indexOf('function LinksSection(props)'))
  assert.match(service, /h\(LiveAnnouncer,\s*\{\s*message:\s*liveMsg\s*\}\)/)
  assert.match(service, /setLiveMsg\(t\.restartArmed\)/)
  assert.match(service, /setLiveMsg\(t\.serviceOutputReady\)/)
  assert.match(service, /h\("pre",\s*\{\s*tabIndex:\s*0,\s*role:\s*"region",\s*"aria-label":\s*t\.output\s*\},\s*out\)/)

  const repos = dash.slice(dash.indexOf('function RepositoriesSection(props)'), dash.indexOf('function SnippetsSection(props)'))
  assert.match(repos, /h\(StatusRegion,\s*\{\s*as:\s*"p",\s*className:\s*"hp-note"\s*\},\s*note\)/)

  const snippets = dash.slice(dash.indexOf('function SnippetsSection(props)'), dash.indexOf('var LOG_FILES'))
  assert.match(snippets, /h\(StatusRegion,\s*\{\s*as:\s*"span",\s*className:\s*"hp-note"\s*\},\s*note\)/)
  assert.match(snippets, /h\(LiveAnnouncer,\s*\{\s*message:\s*liveMsg\s*\}\)/)
  assert.match(snippets, /setLiveMsg\(t\.resetArmed\)/)

  const logs = dash.slice(dash.indexOf('function LogsSection(props)'), dash.indexOf('function App()'))
  assert.match(logs, /h\("pre",\s*\{\s*className:\s*"hp-log",\s*tabIndex:\s*0,\s*role:\s*"region",\s*"aria-label":\s*t\.logsTitle\s*\},\s*text\)/)
})

test('apps/dashboard/index.js renders AuditStatusBadge with non-color localized status text and badge styles', () => {
  const dash = read('apps/dashboard/index.js')
  const css = read('apps/dashboard/style.css')

  assert.match(dash, /function AuditStatusBadge\(props\)/)
  assert.match(dash, /"aria-hidden":\s*"true"/)
  assert.match(dash, /ok \? props\.t\.auditOk : props\.t\.auditFailed/)
  assert.match(dash, /h\(AuditStatusBadge,\s*\{\s*ok:\s*entry\.ok,\s*t:\s*t\s*\}\)/)
  assert.match(dash, /auditOk:\s*"OK"/)
  assert.match(dash, /auditFailed:\s*"Failed"/)
  assert.match(dash, /auditOk:\s*"成功"/)
  assert.match(dash, /auditFailed:\s*"失敗"/)
  assert.match(css, /\.hp-badge-bad\s*\{[\s\S]*?color:\s*var\(--hp-bad\)/)
})

test('en.json and ja.json define app.skipToMain, app.primaryNav, and notes.removeChecklistItem', () => {
  const en = JSON.parse(read('apps/web/src/i18n/en.json'))
  const ja = JSON.parse(read('apps/web/src/i18n/ja.json'))
  for (const key of ['app.skipToMain', 'app.primaryNav', 'notes.removeChecklistItem']) {
    assert.equal(typeof en[key], 'string', `en.json should define ${key}`)
    assert.equal(typeof ja[key], 'string', `ja.json should define ${key}`)
    assert.ok(en[key].length > 0 && ja[key].length > 0, `${key} should be non-empty in both locales`)
  }
})

test('TermPane.jsx enables screenReaderMode, wires Ctrl+Shift+M focus exit, and links term.hint via ARIA', () => {
  const term = read('apps/web/src/features/TermPane.jsx')
  assert.match(term, /screenReaderMode:\s*true/)
  assert.match(term, /term\.attachCustomKeyEventHandler\s*\(/)
  assert.ok(term.includes('isTermExitKey(ev)'))
  assert.ok(term.includes("ev.type === 'keydown'"))
  assert.ok(term.includes("term.textarea.setAttribute('aria-describedby', hintIdRef.current)"))
  assert.ok(term.includes("term.textarea.setAttribute('aria-keyshortcuts', TERM_EXIT_SHORTCUT)"))
  assert.ok(term.includes('aria-describedby={hintId}'))
  assert.ok(term.includes('aria-keyshortcuts={TERM_EXIT_SHORTCUT}'))
  assert.ok(term.includes('<div id={hintId} className="term-hint">{t(\'term.hint\')}</div>'))
  assert.ok(term.includes('ref={snippetsBtnRef}'))

  const en = JSON.parse(read('apps/web/src/i18n/en.json'))
  const ja = JSON.parse(read('apps/web/src/i18n/ja.json'))
  assert.match(en['term.hint'], /Ctrl\+Shift\+M/)
  assert.match(ja['term.hint'], /Ctrl\+Shift\+M/)
})

test('Ui.jsx exports ActionToast (plain role=region without aria-live), useListRemovalFocus, and resolveRemovalFocusTarget', () => {
  const ui = read('apps/web/src/components/Ui.jsx')
  assert.match(ui, /export function ActionToast\s*\(/)
  assert.match(ui, /export function useListRemovalFocus\s*\(/)
  assert.match(ui, /export function resolveRemovalFocusTarget\s*\(/)

  const toastFn = ui.slice(ui.indexOf('export function ActionToast('))
  assert.ok(toastFn.includes('role="region"'))
  assert.ok(!toastFn.includes('aria-live'), 'ActionToast must not carry aria-live to avoid double announcements with LiveAnnouncer')
  assert.ok(toastFn.includes('e.currentTarget.contains(e.relatedTarget)'))
  assert.ok(toastFn.includes("e.key === 'Escape'"))
})

test('App.jsx announces actionable toasts with Undo control and timing hint via LiveAnnouncer and preserves responsive toast CSS', () => {
  const app = read('apps/web/src/App.jsx')
  const navCss = read('apps/web/src/styles/nav.css')
  assert.ok(app.includes('<ActionToast'))
  assert.ok(app.includes("t('toast.undoTimedAnnouncement'"))
  assert.ok(app.includes("t('toast.undoManualAnnouncement'"))
  assert.ok(app.includes("t('toast.extendedAnnouncement'"))
  assert.ok(app.includes("announce(announcementText, { politeness: 'polite' })"))
  assert.match(navCss, /\.toast\.has-action\s*\{[^}]*flex-wrap:\s*wrap/)
  assert.match(navCss, /\.toast-actions\s*\{[^}]*flex-wrap:\s*wrap/)
})
