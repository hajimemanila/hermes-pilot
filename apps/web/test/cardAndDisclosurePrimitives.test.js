/**
 * カード主アクションとディスクロージャーボタンのアクセシビリティ
 * （WCAG 2.2 SC 2.1.1 Keyboard / G202, F54 & SC 4.1.2 Name, Role, Value / G108, ARIA14, ARIA16, F59, F15
 * & SC 2.4.7 Focus Visible / C45）の回帰防止テスト。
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

async function loadChatParts(uiExports) {
  const partsPath = path.join(root, 'apps/web/src/features/chat/ChatParts.jsx')
  const src = fs.readFileSync(partsPath, 'utf8')
  const { code } = await transformWithEsbuild(src, partsPath, {
    loader: 'jsx',
    format: 'cjs',
    jsx: 'transform',
  })
  const module = { exports: {} }
  const fakeRequire = (id) => {
    if (id === 'react') return React
    if (id === '../../components/Ui.jsx') return uiExports
    if (id === '../../i18n/lang.js') return { t: (k) => k }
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

test('Ui.jsx exports DisclosureButton and CardPrimaryAction with WCAG 2.2 JSDoc', () => {
  const ui = read('apps/web/src/components/Ui.jsx')
  assert.match(ui, /WCAG 2\.2 SC 2\.1\.1[\s\S]{0,600}SC 4\.1\.2[\s\S]{0,600}export const DisclosureButton\s*=/)
  assert.match(ui, /WCAG 2\.2 SC 2\.1\.1[\s\S]{0,600}SC 4\.1\.2[\s\S]{0,600}export const CardPrimaryAction\s*=/)
})

test('DisclosureButton renders native button type="button" with aria-expanded, aria-controls, and aria-label', async () => {
  const { DisclosureButton } = await loadUiComponents()

  const collapsedHtml = renderToStaticMarkup(
    React.createElement(
      DisclosureButton,
      { expanded: false, controls: 'trace-1', 'aria-label': 'Thinking trace', className: 'thinking-text' },
      'Line 1',
    ),
  )
  assert.match(collapsedHtml, /^<button[^>]*type="button"/)
  assert.match(collapsedHtml, /aria-expanded="false"/)
  assert.match(collapsedHtml, /aria-controls="trace-1"/)
  assert.match(collapsedHtml, /aria-label="Thinking trace"/)
  assert.match(collapsedHtml, /class="thinking-text"/)
  assert.match(collapsedHtml, />Line 1<\/button>$/)

  const expandedHtml = renderToStaticMarkup(
    React.createElement(DisclosureButton, { expanded: true }, 'Full output'),
  )
  assert.match(expandedHtml, /<button[^>]*type="button"/)
  assert.match(expandedHtml, /aria-expanded="true"/)
  assert.ok(!expandedHtml.includes('aria-controls='))
})

test('CardPrimaryAction renders native button type="button" with .card-primary-action class', async () => {
  const { CardPrimaryAction } = await loadUiComponents()

  const html = renderToStaticMarkup(
    React.createElement(CardPrimaryAction, { className: 'memo-card-title' }, 'Release checklist'),
  )
  assert.match(html, /^<button[^>]*type="button"/)
  assert.match(html, /class="card-primary-action memo-card-title"/)
  assert.match(html, />Release checklist<\/button>$/)
})

test('ToolRows renders DisclosureButton inside <li> only when hasMore is true', async () => {
  const ui = await loadUiComponents()
  const { ToolRows } = await loadChatParts(ui)

  const html = renderToStaticMarkup(
    React.createElement(ToolRows, {
      rows: [
        { id: 'short', name: 'read', detail: 'README.md', full: 'README.md', done: true, ms: 120 },
        { id: 'long', name: 'bash', detail: 'npm test…', full: 'npm test -- --reporter=spec', done: true, ms: 850 },
        { id: 'open', name: 'grep', detail: 'foo…', full: 'foo bar baz', done: false },
      ],
      prefix: 'blk',
      expandedMap: { 'blk-open-2': true },
      onToggle: () => {},
    }),
  )

  const items = html.match(/<li\b[\s\S]*?<\/li>/g) || []
  assert.equal(items.length, 3)

  // Non-expandable row: static spans, no button
  assert.ok(!items[0].includes('<button'), 'non-expandable tool row must not render a button')
  assert.ok(!items[0].includes('aria-expanded='))
  assert.match(items[0], /README\.md/)

  // Expandable collapsed row: native DisclosureButton with aria-expanded="false"
  assert.match(items[1], /<button[^>]*type="button"/)
  assert.match(items[1], /aria-expanded="false"/)
  assert.match(items[1], /class="tool-row-btn"/)
  assert.match(items[1], /npm test…/)

  // Expandable expanded row: native DisclosureButton with aria-expanded="true" and full text
  assert.match(items[2], /<button[^>]*type="button"/)
  assert.match(items[2], /aria-expanded="true"/)
  assert.match(items[2], /foo bar baz/)
})

test('MemosPane, ChatParts, and ChatTimeline have no click handlers on non-interactive card/row/thinking elements', () => {
  const memos = read('apps/web/src/features/MemosPane.jsx')
  assert.ok(memos.includes('<CardPrimaryAction'), 'MemosPane must use CardPrimaryAction')
  for (const match of memos.matchAll(/<article\b[\s\S]*?>/g)) {
    assert.ok(!match[0].includes('onClick='), `MemosPane <article> must not have onClick: ${match[0]}`)
  }

  const parts = read('apps/web/src/features/chat/ChatParts.jsx')
  assert.ok(parts.includes('<DisclosureButton'), 'ChatParts ToolRows must use DisclosureButton')
  const toolRowsSrc = parts.slice(parts.indexOf('export function ToolRows('), parts.indexOf('export const DRAWER_REFRESH_THROTTLE_MS'))
  for (const match of toolRowsSrc.matchAll(/<li\b[\s\S]*?>/g)) {
    assert.ok(!match[0].includes('onClick='), `ToolRows <li> must not have onClick: ${match[0]}`)
  }

  const timeline = read('apps/web/src/features/chat/ChatTimeline.jsx')
  assert.ok(timeline.includes('<DisclosureButton'), 'ChatTimeline thinking trace must use DisclosureButton')
  assert.ok(
    !/<div\b[^>]*thinking-text[^>]*onClick=/.test(timeline),
    'ChatTimeline must not attach onClick to <div className="thinking-text">',
  )
  assert.ok(
    timeline.includes("t('chat.thinkingTraceAria')"),
    'ChatTimeline thinking DisclosureButton must use localized chat.thinkingTraceAria label',
  )
})

test('CSS defines stretched CardPrimaryAction overlay, focus-within card ring, and z-index stacking on sibling controls', () => {
  const tokens = read('apps/web/src/styles/tokens.css')
  assert.match(tokens, /\.card-primary-action::after\s*\{[^}]*position:\s*absolute;[^}]*inset:\s*0;/)

  const memos = read('apps/web/src/styles/memos.css')
  assert.match(memos, /\.memo-card\s*\{[^}]*position:\s*relative;/)
  assert.match(memos, /\.memo-card:focus-within[^{]*\{[^}]*outline:\s*var\(--focus-ring-width\)\s+solid\s+var\(--focus-ring\);/)
  for (const sel of ['.memo-pin-btn', 'button.memo-check-row', '.memo-card-actions', '.memo-more-btn']) {
    const escaped = sel.replace('.', '\\.')
    assert.match(
      memos,
      new RegExp(`${escaped}\\s*\\{[^}]*position:\\s*relative;[^}]*z-index:\\s*1;`),
      `${sel} must sit above CardPrimaryAction ::after overlay`,
    )
  }
})

test('en.json and ja.json define chat.thinkingTraceAria', () => {
  const en = JSON.parse(read('apps/web/src/i18n/en.json'))
  const ja = JSON.parse(read('apps/web/src/i18n/ja.json'))
  assert.ok(typeof en['chat.thinkingTraceAria'] === 'string' && en['chat.thinkingTraceAria'].trim().length > 0)
  assert.ok(typeof ja['chat.thinkingTraceAria'] === 'string' && ja['chat.thinkingTraceAria'].trim().length > 0)
})

async function loadAutopilotDeckComponents(uiExports) {
  const compile = async (relPath, extraRequire) => {
    const absPath = path.join(root, relPath)
    const src = fs.readFileSync(absPath, 'utf8')
    const { code } = await transformWithEsbuild(src, absPath, {
      loader: 'jsx',
      format: 'cjs',
      jsx: 'transform',
    })
    const module = { exports: {} }
    const fakeRequire = (id) => {
      if (id === 'react') return React
      if (id === '../../components/Ui.jsx') return uiExports
      return extraRequire(id)
    }
    vm.runInNewContext(code, {
      React,
      require: fakeRequire,
      module,
      exports: module.exports,
    })
    return module.exports
  }

  const { DeckCardStage } = await compile('apps/web/src/features/autopilot/DeckCardStage.jsx', (id) => {
    if (id === './MockCompareStage.jsx') return { MockCompareStage: () => null }
    return {}
  })
  const { DeckRemixBar } = await compile('apps/web/src/features/autopilot/DeckRemixBar.jsx', (id) => {
    if (id === '../../lib/autopilotDeck.js') return { REMIX_CHIPS: [] }
    if (id === './StyleGachaBar.jsx') return { StyleGachaBar: () => null }
    return {}
  })
  return { DeckCardStage, DeckRemixBar }
}

test('DeckCardStage, AutopilotDeck, and DeckRemixBar wire DisclosureButton with aria-expanded and mounted aria-controls', () => {
  const stage = read('apps/web/src/features/autopilot/DeckCardStage.jsx')
  assert.match(stage, /import\s*\{[^}]*\bDisclosureButton\b[^}]*\}\s*from\s*'\.\.\/\.\.\/components\/Ui\.jsx'/)
  assert.match(
    stage,
    /<DisclosureButton[\s\S]*?expanded=\{Boolean\(remixPending\)\}[\s\S]*?controls=\{remixPending \? remixBarId : undefined\}[\s\S]*?className=\{`ap-gacha-btn\$\{remixPending \? ' active' : ''\}`\}[\s\S]*?e\.stopPropagation\(\)/,
    '.ap-gacha-btn must use DisclosureButton with conditional remixBarId controls and stopPropagation',
  )
  assert.match(
    stage,
    /<div[\s\S]*?id=\{copyId\}[\s\S]*?className=\{`ap-card-copy\$\{expanded \? ' expanded' : ''\}`\}/,
    '.ap-card-copy must attach copyId for aria-controls',
  )
  assert.match(
    stage,
    /<DisclosureButton[\s\S]*?expanded=\{expanded\}[\s\S]*?controls=\{copyId\}[\s\S]*?className="ap-copy-more-btn"[\s\S]*?e\.stopPropagation\(\)/,
    '.ap-copy-more-btn must use DisclosureButton with expanded and copyId controls and stopPropagation',
  )

  const deck = read('apps/web/src/features/autopilot/AutopilotDeck.jsx')
  assert.match(deck, /const remixBarId = useId\(\)/)
  assert.match(deck, /<DeckCardStage[\s\S]*?remixBarId=\{remixBarId\}/)
  assert.match(deck, /<DeckRemixBar[\s\S]*?id=\{remixBarId\}/)

  const remix = read('apps/web/src/features/autopilot/DeckRemixBar.jsx')
  assert.match(remix, /<div\s+id=\{id\}\s+className="ap-remix-bar"/)
})

test('DeckCardStage and DeckRemixBar render valid aria-expanded and aria-controls in static markup', async () => {
  const ui = await loadUiComponents()
  const { DeckCardStage, DeckRemixBar } = await loadAutopilotDeckComponents(ui)

  const question = {
    key: 'q1',
    taskId: 't1',
    text: 'Pick layout',
    options: [{ id: 'A', label: 'Compact', detail: 'Details', recommended: true }],
  }
  const cardView = { option: question.options[0], isLastOption: true, mockUrl: null }
  const baseProps = {
    thirdQuestion: null,
    nextOptionView: null,
    cardView,
    question,
    index: 0,
    cards: [question],
    optIndex: 0,
    frontCardRef: { current: null },
    stackBackRef: { current: null },
    stampRef: { current: null },
    glowCls: '',
    flyCls: '',
    shotUrl: null,
    annotationsByVariant: {},
    liveSandbox: false,
    remixBarId: 'remix-bar-test-id',
    onPointerDown: () => {},
    onPointerMove: () => {},
    onPointerEnd: () => {},
    onSelectOption: () => {},
    onPickVariant: () => {},
    onToggleSandbox: () => {},
    onToggleGacha: () => {},
    t: (k) => k,
  }

  // Collapsed remix bar: aria-expanded="false", no dangling aria-controls, DeckRemixBar renders nothing
  const collapsedStageHtml = renderToStaticMarkup(
    React.createElement(DeckCardStage, { ...baseProps, remixPending: null }),
  )
  const gachaCollapsed = collapsedStageHtml.match(/<button[^>]*class="ap-gacha-btn"[^>]*>/)?.[0] || ''
  assert.ok(gachaCollapsed, 'expected .ap-gacha-btn button in collapsed stage')
  assert.match(gachaCollapsed, /type="button"/)
  assert.match(gachaCollapsed, /aria-expanded="false"/)
  assert.ok(!gachaCollapsed.includes('aria-controls='), 'collapsed .ap-gacha-btn must omit aria-controls')
  assert.match(collapsedStageHtml, /<div[^>]*id="[^"]+"[^>]*class="ap-card-copy"/)

  const collapsedRemixHtml = renderToStaticMarkup(
    React.createElement(DeckRemixBar, { id: 'remix-bar-test-id', pending: null, t: (k) => k }),
  )
  assert.equal(collapsedRemixHtml, '')

  // Expanded remix bar: aria-expanded="true", aria-controls matches mounted .ap-remix-bar id
  const expandedStageHtml = renderToStaticMarkup(
    React.createElement(DeckCardStage, { ...baseProps, remixPending: { cardKey: 'q1' } }),
  )
  const gachaExpanded = expandedStageHtml.match(/<button[^>]*class="ap-gacha-btn active"[^>]*>/)?.[0] || ''
  assert.ok(gachaExpanded, 'expected active .ap-gacha-btn button in expanded stage')
  assert.match(gachaExpanded, /aria-expanded="true"/)
  assert.match(gachaExpanded, /aria-controls="remix-bar-test-id"/)

  const expandedRemixHtml = renderToStaticMarkup(
    React.createElement(DeckRemixBar, { id: 'remix-bar-test-id', pending: { cardKey: 'q1' }, t: (k) => k }),
  )
  assert.match(expandedRemixHtml, /^<div id="remix-bar-test-id" class="ap-remix-bar"/)
})
