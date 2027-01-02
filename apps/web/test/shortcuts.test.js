import test from 'node:test'
import assert from 'node:assert/strict'
import {
  GLOBAL_SEARCH_SHORTCUT,
  filterSearchTabs,
  isGlobalSearchShortcut,
  isInsideTerminal,
} from '../src/lib/shortcuts.js'

test('GLOBAL_SEARCH_SHORTCUT declares Meta+K and Control+K for aria-keyshortcuts', () => {
  assert.equal(GLOBAL_SEARCH_SHORTCUT, 'Meta+K Control+K')
})

test('isGlobalSearchShortcut matches Meta+K and Control+K outside terminal', () => {
  assert.equal(isGlobalSearchShortcut({ key: 'k', metaKey: true }), true)
  assert.equal(isGlobalSearchShortcut({ key: 'K', metaKey: true }), true)
  assert.equal(isGlobalSearchShortcut({ code: 'KeyK', metaKey: true }), true)
  assert.equal(isGlobalSearchShortcut({ key: 'k', ctrlKey: true }), true)
  assert.equal(isGlobalSearchShortcut({ key: 'K', ctrlKey: true }), true)
  assert.equal(isGlobalSearchShortcut({ code: 'KeyK', ctrlKey: true }), true)
})

test('isGlobalSearchShortcut ignores Alt, Shift, both Meta+Ctrl, IME composition, and unrelated keys', () => {
  for (const ev of [
    { key: 'k' },
    { key: 'k', metaKey: true, shiftKey: true },
    { key: 'k', ctrlKey: true, shiftKey: true },
    { key: 'k', metaKey: true, altKey: true },
    { key: 'k', ctrlKey: true, altKey: true },
    { key: 'k', metaKey: true, ctrlKey: true },
    { key: 'k', metaKey: true, isComposing: true },
    { key: 'k', ctrlKey: true, isComposing: true },
    { key: 'k', metaKey: true, keyCode: 229 },
    { key: 'p', metaKey: true },
    { key: 'j', ctrlKey: true },
    {},
    null,
  ]) {
    assert.equal(isGlobalSearchShortcut(ev), false, JSON.stringify(ev))
  }
  assert.equal(isGlobalSearchShortcut(), false)
})

test('isGlobalSearchShortcut passes Control+K through to terminal while allowing Meta+K', () => {
  const termTarget = { closest: (sel) => (sel === '.term-host' ? {} : null) }
  const appTarget = { closest: () => null }

  assert.equal(isInsideTerminal(termTarget), true)
  assert.equal(isInsideTerminal(appTarget), false)
  assert.equal(isInsideTerminal(null), false)

  // Focus inside .term-host: Control+K passes through to PTY (readline kill-line), Meta+K opens search
  assert.equal(isGlobalSearchShortcut({ key: 'k', ctrlKey: true, target: termTarget }), false)
  assert.equal(isGlobalSearchShortcut({ key: 'k', metaKey: true, target: termTarget }), true)

  // Explicit options.inTerminal override
  assert.equal(isGlobalSearchShortcut({ key: 'k', ctrlKey: true }, { inTerminal: true }), false)
  assert.equal(isGlobalSearchShortcut({ key: 'k', metaKey: true }, { inTerminal: true }), true)
  assert.equal(isGlobalSearchShortcut({ key: 'k', ctrlKey: true }, { inTerminal: false }), true)
})

test('filterSearchTabs returns all tabs for empty query and matches label or id case-insensitively', () => {
  const tabs = [
    { id: 'tasks', label: 'Tasks', icon: 'grid' },
    { id: 'term', label: 'Terminal', icon: 'term' },
    { id: 'settings', label: '設定', icon: 'gear' },
  ]

  assert.deepEqual(filterSearchTabs(tabs, ''), tabs)
  assert.deepEqual(filterSearchTabs(tabs, '   '), tabs)
  assert.deepEqual(filterSearchTabs(tabs, 'term'), [tabs[1]])
  assert.deepEqual(filterSearchTabs(tabs, 'SET'), [tabs[2]])
  assert.deepEqual(filterSearchTabs(tabs, '設定'), [tabs[2]])
  assert.deepEqual(filterSearchTabs(tabs, 'nonexistent'), [])
  assert.deepEqual(filterSearchTabs([], 'term'), [])
})
