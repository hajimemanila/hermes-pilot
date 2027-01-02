/**
 * Inline spec markdown editor helpers (client-side counterpart to `apps/bridge/src/specs.js`).
 *
 * Pure functions so batch-count validation, size limits, and editability rules can be
 * tested without a DOM and kept aligned with the bridge's `parseSpec` / `writeSpecContent`.
 */

/** Maximum editable markdown payload size (256 KiB, matches `SPEC_CONTENT_MAX` in bridge). */
export const SPEC_CONTENT_MAX = 256 * 1024

/** Editable spec filename pattern (matches `SPEC_FILE_RE` in bridge). */
export const SPEC_FILE_RE = /^SPEC.*\.md$/i

/** Batch ID rule (matches `BATCH_ID_RE` in bridge). */
export const BATCH_ID_RE = /^[A-Za-z][A-Za-z0-9._-]{0,15}$/

/** Batch heading rule (matches `BATCH_HEADING_RE` in bridge). */
export const BATCH_HEADING_RE = /^###\s+(?:Batch\s+)?([A-Za-z][A-Za-z0-9._-]{0,15})(?:\s*[:\uFF1A]\s*|\s+[—–-]\s+)(.+?)\s*$/

const TITLE_RE = /^#\s+(.+?)\s*$/

/**
 * Extract basename from a POSIX or Windows-style relative path.
 * @param {string} relPath
 * @returns {string}
 */
function basenameOf(relPath) {
  const s = String(relPath ?? '').trim()
  if (!s) return ''
  const parts = s.split(/[\\/]/)
  return parts[parts.length - 1] ?? ''
}

/**
 * Compute UTF-8 byte length of a string in both browser and Node environments.
 * @param {string} text
 * @returns {number}
 */
function utf8ByteLength(text) {
  const s = String(text ?? '')
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(s).length
  }
  return s.length
}

/**
 * Parse live draft metadata (title, unique batch headings, byte count, limit check).
 * Mirrors `parseSpec()` in `apps/bridge/src/specs.js` so the live badge matches server save.
 *
 * @param {string} text Markdown draft
 * @returns {{title: string, batchCount: number, batches: Array<{id: string, title: string}>, bytes: number, overLimit: boolean}}
 */
export function parseSpecDraft(text) {
  const raw = String(text ?? '')
  const lines = raw.split(/\r?\n/)
  let title = ''
  for (const line of lines) {
    const m = TITLE_RE.exec(line)
    if (m) {
      title = m[1].trim()
      break
    }
  }

  const seen = new Set()
  const batches = []
  for (const line of lines) {
    const m = BATCH_HEADING_RE.exec(line)
    if (!m || !BATCH_ID_RE.test(m[1])) continue
    if (seen.has(m[1])) continue
    seen.add(m[1])
    batches.push({ id: m[1], title: m[2].trim() })
  }

  const bytes = utf8ByteLength(raw)
  return {
    title,
    batchCount: batches.length,
    batches,
    bytes,
    overLimit: bytes > SPEC_CONTENT_MAX,
  }
}

/**
 * Determine whether a loaded spec can be edited inline.
 *
 * @param {object|null} data Response from `GET /api/specs/content`
 * @param {string|null} path Fallback relative spec path
 * @param {boolean} [alreadyArchived=false] Local archived override
 * @returns {{editable: boolean, showEditButton: boolean, reason: 'loading'|'archived'|'notSpec'|'truncated'|null}}
 */
export function getSpecEditability(data, path, alreadyArchived = false) {
  const rel = String(data?.path ?? path ?? '').trim()
  const isSpecFile = SPEC_FILE_RE.test(basenameOf(rel))
  if (alreadyArchived || data?.archived === true) {
    return { editable: false, showEditButton: false, reason: 'archived' }
  }
  if (!isSpecFile) {
    return { editable: false, showEditButton: false, reason: 'notSpec' }
  }
  if (!data || typeof data.markdown !== 'string') {
    return { editable: false, showEditButton: true, reason: 'loading' }
  }
  if (data.truncated) {
    return { editable: false, showEditButton: true, reason: 'truncated' }
  }
  return { editable: true, showEditButton: true, reason: null }
}
