/**
 * フォーム入力のラベル関連付け（WCAG 2.2 SC 4.1.2 / 3.3.2 / 1.3.1）の回帰防止テスト。
 *
 * - `tokens.css` に `.sr-only` / `.hm-field` / `.hm-field-label` がある
 * - `Ui.jsx` が `useId()` ベースの `FormField` をエクスポートしている
 * - 監査対象の 14 ファイル（26 コントロール）と `apps/dashboard/index.js`（3 コントロール）に
 *   ラベル未関連付けの可視 `<input>` / `<textarea>` が残っていない
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const here = import.meta.dirname
const root = path.resolve(here, '../../..')
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8')

test('tokens.css defines .sr-only, .hm-field, and .hm-field-label', () => {
  const css = read('apps/web/src/styles/tokens.css')
  assert.match(css, /\.sr-only\s*\{[\s\S]*?position:\s*absolute/)
  assert.match(css, /\.hm-field\s*\{[\s\S]*?flex-direction:\s*column/)
  assert.match(css, /\.hm-field-label\s*\{/)
})

test('Ui.jsx exports FormField using useId and native <label htmlFor>', () => {
  const ui = read('apps/web/src/components/Ui.jsx')
  assert.match(ui, /export function FormField\s*\(/)
  assert.match(ui, /useId\s*\(\)/)
  assert.match(ui, /<label htmlFor=\{resolvedId\} className="sr-only">/)
  assert.match(ui, /<label htmlFor=\{resolvedId\} className="hm-field-label">/)
})

test('compact bars use FormField with visuallyHiddenLabel', () => {
  const cases = [
    ['apps/web/src/features/chat/ChatComposer.jsx', "t('chat.composerLabel')"],
    ['apps/web/src/features/SearchSheet.jsx', "t('search.label')"],
    ['apps/web/src/features/MemosPane.jsx', "t('notes.quickLabel')"],
    ['apps/web/src/features/MemosPane.jsx', "t('notes.searchLabel')"],
    ['apps/web/src/features/autopilot/DeckRemixBar.jsx', "t('autopilot.remix.noteLabel')"],
  ]
  for (const [file, labelExpr] of cases) {
    const src = read(file)
    assert.ok(
      src.includes(`<FormField label={${labelExpr}} visuallyHiddenLabel>`),
      `${file} should wrap control with visuallyHiddenLabel FormField (${labelExpr})`,
    )
  }
})

test('multi-field forms adopt FormField with persistent visible labels', () => {
  const files = [
    'apps/web/src/App.jsx',
    'apps/web/src/features/SettingsPane.jsx',
    'apps/web/src/features/CaptureSheet.jsx',
    'apps/web/src/features/InboxSheet.jsx',
    'apps/web/src/features/MemosPane.jsx',
    'apps/web/src/features/ReviewPane.jsx',
    'apps/web/src/features/review/ReviewForms.jsx',
    'apps/web/src/features/review/ReviewDetail.jsx',
    'apps/web/src/features/TaskToolSheets.jsx',
    'apps/web/src/features/SpecSeedSheet.jsx',
    'apps/web/src/features/AnnotationEditor.jsx',
    'apps/web/src/features/autopilot/AutopilotCards.jsx',
  ]
  for (const file of files) {
    const src = read(file)
    assert.match(src, /<FormField\b/, `${file} should use FormField`)
  }
})

test('SpecSeedSheet, CoherenceSheet, ProjectPickerSheet, and StarterStage use visible FormField labels', () => {
  const cases = [
    [
      'apps/web/src/features/SpecSeedSheet.jsx',
      "t('seed.inputLabel')",
      /className="seed-input"/,
    ],
    [
      'apps/web/src/features/TaskToolSheets.jsx',
      "t('coherence.targetLabel')",
      /className="memo-input coh-target"/,
    ],
    [
      'apps/web/src/features/autopilot/AutopilotCards.jsx',
      "t('autopilot.project.newLabel')",
      /placeholder=\{t\('autopilot\.project\.newPlaceholder'\)\}/,
    ],
    [
      'apps/web/src/features/autopilot/AutopilotCards.jsx',
      "t('autopilot.startLabel')",
      /placeholder=\{t\('autopilot\.startPlaceholder'\)\}/,
    ],
  ]

  for (const [file, labelExpr, controlRe] of cases) {
    const src = read(file)
    const escapedLabel = labelExpr.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const blockRe = new RegExp(
      `<FormField\\s+label=\\{${escapedLabel}\\}(?:\\s+className="[^"]+")?>([\\s\\S]*?)<\\/FormField>`,
    )
    const match = src.match(blockRe)
    assert.ok(match, `${file} should wrap control in visible FormField (${labelExpr})`)
    assert.doesNotMatch(match[0], /visuallyHiddenLabel/, `${file} FormField (${labelExpr}) must keep label visible`)
    assert.match(match[1], controlRe, `${file} FormField (${labelExpr}) should wrap the expected input`)
    assert.doesNotMatch(match[1], /\baria-label=/, `${file} control inside FormField (${labelExpr}) should not duplicate aria-label`)
  }
})

test('MemosPane checklist checkbox and sibling span are wrapped in <label>', () => {
  const memos = read('apps/web/src/features/MemosPane.jsx')
  assert.match(
    memos,
    /<label className="memo-editor-check-label">[\s\S]*?<input[\s\S]*?type="checkbox"[\s\S]*?<span className=\{c\.done \? 'done' : ''\}>\{c\.text\}<\/span>[\s\S]*?<\/label>/,
  )
})

test('apps/dashboard/index.js defines Field with htmlFor and wraps all 3 controls', () => {
  const dash = read('apps/dashboard/index.js')
  assert.match(dash, /function Field\(props\)/)
  assert.match(dash, /htmlFor:\s*id/)
  assert.match(dash, /Field,\s*\{\s*label:\s*t\.repoAddLabel\s*\}/)
  assert.match(dash, /Field,\s*\{\s*label:\s*t\.snippetLabel\s*\}/)
  assert.match(dash, /Field,\s*\{\s*label:\s*kind === "term" \? t\.snippetCommandLabel : t\.snippetText\s*\}/)
})

test('apps/dashboard/index.js extends Field with aria-invalid, aria-describedby, and visuallyHiddenLabel', () => {
  const dash = read('apps/dashboard/index.js')
  const css = read('apps/dashboard/style.css')

  assert.match(css, /\.hp-sr-only\s*\{[\s\S]*?position:\s*absolute/)
  assert.match(dash, /var hintId = props\.hint \? id \+ "-hint" : null/)
  assert.match(dash, /var errId = props\.error \? id \+ "-error" : null/)
  assert.match(dash, /"aria-invalid":\s*props\.error \? "true" : undefined/)
  assert.match(dash, /"aria-describedby":\s*describedBy/)
  assert.match(dash, /props\.visuallyHiddenLabel \? "hp-sr-only" : "hp-field-label"/)
})

test('SettingsSection migrates field() and langField() onto Field without wrapping inputs inside <label>', () => {
  const dash = read('apps/dashboard/index.js')
  const settingsStart = dash.indexOf('function SettingsSection(props)')
  const settingsEnd = dash.indexOf('function ServiceSection(props)')
  assert.ok(settingsStart !== -1 && settingsEnd > settingsStart)
  const settings = dash.slice(settingsStart, settingsEnd)

  assert.match(settings, /Field,\s*\{\s*label:\s*label,\s*hint:\s*hint,\s*error:\s*message,\s*wide:\s*wide\s*\}/)
  assert.match(settings, /Field,\s*\{\s*label:\s*t\.langLabel,\s*hint:\s*t\.langHint,\s*error:\s*message\s*\}/)
  assert.doesNotMatch(settings, /h\(\s*"label",\s*\{\s*className:\s*"hp-field/)
})

test('LogsSection labels the log line-count <select> via Field with visuallyHiddenLabel', () => {
  const dash = read('apps/dashboard/index.js')
  const logsStart = dash.indexOf('function LogsSection(props)')
  const logsEnd = dash.indexOf('function App()')
  assert.ok(logsStart !== -1 && logsEnd > logsStart)
  const logs = dash.slice(logsStart, logsEnd)

  assert.match(
    logs,
    /Field,\s*\{\s*label:\s*t\.logLinesLabel,\s*visuallyHiddenLabel:\s*true,\s*className:\s*"hp-field-inline"\s*\}[\s\S]*?"select"/,
  )
  assert.match(dash, /logLinesLabel:\s*"Log lines"/)
  assert.match(dash, /logLinesLabel:\s*"表示行数"/)
})
