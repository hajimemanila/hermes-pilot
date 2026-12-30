/**
 * ボードスラッグ検証と `<kanbanRoot>/boards/<slug>` 閉じ込め検証の共通ヘルパ。
 *
 * API 境界（`server/api-boards.js`）と各モジュール入口（`kanban.js` / `inbox.js` /
 * `review/feeds.js` / `review.js` / `capture.js` / `repos.js` / `specs.js`）の両方で
 * 同じ規則を強制し、パストラバーサル（`../` 等）や CLI オプション注入（`--help` 等）を防ぐ。
 */
import path from 'node:path'
import { ApiError } from '../api-errors.js'

const BOARD_SLUG_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i

/**
 * ボードスラッグとして安全か（英数字始まり・英数字と `._-` のみ・最大 64 文字、`.` / `..` 禁止）。
 * @param {unknown} slug 候補
 * @returns {boolean} 安全なら true
 */
export function isSafeBoardSlug(slug) {
  if (typeof slug !== 'string') return false
  if (slug === '.' || slug === '..') return false
  return BOARD_SLUG_RE.test(slug)
}

/**
 * ボードスラッグを検証し、不正なら `ApiError('BOARD_NAME_INVALID', {}, 400)` を投げる。
 * @param {unknown} slug 候補
 * @returns {string} 検証済みスラッグ
 */
export function assertBoardSlug(slug) {
  if (!isSafeBoardSlug(slug)) {
    throw new ApiError('BOARD_NAME_INVALID', {}, 400)
  }
  return slug
}

/**
 * ボードスラッグを検証し、`path.resolve(boardsRoot, slug)` が `path.resolve(boardsRoot)` の
 * 直下に収まることを確認した絶対ディレクトリパスを返す。
 * @param {string} boardsRoot `<kanbanRoot>/boards`
 * @param {unknown} slug 候補
 * @returns {string} 検証済みボードディレクトリ絶対パス
 */
export function resolveBoardDir(boardsRoot, slug) {
  const safeSlug = assertBoardSlug(slug)
  const rootAbs = path.resolve(String(boardsRoot ?? ''))
  const dirAbs = path.resolve(rootAbs, safeSlug)
  const rel = path.relative(rootAbs, dirAbs)
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || rel !== safeSlug) {
    throw new ApiError('BOARD_NAME_INVALID', {}, 400)
  }
  return dirAbs
}
