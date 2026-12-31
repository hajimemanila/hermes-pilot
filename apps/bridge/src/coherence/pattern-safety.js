/**
 * `forbiddenPatterns` と glob に対する静的 ReDoS 防御・サイズ上限ヘルパー。
 *
 * `.hermes-coherence.json` 由来の正規表現・glob は信頼境界外として扱い、
 * イベントループを長時間ブロックする指数的・高次多項式バックトラックを
 * コンパイル前および走査時に遮断する。
 */

/** `forbiddenPatterns` 配列の最大件数。 */
export const MAX_FORBIDDEN_PATTERNS = 64

/** 1 パターンの最大文字数。 */
export const MAX_PATTERN_LENGTH = 256

/** 正規表現評価時に 1 行へ渡す最大文字数。 */
export const MAX_PATTERN_LINE_LENGTH = 4096

/** ファイル全文の事前チェック（`canPrecheck`）を許可する最大テキスト長。 */
export const MAX_PRECHECK_TEXT_LENGTH = 64 * 1024

/** 1 glob の最大文字数。 */
const MAX_GLOB_LENGTH = 256

/** 1 リスト（`ignoreGlobs` / `files` / `ignore`）の最大 glob 件数。 */
const MAX_GLOBS_PER_LIST = 64

/** 1 glob あたりのワイルドカード最大数。 */
const MAX_GLOB_WILDCARDS = 8

/** グループの最大ネスト深さ。 */
const MAX_GROUP_DEPTH = 8

/** 量指定子 `{m,n}` の最大回数。 */
const MAX_QUANTIFIER_BOUND = 100

/** 1 パターン内の無制限量指定子（`*`, `+`, `{m,}`）の最大数。 */
const MAX_UNBOUNDED_QUANTIFIERS = 6

/** 安全な不成立正規表現（不正・過大な glob のフォールバック）。 */
const NEVER_MATCH_RE = /(?!)/

/** 現在位置から量指定子（`*`, `+`, `?`, `{m}`, `{m,}`, `{m,n}` と遅延 `?`）を読む。 */
function readQuantifier(src, idx) {
  const ch = src[idx]
  if (ch === '*') {
    const next = src[idx + 1] === '?' ? idx + 2 : idx + 1
    return { min: 0, max: Infinity, unbounded: true, next }
  }
  if (ch === '+') {
    const next = src[idx + 1] === '?' ? idx + 2 : idx + 1
    return { min: 1, max: Infinity, unbounded: true, next }
  }
  if (ch === '?') {
    const next = src[idx + 1] === '?' ? idx + 2 : idx + 1
    return { min: 0, max: 1, unbounded: false, next }
  }
  if (ch === '{') {
    const m = /^\{(\d+)(?:,(\d*))?\}/.exec(src.slice(idx))
    if (m) {
      const min = Number.parseInt(m[1], 10)
      const hasComma = m[2] !== undefined
      const max = !hasComma ? min : m[2] === '' ? Infinity : Number.parseInt(m[2], 10)
      const end = idx + m[0].length
      const next = src[end] === '?' ? end + 1 : end
      return { min, max, unbounded: max === Infinity, next }
    }
  }
  return null
}

/** 文字クラス `[...]` の閉じ位置の次インデックスを返す（未閉鎖時は `-1`）。 */
function skipCharClass(src, start) {
  let i = start + 1
  if (i < src.length && src[i] === '^') i += 1
  if (i < src.length && src[i] === ']') i += 1
  while (i < src.length) {
    if (src[i] === '\\') {
      i += 2
      continue
    }
    if (src[i] === ']') return i + 1
    i += 1
  }
  return -1
}

/**
 * ユーザ提供の正規表現文字列を静的に検証し、ReDoS を起こしうる構造を拒否する。
 *
 * 拒否対象:
 *  - 文字数上限（`MAX_PATTERN_LENGTH`）超過
 *  - 後方参照（`\1`–`\9`, `\k<...>`）
 *  - 深いグループネスト（`> MAX_GROUP_DEPTH`）
 *  - 過大な量指定子上限（`> MAX_QUANTIFIER_BOUND`）
 *  - ネストした量指定子（star height > 1）・空文字反復グループ
 *  - 量指定された選択（例: `(a|aa)+`）や量指定された先読み/後読み
 *  - 連続する複数反復量指定子（例: `a+a+`, `.*.*`）および過大な無制限量指定子数
 *
 * @param {string} pattern 正規表現パターン文字列
 * @returns {{ok: boolean, reason?: string, hasQuantifier?: boolean}} 検証結果
 */
export function validateSafeRegex(pattern) {
  const src = String(pattern ?? '')
  if (!src) return { ok: false, reason: 'empty pattern' }
  if (src.length > MAX_PATTERN_LENGTH) {
    return { ok: false, reason: `pattern length exceeds limit (${MAX_PATTERN_LENGTH})` }
  }

  const makeFrame = (isLookaround = false) => ({
    isLookaround,
    hasAlternation: false,
    hasMultiQuantifier: false,
    hasLookaround: false,
    optionalCount: 0,
    branchHasMandatory: false,
    anyBranchNullable: false,
    prevWasMultiQuant: false,
  })

  const stack = [makeFrame(false)]
  let unboundedCount = 0
  let hasQuantifier = false
  let i = 0

  while (i < src.length) {
    const frame = stack[stack.length - 1]
    const ch = src[i]

    if (ch === '\\') {
      if (i + 1 >= src.length) {
        i += 1
        continue
      }
      const esc = src[i + 1]
      if ((esc >= '1' && esc <= '9') || esc === 'k') {
        return { ok: false, reason: 'backreferences are not allowed' }
      }
      if ((esc === 'u' || esc === 'p' || esc === 'P') && src[i + 2] === '{') {
        const close = src.indexOf('}', i + 3)
        i = close === -1 ? i + 2 : close + 1
      } else {
        i += 2
      }
      const q = readQuantifier(src, i)
      if (q) {
        const res = applyQuantifier(frame, q, false, null)
        if (!res.ok) return res
        if (q.unbounded) unboundedCount += 1
        if (unboundedCount > MAX_UNBOUNDED_QUANTIFIERS) {
          return { ok: false, reason: `too many unbounded quantifiers (limit ${MAX_UNBOUNDED_QUANTIFIERS})` }
        }
        hasQuantifier = true
        i = q.next
      } else {
        frame.branchHasMandatory = true
        frame.prevWasMultiQuant = false
      }
      continue
    }

    if (ch === '[') {
      const next = skipCharClass(src, i)
      if (next === -1) {
        // 構文エラーは呼び出し側の `new RegExp` に任せる
        return { ok: true, hasQuantifier }
      }
      i = next
      const q = readQuantifier(src, i)
      if (q) {
        const res = applyQuantifier(frame, q, false, null)
        if (!res.ok) return res
        if (q.unbounded) unboundedCount += 1
        if (unboundedCount > MAX_UNBOUNDED_QUANTIFIERS) {
          return { ok: false, reason: `too many unbounded quantifiers (limit ${MAX_UNBOUNDED_QUANTIFIERS})` }
        }
        hasQuantifier = true
        i = q.next
      } else {
        frame.branchHasMandatory = true
        frame.prevWasMultiQuant = false
      }
      continue
    }

    if (ch === '(') {
      if (stack.length > MAX_GROUP_DEPTH) {
        return { ok: false, reason: `group nesting exceeds limit (${MAX_GROUP_DEPTH})` }
      }
      let isLookaround = false
      let advance = 1
      if (src[i + 1] === '?') {
        const p2 = src[i + 2]
        if (p2 === ':') {
          advance = 3
        } else if (p2 === '=' || p2 === '!') {
          isLookaround = true
          advance = 3
        } else if (p2 === '<') {
          const p3 = src[i + 3]
          if (p3 === '=' || p3 === '!') {
            isLookaround = true
            advance = 4
          } else {
            const close = src.indexOf('>', i + 3)
            advance = close === -1 ? 3 : close - i + 1
          }
        }
      }
      stack.push(makeFrame(isLookaround))
      i += advance
      continue
    }

    if (ch === ')') {
      if (stack.length <= 1) {
        return { ok: true, hasQuantifier }
      }
      const closed = stack.pop()
      if (!closed.branchHasMandatory) closed.anyBranchNullable = true
      const parent = stack[stack.length - 1]
      i += 1
      const q = readQuantifier(src, i)
      if (q) {
        if (closed.isLookaround) {
          return { ok: false, reason: 'quantified lookaround is not allowed' }
        }
        const res = applyQuantifier(parent, q, true, closed)
        if (!res.ok) return res
        if (q.unbounded) unboundedCount += 1
        if (unboundedCount > MAX_UNBOUNDED_QUANTIFIERS) {
          return { ok: false, reason: `too many unbounded quantifiers (limit ${MAX_UNBOUNDED_QUANTIFIERS})` }
        }
        hasQuantifier = true
        i = q.next
      } else {
        if (closed.hasMultiQuantifier) parent.hasMultiQuantifier = true
        if (closed.hasAlternation) parent.hasAlternation = true
        if (closed.isLookaround || closed.hasLookaround) parent.hasLookaround = true
        if (!closed.isLookaround) {
          if (closed.optionalCount > 0) parent.optionalCount += closed.optionalCount
          if (closed.anyBranchNullable) parent.optionalCount += 1
          else parent.branchHasMandatory = true
        }
        parent.prevWasMultiQuant = false
      }
      continue
    }

    if (ch === '|') {
      if (!frame.branchHasMandatory) frame.anyBranchNullable = true
      frame.hasAlternation = true
      frame.branchHasMandatory = false
      frame.prevWasMultiQuant = false
      i += 1
      continue
    }

    if (ch === '^' || ch === '$') {
      frame.prevWasMultiQuant = false
      i += 1
      continue
    }

    // 通常文字または `.`
    i += 1
    const q = readQuantifier(src, i)
    if (q) {
      const res = applyQuantifier(frame, q, false, null)
      if (!res.ok) return res
      if (q.unbounded) unboundedCount += 1
      if (unboundedCount > MAX_UNBOUNDED_QUANTIFIERS) {
        return { ok: false, reason: `too many unbounded quantifiers (limit ${MAX_UNBOUNDED_QUANTIFIERS})` }
      }
      hasQuantifier = true
      i = q.next
    } else {
      frame.branchHasMandatory = true
      frame.prevWasMultiQuant = false
    }
  }

  return { ok: true, hasQuantifier }
}

/** 量指定子 1 件の安全性を判定し、親フレームの状態を更新する。 */
function applyQuantifier(parent, q, isGroup, closed) {
  if (q.min > MAX_QUANTIFIER_BOUND || (Number.isFinite(q.max) && q.max > MAX_QUANTIFIER_BOUND)) {
    return { ok: false, reason: `quantifier bound exceeds limit (${MAX_QUANTIFIER_BOUND})` }
  }
  const isMulti = q.max > 1
  if (isGroup && closed) {
    if (isMulti) {
      if (closed.hasMultiQuantifier) {
        return { ok: false, reason: 'nested quantifiers are not allowed' }
      }
      if (closed.hasAlternation) {
        return { ok: false, reason: 'quantified alternation is not allowed' }
      }
      if (closed.hasLookaround) {
        return { ok: false, reason: 'quantified group with lookaround is not allowed' }
      }
      if (closed.anyBranchNullable || closed.optionalCount >= 2) {
        return { ok: false, reason: 'nullable or ambiguous quantified group is not allowed' }
      }
    }
    if (closed.hasMultiQuantifier) parent.hasMultiQuantifier = true
    if (closed.hasAlternation) parent.hasAlternation = true
    if (closed.hasLookaround) parent.hasLookaround = true
  }

  if (isMulti) {
    if (parent.prevWasMultiQuant) {
      return { ok: false, reason: 'adjacent quantifiers are not allowed' }
    }
    parent.hasMultiQuantifier = true
    parent.prevWasMultiQuant = true
  } else {
    parent.prevWasMultiQuant = false
  }

  if (q.min === 0) parent.optionalCount += 1
  else parent.branchHasMandatory = true
  return { ok: true }
}

/**
 * glob（`*` / `**` / `?`）をリポジトリ相対パスの安全な正規表現へ変換する。
 *
 * - 長さ上限超過・過多ワイルドカード時は不成立正規表現を返す。
 * - 連続した globstar（`**`）を畳み込んでバックトラック爆発を防ぐ。
 *
 * @param {string} glob glob 文字列
 * @returns {RegExp} コンパイル済み正規表現
 */
export function globToRegExp(glob) {
  const raw = String(glob ?? '')
  if (!raw || raw.length > MAX_GLOB_LENGTH) return NEVER_MATCH_RE
  const normalized = raw
    .replace(/\\/g, '/')
    .replace(/\*{3,}/g, '**')
    .replace(/(?:\*\*\/)+/g, '**/')
    .replace(/(?:\/\*\*)+/g, '/**')
    .replace(/(?:\*\*)+/g, '**')

  const wildcardMatches = normalized.match(/\*\*|\*|\?/g)
  if (wildcardMatches && wildcardMatches.length > MAX_GLOB_WILDCARDS) {
    return NEVER_MATCH_RE
  }

  const GS_SLASH = '\0GS_SLASH\0'
  const GS = '\0GS\0'
  const STAR = '\0STAR\0'
  const QMARK = '\0QMARK\0'

  const tokenized = normalized
    .replace(/\*\*\//g, GS_SLASH)
    .replace(/\*\*/g, GS)
    .replace(/\*/g, STAR)
    .replace(/\?/g, QMARK)
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replaceAll(GS_SLASH, '(?:.*/)?')
    .replaceAll(GS, '.*')
    .replaceAll(STAR, '[^/]*')
    .replaceAll(QMARK, '[^/]')

  return new RegExp(`^${tokenized}$`)
}

/** glob 配列に件数上限を掛けてコンパイルする。 */
export function compileGlobList(globs) {
  if (!Array.isArray(globs) || globs.length === 0) return []
  return globs.slice(0, MAX_GLOBS_PER_LIST).map(globToRegExp)
}
