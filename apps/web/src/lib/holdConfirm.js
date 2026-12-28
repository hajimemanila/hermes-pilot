/**
 * キーボードでの二段階確認（`HoldButton`）・比較トグル（`MockCompareStage`）・
 * 定型スニペット即時実行キー（`TermPane` / `ChatChrome`）の純ロジック。
 *
 * WCAG 2.2 SC 2.1.1（キーボード操作・時間制限なし）および SC 2.5.2（ポインター取消）
 * を満たすため、UI コンポーネントと Node 単体テストの双方から共用する。
 */

/**
 * `HoldButton` のクリック（マウス・タップ・キーボード Enter/Space 由来）を解決する。
 * ポインター長押し完了直後の合成クリックを 1 回だけ無視し、二重発火を防ぐ。
 *
 * @param {{ armed: boolean, disabled?: boolean, pointerFired: boolean }} state
 * @returns {{
 *   action: 'ignore' | 'arm' | 'fire',
 *   nextArmed: boolean,
 *   nextPointerFired: boolean,
 * }}
 */
export function resolveHoldClick({ armed, disabled = false, pointerFired = false }) {
  if (disabled) {
    return { action: 'ignore', nextArmed: false, nextPointerFired: false }
  }
  if (pointerFired) {
    return { action: 'ignore', nextArmed: false, nextPointerFired: false }
  }
  if (!armed) {
    return { action: 'arm', nextArmed: true, nextPointerFired: false }
  }
  return { action: 'fire', nextArmed: false, nextPointerFired: false }
}

/**
 * `HoldButton` の `keydown` イベントを解決する。
 * 確認待ち（`armed`）中の `Escape` で安全に解除する。
 *
 * @param {{ key?: string, armed: boolean }} params
 * @returns {{ cancelled: boolean, nextArmed: boolean }}
 */
export function resolveHoldKeyDown({ key, armed }) {
  if (armed && key === 'Escape') {
    return { cancelled: true, nextArmed: false }
  }
  return { cancelled: false, nextArmed: armed }
}

/**
 * ポインター長押しが `ms` 到達して確定したときの状態遷移。
 * 直後の合成 `click` を抑止するため `nextPointerFired: true` を返す。
 *
 * @param {{ disabled?: boolean }} params
 * @returns {{ fired: boolean, nextArmed: boolean, nextPointerFired: boolean }}
 */
export function resolveHoldPointerComplete({ disabled = false } = {}) {
  if (disabled) {
    return { fired: false, nextArmed: false, nextPointerFired: false }
  }
  return { fired: true, nextArmed: false, nextPointerFired: true }
}

/**
 * `MockCompareStage` のキーボード比較トグルで次の `peekingIndex` を計算する。
 * すでに比較中なら `null` に戻し、未比較なら次の案へ切り替える。
 *
 * @param {number|null} peekingIndex
 * @param {number} optIndex
 * @param {number} optionCount
 * @returns {number|null}
 */
export function togglePeekIndex(peekingIndex, optIndex, optionCount) {
  if (!optionCount || optionCount < 2) return null
  if (peekingIndex !== null) return null
  return (optIndex + 1) % optionCount
}

/**
 * 定型スニペットチップの非時間依存・即時実行／即時送信ショートカット判定。
 * 通常の `Enter` / `Space` は挿入のままにし、`Shift+Enter` で即時実行／送信する。
 *
 * @param {{ key?: string, shiftKey?: boolean, ctrlKey?: boolean, metaKey?: boolean, altKey?: boolean }} e
 * @returns {boolean}
 */
export function isSnippetImmediateKey(e) {
  return Boolean(e && e.key === 'Enter' && e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey)
}
