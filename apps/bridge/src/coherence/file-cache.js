import fs from 'node:fs'
import path from 'node:path'
import { MAX_PATTERN_LINE_LENGTH, MAX_PRECHECK_TEXT_LENGTH } from './pattern-safety.js'

/** 負債マーカー（Layer 1 の `debt-spike`）。 */
const DEBT_RE = /\b(TODO|FIXME|HACK|XXX)\b/g

/** ソースファイル読み込みの上限（2 MiB。`readTextAsync` と同一）。 */
const MAX_SOURCE_BYTES = 2 * 1024 * 1024

/**
 * ソースファイル単位のメトリクスキャッシュ
 * （解決済み絶対パス → `{ mtimeMs, size, rel, patternSig, lines, debt, patternHits }`）。
 * `specs.js` の `specParseCache` と同じメタデータ検証パターンで未変更ファイルの再読込・再走査を省く。
 */
const fileMetricCache = new Map()

/** テスト・明示的無効化用: ファイルメトリクスキャッシュを空にする（パス指定で 1 件のみ削除可）。 */
export function clearCoherenceCache(absPath = null) {
  if (absPath) fileMetricCache.delete(path.resolve(String(absPath)))
  else fileMetricCache.clear()
}

/** 行数（末尾の改行は数えない）。 */
function countLines(text) {
  if (!text) return 0
  let count = 1
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) count += 1
  }
  return text.charCodeAt(text.length - 1) === 10 ? count - 1 : count
}

/** 有効な `compiledPatterns` 配列からキャッシュ検証用の正規化署名を作る。 */
export function patternRulesSignature(compiledPatterns) {
  if (!compiledPatterns || compiledPatterns.length === 0) return ''
  return JSON.stringify(
    compiledPatterns.map((rule) => [
      rule.pattern,
      rule.globs ? rule.globs.map((g) => g.source) : null,
      rule.except ? rule.except.map((g) => g.source) : null,
    ]),
  )
}

/** テキストに対してコンパイル済み禁止パターンを評価し、各ルールの初回一致行番号を返す。 */
function matchCompiledPatterns(text, rel, compiledPatterns) {
  const hits = []
  let splitLines = null
  for (let ruleIdx = 0; ruleIdx < compiledPatterns.length; ruleIdx += 1) {
    const rule = compiledPatterns[ruleIdx]
    if (rule.globs && !rule.globs.some((g) => g.test(rel))) continue
    if (rule.except && rule.except.some((g) => g.test(rel))) continue
    if (rule.canPrecheck && text.length <= MAX_PRECHECK_TEXT_LENGTH && !rule.re.test(text)) continue
    if (splitLines === null) splitLines = text.split('\n')
    for (let i = 0; i < splitLines.length; i += 1) {
      const rawLine = splitLines[i]
      const line = rawLine.length > MAX_PATTERN_LINE_LENGTH ? rawLine.slice(0, MAX_PATTERN_LINE_LENGTH) : rawLine
      if (rule.re.test(line)) {
        hits.push({ ruleIdx, line: i + 1 })
        break
      }
    }
  }
  return hits
}

/**
 * ソースファイルの行数・負債マーカー数・禁止パターン一致をキャッシュ付き非同期で取得する。
 *
 * - `stat` / `readFile` の一時エラーはキャッシュしない（次回走査で再試行する）。
 * - 2 MiB 超・非通常ファイルは `readTextAsync` と同じく `null` を返す。
 * - キャッシュヒット時は `readFile`・行数計測・正規表現走査をすべてスキップする。
 *
 * @param {string} abs ファイルの絶対パス
 * @param {{rel: string, compiledPatterns?: Array<object>, patternSig?: string, checkPatterns?: boolean, maxBytes?: number}} opts 走査条件
 * @returns {Promise<{lines: number, debt: number, patternHits: Array<{ruleIdx: number, line: number}>|null}|null>}
 */
export async function scanSourceFileAsync(abs, opts) {
  const key = path.resolve(String(abs))
  const maxBytes = opts.maxBytes ?? MAX_SOURCE_BYTES
  const st = await fs.promises.stat(key).catch(() => null)
  if (!st || !st.isFile() || st.size > maxBytes) {
    fileMetricCache.delete(key)
    return null
  }
  const mtimeMs = Number(st.mtimeMs)
  const size = Number(st.size)
  const checkPatterns = opts.checkPatterns !== false
  const rel = opts.rel
  const patternSig = checkPatterns ? (opts.patternSig ?? '') : null

  const hit = fileMetricCache.get(key)
  if (
    hit &&
    hit.mtimeMs === mtimeMs &&
    hit.size === size &&
    (!checkPatterns || (hit.patternSig === patternSig && hit.rel === rel))
  ) {
    return hit
  }

  const text = await fs.promises.readFile(key, 'utf8').catch(() => null)
  if (text === null) return null

  const lines = countLines(text)
  const debtMatches = text.match(DEBT_RE)
  const debt = debtMatches ? debtMatches.length : 0
  const patternHits = checkPatterns
    ? (opts.compiledPatterns?.length ? matchCompiledPatterns(text, rel, opts.compiledPatterns) : [])
    : null

  const entry = { mtimeMs, size, rel, patternSig, lines, debt, patternHits }
  fileMetricCache.set(key, entry)
  return entry
}

/**
 * 走査した `repoRoot` 配下のうち、今回の走査に現れなかった（削除・除外された）キャッシュを掃除する。
 *
 * @param {string} repoRoot リポジトリの解決済み絶対パス
 * @param {Set<string>} seenAbs 今回の走査で観測した解決済み絶対パスの集合
 */
export function pruneCoherenceCache(repoRoot, seenAbs) {
  const root = path.resolve(String(repoRoot))
  const prefix = root.endsWith(path.sep) ? root : root + path.sep
  for (const key of fileMetricCache.keys()) {
    if (key.startsWith(prefix) && !seenAbs.has(key)) {
      fileMetricCache.delete(key)
    }
  }
}
