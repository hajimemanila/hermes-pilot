/**
 * Per-session chat composer draft persistence in `localStorage`.
 *
 * Stores a bounded JSON map `{ [draftKey]: { text: string, at: number } }` under
 * `HM_STORAGE.CHAT_DRAFTS`, keyed by `storedSid || sid || '__new__'`.
 * Follows the normalization and pruning pattern in `lib/sessionUnread.js`:
 * drops empty/whitespace-only drafts, caps stored entries to `CHAT_DRAFTS_LIMIT`,
 * and ignores corrupt JSON or storage access errors.
 */

import { HM_STORAGE } from '../contracts/storage.js'

/** `localStorage` key for per-session chat drafts. */
export const CHAT_DRAFTS_KEY = HM_STORAGE.CHAT_DRAFTS
/** Draft map key used before a new chat has been assigned a session ID. */
export const NEW_CHAT_DRAFT_KEY = '__new__'
/** Maximum number of session drafts retained (oldest `at` entries are pruned). */
export const CHAT_DRAFTS_LIMIT = 50

/**
 * Derive the normalized draft map key from `storedSid` and `sid`.
 * @param {string|null|undefined} storedSid
 * @param {string|null|undefined} sid
 * @returns {string}
 */
export function draftKeyFor(storedSid, sid) {
  const stored = String(storedSid ?? '').trim()
  if (stored) return stored
  const active = String(sid ?? '').trim()
  if (active) return active
  return NEW_CHAT_DRAFT_KEY
}

/**
 * Normalize a single draft record, returning `null` for invalid or empty entries.
 * Preserves exact `text` (including leading/trailing whitespace) as long as it
 * contains at least one non-whitespace character.
 * @param {{text?: unknown, at?: unknown}|null|undefined} rec
 * @returns {{text: string, at: number}|null}
 */
function normalizeRecord(rec) {
  if (!rec || typeof rec !== 'object') return null
  if (typeof rec.text !== 'string') return null
  if (!rec.text.trim()) return null
  const at = Number(rec.at)
  if (!Number.isFinite(at) || at <= 0) return null
  return { text: rec.text, at: Math.floor(at) }
}

/**
 * Drop invalid/empty drafts and retain at most `limit` most recently updated entries.
 * @param {Record<string, {text: string, at: number}>|null|undefined} map
 * @param {number} [limit]
 * @returns {Record<string, {text: string, at: number}>}
 */
export function pruneChatDrafts(map, limit = CHAT_DRAFTS_LIMIT) {
  const src = map && typeof map === 'object' && !Array.isArray(map) ? map : {}
  const cap = Number.isFinite(Number(limit)) && Number(limit) > 0 ? Math.floor(Number(limit)) : CHAT_DRAFTS_LIMIT
  const rows = []
  for (const [rawKey, rawRec] of Object.entries(src)) {
    const key = String(rawKey ?? '').trim()
    const rec = normalizeRecord(rawRec)
    if (key && rec) rows.push([key, rec])
  }
  rows.sort((a, b) => a[1].at - b[1].at)
  const out = {}
  for (const [key, rec] of rows.slice(-cap)) out[key] = rec
  return out
}

/**
 * Parse a stored drafts map from raw JSON string or object without throwing.
 * @param {string|object|null|undefined} raw
 * @returns {Record<string, {text: string, at: number}>}
 */
export function readChatDrafts(raw) {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return pruneChatDrafts(raw)
  const text = String(raw ?? '').trim()
  if (!text) return {}
  try {
    const parsed = JSON.parse(text)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    return pruneChatDrafts(parsed)
  } catch {
    return {}
  }
}

/**
 * Serialize a drafts map after pruning.
 * @param {Record<string, {text: string, at: number}>} map
 * @returns {string}
 */
export function serializeChatDrafts(map) {
  return JSON.stringify(pruneChatDrafts(map))
}

/**
 * Read the draft text for a session key from `Storage`. Returns `''` on miss or error.
 * @param {Storage|null|undefined} storage
 * @param {string} key
 * @returns {string}
 */
export function getChatDraft(storage, key) {
  const targetKey = String(key ?? '').trim() || NEW_CHAT_DRAFT_KEY
  try {
    if (!storage || typeof storage.getItem !== 'function') return ''
    const map = readChatDrafts(storage.getItem(CHAT_DRAFTS_KEY))
    return map[targetKey]?.text ?? ''
  } catch {
    return ''
  }
}

/**
 * Write or remove a session draft in `Storage`. Never throws on quota or privacy errors.
 * @param {Storage|null|undefined} storage
 * @param {string} key
 * @param {string} text
 * @param {number} [now]
 * @returns {boolean}
 */
export function setChatDraft(storage, key, text, now = Date.now()) {
  const targetKey = String(key ?? '').trim() || NEW_CHAT_DRAFT_KEY
  try {
    if (!storage || typeof storage.getItem !== 'function' || typeof storage.setItem !== 'function') return false
    const map = readChatDrafts(storage.getItem(CHAT_DRAFTS_KEY))
    const value = String(text ?? '')
    if (!value.trim()) {
      if (!Object.prototype.hasOwnProperty.call(map, targetKey)) return true
      delete map[targetKey]
    } else {
      const at = Number.isFinite(Number(now)) && Number(now) > 0 ? Math.floor(Number(now)) : Date.now()
      map[targetKey] = { text: value, at }
    }
    const pruned = pruneChatDrafts(map)
    if (Object.keys(pruned).length === 0) {
      if (typeof storage.removeItem === 'function') storage.removeItem(CHAT_DRAFTS_KEY)
      else storage.setItem(CHAT_DRAFTS_KEY, '{}')
    } else {
      storage.setItem(CHAT_DRAFTS_KEY, JSON.stringify(pruned))
    }
    return true
  } catch {
    return false
  }
}

/**
 * Remove the stored draft for a session key from `Storage`.
 * @param {Storage|null|undefined} storage
 * @param {string} key
 * @returns {boolean}
 */
export function clearChatDraft(storage, key) {
  return setChatDraft(storage, key, '')
}
