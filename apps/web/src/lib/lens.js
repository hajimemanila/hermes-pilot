/**
 * 表示レンズ（`autopilot` / `cockpit`）の検証と端末保存。
 *
 * `storage` を引数で受ける純関数にして、テストから `localStorage` の代わりに
 * 素のオブジェクトを渡せるようにする。未保存・破損・利用不可時は `'cockpit'` にフォールバックする。
 */

import { HM_STORAGE } from '../contracts/storage.js'

export const LENS_KEY = HM_STORAGE.LENS

export const LENSES = Object.freeze(['autopilot', 'cockpit'])

export const DEFAULT_LENS = 'cockpit'

/**
 * 生値を `'autopilot' | 'cockpit'` へ正規化する。未知の値は `'cockpit'` に落とす。
 * @param {unknown} raw
 * @returns {'autopilot'|'cockpit'}
 */
export function parseLens(raw) {
  const v = typeof raw === 'string' ? raw.trim() : ''
  return LENSES.includes(v) ? v : DEFAULT_LENS
}

/**
 * 端末から保存済みレンズを読む（未保存・読めない環境は `'cockpit'`）。
 * @param {{getItem?: Function}|null|undefined} [storage]
 * @returns {'autopilot'|'cockpit'}
 */
export function readLens(storage = safeLocalStorage()) {
  if (!storage || typeof storage.getItem !== 'function') return DEFAULT_LENS
  try {
    return parseLens(storage.getItem(LENS_KEY))
  } catch {
    return DEFAULT_LENS
  }
}

/**
 * 初期表示時のレンズを決める。
 * ディープリンク（`?open=inbox` / `tasks` / `chat` や `#inbox` 等）がある場合は
 * Cockpit 側の対象画面へ到達させるため `'cockpit'` を優先し、無ければ保存済みレンズを返す。
 * @param {{open?: unknown}|null|undefined} deepLink
 * @param {{getItem?: Function}|null|undefined} [storage]
 * @returns {'autopilot'|'cockpit'}
 */
export function resolveInitialLens(deepLink, storage = safeLocalStorage()) {
  const open = typeof deepLink?.open === 'string' ? deepLink.open.trim() : ''
  if (open && open !== 'autopilot') return DEFAULT_LENS
  return readLens(storage)
}

/**
 * 有効なレンズ値（`'autopilot'` または `'cockpit'`）だけを端末へ保存する。
 * @param {{setItem?: Function}|null|undefined} storage
 * @param {unknown} lens
 * @returns {boolean}
 */
export function rememberLens(storage, lens) {
  if (!storage || typeof storage.setItem !== 'function') return false
  if (typeof lens !== 'string' || !LENSES.includes(lens)) return false
  try {
    storage.setItem(LENS_KEY, lens)
    return true
  } catch {
    return false
  }
}

function safeLocalStorage() {
  try {
    return globalThis.localStorage
  } catch {
    return null
  }
}
