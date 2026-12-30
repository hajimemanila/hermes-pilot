import fs from 'node:fs'
import path from 'node:path'

/**
 * Canonical path containment helpers (CWE-59 symlink escape defense).
 *
 * Shared by `specs.js` and `coherence.js` so both repository roots and target paths
 * are canonicalized via `realpath` before any file read, write, listing, or execution.
 */

const MAX_SYMLINK_HOPS = 40

/**
 * Returns true when `realTarget` is `realRoot` itself or strictly inside `realRoot`.
 *
 * @param {string|null} realRoot Canonical repository root
 * @param {string|null} realTarget Canonical target path
 * @returns {boolean}
 */
export function isPathInside(realRoot, realTarget) {
  if (!realRoot || !realTarget) return false
  if (realTarget === realRoot) return true
  const prefix = realRoot.endsWith(path.sep) ? realRoot : realRoot + path.sep
  return realTarget.startsWith(prefix)
}

/**
 * Synchronous `fs.realpathSync` returning `null` when the path cannot be resolved.
 *
 * @param {string} targetPath
 * @returns {string|null}
 */
export function realpathSafe(targetPath) {
  try {
    return fs.realpathSync(targetPath)
  } catch {
    return null
  }
}

/**
 * Asynchronous `fs.promises.realpath` returning `null` when the path cannot be resolved.
 *
 * @param {string} targetPath
 * @returns {Promise<string|null>}
 */
export async function realpathSafeAsync(targetPath) {
  try {
    return await fs.promises.realpath(targetPath)
  } catch {
    return null
  }
}

/**
 * Returns true when `targetPath` itself is a symbolic link (even if its target is missing).
 *
 * @param {string} targetPath
 * @returns {boolean}
 */
export function isSymlinkSync(targetPath) {
  try {
    return fs.lstatSync(targetPath).isSymbolicLink()
  } catch {
    return false
  }
}

/**
 * Canonicalizes `targetPath` even when the leaf (or trailing segments) does not exist yet.
 *
 * - Existing paths use `fs.realpathSync`.
 * - Dangling symlinks are followed via `fs.readlinkSync` (with a hop limit against `ELOOP`).
 * - Missing regular paths resolve their nearest existing ancestor and rejoin trailing segments.
 *
 * @param {string} targetPath
 * @param {number} [hopsLeft]
 * @returns {string|null}
 */
export function resolveCanonicalPath(targetPath, hopsLeft = MAX_SYMLINK_HOPS) {
  if (hopsLeft < 0) return null
  const resolved = path.resolve(String(targetPath ?? ''))
  try {
    return fs.realpathSync(resolved)
  } catch (err) {
    if (err?.code === 'ELOOP') return null
    if (err?.code !== 'ENOENT' && err?.code !== 'ENOTDIR') return null
  }

  let lst = null
  try {
    lst = fs.lstatSync(resolved)
  } catch (err) {
    if (err?.code !== 'ENOENT' && err?.code !== 'ENOTDIR') return null
  }

  if (lst?.isSymbolicLink()) {
    let linkTarget
    try {
      linkTarget = fs.readlinkSync(resolved)
    } catch {
      return null
    }
    const next = path.resolve(path.dirname(resolved), linkTarget)
    return resolveCanonicalPath(next, hopsLeft - 1)
  }

  const parent = path.dirname(resolved)
  if (parent === resolved) return resolved
  const canonicalParent = resolveCanonicalPath(parent, hopsLeft)
  if (!canonicalParent) return null
  return path.join(canonicalParent, path.basename(resolved))
}
