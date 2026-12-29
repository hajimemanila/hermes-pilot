/**
 * Per-run scan context for the Layer 2 repository coherence checker.
 *
 * Caches directory walks, raw file contents, parsed JSON, comment-stripped text,
 * line-start offsets, and the bundled bridge server source for a single
 * `analyzeRepo` invocation so each file is read and comment-stripped at most once.
 *
 * All comments and strings in this module are strictly ASCII (SPEC-EN-ZERO-LEAK).
 */
import fs from 'node:fs'
import path from 'node:path'
import { buildLineStarts, lineAt, stripComments } from './coherence-guards.mjs'
import { bundleServerSource } from './source-bundle.mjs'

export const CODE_EXTS = new Set(['.js', '.jsx', '.mjs', '.cjs'])

export const SKIP_DIRS = new Set([
  'node_modules',
  'dist',
  'dist-demo',
  'dist.next',
  'dist.prev',
  'coverage',
  '__pycache__',
  '.git',
])

/** POSIX style relative path. */
function toRel(root, abs) {
  return path.relative(root, abs).split(path.sep).join('/')
}

/** Count lines the same way `wc -l` does for a trailing newline. */
export function countLinesInText(text) {
  if (text === null || text === undefined) return null
  if (text.length === 0) return 0
  let newlines = 0
  let pos = text.indexOf('\n')
  while (pos !== -1) {
    newlines += 1
    pos = text.indexOf('\n', pos + 1)
  }
  return text.charCodeAt(text.length - 1) === 10 ? newlines : newlines + 1
}

/**
 * Create an in-memory cache scoped to one `analyzeRepo` run.
 *
 * @param {string} root resolved repository root
 */
export function createScanContext(root) {
  const absRoot = path.resolve(String(root))
  const dirCache = new Map()
  const walkCache = new Map()
  const textCache = new Map()
  const jsonCache = new Map()
  const strippedCache = new Map()
  const lineStartsCache = new Map()
  let serverSourceCache
  let serverStrippedCache

  const readDir = (dir) => {
    const key = path.resolve(dir)
    if (dirCache.has(key)) return dirCache.get(key)
    let entries = null
    try {
      entries = fs.readdirSync(key, { withFileTypes: true })
    } catch {
      entries = null
    }
    dirCache.set(key, entries)
    return entries
  }

  const readDirNames = (dir) => {
    const entries = readDir(dir)
    return entries ? entries.map((entry) => entry.name) : []
  }

  const readText = (abs) => {
    const key = path.resolve(abs)
    if (textCache.has(key)) return textCache.get(key)
    let text = null
    try {
      text = fs.readFileSync(key, 'utf8')
    } catch {
      text = null
    }
    textCache.set(key, text)
    return text
  }

  const readJson = (abs) => {
    const key = path.resolve(abs)
    if (jsonCache.has(key)) return jsonCache.get(key)
    const text = readText(key)
    let parsed = null
    if (text !== null) {
      try {
        parsed = JSON.parse(text)
      } catch {
        parsed = null
      }
    }
    jsonCache.set(key, parsed)
    return parsed
  }

  const readStripped = (abs) => {
    const key = path.resolve(abs)
    if (strippedCache.has(key)) return strippedCache.get(key)
    const raw = readText(key)
    const stripped = raw === null ? null : stripComments(raw)
    strippedCache.set(key, stripped)
    return stripped
  }

  const lineStarts = (abs) => {
    const key = path.resolve(abs)
    if (lineStartsCache.has(key)) return lineStartsCache.get(key)
    const raw = readText(key)
    const starts = buildLineStarts(raw ?? '')
    lineStartsCache.set(key, starts)
    return starts
  }

  const lineOf = (abs, index) => lineAt(lineStarts(abs), index)

  const optsFor = (abs) => ({ stripped: true, lineOf: (index) => lineOf(abs, index) })

  const countLines = (abs) => {
    const raw = readText(abs)
    return raw === null ? null : countLinesInText(raw)
  }

  const walkCode = (relDir, exts = CODE_EXTS) => {
    const cacheKey = exts === CODE_EXTS ? relDir : `${relDir}\0${[...exts].sort().join(',')}`
    if (walkCache.has(cacheKey)) return walkCache.get(cacheKey)
    const out = []
    const start = path.join(absRoot, relDir)
    const stack = [start]
    while (stack.length) {
      const dir = stack.pop()
      const entries = readDir(dir)
      if (!entries) continue
      for (const entry of entries) {
        if (entry.name.startsWith('.') && entry.name !== '.') continue
        const abs = path.join(dir, entry.name)
        if (entry.isDirectory()) {
          if (SKIP_DIRS.has(entry.name)) continue
          stack.push(abs)
          continue
        }
        if (!entry.isFile()) continue
        if (!exts.has(path.extname(entry.name))) continue
        out.push({ rel: toRel(absRoot, abs), abs })
      }
    }
    out.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0))
    walkCache.set(cacheKey, out)
    return out
  }

  const serverSource = () => {
    if (serverSourceCache === undefined) {
      serverSourceCache = bundleServerSource(absRoot, readText, readDirNames)
    }
    return serverSourceCache
  }

  const serverStripped = () => {
    if (serverStrippedCache === undefined) {
      const src = serverSource()
      serverStrippedCache = src === null ? null : stripComments(src)
    }
    return serverStrippedCache
  }

  return {
    root: absRoot,
    readDir,
    readDirNames,
    readText,
    readJson,
    readStripped,
    lineStarts,
    lineOf,
    optsFor,
    countLines,
    walkCode,
    serverSource,
    serverStripped,
  }
}
