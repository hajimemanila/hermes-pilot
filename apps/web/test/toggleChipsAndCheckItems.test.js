/**
 * 状態を持つトグルチップ・選択肢ボタン・チェックリスト項目のアクセシビリティ
 * （WCAG 2.2 SC 4.1.2 Name, Role, Value / G108 / F15 & SC 1.3.1 Info and Relationships / ARIA17 / G117）
 * の回帰防止テスト。
 *
 * - `Ui.jsx` が `ToggleChip`・`ToggleChipGroup`・`CheckItem` をエクスポートしている
 * - 実描画（renderToStaticMarkup）で `aria-pressed`・`.on`・`role="group"`・
 *   `aria-label`/`aria-labelledby`・`role="checkbox"`・`aria-checked`・`.done`・
 *   `readOnly` 時の `.sr-only` 完了状態が出力される
 * - 対象 6 ファイル（MemosPane / TaskToolSheets / SettingsPane / CaptureSheet /
 *   AnnotationCreate / ReviewForms）が共通プリミティブを使い、状態属性のない生の
 *   `.chip` / `.memo-check-row` / `.ak-opt` トグルを残していない
 * - 新規 i18n キーが `en.json` と `ja.json` の両方に定義されている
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

test('Ui.jsx exports ToggleChip, ToggleChipGroup, and CheckItem', () => {
  const ui = read('apps/web/src/components/Ui.jsx')
  assert.match(ui, /export const ToggleChip\s*=/)
  assert.match(ui, /export function ToggleChipGroup\s*\(/)
  assert.match(ui, /export function CheckItem\s*\(/)
})

test('ToggleChip renders button type="button" with aria-pressed and .on class', async () => {
  const { ToggleChip } = await loadUiComponents()

  const offHtml = renderToStaticMarkup(React.createElement(ToggleChip, { pressed: false }, 'All'))
  assert.match(offHtml, /<button[^>]*type="button"/)
  assert.match(offHtml, /class="chip"/)
  assert.match(offHtml, /aria-pressed="false"/)
  assert.match(offHtml, />All<\/button>/)

  const onHtml = renderToStaticMarkup(React.createElement(ToggleChip, { pressed: true }, 'Pinned'))
  assert.match(onHtml, /class="chip on"/)
  assert.match(onHtml, /aria-pressed="true"/)

  const customHtml = renderToStaticMarkup(
    React.createElement(ToggleChip, { className: 'ak-opt', pressed: true }, 'Option A'),
  )
  assert.match(customHtml, /class="ak-opt on"/)
  assert.match(customHtml, /aria-pressed="true"/)
})

test('ToggleChipGroup renders role="group" with aria-label or aria-labelledby and default .chips class', async () => {
  const { ToggleChipGroup } = await loadUiComponents()

  const labeledHtml = renderToStaticMarkup(
    React.createElement(ToggleChipGroup, { label: 'Filter notes' }, 'content'),
  )
  assert.match(labeledHtml, /<div[^>]*role="group"/)
  assert.match(labeledHtml, /aria-label="Filter notes"/)
  assert.match(labeledHtml, /class="chips"/)
  assert.ok(!labeledHtml.includes('aria-labelledby='))

  const labelledByHtml = renderToStaticMarkup(
    React.createElement(ToggleChipGroup, { labelledBy: 'q-1', className: 'ak-opts' }, 'content'),
  )
  assert.match(labelledByHtml, /role="group"/)
  assert.match(labelledByHtml, /aria-labelledby="q-1"/)
  assert.match(labelledByHtml, /class="ak-opts"/)
  assert.ok(!labelledByHtml.includes('aria-label='))
})

test('CheckItem renders interactive role="checkbox" and readOnly span with .sr-only status', async () => {
  const { CheckItem } = await loadUiComponents()

  const todoBtn = renderToStaticMarkup(React.createElement(CheckItem, { checked: false }, 'Ship PR'))
  assert.match(todoBtn, /<button[^>]*type="button"/)
  assert.match(todoBtn, /role="checkbox"/)
  assert.match(todoBtn, /aria-checked="false"/)
  assert.match(todoBtn, /class="memo-check-row"/)
  assert.match(todoBtn, /<span aria-hidden="true">☐<\/span>/)
  assert.match(todoBtn, /<span>Ship PR<\/span>/)

  const doneBtn = renderToStaticMarkup(React.createElement(CheckItem, { checked: true }, 'Ship PR'))
  assert.match(doneBtn, /role="checkbox"/)
  assert.match(doneBtn, /aria-checked="true"/)
  assert.match(doneBtn, /class="memo-check-row done"/)
  assert.match(doneBtn, /<span aria-hidden="true">☑<\/span>/)

  const roTodo = renderToStaticMarkup(
    React.createElement(CheckItem, { checked: false, readOnly: true }, 'Preview task'),
  )
  assert.ok(!roTodo.includes('<button'), 'readOnly CheckItem must not render a button')
  assert.ok(!roTodo.includes('role="checkbox"'), 'readOnly CheckItem must not use role="checkbox"')
  assert.match(roTodo, /^<span[^>]*class="memo-check-row"/)
  assert.match(roTodo, /<span aria-hidden="true">☐<\/span>/)
  assert.match(roTodo, /<span class="sr-only">common\.checkTodo<\/span>/)

  const roDone = renderToStaticMarkup(
    React.createElement(CheckItem, { checked: true, readOnly: true }, 'Preview task'),
  )
  assert.match(roDone, /^<span[^>]*class="memo-check-row done"/)
  assert.match(roDone, /<span aria-hidden="true">☑<\/span>/)
  assert.match(roDone, /<span class="sr-only">common\.checkDone<\/span>/)
})

test('all six feature views adopt ToggleChip, ToggleChipGroup, and CheckItem', () => {
  const memos = read('apps/web/src/features/MemosPane.jsx')
  assert.ok(memos.includes('<ToggleChipGroup className="chips memos-filter-chips" label={t(\'notes.filterGroupAria\')}>'))
  assert.ok(memos.includes('<ToggleChipGroup labelledBy={colorLabelId} style={{ padding: 0 }}>'))
  assert.ok(memos.includes('<CheckItem key={c.id} checked={c.done} readOnly>'))
  assert.ok(memos.includes('<CheckItem key={c.id} checked={c.done} onClick={(e) => toggleChecklistItem(m, c.id, e)}>'))

  const sheets = read('apps/web/src/features/TaskToolSheets.jsx')
  assert.ok(sheets.includes('<ToggleChipGroup labelledBy={anglesLabelId}'))
  assert.match(sheets, /<ToggleChip[\s\S]*?pressed=\{angles\.includes\(a\.id\)\}/)
  assert.match(sheets, /<CheckItem[\s\S]*?checked=\{c\.done\}/)

  const settings = read('apps/web/src/features/SettingsPane.jsx')
  assert.ok(settings.includes("<ToggleChipGroup label={t('settings.snippets')}"))
  assert.match(settings, /<ToggleChip\s+pressed=\{kind === 'chat'\}/)
  assert.match(settings, /<ToggleChip\s+pressed=\{kind === 'term'\}/)
  assert.match(settings, /<ToggleChip[\s\S]*?pressed=\{Boolean\(s\.hot\)\}/)
  assert.match(settings, /<ToggleChip[\s\S]*?pressed=\{!s\.hidden\}[\s\S]*?\{t\('settings\.snippetShow'\)\}/)

  // Custom snippet rows also reuse ToggleChip for Hot and expose trimmed snippet-scoped aria-labels
  const customSection = settings.slice(settings.indexOf('mine.map((s) =>'))
  assert.match(
    customSection,
    /<ToggleChip[\s\S]*?pressed=\{Boolean\(s\.hot\)\}[\s\S]*?onClick=\{\(\) => toggleCustomHot\(s\)\}[\s\S]*?aria-label=\{`\$\{t\('settings\.snippetHot'\)\} \$\{s\.label \|\| ''\}`\.trim\(\)\}/,
    'custom snippet Hot control must use ToggleChip with aria-pressed and trimmed snippet-scoped aria-label',
  )
  assert.ok(
    !/<button\b[^>]*onClick=\{\(\) => toggleCustomHot\(s\)\}/.test(customSection),
    'custom snippet Hot control must not render a raw <button> instead of ToggleChip',
  )
  assert.match(
    customSection,
    /<button[\s\S]*?type="button"[\s\S]*?aria-label=\{`\$\{t\('settings\.snippetEdit'\)\} \$\{s\.label \|\| ''\}`\.trim\(\)\}[\s\S]*?\{t\('settings\.snippetEdit'\)\}/,
    'custom snippet Edit control must include type="button" and trimmed snippet-scoped aria-label',
  )
  assert.match(
    customSection,
    /<button[\s\S]*?type="button"[\s\S]*?aria-label=\{`\$\{t\('settings\.delete'\)\} \$\{s\.label \|\| ''\}`\.trim\(\)\}[\s\S]*?onClick=\{\(\) => removeCustom\(s\)\}/,
    'custom snippet Delete control must include type="button" and trimmed snippet-scoped aria-label',
  )

  const capture = read('apps/web/src/features/CaptureSheet.jsx')
  assert.ok(capture.includes("<ToggleChipGroup label={t('capture.priorityGroupAria')}"))
  assert.match(capture, /<ToggleChip[\s\S]*?pressed=\{priority === p\.v\}/)

  const anno = read('apps/web/src/features/review/AnnotationCreate.jsx')
  assert.ok(anno.includes("<ToggleChipGroup label={t('review.scopeGroupAria')}"))
  assert.match(anno, /<ToggleChip[\s\S]*?pressed=\{repoOnly\}/)
  assert.match(anno, /<ToggleChip[\s\S]*?pressed=\{!repoOnly\}/)

  const forms = read('apps/web/src/features/review/ReviewForms.jsx')
  assert.ok(forms.includes('<ToggleChipGroup className="ak-opts" labelledBy={qHeadId}>'))
  assert.match(forms, /<ToggleChip[\s\S]*?className="ak-opt"[\s\S]*?pressed=\{on\}/)
})

test('no raw stateful .chip, .memo-check-row, or .ak-opt toggles without state attributes remain in the six feature files', () => {
  const files = [
    'apps/web/src/features/MemosPane.jsx',
    'apps/web/src/features/TaskToolSheets.jsx',
    'apps/web/src/features/SettingsPane.jsx',
    'apps/web/src/features/CaptureSheet.jsx',
    'apps/web/src/features/review/AnnotationCreate.jsx',
    'apps/web/src/features/review/ReviewForms.jsx',
  ]

  for (const file of files) {
    const src = read(file)
    // Raw .memo-check-row elements must go through CheckItem
    assert.ok(
      !/<(?:button|span)\b[^>]*className=\{`memo-check-row/.test(src),
      `${file} must use CheckItem instead of raw .memo-check-row markup`,
    )
    // Raw .ak-opt buttons must go through ToggleChip
    assert.ok(
      !/<button\b[^>]*className=\{`ak-opt/.test(src),
      `${file} must use ToggleChip instead of raw .ak-opt buttons`,
    )
    // Any raw <button> toggling `.chip ... on` must expose aria-pressed
    const rawChipButtons = src.matchAll(/<button\b[\s\S]*?>/g)
    for (const match of rawChipButtons) {
      const tag = match[0]
      if (/className=\{`chip\b[^`]*\bon\b/.test(tag)) {
        assert.match(
          tag,
          /aria-pressed=/,
          `${file} has a raw stateful .chip button without aria-pressed: ${tag}`,
        )
      }
    }
  }
})

test('en.json and ja.json define all new group label and checklist status keys', () => {
  const en = JSON.parse(read('apps/web/src/i18n/en.json'))
  const ja = JSON.parse(read('apps/web/src/i18n/ja.json'))
  const keys = [
    'common.checkDone',
    'common.checkTodo',
    'notes.filterGroupAria',
    'capture.priorityGroupAria',
    'review.scopeGroupAria',
  ]
  for (const key of keys) {
    assert.ok(typeof en[key] === 'string' && en[key].trim().length > 0, `en.json missing ${key}`)
    assert.ok(typeof ja[key] === 'string' && ja[key].trim().length > 0, `ja.json missing ${key}`)
  }
})
