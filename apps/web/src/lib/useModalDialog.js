import { useEffect, useRef } from 'react'

/**
 * モーダルダイアログ共通フック（WCAG 2.2 SC 4.1.2 / 2.4.3 / 2.1.1 / 2.1.2 / 2.4.11）。
 *
 * `Sheet`（20+ 箇所）および `.ak-zoom` ポータル（`ReviewForms` / `ReviewDetail`）で共用し、
 * 以下を一元管理する:
 * - グローバルなモーダルスタック（入れ子・重ね表示対応）
 * - `#root` および下位モーダルへの参照カウント付き `inert` / `aria-hidden="true"`
 *   （`App.jsx` の `TabHost` が持つ `inert` には一切触れない）
 * - 開いた直後のフォーカス移動、および `Tab` / `Shift+Tab` のフォーカストラップ
 * - 最上位モーダルのみの `Escape` 閉じ（ガード付き `onClose` を尊重）
 * - 閉じた際のスタック連動フォーカス復元（下位モーダルまたは `#root` の `inert` 解除後に復元）
 */

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'area[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'iframe',
  'audio[controls]',
  'video[controls]',
  '[contenteditable]:not([contenteditable="false"])',
  'details > summary:first-of-type',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

let modalSeq = 0
const modalStack = []
const inlineFocusStack = []
let keydownBound = false
let rootLocked = false
let prevRootInert = false
let prevRootAriaHidden = null

function getRootElement(doc = typeof document !== 'undefined' ? document : null) {
  return doc?.getElementById?.('root') ?? null
}

function setElementInert(el, inert) {
  if (!el) return
  if ('inert' in el) {
    el.inert = inert
  } else if (inert) {
    el.setAttribute?.('inert', '')
  } else {
    el.removeAttribute?.('inert')
  }
  if (inert) {
    el.setAttribute?.('aria-hidden', 'true')
  } else {
    el.removeAttribute?.('aria-hidden')
  }
}

function syncBackgroundInertness(doc = typeof document !== 'undefined' ? document : null) {
  const root = getRootElement(doc)
  if (modalStack.length > 0) {
    if (root && !rootLocked) {
      prevRootInert = 'inert' in root ? Boolean(root.inert) : root.hasAttribute?.('inert') ?? false
      prevRootAriaHidden = root.getAttribute?.('aria-hidden') ?? null
      rootLocked = true
    }
    if (root) {
      if ('inert' in root) root.inert = true
      else root.setAttribute?.('inert', '')
      root.setAttribute?.('aria-hidden', 'true')
    }
    const topIdx = modalStack.length - 1
    for (let i = 0; i < modalStack.length; i++) {
      const el = modalStack[i].getElement()
      setElementInert(el, i !== topIdx)
    }
  } else {
    if (root && rootLocked) {
      if ('inert' in root) root.inert = prevRootInert
      else if (prevRootInert) root.setAttribute?.('inert', '')
      else root.removeAttribute?.('inert')
      if (prevRootAriaHidden === null) root.removeAttribute?.('aria-hidden')
      else root.setAttribute?.('aria-hidden', prevRootAriaHidden)
      rootLocked = false
      prevRootInert = false
      prevRootAriaHidden = null
    }
  }
}

function isHiddenByStyle(el) {
  if (typeof window === 'undefined' || typeof window.getComputedStyle !== 'function') return false
  try {
    const style = window.getComputedStyle(el)
    return style.display === 'none' || style.visibility === 'hidden'
  } catch {
    return false
  }
}

function isInsideClosedDetails(el) {
  if (typeof el.closest !== 'function') return false
  const closed = el.closest('details:not([open])')
  if (!closed) return false
  return !(el.tagName === 'SUMMARY' && el.parentElement === closed)
}

/**
 * コンテナ内のフォーカス可能な可視要素を DOM 順で返す。
 * @param {Element|null|undefined} container
 * @returns {Element[]}
 */
export function getFocusableElements(container) {
  if (!container || typeof container.querySelectorAll !== 'function') return []
  const nodes = Array.from(container.querySelectorAll(FOCUSABLE_SELECTOR))
  return nodes.filter((el) => {
    if (el.disabled || el.hasAttribute?.('disabled')) return false
    if (typeof el.tabIndex === 'number' && el.tabIndex < 0) return false
    if (el.getAttribute?.('tabindex') === '-1') return false
    if (el.closest?.('[hidden]')) return false
    if (el.closest?.('[inert]')) return false
    if (isInsideClosedDetails(el)) return false
    if (isHiddenByStyle(el)) return false
    return true
  })
}

function safeFocus(el) {
  if (!el || typeof el.focus !== 'function') return false
  try {
    el.focus({ preventScroll: true })
  } catch {
    try {
      el.focus()
    } catch {
      return false
    }
  }
  return true
}

function focusDialog(dialogEl, doc = typeof document !== 'undefined' ? document : null) {
  if (!dialogEl) return
  const active = doc?.activeElement
  if (active && active !== doc?.body && typeof dialogEl.contains === 'function' && dialogEl.contains(active)) {
    return
  }
  const focusables = getFocusableElements(dialogEl)
  if (focusables.length > 0) {
    safeFocus(focusables[0])
    return
  }
  safeFocus(dialogEl)
}

function restoreFocus(triggerEl, doc = typeof document !== 'undefined' ? document : null) {
  if (
    triggerEl &&
    triggerEl !== doc?.body &&
    triggerEl.isConnected !== false &&
    !triggerEl.disabled &&
    !triggerEl.closest?.('[inert]') &&
    !isHiddenByStyle(triggerEl) &&
    typeof triggerEl.focus === 'function'
  ) {
    safeFocus(triggerEl)
    return
  }
  // トリガー要素が消えている場合、下位モーダルが残っていればそこへ戻す
  const top = modalStack[modalStack.length - 1]
  if (top) {
    focusDialog(top.getElement(), doc)
  }
}

/**
 * 最上位モーダル（およびアクティブなインライン確認/リストボックス）のキーダウン
 * （Escape / Tab / Shift+Tab）を処理する。
 * 単体テストからも直接呼び出せるようエクスポートする。
 * @param {KeyboardEvent} e
 * @param {Document} [doc]
 */
export function handleModalKeyDown(e, doc = typeof document !== 'undefined' ? document : null) {
  if (e.key === 'Escape' && inlineFocusStack.length > 0) {
    const topInline = inlineFocusStack[inlineFocusStack.length - 1]
    if (e.defaultPrevented) return
    e.preventDefault?.()
    e.stopPropagation?.()
    topInline.getOnEscape?.()?.()
    return
  }

  if (!modalStack.length) return
  const top = modalStack[modalStack.length - 1]
  const dialogEl = top?.getElement?.()
  if (!dialogEl) return

  if (e.key === 'Escape') {
    if (e.defaultPrevented) return
    e.preventDefault?.()
    e.stopPropagation?.()
    top.getOnClose?.()?.()
    return
  }

  if (e.key === 'Tab') {
    const focusables = getFocusableElements(dialogEl)
    if (focusables.length === 0) {
      e.preventDefault?.()
      safeFocus(dialogEl)
      return
    }
    const first = focusables[0]
    const last = focusables[focusables.length - 1]
    const active = doc?.activeElement
    const inside = Boolean(active && typeof dialogEl.contains === 'function' && dialogEl.contains(active))

    if (!inside) {
      e.preventDefault?.()
      safeFocus(e.shiftKey ? last : first)
      return
    }

    if (e.shiftKey) {
      if (active === first || active === dialogEl) {
        e.preventDefault?.()
        safeFocus(last)
      }
    } else if (active === last) {
      e.preventDefault?.()
      safeFocus(first)
    }
  }
}

function onDocumentKeyDown(e) {
  handleModalKeyDown(e, document)
}

function ensureKeydownListener(doc = typeof document !== 'undefined' ? document : null) {
  if (!doc || typeof doc.addEventListener !== 'function') return
  const needsListener = modalStack.length > 0 || inlineFocusStack.length > 0
  if (needsListener && !keydownBound) {
    doc.addEventListener('keydown', onDocumentKeyDown, true)
    keydownBound = true
  } else if (!needsListener && keydownBound) {
    doc.removeEventListener('keydown', onDocumentKeyDown, true)
    keydownBound = false
  }
}

/**
 * モーダルをスタックへ登録し、解除関数を返す（純ロジック・テスト共用）。
 * @param {{
 *   id: string,
 *   getElement: () => Element|null,
 *   getOnClose: () => Function|undefined,
 *   triggerEl?: Element|null,
 *   doc?: Document|null,
 * }} opts
 */
export function registerModal({ id, getElement, getOnClose, triggerEl = null, doc = typeof document !== 'undefined' ? document : null }) {
  const entry = { id, getElement, getOnClose, triggerEl }
  modalStack.push(entry)
  syncBackgroundInertness(doc)
  ensureKeydownListener(doc)
  focusDialog(getElement(), doc)

  let active = true
  return () => {
    if (!active) return
    active = false
    const idx = modalStack.indexOf(entry)
    const wasTop = idx === modalStack.length - 1
    if (idx !== -1) modalStack.splice(idx, 1)
    // 閉じた要素自身に残った inert / aria-hidden を念のため外す
    setElementInert(getElement(), false)
    // 下位モーダルまたは #root の inert を復元してからフォーカスを戻す
    syncBackgroundInertness(doc)
    ensureKeydownListener(doc)
    if (wasTop) {
      restoreFocus(entry.triggerEl, doc)
    }
  }
}

/** 最上位モーダル（`{ id, close }`）を返す。開いているモーダルが無ければ `null`。 */
export function getTopModal() {
  if (!modalStack.length) return null
  const top = modalStack[modalStack.length - 1]
  return {
    id: top.id,
    close: () => top.getOnClose?.()?.(),
  }
}

/** 現在スタックに積まれているモーダル数を返す。 */
export function getModalStackDepth() {
  return modalStack.length
}

/**
 * 親 Sheet 等を `inert` にせず、インライン alertdialog やポップアップ listbox へ
 * フォーカスを移し、Escape 処理と解除時のフォーカス復元を行う（純ロジック・テスト共用）。
 * @param {{
 *   getElement: () => Element|null,
 *   getOnEscape?: () => Function|undefined,
 *   triggerEl?: Element|null,
 *   getRestoreTarget?: () => Element|null,
 *   doc?: Document|null,
 * }} opts
 */
export function registerInlineFocusHandoff({
  getElement,
  getOnEscape,
  triggerEl = null,
  getRestoreTarget,
  doc = typeof document !== 'undefined' ? document : null,
}) {
  const entry = { getElement, getOnEscape, triggerEl, getRestoreTarget }
  inlineFocusStack.push(entry)
  ensureKeydownListener(doc)
  focusDialog(getElement(), doc)

  let active = true
  return () => {
    if (!active) return
    active = false
    const idx = inlineFocusStack.indexOf(entry)
    if (idx !== -1) inlineFocusStack.splice(idx, 1)
    ensureKeydownListener(doc)
    const restoreEl = getRestoreTarget?.() ?? entry.triggerEl
    restoreFocus(restoreEl, doc)
  }
}

/** 単体テスト用リセット。 */
export function _resetModalStackForTest(doc = typeof document !== 'undefined' ? document : null) {
  inlineFocusStack.length = 0
  while (modalStack.length > 0) {
    const entry = modalStack.pop()
    setElementInert(entry.getElement(), false)
  }
  syncBackgroundInertness(doc)
  ensureKeydownListener(doc)
}

/**
 * インラインの `role="alertdialog"` や展開リストボックス用のフォーカス受け渡しフック
 * （WCAG 2.2 SC 2.4.3 / 2.1.1）。親 `Sheet` を `inert` にせずフォーカスを移し、
 * `Escape` を親モーダルより先に処理して閉じた際に元の要素へフォーカスを戻す。
 * @param {{
 *   active?: boolean,
 *   onEscape?: Function,
 *   containerRef?: React.RefObject<HTMLElement>,
 *   restoreFocusTo?: React.RefObject<HTMLElement>,
 * }} [options]
 * @returns {{ containerRef: React.RefObject<HTMLElement> }}
 */
export function useInlineFocusHandoff({
  active = false,
  onEscape,
  containerRef: externalRef,
  restoreFocusTo,
} = {}) {
  const internalRef = useRef(null)
  const containerRef = externalRef ?? internalRef
  const onEscapeRef = useRef(onEscape)
  onEscapeRef.current = onEscape
  const restoreRef = useRef(restoreFocusTo)
  restoreRef.current = restoreFocusTo

  const triggerRef = useRef(null)
  const wasActiveRef = useRef(false)
  if (active && !wasActiveRef.current) {
    wasActiveRef.current = true
    triggerRef.current = typeof document !== 'undefined' ? document.activeElement : null
  } else if (!active && wasActiveRef.current) {
    wasActiveRef.current = false
  }

  useEffect(() => {
    if (!active || typeof document === 'undefined') return undefined
    const triggerEl = triggerRef.current ?? document.activeElement
    return registerInlineFocusHandoff({
      getElement: () => containerRef.current,
      getOnEscape: () => onEscapeRef.current,
      triggerEl,
      getRestoreTarget: () => restoreRef.current?.current ?? null,
      doc: document,
    })
  }, [active, containerRef])

  return { containerRef }
}

/**
 * モーダルダイアログのライフサイクル（フォーカス移動・トラップ・Escape・inert・復元）を管理するフック。
 * @param {{ open?: boolean, onClose?: Function, dialogRef?: React.RefObject<HTMLElement> }} [options]
 * @returns {{ dialogRef: React.RefObject<HTMLElement>, modalId: string }}
 */
export function useModalDialog({ open = true, onClose, dialogRef: externalRef } = {}) {
  const internalRef = useRef(null)
  const dialogRef = externalRef ?? internalRef
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  const idRef = useRef(null)
  if (!idRef.current) idRef.current = `hm-modal-${++modalSeq}`

  // autoFocus 等で effect 前にフォーカスが移っても元のトリガーを失わないようレンダー時に控える
  const triggerRef = useRef(null)
  const wasOpenRef = useRef(false)
  if (open && !wasOpenRef.current) {
    wasOpenRef.current = true
    triggerRef.current = typeof document !== 'undefined' ? document.activeElement : null
  } else if (!open && wasOpenRef.current) {
    wasOpenRef.current = false
  }

  useEffect(() => {
    if (!open || typeof document === 'undefined') return undefined
    const triggerEl = triggerRef.current ?? document.activeElement
    return registerModal({
      id: idRef.current,
      getElement: () => dialogRef.current,
      getOnClose: () => onCloseRef.current,
      triggerEl,
      doc: document,
    })
  }, [open, dialogRef])

  return { dialogRef, modalId: idRef.current }
}
