/**
 * WAI-ARIA 複合ウィジェット（tablist / radiogroup / listbox）用の次インデックス解決
 * （純粋関数・WCAG 2.2 SC 2.1.1 / 4.1.2）。
 * `orientation` に応じて ArrowLeft / ArrowRight / ArrowUp / ArrowDown / Home / End の移動先を計算する。
 *
 * @param {number} currentIndex
 * @param {string} key
 * @param {number} count
 * @param {{loop?: boolean, orientation?: 'horizontal'|'vertical'|'both'}} [opts]
 * @returns {number} 移動先のインデックス（対象外キーなら -1）
 */
export function resolveRovingTabIndex(
  currentIndex,
  key,
  count,
  { loop = true, orientation = 'horizontal' } = {},
) {
  if (!Number.isInteger(count) || count <= 1) return -1
  const idx = Math.max(0, Math.min(count - 1, Number(currentIndex) || 0))
  const allowHorizontal = orientation === 'horizontal' || orientation === 'both'
  const allowVertical = orientation === 'vertical' || orientation === 'both'
  if ((allowHorizontal && key === 'ArrowRight') || (allowVertical && key === 'ArrowDown')) {
    return loop ? (idx + 1) % count : Math.min(count - 1, idx + 1)
  }
  if ((allowHorizontal && key === 'ArrowLeft') || (allowVertical && key === 'ArrowUp')) {
    return loop ? (idx - 1 + count) % count : Math.max(0, idx - 1)
  }
  if (key === 'Home') return 0
  if (key === 'End') return count - 1
  return -1
}
