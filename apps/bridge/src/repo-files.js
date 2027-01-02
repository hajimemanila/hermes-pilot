import fs from 'node:fs'
import path from 'node:path'
import { run } from './lib/cli.js'
import { isPathInside, realpathSafe } from './lib/path-containment.js'

/**
 * 読み取り専用のリポジトリ内ファイル一覧・あいまい検索（`@file` 補完用）。
 *
 * - Git リポジトリでは `git ls-files --cached --others --exclude-standard -z` を使い、
 *   `.gitignore` / `.git/info/exclude` / グローバル ignore を尊重する。
 * - 非 Git ディレクトリ（または git 実行失敗時）は `.git` や依存ディレクトリを除外して走査する。
 * - 全候補を正規化済みリポジトリルート配下へ厳密に閉じ込め、ルート外を指す symlink は辿らない。
 * - 短い TTL のインメモリキャッシュと候補数上限でブリッジの遅延とメモリを守る。
 */

export const REPO_FILES_TTL_MS = 15_000
export const REPO_FILES_MAX_INDEX = 20_000
export const REPO_FILES_DEFAULT_LIMIT = 50
export const REPO_FILES_MAX_LIMIT = 200
const REPO_FILES_MAX_CACHE = 16
const WALK_MAX_DEPTH = 16

const SKIP_DIRS = new Set([
  '.git',
  '.hg',
  '.svn',
  'node_modules',
  'bower_components',
  '.venv',
  'venv',
  'env',
  'vendor',
  'target',
  'dist',
  'dist-demo',
  'dist.next',
  'dist.prev',
  'build',
  'out',
  '.next',
  '.nuxt',
  '.svelte-kit',
  '.turbo',
  'coverage',
  '__pycache__',
  '.mypy_cache',
  '.pytest_cache',
  '.worktrees',
  '.gradle',
  '.idea',
  'Pods',
])

function toPosixRel(rel) {
  return String(rel ?? '').split(path.sep).join('/')
}

/**
 * 候補の相対パスが安全かつ正規ルート内に収まっているか検証する。
 * symlink がルート外を指す場合も拒否する。
 */
function isSafeContainedFile(realRoot, relPath) {
  if (!relPath || relPath.includes('\0')) return false
  const posix = toPosixRel(relPath).replace(/^\/+/, '')
  if (!posix || path.isAbsolute(relPath)) return false
  const segs = posix.split('/')
  if (segs.some((s) => !s || s === '.' || s === '..')) return false
  const abs = path.resolve(realRoot, posix)
  if (!isPathInside(realRoot, abs)) return false
  let lstat
  try {
    lstat = fs.lstatSync(abs)
  } catch {
    return false
  }
  if (lstat.isSymbolicLink()) {
    const realTarget = realpathSafe(abs)
    if (!realTarget || !isPathInside(realRoot, realTarget)) return false
    try {
      return fs.statSync(realTarget).isFile()
    } catch {
      return false
    }
  }
  return lstat.isFile()
}

/** 非 Git ディレクトリ用のフォールバック走査（symlink ディレクトリは辿らない）。 */
function walkRepoFiles(realRoot, maxFiles) {
  const out = []
  const stack = [{ dir: realRoot, prefix: '', depth: 0 }]

  while (stack.length > 0 && out.length < maxFiles) {
    const { dir, prefix, depth } = stack.pop()
    if (depth > WALK_MAX_DEPTH) continue
    let entries
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      continue
    }
    entries.sort((a, b) => (a.name < b.name ? 1 : a.name > b.name ? -1 : 0))
    for (const ent of entries) {
      if (out.length >= maxFiles) break
      const name = ent.name
      if (!name || name === '.' || name === '..') continue
      const rel = prefix ? `${prefix}/${name}` : name
      const abs = path.join(dir, name)
      if (ent.isSymbolicLink()) {
        const realTarget = realpathSafe(abs)
        if (!realTarget || !isPathInside(realRoot, realTarget)) continue
        try {
          if (fs.statSync(realTarget).isFile()) out.push(rel)
        } catch {
          // broken symlink
        }
        continue
      }
      if (ent.isDirectory()) {
        if (SKIP_DIRS.has(name)) continue
        stack.push({ dir: abs, prefix: rel, depth: depth + 1 })
        continue
      }
      if (ent.isFile()) {
        out.push(rel)
      }
    }
  }

  out.sort()
  return { files: out, truncated: out.length >= maxFiles }
}

/** Git リポジトリのファイル列挙（`.gitignore` 準拠）。失敗時は null を返す。 */
async function listGitFiles(realRoot, maxFiles, runCmd) {
  if (!fs.existsSync(path.join(realRoot, '.git'))) return null
  const res = await runCmd('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], {
    cwd: realRoot,
    timeoutMs: 5_000,
    maxBuffer: 12 * 1024 * 1024,
  })
  if (!res.ok) return null
  const rawList = res.stdout ? res.stdout.split('\0').filter(Boolean) : []
  const files = []
  const seen = new Set()
  let truncated = false
  for (const raw of rawList) {
    if (files.length >= maxFiles) {
      truncated = true
      break
    }
    const posix = toPosixRel(raw)
    if (seen.has(posix)) continue
    if (!isSafeContainedFile(realRoot, posix)) continue
    seen.add(posix)
    files.push(posix)
  }
  files.sort()
  return { files, truncated }
}

/** 部分列あいまい一致のスコア（不一致は -1）。 */
function subsequenceScore(haystack, needle) {
  let hi = 0
  let score = 0
  let streak = 0
  for (let ni = 0; ni < needle.length; ni += 1) {
    const ch = needle[ni]
    const idx = haystack.indexOf(ch, hi)
    if (idx === -1) return -1
    if (idx === hi) {
      streak += 1
      score += 6 + streak * 2
    } else {
      streak = 0
      const prev = idx > 0 ? haystack[idx - 1] : '/'
      const isBoundary = prev === '/' || prev === '_' || prev === '-' || prev === '.'
      score += isBoundary ? 5 : 1
    }
    hi = idx + 1
  }
  return score
}

/**
 * ファイルパスをクエリに対してスコアリングする（不一致は -1）。
 * @param {string} filePath POSIX 相対パス
 * @param {string} query 検索クエリ
 * @returns {number} スコア（高いほど上位、-1 は不一致）
 */
export function scoreRepoFile(filePath, query) {
  const q = String(query ?? '').trim().toLowerCase()
  if (!q) return 1
  const lower = String(filePath ?? '').toLowerCase()
  const slash = lower.lastIndexOf('/')
  const base = slash >= 0 ? lower.slice(slash + 1) : lower

  if (base === q) return 1000 - lower.length * 0.01
  if (base.startsWith(q)) return 850 - (base.length - q.length) - lower.length * 0.01
  const baseIdx = base.indexOf(q)
  if (baseIdx >= 0) return 700 - baseIdx * 2 - lower.length * 0.01
  if (lower.startsWith(q)) return 620 - lower.length * 0.01
  const pathIdx = lower.indexOf(q)
  if (pathIdx >= 0) return 520 - pathIdx - lower.length * 0.01

  const baseSub = subsequenceScore(base, q)
  if (baseSub >= 0) return 350 + baseSub - lower.length * 0.01
  const pathSub = subsequenceScore(lower, q)
  if (pathSub >= 0) return 200 + pathSub - lower.length * 0.01
  return -1
}

/**
 * ファイル一覧をクエリで絞り込み・順位付けして上限件数に切る。
 * @param {string[]} files 相対パス一覧
 * @param {{q?: string, limit?: number}} [opts]
 * @returns {{files: string[], total: number, truncated: boolean}}
 */
export function filterRepoFiles(files, { q = '', limit = REPO_FILES_DEFAULT_LIMIT } = {}) {
  const rawLimit = Number(limit)
  const cap = Number.isFinite(rawLimit)
    ? Math.max(1, Math.min(REPO_FILES_MAX_LIMIT, Math.floor(rawLimit)))
    : REPO_FILES_DEFAULT_LIMIT
  const query = String(q ?? '').trim()
  if (!query) {
    return {
      files: files.slice(0, cap),
      total: files.length,
      truncated: files.length > cap,
    }
  }
  const scored = []
  for (const file of files) {
    const score = scoreRepoFile(file, query)
    if (score >= 0) scored.push({ file, score })
  }
  scored.sort((a, b) => b.score - a.score || a.file.length - b.file.length || (a.file < b.file ? -1 : a.file > b.file ? 1 : 0))
  return {
    files: scored.slice(0, cap).map((x) => x.file),
    total: scored.length,
    truncated: scored.length > cap,
  }
}

/**
 * TTL キャッシュ付きのリポジトリファイル一覧サービスを作る。
 * @param {{ttlMs?: number, maxFiles?: number, maxCache?: number, now?: () => number, runCmd?: typeof run}} [opts]
 */
export function createRepoFiles({
  ttlMs = REPO_FILES_TTL_MS,
  maxFiles = REPO_FILES_MAX_INDEX,
  maxCache = REPO_FILES_MAX_CACHE,
  now = () => Date.now(),
  runCmd = run,
} = {}) {
  /** @type {Map<string, {at: number, files: string[], truncated: boolean}>} */
  const cache = new Map()

  async function indexRepo(repoPath, { force = false } = {}) {
    const realRoot = realpathSafe(String(repoPath ?? '').trim())
    if (!realRoot) return { files: [], truncated: false }
    try {
      if (!fs.statSync(realRoot).isDirectory()) return { files: [], truncated: false }
    } catch {
      return { files: [], truncated: false }
    }

    const hit = cache.get(realRoot)
    if (!force && hit && now() - hit.at < ttlMs) {
      return hit
    }

    const listed = (await listGitFiles(realRoot, maxFiles, runCmd)) ?? walkRepoFiles(realRoot, maxFiles)
    const entry = { at: now(), files: listed.files, truncated: listed.truncated }
    cache.set(realRoot, entry)
    if (cache.size > maxCache) {
      const oldestKey = cache.keys().next().value
      if (oldestKey !== undefined) cache.delete(oldestKey)
    }
    return entry
  }

  async function list(repoPath, { q = '', limit = REPO_FILES_DEFAULT_LIMIT, force = false } = {}) {
    const entry = await indexRepo(repoPath, { force })
    const filtered = filterRepoFiles(entry.files, { q, limit })
    return {
      files: filtered.files,
      total: filtered.total,
      truncated: filtered.truncated || entry.truncated,
    }
  }

  function clear() {
    cache.clear()
  }

  return { list, clear }
}
