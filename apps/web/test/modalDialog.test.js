/**
 * モーダルダイアログ共通フック（`useModalDialog.js`）・`Sheet` ポータル・`.ak-zoom` ポータルの
 * 単体＋回帰防止テスト（WCAG 2.2 SC 4.1.2, 2.4.3, 2.1.1, 2.1.2, 2.4.11）。
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {
  _resetModalStackForTest,
  getFocusableElements,
  getModalStackDepth,
  getTopModal,
  handleModalKeyDown,
  registerModal,
} from '../src/lib/useModalDialog.js'

const here = import.meta.dirname
const rootDir = path.resolve(here, '../../..')
const read = (rel) => fs.readFileSync(path.join(rootDir, rel), 'utf8')

/** テスト用の最小 DOM モック。 */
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
      _focusableList: opts.focusables ?? null,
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
          if (selector === 'details:not([open])' && cur.tagName === 'DETAILS' && !cur.hasAttribute('open')) return cur
          cur = cur.parentElement
        }
        return null
      },
      querySelectorAll() {
        if (this._focusableList) return this._focusableList
        const out = []
        const walk = (node) => {
          for (const child of node.children) {
            if (['BUTTON', 'INPUT', 'A', 'TEXTAREA', 'SELECT', 'SUMMARY'].includes(child.tagName)) {
              out.push(child)
            }
            walk(child)
          }
        }
        walk(this)
        return out
      },
      focus() {
        // ブラウザ同様に inert サブツリー内の要素へはフォーカスできない挙動を再現する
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

function makeKeyEvent(key, extra = {}) {
  let prevented = false
  let stopped = false
  return {
    key,
    shiftKey: Boolean(extra.shiftKey),
    get defaultPrevented() {
      return prevented || Boolean(extra.defaultPrevented)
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

test('registerModal locks #root inert/aria-hidden, moves focus in, and restores on close without touching TabHost inert', () => {
  const { doc, makeEl } = createFakeDoc()
  const root = makeEl('div', { id: 'root' })
  const activeTab = makeEl('div', { inert: false })
  const inactiveTab = makeEl('div', { inert: true })
  const trigger = makeEl('button')
  activeTab.appendChild(trigger)
  root.appendChild(activeTab)
  root.appendChild(inactiveTab)
  doc.body.appendChild(root)
  trigger.focus()

  const dialog = makeEl('div', { tabIndex: -1 })
  const closeBtn = makeEl('button')
  const actionBtn = makeEl('button')
  dialog.appendChild(closeBtn)
  dialog.appendChild(actionBtn)
  doc.body.appendChild(dialog)

  let closed = false
  const unregister = registerModal({
    id: 'm1',
    getElement: () => dialog,
    getOnClose: () => () => {
      closed = true
    },
    triggerEl: trigger,
    doc,
  })

  try {
    assert.equal(getModalStackDepth(), 1)
    assert.equal(root.inert, true)
    assert.equal(root.getAttribute('aria-hidden'), 'true')
    assert.equal(inactiveTab.inert, true)
    assert.equal(activeTab.inert, false)
    assert.equal(doc.activeElement, closeBtn)

    // Escape calls onClose
    const esc = makeKeyEvent('Escape')
    handleModalKeyDown(esc, doc)
    assert.equal(closed, true)
    assert.equal(esc._prevented, true)

    unregister()
    assert.equal(getModalStackDepth(), 0)
    assert.equal(root.inert, false)
    assert.equal(root.getAttribute('aria-hidden'), null)
    // TabHost inert states are untouched
    assert.equal(inactiveTab.inert, true)
    assert.equal(activeTab.inert, false)
    // Focus restored to trigger AFTER #root was un-inerted
    assert.equal(doc.activeElement, trigger)
  } finally {
    _resetModalStackForTest(doc)
  }
})

test('stacked modals inert lower modal, handle Escape topmost-only, and restore focus to trigger inside lower modal', () => {
  const { doc, makeEl } = createFakeDoc()
  const root = makeEl('div', { id: 'root' })
  const pageTrigger = makeEl('button')
  root.appendChild(pageTrigger)
  doc.body.appendChild(root)
  pageTrigger.focus()

  const modal1 = makeEl('div', { tabIndex: -1 })
  const m1Close = makeEl('button')
  const m1OpenSecond = makeEl('button')
  modal1.appendChild(m1Close)
  modal1.appendChild(m1OpenSecond)
  doc.body.appendChild(modal1)

  const modal2 = makeEl('div', { tabIndex: -1 })
  const m2Close = makeEl('button')
  modal2.appendChild(m2Close)
  doc.body.appendChild(modal2)

  const closedOrder = []
  const unreg1 = registerModal({
    id: 'm1',
    getElement: () => modal1,
    getOnClose: () => () => closedOrder.push('m1'),
    triggerEl: pageTrigger,
    doc,
  })

  // User focuses m1OpenSecond inside modal1 and opens modal2
  m1OpenSecond.focus()
  const unreg2 = registerModal({
    id: 'm2',
    getElement: () => modal2,
    getOnClose: () => () => closedOrder.push('m2'),
    triggerEl: m1OpenSecond,
    doc,
  })

  try {
    assert.equal(getModalStackDepth(), 2)
    assert.equal(getTopModal()?.id, 'm2')
    assert.equal(root.inert, true)
    assert.equal(modal1.inert, true)
    assert.equal(modal1.getAttribute('aria-hidden'), 'true')
    assert.equal(modal2.inert, false)
    assert.equal(modal2.getAttribute('aria-hidden'), null)
    assert.equal(doc.activeElement, m2Close)

    // Escape only invokes topmost modal's onClose
    handleModalKeyDown(makeKeyEvent('Escape'), doc)
    assert.deepEqual(closedOrder, ['m2'])

    // Close modal2 -> modal1 is un-inerted before focus restores to m1OpenSecond, #root stays inert
    unreg2()
    assert.equal(getModalStackDepth(), 1)
    assert.equal(root.inert, true)
    assert.equal(modal1.inert, false)
    assert.equal(modal1.getAttribute('aria-hidden'), null)
    assert.equal(doc.activeElement, m1OpenSecond)

    // Second Escape closes modal1
    handleModalKeyDown(makeKeyEvent('Escape'), doc)
    assert.deepEqual(closedOrder, ['m2', 'm1'])

    unreg1()
    assert.equal(getModalStackDepth(), 0)
    assert.equal(root.inert, false)
    assert.equal(root.getAttribute('aria-hidden'), null)
    assert.equal(doc.activeElement, pageTrigger)
  } finally {
    _resetModalStackForTest(doc)
  }
})

test('Tab and Shift+Tab wrap strictly inside topmost modal and skip disabled/hidden/tabIndex=-1 elements', () => {
  const { doc, makeEl } = createFakeDoc()
  const root = makeEl('div', { id: 'root' })
  doc.body.appendChild(root)

  const dialog = makeEl('div', { tabIndex: -1 })
  const first = makeEl('button')
  const disabledBtn = makeEl('button', { disabled: true })
  const negTabBtn = makeEl('button', { tabIndex: -1 })
  const hiddenBtn = makeEl('button', { attrs: { hidden: '' } })
  const last = makeEl('button')
  dialog.appendChild(first)
  dialog.appendChild(disabledBtn)
  dialog.appendChild(negTabBtn)
  dialog.appendChild(hiddenBtn)
  dialog.appendChild(last)
  doc.body.appendChild(dialog)

  assert.deepEqual(getFocusableElements(dialog), [first, last])

  const unreg = registerModal({
    id: 'm-trap',
    getElement: () => dialog,
    getOnClose: () => () => {},
    doc,
  })

  try {
    assert.equal(doc.activeElement, first)

    // Shift+Tab on first wraps to last
    const shiftTab = makeKeyEvent('Tab', { shiftKey: true })
    handleModalKeyDown(shiftTab, doc)
    assert.equal(shiftTab._prevented, true)
    assert.equal(doc.activeElement, last)

    // Forward Tab on last wraps to first
    const fwdTab = makeKeyEvent('Tab')
    handleModalKeyDown(fwdTab, doc)
    assert.equal(fwdTab._prevented, true)
    assert.equal(doc.activeElement, first)

    // If activeElement somehow escapes to body, Tab pulls focus back inside
    doc.activeElement = doc.body
    const pullTab = makeKeyEvent('Tab')
    handleModalKeyDown(pullTab, doc)
    assert.equal(pullTab._prevented, true)
    assert.equal(doc.activeElement, first)
  } finally {
    unreg()
    _resetModalStackForTest(doc)
  }
})

test('guarded onClose keeps modal open and trapped when Escape is pressed', () => {
  const { doc, makeEl } = createFakeDoc()
  const root = makeEl('div', { id: 'root' })
  doc.body.appendChild(root)

  const dialog = makeEl('div', { tabIndex: -1 })
  const btn = makeEl('button')
  dialog.appendChild(btn)
  doc.body.appendChild(dialog)

  let busy = true
  let closed = false
  const unreg = registerModal({
    id: 'm-guarded',
    getElement: () => dialog,
    getOnClose: () => () => {
      if (!busy) closed = true
    },
    doc,
  })

  try {
    handleModalKeyDown(makeKeyEvent('Escape'), doc)
    assert.equal(closed, false)
    assert.equal(getModalStackDepth(), 1)
    assert.equal(root.inert, true)

    busy = false
    handleModalKeyDown(makeKeyEvent('Escape'), doc)
    assert.equal(closed, true)
  } finally {
    unreg()
    _resetModalStackForTest(doc)
  }
})

test('Ui.jsx portals Sheet to document.body, sets dialog ARIA attributes, and integrates activeSheets with modal stack', () => {
  const ui = read('apps/web/src/components/Ui.jsx')
  assert.match(ui, /import\s*\{\s*createPortal\s*\}\s*from\s*'react-dom'/)
  assert.match(ui, /import\s*\{\s*getTopModal,\s*useModalDialog\s*\}\s*from\s*'\.\.\/lib\/useModalDialog\.js'/)
  assert.match(ui, /const titleId = useId\(\)/)
  assert.match(ui, /role="dialog"/)
  assert.match(ui, /aria-modal="true"/)
  assert.match(ui, /aria-labelledby=\{titleId\}/)
  assert.match(ui, /<h2 id=\{titleId\} className="sheet-title">\{title\}<\/h2>/)
  assert.match(ui, /createPortal\(content,\s*document\.body\)/)
  assert.match(ui, /const topModal = getTopModal\(\)/)
})

test('ReviewForms.jsx and ReviewDetail.jsx wire useModalDialog into .ak-zoom portals', () => {
  const forms = read('apps/web/src/features/review/ReviewForms.jsx')
  const detail = read('apps/web/src/features/review/ReviewDetail.jsx')

  for (const [name, src] of [
    ['ReviewForms.jsx', forms],
    ['ReviewDetail.jsx', detail],
  ]) {
    assert.match(src, /import\s*\{\s*useModalDialog\s*\}\s*from\s*'\.\.\/\.\.\/lib\/useModalDialog\.js'/, `${name} imports useModalDialog`)
    assert.match(src, /useModalDialog\(\{/, `${name} calls useModalDialog`)
    assert.match(src, /ref=\{zoomDialogRef\}/, `${name} attaches zoomDialogRef to .ak-zoom`)
    assert.match(src, /className="ak-zoom"[\s\S]*?tabIndex=\{-1\}/, `${name} sets tabIndex={-1} on .ak-zoom`)
  }
})
