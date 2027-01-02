/**
 * SplitActionRow / CheckItem（拡張） / DisclosureButton（caret 対応） / PickListItem の
 * アクセシビリティ（WCAG 2.2 SC 4.1.2 Name, Role, Value / G108, ARIA14, F15, F42,
 * SC 1.3.1 Info and Relationships / G115, G140, SC 2.1.1 Keyboard / G202）回帰防止テスト。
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

async function loadJsxModule(relPath, resolver) {
  const fullPath = path.join(root, relPath)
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
    if (id === '../i18n/index.js') return { useI18n: () => ({ t: (k) => k, lang: 'en' }) }
    if (id === '../lib/haptic.js') return { haptic: () => {} }
    if (id === '../lib/useModalDialog.js') return { useModalDialog: () => ({ dialogRef: { current: null } }) }
    return {}
  })
}

function assertNoNestedInteractiveInsideButtons(html, label) {
  const buttons = html.match(/<button\b[\s\S]*?<\/button>/g) || []
  assert.ok(buttons.length > 0, `${label}: expected at least one <button>`)
  for (const btn of buttons) {
    const inner = btn.slice(btn.indexOf('>') + 1, btn.lastIndexOf('</button>'))
    assert.ok(!/<button\b/i.test(inner), `${label}: nested <button> inside <button>: ${btn}`)
    assert.ok(!/<a\b/i.test(inner), `${label}: nested <a> inside <button>: ${btn}`)
    assert.ok(!/role="(?:button|link)"/i.test(inner), `${label}: nested interactive role inside <button>: ${btn}`)
  }
  assert.ok(
    !/<div\b[^>]*role="button"[^>]*>[\s\S]*?<button\b/i.test(html),
    `${label}: nested <button> inside <div role="button">`,
  )
}

test('Ui.jsx exports SplitActionRow, PickListItem, DisclosureButton, and extended CheckItem', () => {
  const ui = read('apps/web/src/components/Ui.jsx')
  assert.match(ui, /export function SplitActionRow\s*\(/)
  assert.match(ui, /export const PickListItem\s*=/)
  assert.match(ui, /export const DisclosureButton\s*=/)
  assert.match(ui, /export function CheckItem\s*\(/)
})

test('SplitActionRow renders non-interactive container with primary type="button" and sibling secondary control', async () => {
  const { SplitActionRow } = await loadUiComponents()

  const html = renderToStaticMarkup(
    React.createElement(
      SplitActionRow,
      {
        'aria-keyshortcuts': 'Shift+Enter',
        secondary: React.createElement(
          'button',
          { type: 'button', className: 'link', 'aria-label': 'Send: Status' },
          'Send',
        ),
      },
      React.createElement('span', { className: 'row-title' }, 'Status'),
    ),
  )

  assert.match(html, /^<div class="list-item list-item-split">/)
  assert.match(html, /<button type="button" class="list-item-main" aria-keyshortcuts="Shift\+Enter">/)
  assert.match(html, /<button type="button" class="link" aria-label="Send: Status">Send<\/button><\/div>$/)
  assertNoNestedInteractiveInsideButtons(html, 'SplitActionRow snippet')

  const taskHtml = renderToStaticMarkup(
    React.createElement(
      SplitActionRow,
      {
        className: 'row row-split on',
        mainClassName: 'row-split-main',
        'aria-pressed': true,
        secondary: React.createElement(
          'a',
          {
            className: 'git-dc',
            href: 'https://discord.com/channels/1/2',
            target: '_blank',
            rel: 'noopener noreferrer',
          },
          'Discord',
        ),
      },
      React.createElement('span', { className: 'row-title' }, 'Fix accessibility'),
    ),
  )

  assert.match(taskHtml, /^<div class="row row-split on">/)
  assert.match(taskHtml, /<button type="button" class="row-split-main" aria-pressed="true">/)
  assert.match(
    taskHtml,
    /<\/button><a class="git-dc" href="https:\/\/discord\.com\/channels\/1\/2" target="_blank" rel="noopener noreferrer">Discord<\/a><\/div>$/,
  )
  assertNoNestedInteractiveInsideButtons(taskHtml, 'SplitActionRow task')
})

test('CheckItem supports configurable baseClassName and glyphClassName without .memo-check-row', async () => {
  const { CheckItem } = await loadUiComponents()

  const uncheckedHtml = renderToStaticMarkup(
    React.createElement(
      CheckItem,
      { baseClassName: 'list-item', glyphClassName: 'spec-check', checked: false },
      React.createElement('span', { className: 'row-title' }, '[B1] Primitives'),
    ),
  )
  assert.match(uncheckedHtml, /^<button type="button" role="checkbox" aria-checked="false" class="list-item">/)
  assert.ok(!uncheckedHtml.includes('memo-check-row'), 'custom baseClassName must not inherit .memo-check-row')
  assert.match(uncheckedHtml, /<span class="spec-check" aria-hidden="true">☐<\/span>/)

  const checkedHtml = renderToStaticMarkup(
    React.createElement(
      CheckItem,
      { baseClassName: 'list-item', glyphClassName: 'spec-check', checked: true },
      React.createElement('span', { className: 'row-title' }, '[B1] Primitives'),
    ),
  )
  assert.match(checkedHtml, /^<button type="button" role="checkbox" aria-checked="true" class="list-item on">/)
  assert.match(checkedHtml, /<span class="spec-check" aria-hidden="true">☑<\/span>/)
})

test('DisclosureButton renders optional aria-hidden caret and aria-controls', async () => {
  const { DisclosureButton } = await loadUiComponents()

  const collapsed = renderToStaticMarkup(
    React.createElement(
      DisclosureButton,
      { expanded: false, controls: 'diff-panel-1', caret: true, className: 'accordion' },
      React.createElement('span', { className: 'acc-title' }, 'Changed files'),
    ),
  )
  assert.match(collapsed, /^<button type="button" aria-expanded="false" aria-controls="diff-panel-1" class="accordion">/)
  assert.match(collapsed, /<span class="acc-caret" aria-hidden="true">▸<\/span><\/button>$/)

  const expanded = renderToStaticMarkup(
    React.createElement(
      DisclosureButton,
      { expanded: true, controls: 'diff-panel-1', caret: true, className: 'accordion' },
      React.createElement('span', { className: 'acc-title' }, 'Changed files'),
    ),
  )
  assert.match(expanded, /aria-expanded="true"/)
  assert.match(expanded, /<span class="acc-caret" aria-hidden="true">▾<\/span><\/button>$/)
})

test('PickListItem renders type="button", aria-pressed, .on class, and aria-hidden checkmark', async () => {
  const { PickListItem } = await loadUiComponents()

  const activeHtml = renderToStaticMarkup(
    React.createElement(
      PickListItem,
      { selected: true },
      React.createElement('span', { className: 'pick-title' }, 'Main Board'),
    ),
  )
  assert.match(activeHtml, /^<button type="button" class="pick-item on" aria-pressed="true">/)
  assert.match(activeHtml, /<span class="pick-meta" aria-hidden="true">✓<\/span><\/button>$/)

  const inactiveHtml = renderToStaticMarkup(
    React.createElement(
      PickListItem,
      { selected: false },
      React.createElement('span', { className: 'pick-title' }, 'Other Board'),
    ),
  )
  assert.match(inactiveHtml, /^<button type="button" class="pick-item" aria-pressed="false">/)
  assert.match(inactiveHtml, /<span class="pick-meta" aria-hidden="true"><\/span><\/button>$/)
})

test('ChatAttachSheets renders split snippet rows with no nested interactive controls', async () => {
  const ui = await loadUiComponents()
  const { ChatAttachSheets } = await loadJsxModule('apps/web/src/features/chat/ChatAttachSheets.jsx', (id) => {
    if (id === 'react') return React
    if (id === '../../components/Ui.jsx') return ui
    if (id === '../../lib/holdConfirm.js') return { isSnippetImmediateKey: () => false }
    if (id === '../../i18n/lang.js') return { t: (k) => k }
    return {}
  })

  const html = renderToStaticMarkup(
    React.createElement(ChatAttachSheets, {
      attachSheet: false,
      setAttachSheet: () => {},
      snippetSheet: true,
      setSnippetSheet: () => {},
      snippets: [
        { id: 's1', label: 'Daily check', text: 'Summarize status', hot: true },
        { id: 's2', label: 'Seed spec', text: '/seed', action: 'seed' },
      ],
      insertSnippet: () => {},
      pasteFromClipboard: () => {},
      addFiles: () => {},
    }),
  )

  assertNoNestedInteractiveInsideButtons(html, 'ChatAttachSheets')
  assert.match(html, /class="list-item list-item-split"/)
  assert.match(html, /aria-keyshortcuts="Shift\+Enter"/)
  assert.match(html, /aria-label="chat\.send: Daily check"/)
  assert.match(html, /class="list-item-trail" aria-hidden="true"/)
})

test('BoardPickerSheet renders PickListItem with aria-pressed and hidden checkmark', async () => {
  const ui = await loadUiComponents()
  const { BoardPickerSheet } = await loadJsxModule('apps/web/src/features/tasks/BoardPickerSheet.jsx', (id) => {
    if (id === 'react') return React
    if (id === '../../api.js') return { api: () => Promise.resolve({ repos: [] }) }
    if (id === '../../components/Ui.jsx') return ui
    if (id === '../../i18n/index.js') return { useI18n: () => ({ t: (k) => k }) }
    if (id === '../../lib/repoPicker.js') return { repoLabel: (r) => r.name }
    return {}
  })

  const html = renderToStaticMarkup(
    React.createElement(BoardPickerSheet, {
      boards: [
        { slug: 'alpha', name: 'Alpha', icon: '📌' },
        { slug: 'beta', name: 'Beta', icon: '🧪' },
      ],
      board: 'alpha',
      boardMeta: () => '3 tasks',
      onSelect: () => {},
      onClose: () => {},
    }),
  )

  assert.match(html, /<button type="button" class="pick-item on" aria-pressed="true">/)
  assert.match(html, /<button type="button" class="pick-item" aria-pressed="false">/)
  assert.match(html, /<span class="pick-meta" aria-hidden="true">✓<\/span>/)
})

test('all migrated feature views adopt shared primitives and eliminate WCAG Level A regressions', () => {
  const taskList = read('apps/web/src/features/tasks/TaskListView.jsx')
  assert.ok(taskList.includes('<SplitActionRow'), 'TaskListView must use SplitActionRow')
  assert.ok(!taskList.includes('role="link"'), 'TaskListView must not emulate links with role="link"')
  assert.match(
    taskList,
    /<a[\s\S]*?className="git-dc"[\s\S]*?href=\{task\.discord\.url\}[\s\S]*?target="_blank"[\s\S]*?rel="noopener noreferrer"/,
  )
  assert.ok(taskList.includes('aria-pressed={organize ? row.selected : undefined}'))

  const chatAttach = read('apps/web/src/features/chat/ChatAttachSheets.jsx')
  assert.ok(chatAttach.includes('<SplitActionRow'), 'ChatAttachSheets must use SplitActionRow')
  assert.doesNotMatch(chatAttach, /<div[^>]*role="button"/, 'ChatAttachSheets must not nest buttons in role="button"')
  assert.ok(chatAttach.includes('aria-label={`${t(\'chat.send\')}: ${s.label}`}'))

  const term = read('apps/web/src/features/TermPane.jsx')
  assert.ok(term.includes('<SplitActionRow'), 'TermPane must use SplitActionRow')
  assert.ok(term.includes('aria-label={`${t(\'term.run\')}: ${s.label}`}'))

  const tasksPane = read('apps/web/src/features/TasksPane.jsx')
  assert.match(tasksPane, /<CheckItem[\s\S]*?baseClassName="list-item"[\s\S]*?glyphClassName="spec-check"[\s\S]*?checked=\{sel\}/)

  const detail = read('apps/web/src/features/tasks/TaskDetailSheet.jsx')
  assert.match(detail, /<DisclosureButton[\s\S]*?expanded=\{Boolean\(diff\)\}[\s\S]*?controls=\{diffPanelId\}[\s\S]*?caret[\s\S]*?className="accordion"/)
  assert.match(detail, /<DisclosureButton[\s\S]*?expanded=\{isPatchOpen\}[\s\S]*?controls=\{patchPanelId\}[\s\S]*?className=\{`diff-row/)
  assert.doesNotMatch(detail, /<button[^>]*className="accordion"/)
  assert.doesNotMatch(detail, /<button[^>]*className=\{`diff-row/)

  for (const file of [
    'apps/web/src/features/tasks/BoardPickerSheet.jsx',
    'apps/web/src/features/CaptureSheet.jsx',
    'apps/web/src/features/autopilot/AutopilotCards.jsx',
  ]) {
    const src = read(file)
    assert.ok(src.includes('<PickListItem'), `${file} must adopt PickListItem`)
    assert.doesNotMatch(src, /<span className="pick-meta">\{[^}]*\?\s*'✓'/, `${file} must not render unhidden checkmark spans`)
  }
})

test('ScrollRegion supports as prop, ref forwarding, tabIndex=0, role="region", and aria-label/aria-labelledby', async () => {
  const ui = read('apps/web/src/components/Ui.jsx')
  assert.match(ui, /export const ScrollRegion\s*=\s*React\.forwardRef/)

  const { ScrollRegion, Sheet } = await loadUiComponents()

  const divHtml = renderToStaticMarkup(
    React.createElement(
      ScrollRegion,
      { className: 'body-text result', 'aria-label': 'Task result' },
      'Long result text',
    ),
  )
  assert.match(divHtml, /^<div tabindex="0" role="region" aria-label="Task result" class="scroll-region body-text result">Long result text<\/div>$/)

  const preHtml = renderToStaticMarkup(
    React.createElement(
      ScrollRegion,
      { as: 'pre', className: 'patch', 'aria-label': 'Diff patch: src/app.js' },
      '+ added line',
    ),
  )
  assert.match(preHtml, /^<pre tabindex="0" role="region" aria-label="Diff patch: src\/app\.js" class="scroll-region patch">\+ added line<\/pre>$/)

  const labelledHtml = renderToStaticMarkup(
    React.createElement(
      ScrollRegion,
      { className: 'sheet-body', 'aria-labelledby': 'sheet-title-1', 'aria-label': 'Ignored fallback' },
      'Sheet content',
    ),
  )
  assert.match(labelledHtml, /role="region"/)
  assert.match(labelledHtml, /tabindex="0"/)
  assert.match(labelledHtml, /aria-labelledby="sheet-title-1"/)
  assert.ok(!labelledHtml.includes('aria-label='), 'aria-labelledby should take precedence over aria-label')

  const sheetHtml = renderToStaticMarkup(
    React.createElement(
      Sheet,
      { title: 'Bridge Log', onClose: () => {} },
      React.createElement('pre', { className: 'logbox' }, 'log line 1'),
    ),
  )
  const headingMatch = sheetHtml.match(/<h2 id="([^"]+)" class="sheet-title">Bridge Log<\/h2>/)
  assert.ok(headingMatch, 'Sheet must render heading with id')
  const titleId = headingMatch[1]
  assert.match(
    sheetHtml,
    new RegExp(`<div tabindex="0" role="region" aria-labelledby="${titleId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}" class="scroll-region sheet-body">`),
  )
})

test('read-only scroll containers adopt ScrollRegion across task detail, worker feed, history, and report cards', () => {
  const detail = read('apps/web/src/features/tasks/TaskDetailSheet.jsx')
  assert.match(detail, /<ScrollRegion\s+className="body-text result"\s+aria-label=\{t\('tasks\.resultRegion'\)\}/)
  assert.doesNotMatch(detail, /<div className="body-text result">/)
  assert.doesNotMatch(detail, /<pre className="patch">/)
  const diffViewer = read('apps/web/src/features/tasks/DiffViewer.jsx')
  assert.match(diffViewer, /<ScrollRegion\s+className="patch diff-viewer"\s+aria-label=\{t\('tasks\.patchRegion',/)

  const workerFeed = read('apps/web/src/components/WorkerFeed.jsx')
  assert.match(workerFeed, /<ScrollRegion\s+className="ak-worker-log"\s+ref=\{boxRef\}\s+aria-label=\{t\('review\.workerLogRegion'\)\}/)
  assert.doesNotMatch(workerFeed, /<div className="ak-worker-log"/)

  const tasksPane = read('apps/web/src/features/TasksPane.jsx')
  assert.match(tasksPane, /<ScrollRegion\s+className="history-result"\s+aria-label=\{t\('tasks\.resultRegion'\)\}/)
  assert.doesNotMatch(tasksPane, /<div className="history-result">/)

  const chatParts = read('apps/web/src/features/chat/ChatParts.jsx')
  assert.match(chatParts, /<ScrollRegion\s+className="report-card-body"\s+aria-label=/)
  assert.doesNotMatch(chatParts, /<div className="report-card-body">/)
})
