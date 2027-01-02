/**
 * アプリ全体のキーボードショートカット判定と検索シートのタブ絞り込み（純関数）。
 */

/** 検索シートを開くグローバルショートカット（WCAG aria-keyshortcuts 形式）。 */
export const GLOBAL_SEARCH_SHORTCUT = 'Meta+K Control+K'

/**
 * イベント発生元がターミナルホスト（`.term-host`）の内側か。
 * @param {EventTarget|null|undefined} target
 * @returns {boolean}
 */
export function isInsideTerminal(target) {
  if (!target || typeof target.closest !== 'function') return false
  return Boolean(target.closest('.term-host'))
}

/**
 * グローバル検索ショートカット（Cmd+K / Ctrl+K）か。
 *
 * - `Alt` / `Shift` 併用、IME 変換中（`isComposing` / `keyCode === 229`）は無視する。
 * - `.term-host` にフォーカスがあるときは `Meta+K` のみ許可し、`Control+K` は
 *   PTY 側（readline の行末削除など）へ素通しする。
 *
 * @param {{
 *   key?: string,
 *   code?: string,
 *   keyCode?: number,
 *   metaKey?: boolean,
 *   ctrlKey?: boolean,
 *   altKey?: boolean,
 *   shiftKey?: boolean,
 *   isComposing?: boolean,
 *   target?: EventTarget|null,
 * }} [event]
 * @param {{ inTerminal?: boolean }} [options]
 * @returns {boolean}
 */
export function isGlobalSearchShortcut(event = {}, options = {}) {
  if (!event) return false
  if (event.isComposing || Number(event.keyCode) === 229) return false
  if (event.altKey || event.shiftKey) return false

  const hasMeta = Boolean(event.metaKey)
  const hasCtrl = Boolean(event.ctrlKey)
  if (hasMeta === hasCtrl) return false

  const isK =
    (typeof event.key === 'string' && event.key.toLowerCase() === 'k') || event.code === 'KeyK'
  if (!isK) return false

  const inTerminal =
    typeof options.inTerminal === 'boolean' ? options.inTerminal : isInsideTerminal(event.target)
  if (inTerminal && hasCtrl && !hasMeta) return false

  return true
}

/**
 * 検索クエリに一致するコックピットタブ候補を返す。空クエリ時は全タブを返す。
 * @param {Array<{ id: string, label: string, icon?: string }>} [tabs]
 * @param {string} [query]
 * @returns {Array<{ id: string, label: string, icon?: string }>}
 */
export function filterSearchTabs(tabs = [], query = '') {
  if (!Array.isArray(tabs) || !tabs.length) return []
  const q = typeof query === 'string' ? query.trim().toLowerCase() : ''
  if (!q) return tabs
  return tabs.filter((tab) => {
    const label = String(tab?.label ?? '').toLowerCase()
    const id = String(tab?.id ?? '').toLowerCase()
    return label.includes(q) || id.includes(q)
  })
}
