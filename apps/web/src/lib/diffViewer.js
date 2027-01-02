/**
 * Pure unified diff parser, lightweight zero-dependency syntax tokenizer,
 * and inline review comment formatter for the native diff viewer.
 */

const HUNK_RE = /^@@\s+-(\d+)(?:,(\d+))?\s+\+(\d+)(?:,(\d+))?\s+@@(.*)$/

const TOKEN_RE =
  /(\/\/[^\n]*|\/\*[\s\S]*?\*\/|^\s*#[^\n]*|'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`|\b(?:const|let|var|function|return|if|else|for|while|switch|case|break|continue|import|export|from|default|async|await|try|catch|finally|throw|new|class|extends|super|this|typeof|instanceof|in|of|def|elif|pass|with|as|yield|lambda|pub|fn|struct|enum|impl|match|mut|type|interface|true|false|null|undefined|None|True|False)\b|\b\d+(?:\.\d+)?\b)/g

/**
 * Parse a unified git diff patch string into renderable line records.
 *
 * @param {string} rawText Unified diff text
 * @returns {Array<{id: string, kind: 'meta'|'hunk'|'add'|'del'|'ctx', oldLine: number|null, newLine: number|null, sign: string, content: string, raw: string}>}
 */
export function parseUnifiedDiff(rawText) {
  const text = String(rawText ?? '')
  if (!text) return []
  const rawLines = text.split('\n')
  if (rawLines.length > 1 && rawLines[rawLines.length - 1] === '') {
    rawLines.pop()
  }

  const out = []
  let oldLine = null
  let newLine = null
  let inHunk = false

  for (let i = 0; i < rawLines.length; i += 1) {
    const raw = rawLines[i]
    const hunkMatch = HUNK_RE.exec(raw)
    if (hunkMatch) {
      oldLine = Number(hunkMatch[1])
      newLine = Number(hunkMatch[3])
      inHunk = true
      out.push({
        id: `h-${i}`,
        kind: 'hunk',
        oldLine: null,
        newLine: null,
        sign: '',
        content: raw,
        raw,
      })
      continue
    }

    if (
      !inHunk ||
      raw.startsWith('diff --git ') ||
      raw.startsWith('index ') ||
      raw.startsWith('--- ') ||
      raw.startsWith('+++ ') ||
      raw.startsWith('new file mode ') ||
      raw.startsWith('deleted file mode ') ||
      raw.startsWith('similarity index ') ||
      raw.startsWith('rename from ') ||
      raw.startsWith('rename to ') ||
      raw.startsWith('Binary files ') ||
      raw.startsWith('\\ No newline')
    ) {
      out.push({
        id: `m-${i}`,
        kind: 'meta',
        oldLine: null,
        newLine: null,
        sign: '',
        content: raw,
        raw,
      })
      continue
    }

    if (raw.startsWith('+')) {
      const ln = newLine
      if (newLine !== null) newLine += 1
      out.push({
        id: `a-${i}`,
        kind: 'add',
        oldLine: null,
        newLine: ln,
        sign: '+',
        content: raw.slice(1),
        raw,
      })
      continue
    }

    if (raw.startsWith('-')) {
      const ln = oldLine
      if (oldLine !== null) oldLine += 1
      out.push({
        id: `d-${i}`,
        kind: 'del',
        oldLine: ln,
        newLine: null,
        sign: '-',
        content: raw.slice(1),
        raw,
      })
      continue
    }

    const curOld = oldLine
    const curNew = newLine
    if (oldLine !== null) oldLine += 1
    if (newLine !== null) newLine += 1
    out.push({
      id: `c-${i}`,
      kind: 'ctx',
      oldLine: curOld,
      newLine: curNew,
      sign: ' ',
      content: raw.startsWith(' ') ? raw.slice(1) : raw,
      raw,
    })
  }

  return out
}

/**
 * Lightweight zero-dependency syntax tokenizer for a single line of code.
 *
 * @param {string} line Single code line (without leading +/- diff sign)
 * @returns {Array<{type: 'plain'|'comment'|'string'|'keyword'|'number', text: string}>}
 */
export function tokenizeCodeLine(line) {
  const src = String(line ?? '')
  if (!src) return []
  const tokens = []
  let lastIndex = 0
  TOKEN_RE.lastIndex = 0
  let match
  while ((match = TOKEN_RE.exec(src)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({ type: 'plain', text: src.slice(lastIndex, match.index) })
    }
    const tok = match[0]
    let type = 'keyword'
    if (tok.startsWith('//') || tok.startsWith('/*') || /^\s*#/.test(tok)) {
      type = 'comment'
    } else if (tok.startsWith("'") || tok.startsWith('"') || tok.startsWith('`')) {
      type = 'string'
    } else if (/^\d/.test(tok)) {
      type = 'number'
    }
    tokens.push({ type, text: tok })
    lastIndex = match.index + tok.length
  }
  if (lastIndex < src.length) {
    tokens.push({ type: 'plain', text: src.slice(lastIndex) })
  }
  return tokens
}

/**
 * Format a line-anchored inline diff review comment with a structured `file:line` prefix.
 *
 * @param {{file: string, lineNumber: number|string, lineText?: string, note: string}} input
 * @returns {string}
 */
export function formatInlineDiffComment({ file, lineNumber, lineText = '', note }) {
  const safeFile = String(file ?? '').trim()
  const safeLine = lineNumber != null && lineNumber !== '' ? String(lineNumber) : ''
  const prefix = safeFile && safeLine ? `${safeFile}:${safeLine}` : safeFile || safeLine
  const cleanNote = String(note ?? '').trim()
  const snippet = String(lineText ?? '').trim().slice(0, 120)
  if (prefix && snippet) {
    return `${prefix}\n> ${snippet}\n\n${cleanNote}`.slice(0, 2000)
  }
  if (prefix) {
    return `${prefix}: ${cleanNote}`.slice(0, 2000)
  }
  return cleanNote.slice(0, 2000)
}
