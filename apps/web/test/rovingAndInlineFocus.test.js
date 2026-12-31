/**
 * WCAG 2.2 SC 1.3.1, 2.1.1, 2.4.3, 4.1.2 unit & regression tests for:
 * - resolveRovingTabIndex orientations (horizontal, vertical, both)
 * - useRovingGroup / useRovingTablist shared hooks in Ui.jsx
 * - registerInlineFocusHandoff / useInlineFocusHandoff in useModalDialog.js
 * - ReviewForms.jsx sibling native buttons (no nested interactive controls)
 * - ReviewPane.jsx useRovingTablist + localized tablist aria-label + tabpanel wiring
 * - TaskToolSheets.jsx useRovingGroup (orientation: 'both') on radiogroup
 * - AnnotationCreate.jsx useRovingGroup (orientation: 'vertical') + role="option" + Escape/focus restoration
 * - MemosPane.jsx useInlineFocusHandoff + aria-labelledby / aria-describedby on inline alertdialog
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { resolveRovingTabIndex } from '../src/lib/rovingTablist.js'
import {
  _resetModalStackForTest,
  getModalStackDepth,
  handleModalKeyDown,
  registerInlineFocusHandoff,
  registerModal,
} from '../src/lib/useModalDialog.js'

const ROOT = path.resolve(import.meta.dirname, '../../..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const en = JSON.parse(read('apps/web/src/i18n/en.json'))
const ja = JSON.parse(read('apps/web/src/i18n/ja.json'))

function createFakeDoc() {
  const doc = {
    body: null,
    activeElement: null,
    _byId: new Map(),
    _listeners: new Map(),
    getElementById(id) {
      return this._byId.get(id) ?? null
    },
    addEventListener(type, fn) {
      if (!this._listeners.has(type)) this._listeners.set(type, new Set())
      this._listeners.get(type).add(fn)
    },
    removeEventListener(type, fn) {
      this._listeners.get(type)?.delete(fn)
    },
  }

  function makeEl(tag, opts = {}) {
    const attrs = new Map(Object.entries(opts.attrs ?? {}))
    const el = {
      tagName: tag.toUpperCase(),
      id: opts.id ?? '',
      disabled: Boolean(opts.disabled),
      tabIndex: opts.tabIndex ?? (tag === 'button' || tag === 'input' ? 0 : -1),
      inert: Boolean(opts.inert),
      isConnected: opts.isConnected ?? true,
      parentElement: null,
      children: [],
      _focusCalls: 0,
      getAttribute(name) {
        return attrs.has(name) ? attrs.get(name) : null
      },
      setAttribute(name, value) {
        attrs.set(name, String(value))
      },
      removeAttribute(name) {
        attrs.delete(name)
      },
      hasAttribute(name) {
        if (name === 'disabled') return this.disabled
        if (name === 'inert') return this.inert || attrs.has('inert')
        return attrs.has(name)
      },
      appendChild(child) {
        child.parentElement = this
        this.children.push(child)
        return child
      },
      contains(target) {
        if (!target) return false
        let cur = target
        while (cur) {
          if (cur === this) return true
          cur = cur.parentElement
        }
        return false
      },
      closest(selector) {
        let cur = this
        while (cur) {
          if (selector === '[inert]' && (cur.inert || attrs.has('inert'))) return cur
          if (selector === '[hidden]' && cur.hasAttribute('hidden')) return cur
          cur = cur.parentElement
        }
        return null
      },
      querySelectorAll() {
        const out = []
        const walk = (node) => {
          for (const child of node.children) {
            if (['BUTTON', 'INPUT', 'A', 'TEXTAREA', 'SELECT'].includes(child.tagName)) {
              out.push(child)
            }
            walk(child)
          }
        }
        walk(this)
        return out
      },
      focus() {
        if (this.closest('[inert]')) return
        this._focusCalls++
        doc.activeElement = this
      },
    }
    if (el.id) doc._byId.set(el.id, el)
    return el
  }

  doc.body = makeEl('body')
  doc.activeElement = doc.body
  return { doc, makeEl }
}

function makeKeyEvent(key) {
  let prevented = false
  let stopped = false
  return {
    key,
    get defaultPrevented() {
      return prevented
    },
    preventDefault() {
      prevented = true
    },
    stopPropagation() {
      stopped = true
    },
    get _prevented() {
      return prevented
    },
    get _stopped() {
      return stopped
    },
  }
}

test('resolveRovingTabIndex supports horizontal, vertical, and both orientations', () => {
  // Default / horizontal ignores ArrowUp/ArrowDown
  assert.equal(resolveRovingTabIndex(0, 'ArrowRight', 4), 1)
  assert.equal(resolveRovingTabIndex(0, 'ArrowLeft', 4), 3)
  assert.equal(resolveRovingTabIndex(0, 'ArrowDown', 4, { orientation: 'horizontal' }), -1)
  assert.equal(resolveRovingTabIndex(0, 'ArrowUp', 4, { orientation: 'horizontal' }), -1)

  // Vertical uses ArrowDown/ArrowUp and ignores ArrowLeft/ArrowRight
  assert.equal(resolveRovingTabIndex(0, 'ArrowDown', 4, { orientation: 'vertical' }), 1)
  assert.equal(resolveRovingTabIndex(3, 'ArrowDown', 4, { orientation: 'vertical' }), 0)
  assert.equal(resolveRovingTabIndex(3, 'ArrowDown', 4, { orientation: 'vertical', loop: false }), 3)
  assert.equal(resolveRovingTabIndex(0, 'ArrowUp', 4, { orientation: 'vertical' }), 3)
  assert.equal(resolveRovingTabIndex(0, 'ArrowUp', 4, { orientation: 'vertical', loop: false }), 0)
  assert.equal(resolveRovingTabIndex(1, 'ArrowRight', 4, { orientation: 'vertical' }), -1)
  assert.equal(resolveRovingTabIndex(1, 'ArrowLeft', 4, { orientation: 'vertical' }), -1)
  assert.equal(resolveRovingTabIndex(2, 'Home', 4, { orientation: 'vertical' }), 0)
  assert.equal(resolveRovingTabIndex(1, 'End', 4, { orientation: 'vertical' }), 3)

  // Both supports all four arrows plus Home/End
  assert.equal(resolveRovingTabIndex(1, 'ArrowRight', 4, { orientation: 'both' }), 2)
  assert.equal(resolveRovingTabIndex(1, 'ArrowDown', 4, { orientation: 'both' }), 2)
  assert.equal(resolveRovingTabIndex(1, 'ArrowLeft', 4, { orientation: 'both' }), 0)
  assert.equal(resolveRovingTabIndex(1, 'ArrowUp', 4, { orientation: 'both' }), 0)
  assert.equal(resolveRovingTabIndex(2, 'Home', 4, { orientation: 'both' }), 0)
  assert.equal(resolveRovingTabIndex(0, 'End', 4, { orientation: 'both' }), 3)
  assert.equal(resolveRovingTabIndex(0, 'Space', 4, { orientation: 'both' }), -1)
  assert.equal(resolveRovingTabIndex(0, 'ArrowDown', 1, { orientation: 'both' }), -1)
})

test('registerInlineFocusHandoff moves focus into inline alertdialog without inerting parent Sheet, intercepts Escape, and restores focus', () => {
  const { doc, makeEl } = createFakeDoc()
  const root = makeEl('div', { id: 'root' })
  const pageTrigger = makeEl('button')
  root.appendChild(pageTrigger)
  doc.body.appendChild(root)
  pageTrigger.focus()

  const sheet = makeEl('div', { tabIndex: -1 })
  const editorInput = makeEl('input')
  const inlineDialog = makeEl('div', { tabIndex: -1 })
  const saveBtn = makeEl('button')
  const keepBtn = makeEl('button')
  inlineDialog.appendChild(saveBtn)
  inlineDialog.appendChild(keepBtn)
  sheet.appendChild(editorInput)
  sheet.appendChild(inlineDialog)
  doc.body.appendChild(sheet)

  let sheetClosed = 0
  let inlineEscaped = 0

  const unregSheet = registerModal({
    id: 'sheet-1',
    getElement: () => sheet,
    getOnClose: () => () => {
      sheetClosed++
    },
    triggerEl: pageTrigger,
    doc,
  })

  // Focus starts in editorInput inside Sheet
  editorInput.focus()
  assert.equal(doc.activeElement, editorInput)

  const unregInline = registerInlineFocusHandoff({
    getElement: () => inlineDialog,
    getOnEscape: () => () => {
      inlineEscaped++
    },
    triggerEl: editorInput,
    doc,
  })

  try {
    // Parent Sheet is NOT marked inert, modal stack depth stays 1
    assert.equal(getModalStackDepth(), 1)
    assert.equal(sheet.inert, false)
    assert.equal(sheet.getAttribute('aria-hidden'), null)
    // Focus moved to first focusable button in inline alertdialog
    assert.equal(doc.activeElement, saveBtn)

    // Escape hits inline handler first and does NOT close parent Sheet
    const esc = makeKeyEvent('Escape')
    handleModalKeyDown(esc, doc)
    assert.equal(inlineEscaped, 1)
    assert.equal(sheetClosed, 0)
    assert.equal(esc._prevented, true)
    assert.equal(esc._stopped, true)

    // Dismissing inline alertdialog restores focus to editorInput
    unregInline()
    assert.equal(doc.activeElement, editorInput)

    // Subsequent Escape now closes parent Sheet
    handleModalKeyDown(makeKeyEvent('Escape'), doc)
    assert.equal(sheetClosed, 1)
  } finally {
    unregInline()
    unregSheet()
    _resetModalStackForTest(doc)
  }
})

test('registerInlineFocusHandoff supports explicit getRestoreTarget (e.g. listbox trigger button)', () => {
  const { doc, makeEl } = createFakeDoc()
  const triggerBtn = makeEl('button')
  const listbox = makeEl('div')
  const opt1 = makeEl('button')
  const opt2 = makeEl('button', { tabIndex: -1 })
  listbox.appendChild(opt1)
  listbox.appendChild(opt2)
  doc.body.appendChild(triggerBtn)
  doc.body.appendChild(listbox)

  const unreg = registerInlineFocusHandoff({
    getElement: () => listbox,
    getOnEscape: () => () => {},
    triggerEl: doc.body,
    getRestoreTarget: () => triggerBtn,
    doc,
  })

  try {
    assert.equal(doc.activeElement, opt1)
    assert.equal(doc._listeners.get('keydown')?.size, 1)
    unreg()
    assert.equal(doc.activeElement, triggerBtn)
    assert.equal(doc._listeners.get('keydown')?.size ?? 0, 0)
  } finally {
    _resetModalStackForTest(doc)
  }
})

test('Ui.jsx exports useRovingGroup and wraps it in useRovingTablist', () => {
  const ui = read('apps/web/src/components/Ui.jsx')
  assert.match(ui, /export function useRovingGroup\s*\(/)
  assert.match(ui, /export function useRovingTablist\s*\(/)
  assert.ok(ui.includes('resolveRovingTabIndex(index, e.key, itemIds.length, { loop, orientation })'))
  assert.ok(ui.includes('tabIndex: selected ? 0 : -1'))
})

test('ReviewForms.jsx separates option toggle and thumbnail zoom into sibling native buttons', () => {
  const src = read('apps/web/src/features/review/ReviewForms.jsx')
  assert.doesNotMatch(src, /<span[^>]*className="ak-thumb-btn"[^>]*role="button"/)
  assert.ok(src.includes('className={`ak-opt-card${on ? \' on\' : \'\'}`}'))
  assert.match(src, /<ToggleChip[\s\S]*?className="ak-opt"[\s\S]*?pressed=\{on\}/)
  assert.match(src, /<button\s+type="button"\s+className="ak-thumb-btn"/)

  const css = read('apps/web/src/styles/review.css')
  assert.match(css, /\.ak-opt-card\s*\{/)
  assert.match(css, /\.ak-opt-card\.on\s*\{/)
})

test('ReviewPane.jsx adopts useRovingTablist with localized aria-label and tabpanel wiring', () => {
  const src = read('apps/web/src/features/ReviewPane.jsx')
  assert.ok(src.includes('useRovingTablist'))
  assert.ok(src.includes('role="tablist" aria-label={t(\'review.tabsAria\')}'))
  assert.ok(src.includes('{...statusTabs.getTabProps(item.id, idx)}'))
  assert.ok(src.includes('<div {...statusTabs.getPanelProps(tab)}>'))
  assert.ok(en['review.tabsAria'], 'en.json must define review.tabsAria')
  assert.ok(ja['review.tabsAria'], 'ja.json must define review.tabsAria')
})

test('TaskToolSheets.jsx wires useRovingGroup with orientation: both onto preset radiogroup', () => {
  const src = read('apps/web/src/features/TaskToolSheets.jsx')
  assert.ok(src.includes('useRovingGroup'))
  assert.match(src, /useRovingGroup\(\{[\s\S]*?items:\s*SWEEP_PRESETS[\s\S]*?orientation:\s*'both'/)
  assert.ok(src.includes('{...presetGroup.getItemProps(id, idx)}'))
})

test('AnnotationCreate.jsx wires useRovingGroup (vertical), role="option", aria-selected, and focus restoration', () => {
  const src = read('apps/web/src/features/review/AnnotationCreate.jsx')
  assert.ok(src.includes('useRovingGroup'))
  assert.ok(src.includes('useInlineFocusHandoff'))
  assert.match(src, /useRovingGroup\(\{[\s\S]*?orientation:\s*'vertical'/)
  assert.ok(src.includes('restoreFocusTo: targetTriggerRef'))
  assert.ok(src.includes('role="option"'))
  assert.ok(src.includes('aria-selected={tg.path === target}'))
  assert.ok(src.includes('{...targetListbox.getItemProps(tg.path, idx)}'))
})

test('MemosPane.jsx wires useInlineFocusHandoff, aria-labelledby, and aria-describedby onto inline alertdialog', () => {
  const src = read('apps/web/src/features/MemosPane.jsx')
  assert.ok(src.includes('useInlineFocusHandoff'))
  assert.match(src, /useInlineFocusHandoff\(\{[\s\S]*?active:\s*Boolean\(editing && confirming\)[\s\S]*?onEscape:\s*keepEditing/)
  assert.ok(src.includes('ref={unsavedRef}'))
  assert.ok(src.includes('role="alertdialog"'))
  assert.ok(src.includes('aria-labelledby={unsavedTitleId}'))
  assert.ok(src.includes('aria-describedby={unsavedDescId}'))
})
