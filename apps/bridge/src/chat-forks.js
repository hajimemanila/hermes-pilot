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

function cleanId(raw) {
  return String(raw ?? '').trim().slice(0, MAX_ID_LEN)
}

function cleanProfile(raw) {
  const s = String(raw ?? '').trim().slice(0, MAX_PROFILE_LEN)
  return s || 'default'
}

function sessionKey(profile, sessionId) {
  return `${cleanProfile(profile)}:${cleanId(sessionId)}`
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
    const sessionId = cleanId(input.sessionId)
    const parentSessionId = cleanId(input.parentSessionId)
    if (!sessionId || !parentSessionId) {
      throw new ApiError('SESSION_REQUIRED', {}, 400)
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
    const existing = readAll().filter((x) => sessionKey(x.profile, x.sessionId) !== key)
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
      const k = sessionKey(f.profile, f.sessionId)
      if (!byKey.has(k)) byKey.set(k, f)
      if (!byId.has(f.sessionId)) byId.set(f.sessionId, f)

      const pk = sessionKey(f.parentProfile, f.parentSessionId)
      childCounts.set(pk, (childCounts.get(pk) ?? 0) + 1)
      childCountsById.set(f.parentSessionId, (childCountsById.get(f.parentSessionId) ?? 0) + 1)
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
    const fork = chatForks.record(body ?? {})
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
