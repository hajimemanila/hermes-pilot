import fs from 'node:fs'
import path from 'node:path'
import { ApiError } from './api-errors.js'
import { writeJsonAtomic } from './lib/atomic.js'
import { safeList } from './lib/safe.js'

/**
 * Chat fork lineage metadata store (`chat-forks.json` inside the bridge plugin data directory).
 *
 * Hermes-owned `state.db` is strictly read-only (`transcript.js`), so parent-child
 * branch relationships created by Edit & fork, Regenerate, and Fork from here live
 * exclusively in the bridge's own plugin data directory.
 */

const MAX_FORKS = 500
const MAX_ID_LEN = 128
const MAX_TITLE_LEN = 160
const MAX_PROFILE_LEN = 64
const KINDS = new Set(['edit', 'regenerate', 'fork'])
const INVALID_ID_CHARS_RE = /[\s\x00-\x1f\x7f]/

function cleanId(raw) {
  return String(raw ?? '').trim().slice(0, MAX_ID_LEN)
}

/**
 * Validate a session ID strictly for write operations.
 * Rejects non-strings, empty/whitespace-only strings, IDs exceeding `MAX_ID_LEN`,
 * and IDs containing whitespace or ASCII control characters with HTTP 400.
 *
 * @param {unknown} raw
 * @param {'sessionId'|'parentSessionId'} field
 * @returns {string}
 */
function validateSessionId(raw, field) {
  if (raw === undefined) {
    throw new ApiError('SESSION_REQUIRED', { field }, 400)
  }
  if (typeof raw !== 'string') {
    throw new ApiError('BAD_REQUEST', { field }, 400)
  }
  const trimmed = raw.trim()
  if (!trimmed) {
    throw new ApiError('SESSION_REQUIRED', { field }, 400)
  }
  if (raw.length > MAX_ID_LEN || INVALID_ID_CHARS_RE.test(raw)) {
    throw new ApiError('BAD_REQUEST', { field }, 400)
  }
  return raw
}

function cleanProfile(raw) {
  const s = String(raw ?? '').trim().slice(0, MAX_PROFILE_LEN)
  return s || 'default'
}

function sessionKey(profile, sessionId) {
  return `${cleanProfile(profile)}:${cleanId(sessionId)}`
}

/**
 * Check whether linking `(profile, sessionId) -> (parentProfile, parentSessionId)`
 * would introduce a cycle in the persisted fork lineage.
 * Uses a `visited` set and step cap so pre-existing corrupted cycles never hang.
 *
 * @param {Array<object>} existing Existing fork rows (excluding the node being replaced)
 * @param {string} childKey
 * @param {string} childId
 * @param {string} parentKey
 * @param {string} parentId
 * @returns {boolean}
 */
function createsCycle(existing, childKey, childId, parentKey, parentId) {
  const parentByKey = new Map()
  const parentById = new Map()
  for (const row of existing) {
    if (!row || typeof row !== 'object') continue
    const cid = cleanId(row.sessionId)
    const pid = cleanId(row.parentSessionId)
    if (!cid || !pid) continue
    const ck = sessionKey(row.profile, cid)
    const pk = sessionKey(row.parentProfile ?? row.profile, pid)
    if (!parentByKey.has(ck)) parentByKey.set(ck, { key: pk, id: pid })
    if (!parentById.has(cid)) parentById.set(cid, { key: pk, id: pid })
  }

  const visited = new Set()
  let cur = { key: parentKey, id: parentId }
  let steps = 0
  while (cur && steps <= MAX_FORKS) {
    if (cur.key === childKey || cur.id === childId) return true
    if (visited.has(cur.key)) break
    visited.add(cur.key)
    steps += 1
    cur = parentByKey.get(cur.key) ?? parentById.get(cur.id) ?? null
  }
  return false
}

/**
 * @param {string} dataDir Bridge plugin data directory (`cfg.dataDir`)
 */
export function createChatForksStore(dataDir) {
  const file = path.join(dataDir, 'chat-forks.json')

  function readAll() {
    if (!fs.existsSync(file)) return []
    return safeList('chatForks.readAll', () => {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
      return Array.isArray(raw?.forks) ? raw.forks : []
    })
  }

  function writeAll(forks) {
    writeJsonAtomic(file, { forks: forks.slice(0, MAX_FORKS) })
  }

  function list() {
    return readAll()
  }

  /**
   * Record a parent-child fork relationship.
   * @param {object} input
   * @returns {object} Stored fork record
   */
  function record(input = {}) {
    const sessionId = validateSessionId(input.sessionId, 'sessionId')
    const parentSessionId = validateSessionId(input.parentSessionId, 'parentSessionId')
    if (sessionId === parentSessionId) {
      throw new ApiError('BAD_REQUEST', { reason: 'self_reference' }, 400)
    }
    const profile = cleanProfile(input.profile)
    const parentProfile = cleanProfile(input.parentProfile ?? profile)
    const parentTitle = String(input.parentTitle ?? '').trim().slice(0, MAX_TITLE_LEN)
    const kind = KINDS.has(input.kind) ? input.kind : 'fork'
    const turnCountRaw = Number(input.turnCount)
    const turnCount = Number.isFinite(turnCountRaw) && turnCountRaw >= 0 ? Math.trunc(turnCountRaw) : 0
    const entry = {
      sessionId,
      profile,
      parentSessionId,
      parentProfile,
      parentTitle,
      kind,
      turnCount,
      forkedAt: new Date().toISOString(),
    }
    const key = sessionKey(profile, sessionId)
    const parentKey = sessionKey(parentProfile, parentSessionId)
    const existing = readAll().filter((x) => x && typeof x === 'object' && sessionKey(x.profile, x.sessionId) !== key)
    if (createsCycle(existing, key, sessionId, parentKey, parentSessionId)) {
      throw new ApiError('CONFLICT', { reason: 'fork_cycle' }, 409)
    }
    const next = [entry, ...existing].slice(0, MAX_FORKS)
    writeAll(next)
    return entry
  }

  /**
   * Attach `fork` parent metadata and `forkChildrenCount` to session rows without mutating inputs.
   * @param {Array<object>} sessions
   * @returns {Array<object>}
   */
  function enrichSessions(sessions) {
    if (!Array.isArray(sessions) || !sessions.length) return []
    const all = readAll()
    if (!all.length) return sessions.map((s) => ({ ...s }))

    const byKey = new Map()
    const byId = new Map()
    const childCounts = new Map()
    const childCountsById = new Map()

    for (const f of all) {
      if (!f || typeof f !== 'object') continue
      const fid = cleanId(f.sessionId)
      const pid = cleanId(f.parentSessionId)
      if (!fid || !pid || fid === pid) continue
      const k = sessionKey(f.profile, fid)
      if (!byKey.has(k)) byKey.set(k, f)
      if (!byId.has(fid)) byId.set(fid, f)

      const pk = sessionKey(f.parentProfile ?? f.profile, pid)
      childCounts.set(pk, (childCounts.get(pk) ?? 0) + 1)
      childCountsById.set(pid, (childCountsById.get(pid) ?? 0) + 1)
    }

    return sessions.map((s) => {
      const prof = cleanProfile(s.profile)
      const id = cleanId(s.id)
      const k = sessionKey(prof, id)
      const parent = byKey.get(k) ?? byId.get(id) ?? null
      const children = childCounts.get(k) ?? childCountsById.get(id) ?? 0
      const next = { ...s }
      if (parent) {
        next.fork = {
          parentSessionId: parent.parentSessionId,
          parentProfile: parent.parentProfile,
          parentTitle: parent.parentTitle || '',
          kind: parent.kind,
          forkedAt: parent.forkedAt,
          turnCount: parent.turnCount ?? 0,
        }
      }
      if (children > 0) {
        next.forkChildrenCount = children
      }
      return next
    })
  }

  return { list, record, enrichSessions }
}

/**
 * HTTP handler for `GET /api/sessions/forks` and `POST /api/sessions/forks`.
 */
export async function handleChatForksApi({ req, res, chatForks, auth, cfg, writeAllowed, readJson, sendJson, sendError }) {
  if (req.method === 'GET') {
    return sendJson(res, 200, { ok: true, forks: chatForks.list() })
  }
  if (req.method === 'POST') {
    if (!writeAllowed(cfg.rate.maxWrites, cfg.rate.windowMs)) {
      return sendError(res, 429, 'RATE_LIMITED')
    }
    const body = await readJson(req)
    let fork
    try {
      fork = chatForks.record(body ?? {})
    } catch (err) {
      if (err instanceof ApiError) {
        return sendError(res, err.statusCode, err.code, err.params)
      }
      throw err
    }
    auth.audit({
      kind: 'sessions.fork',
      sessionId: fork.sessionId,
      parentSessionId: fork.parentSessionId,
      forkKind: fork.kind,
    })
    return sendJson(res, 201, { ok: true, fork })
  }
  return sendError(res, 405, 'BAD_REQUEST')
}
