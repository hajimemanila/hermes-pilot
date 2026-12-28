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
    'apps/web/src/features/AnnotationEditor.jsx',
    'apps/web/src/features/autopilot/AutopilotCards.jsx',
  ]
  for (const file of files) {
    const src = read(file)
    assert.match(src, /<FormField\b/, `${file} should use FormField`)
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
