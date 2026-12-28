/**
 * ボタンのアクセシブルネームと補足説明の分離（WCAG 2.2 SC 2.5.3 Label in Name / G211 / G208 / ARIA1）の回帰防止テスト。
 *
 * - `tokens.css` に `.sr-only` が定義されている
 * - `Ui.jsx` が `useId()` ベースの `DescribedButton` をエクスポートし、`aria-describedby` + `.sr-only` で補足説明を紐づけている
 * - 対象 13 ボタン（App.jsx の計器盤・下部ナビ、TaskListView.jsx の 5 ボタン、SpecPicker.jsx、AutopilotCards.jsx、CaptureSheet.jsx、MemosPane.jsx）が
 *   可視ラベルを上書きする `aria-label` を持たず、`DescribedButton` または可視数字を含むラベル（`1 column` / `2 columns` / `1 列` / `2 列`）を使っている
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const here = import.meta.dirname
const root = path.resolve(here, '../../..')
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8')

test('tokens.css defines .sr-only utility class', () => {
  const css = read('apps/web/src/styles/tokens.css')
  assert.match(css, /\.sr-only\s*\{[\s\S]*?position:\s*absolute/)
})

test('Ui.jsx exports DescribedButton using useId, aria-describedby, and .sr-only', () => {
  const ui = read('apps/web/src/components/Ui.jsx')
  assert.match(ui, /export const DescribedButton\s*=/)
  assert.match(ui, /aria-describedby=\{mergedDescribedBy\}/)
  assert.match(ui, /<span id=\{descId\} className="sr-only">/)
})

test('App.jsx telemetry pills and bottom nav buttons use DescribedButton instead of overriding aria-label', () => {
  const app = read('apps/web/src/App.jsx')
  assert.ok(app.includes("description={gw === 'ok' ? t('app.gwOkAria') : t('app.gwDownAria')}"))
  assert.ok(app.includes("description={t('app.jumpWaitingAria', { n: waitingTotal })}"))
  assert.ok(app.includes("description={t('app.jumpRunningAria', { n: running })}"))
  assert.ok(app.includes('description={aria}'))

  assert.ok(!app.includes("aria-label={gw === 'ok' ? t('app.gwOkAria') : t('app.gwDownAria')}"))
  assert.ok(!app.includes("aria-label={t('app.jumpWaitingAria', { n: waitingTotal })}"))
  assert.ok(!app.includes("aria-label={t('app.jumpRunningAria', { n: running })}"))
  assert.ok(!app.includes('aria-label={aria}'))
})

test('TaskListView.jsx 5 task bar buttons use DescribedButton without overriding aria-label', () => {
  const src = read('apps/web/src/features/tasks/TaskListView.jsx')
  const expectedDescriptions = [
    "description={t('seed.openAria')}",
    "description={t(specAllDone ? 'tasks.specHistoryAria' : 'tasks.specBarAria', { name: currentSpec.title })}",
    "description={t('tasks.usageAria')}",
    "description={t('tasks.liveAria')}",
    "description={t('tasks.boardOpenAria')}",
  ]
  for (const expr of expectedDescriptions) {
    assert.ok(src.includes(expr), `TaskListView.jsx should use ${expr}`)
  }

  const forbiddenAriaLabels = [
    "aria-label={t('seed.openAria')}",
    "aria-label={t(specAllDone ? 'tasks.specHistoryAria' : 'tasks.specBarAria'",
    "aria-label={t('tasks.usageAria')}",
    "aria-label={t('tasks.liveAria')}",
    "aria-label={t('tasks.boardOpenAria')}",
  ]
  for (const expr of forbiddenAriaLabels) {
    assert.ok(!src.includes(expr), `TaskListView.jsx should not override visible text with ${expr}`)
  }
})

test('SpecPicker, AutopilotCards, and CaptureSheet use DescribedButton without overriding aria-label', () => {
  const cases = [
    ['apps/web/src/features/tasks/SpecPicker.jsx', "t('tasks.specNowAria', { name: currentSpec.title })"],
    ['apps/web/src/features/autopilot/AutopilotCards.jsx', "t('autopilot.project.switchAria')"],
    ['apps/web/src/features/CaptureSheet.jsx', "t('capture.boardAria')"],
  ]
  for (const [file, expr] of cases) {
    const src = read(file)
    assert.ok(src.includes(`description={${expr}}`), `${file} should pass description={${expr}}`)
    assert.ok(!src.includes(`aria-label={${expr}}`), `${file} should not override visible text with aria-label={${expr}}`)
  }
})

test('MemosPane view toggles match visible 1 / 2 digits in en.json and ja.json and hide decorative glyphs', () => {
  const en = JSON.parse(read('apps/web/src/i18n/en.json'))
  const ja = JSON.parse(read('apps/web/src/i18n/ja.json'))

  assert.equal(en['notes.viewOne'], '1 column')
  assert.equal(en['notes.viewTwo'], '2 columns')
  assert.ok(en['notes.viewOne'].includes('1'))
  assert.ok(en['notes.viewTwo'].includes('2'))
  assert.ok(ja['notes.viewOne'].includes('1'))
  assert.ok(ja['notes.viewTwo'].includes('2'))

  const memos = read('apps/web/src/features/MemosPane.jsx')
  assert.ok(memos.includes('<span aria-hidden="true">{opt.glyph}</span>'))
})
