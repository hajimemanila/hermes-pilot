/**
 * Bridge Web Push notification watcher on the shared `board-tick.js` stream.
 *
 * Strictly subscribes to `boardTick` (never opens `kanban.db` directly and never owns a timer).
 * - First startup establishes a baseline without sending notifications for historical tasks.
 * - Persists per-task and per-pipeline deduplication state atomically (`0o600`) so restarts
 *   never re-send delivered alerts.
 * - Emits push alerts for:
 *   1. Approval gates: non-review task enters `blocked` -> `/#inbox:<id>`
 *   2. Review readiness: `[review]` task enters `done` or `blocked` -> `/#review:<id>`
 *   3. Pipeline convergence / failure: Spec group or board wave converges from active to 0 open
 *      tasks, or a non-review task enters `failed` -> `/#chat`
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { writeJsonAtomic } from './lib/atomic.js'
import { parseReviewLine } from './review.js'
import { isReviewBody, specRelFromBody } from './pipeline-watcher.js'

const OPEN_STATUSES = new Set(['running', 'ready', 'todo'])
const REPORTED_PIPELINES_MAX = 200

function pushDirFor(cfg = {}) {
  return (
    cfg.pushDir ??
    path.join(
      cfg.pluginDataDir ?? path.join(cfg.dataDir ?? '.', 'push-data'),
      'push',
    )
  )
}

function oneLine(text, max = 90) {
  const s = String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim()
  return s.length > max ? `${s.slice(0, max - 1)}…` : s
}

function waveFingerprint(rows) {
  const ids = rows
    .map((r) => `${r.id}:${r.status ?? ''}`)
    .sort()
  return crypto.createHash('sha1').update(ids.join('|')).digest('hex').slice(0, 12)
}

/**
 * Create the Web Push notification watcher subscribed to `boardTick`.
 *
 * @param {object} cfg Bridge config
 * @param {{
 *   push: { notifyAll: Function, isCategoryEnabled?: Function },
 *   boardTick?: { subscribe: Function, latest: Function },
 *   snapshot?: () => object|null,
 *   now?: () => number,
 *   logger?: object,
 * }} opts
 */
export function createPushWatcher(cfg = {}, opts = {}) {
  const now = typeof opts.now === 'function' ? opts.now : () => Date.now()
  const log = opts.logger ?? console
  const push = opts.push
  const dir = pushDirFor(cfg)
  const statePath = path.join(dir, 'watcher-state.json')

  const takeSnapshot =
    typeof opts.snapshot === 'function'
      ? opts.snapshot
      : opts.boardTick && typeof opts.boardTick.latest === 'function'
        ? () => opts.boardTick.latest()
        : null

  let detach = null
  let running = false
  let ticks = 0
  let lastError = null

  function readState() {
    try {
      const parsed = JSON.parse(fs.readFileSync(statePath, 'utf8'))
      if (!parsed || typeof parsed !== 'object') return null
      if (!parsed.tasks || typeof parsed.tasks !== 'object' || Array.isArray(parsed.tasks)) return null
      return {
        version: 1,
        tasks: parsed.tasks,
        activeGroups: parsed.activeGroups && typeof parsed.activeGroups === 'object' ? parsed.activeGroups : {},
        reportedPipelines: Array.isArray(parsed.reportedPipelines) ? parsed.reportedPipelines : [],
        updatedAt: parsed.updatedAt ?? null,
      }
    } catch {
      return null
    }
  }

  function writeState(state) {
    fs.mkdirSync(path.dirname(statePath), { recursive: true, mode: 0o700 })
    writeJsonAtomic(statePath, state, { mode: 0o600, newline: true })
  }

  function waitingBadgeCount(rows) {
    let count = 0
    for (const row of rows) {
      if (String(row?.status ?? '') === 'blocked') count += 1
    }
    return count
  }

  /**
   * Process one board snapshot. Can be called directly in tests.
   *
   * @param {object|null} [snapshot]
   */
  async function tick(snapshot) {
    ticks += 1
    const snap = snapshot ?? (takeSnapshot ? takeSnapshot() : null)
    const stored = readState()
    const baseline = stored === null
    const state = stored ?? {
      version: 1,
      tasks: {},
      activeGroups: {},
      reportedPipelines: [],
      updatedAt: new Date(now()).toISOString(),
    }

    if (!snap) return { baseline, seen: 0, alerts: [], skipped: 'no-snapshot' }

    const rows = Array.isArray(snap.rows) ? snap.rows : []
    const changes = Array.isArray(snap.changes) ? snap.changes : []
    const at = new Date(now()).toISOString()
    const badge = waitingBadgeCount(rows)
    const liveIds = new Set()
    const rowById = new Map()
    const prevStatusById = new Map()
    const queued = []
    let dirty = baseline

    // 1. Update tracked task states (baseline records current state without emitting alerts)
    for (const row of rows) {
      const id = String(row?.id ?? '')
      if (!id) continue
      liveIds.add(id)
      rowById.set(id, row)
      const status = String(row.status ?? '')
      const prev = state.tasks[id]
      if (!prev) {
        state.tasks[id] = {
          board: row.board ?? 'default',
          status,
          updatedAt: at,
          reportedBlockedAt: status === 'blocked' ? at : null,
          reportedDoneAt: status === 'done' ? at : null,
          reportedFailedAt: status === 'failed' ? at : null,
        }
        dirty = true
        // If we are past baseline and a brand-new task arrives already blocked or failed, allow alerting
        if (!baseline && (status === 'blocked' || status === 'failed')) {
          prevStatusById.set(id, '')
          state.tasks[id].reportedBlockedAt = null
          state.tasks[id].reportedFailedAt = null
        }
        continue
      }
      prevStatusById.set(id, String(prev.status ?? ''))
      if (prev.status !== status) {
        prev.status = status
        prev.updatedAt = at
        dirty = true
      }
      if (prev.board !== (row.board ?? 'default')) {
        prev.board = row.board ?? 'default'
        dirty = true
      }
    }

    // 2. Evaluate task-level transitions from snapshot.changes
    for (const change of changes) {
      const id = String(change?.id ?? '')
      const row = rowById.get(id)
      if (!row) continue
      const entry = state.tasks[id]
      if (!entry) continue

      const to = String(change.to ?? row.status ?? '')
      const from = change.kind === 'new' ? String(prevStatusById.get(id) ?? '') : String(change.from ?? '')
      const isReview = Boolean(parseReviewLine(row.body)) || isReviewBody(row.body)
      const board = String(row.board ?? 'default')
      const title = oneLine(row.title || id, 70)

      if (!baseline && from !== to) {
        if (isReview) {
          if (to === 'blocked' && !entry.reportedBlockedAt) {
            queued.push({
              category: 'reviews',
              payload: {
                type: 'review',
                title: `Review ready: ${title}`,
                body: `Board: ${board}`,
                url: `/#review:${encodeURIComponent(id)}`,
                tag: `review-blocked:${id}`,
                badge,
              },
            })
            entry.reportedBlockedAt = at
            dirty = true
          } else if (to === 'done' && !entry.reportedDoneAt) {
            queued.push({
              category: 'reviews',
              payload: {
                type: 'review',
                title: `Review finished: ${title}`,
                body: `Board: ${board}`,
                url: `/#review:${encodeURIComponent(id)}`,
                tag: `review-done:${id}`,
                badge,
              },
            })
            entry.reportedDoneAt = at
            dirty = true
          }
        } else {
          if (to === 'blocked' && !entry.reportedBlockedAt) {
            queued.push({
              category: 'approvals',
              payload: {
                type: 'approval',
                title: `Approval needed: ${title}`,
                body: `Board: ${board}`,
                url: `/#inbox:${encodeURIComponent(id)}`,
                tag: `approval:${id}`,
                badge,
              },
            })
            entry.reportedBlockedAt = at
            dirty = true
          } else if (to === 'failed' && !entry.reportedFailedAt) {
            queued.push({
              category: 'pipelines',
              payload: {
                type: 'pipeline',
                title: `Task failed: ${title}`,
                body: `Board: ${board}`,
                url: '/#chat',
                tag: `failed:${id}`,
                badge,
              },
            })
            entry.reportedFailedAt = at
            dirty = true
          }
        }
      }

      if (to !== 'blocked' && entry.reportedBlockedAt) {
        entry.reportedBlockedAt = null
        dirty = true
      }
      if (to !== 'done' && entry.reportedDoneAt) {
        entry.reportedDoneAt = null
        dirty = true
      }
      if (to !== 'failed' && entry.reportedFailedAt) {
        entry.reportedFailedAt = null
        dirty = true
      }
    }

    // 3. Evaluate pipeline group convergence (Spec runs & board waves for non-review tasks)
    const groups = new Map()
    for (const row of rows) {
      if (Boolean(parseReviewLine(row.body)) || isReviewBody(row.body)) continue
      const board = String(row.board ?? 'default')
      const specRel = specRelFromBody(row.body)
      const groupKey = specRel ? `spec:${board}:${specRel}` : `wave:${board}`
      const label = specRel ? path.basename(specRel) : board
      let g = groups.get(groupKey)
      if (!g) {
        g = { key: groupKey, board, label, rows: [], open: 0, done: 0, blocked: 0, failed: 0 }
        groups.set(groupKey, g)
      }
      g.rows.push(row)
      const st = String(row.status ?? '')
      if (OPEN_STATUSES.has(st)) g.open += 1
      else if (st === 'done') g.done += 1
      else if (st === 'blocked') g.blocked += 1
      else if (st === 'failed') g.failed += 1
    }

    const reportedSet = new Set(state.reportedPipelines)
    for (const [groupKey, g] of groups) {
      const wasActive = Boolean(state.activeGroups[groupKey])
      if (g.open > 0) {
        if (!wasActive) {
          state.activeGroups[groupKey] = { startedAt: at, board: g.board, label: g.label }
          dirty = true
        }
        continue
      }
      if (wasActive) {
        delete state.activeGroups[groupKey]
        dirty = true
        if (!baseline && (g.done > 0 || g.blocked > 0 || g.failed > 0)) {
          const dedupKey = `${groupKey}:${waveFingerprint(g.rows)}`
          if (!reportedSet.has(dedupKey)) {
            reportedSet.add(dedupKey)
            state.reportedPipelines.push(dedupKey)
            if (state.reportedPipelines.length > REPORTED_PIPELINES_MAX) {
              state.reportedPipelines = state.reportedPipelines.slice(-REPORTED_PIPELINES_MAX)
            }
            const halted = g.blocked > 0 || g.failed > 0
            const summary = halted
              ? `${g.done} done, ${g.blocked} blocked${g.failed ? `, ${g.failed} failed` : ''}`
              : `${g.done}/${g.rows.length} tasks done`
            queued.push({
              category: 'pipelines',
              payload: {
                type: 'pipeline',
                title: halted ? `Pipeline halted: ${oneLine(g.label, 50)}` : `Pipeline complete: ${oneLine(g.label, 50)}`,
                body: `${g.board} · ${summary}`,
                url: '/#chat',
                tag: `pipeline:${groupKey}`,
                badge,
              },
            })
            dirty = true
          }
        }
      }
    }

    // Prune tasks that disappeared from the board
    for (const id of Object.keys(state.tasks)) {
      if (!liveIds.has(id)) {
        delete state.tasks[id]
        dirty = true
      }
    }

    if (dirty) {
      state.updatedAt = at
      writeState(state)
    }

    const alerts = []
    if (push && typeof push.notifyAll === 'function') {
      for (const item of queued) {
        try {
          const res = await push.notifyAll(item.payload, { category: item.category })
          alerts.push({ category: item.category, payload: item.payload, result: res })
        } catch (err) {
          lastError = String(err?.message ?? err)
          log.warn?.(`[push-watcher] notify failed: ${lastError}`)
        }
      }
    }

    return { baseline, seen: rows.length, alerts }
  }

  async function safeTick(snapshot) {
    if (running) return null
    running = true
    try {
      const r = await tick(snapshot)
      lastError = null
      return r
    } catch (err) {
      lastError = String(err?.message ?? err)
      log.warn?.(`[push-watcher] ${lastError}`)
      return null
    } finally {
      running = false
    }
  }

  function attach() {
    if (detach) return
    const bt = opts.boardTick
    if (!bt || typeof bt.subscribe !== 'function') return
    detach = bt.subscribe((snapshot) => safeTick(snapshot))
  }

  function start() {
    attach()
    if (!detach && takeSnapshot) void safeTick()
  }

  function stop() {
    if (!detach) return
    detach()
    detach = null
  }

  attach()

  return {
    statePath,
    tick,
    start,
    stop,
    status: () => ({ running: Boolean(detach), ticks, lastError, statePath }),
  }
}
