/**
 * Pure logic for fork-and-replay chat recovery (Edit & fork, Regenerate, Fork from here).
 *
 * Works on existing Hermes gateways using only `session.create`, `session.interrupt`,
 * and `prompt.submit`. Context replay payloads are bounded by a configurable character
 * budget and summarize/truncate older tool output cleanly.
 */

export const DEFAULT_REPLAY_CHAR_BUDGET = 12_000
export const DEFAULT_TOOL_CHAR_BUDGET = 240
const MAX_FORK_TITLE = 60

/**
 * Resolve the index of the target bubble in `blocks`.
 * Prefers `menu.blockIndex` when valid, falling back to `mid` or `role + text`.
 *
 * @param {Array<object>} blocks
 * @param {object|null|undefined} menu
 * @returns {number}
 */
export function findBlockIndex(blocks, menu) {
  if (!Array.isArray(blocks) || !blocks.length || !menu) return -1
  const idx = menu.blockIndex
  if (Number.isInteger(idx) && idx >= 0 && idx < blocks.length) {
    const b = blocks[idx]
    if (!menu.role || b?.role === menu.role) return idx
  }
  if (menu.mid != null && menu.mid !== '') {
    const byMid = blocks.findIndex((b) => b?.mid != null && String(b.mid) === String(menu.mid))
    if (byMid !== -1) return byMid
  }
  const text = String(menu.text ?? '')
  for (let i = blocks.length - 1; i >= 0; i -= 1) {
    const b = blocks[i]
    if (b?.role === menu.role && String(b?.text ?? '') === text) return i
  }
  return -1
}

/**
 * Find the nearest preceding user message before `assistantIndex`.
 *
 * @param {Array<object>} blocks
 * @param {number} assistantIndex
 * @returns {number}
 */
export function findPrecedingUserIndex(blocks, assistantIndex) {
  if (!Array.isArray(blocks) || !Number.isInteger(assistantIndex) || assistantIndex <= 0) return -1
  const start = Math.min(assistantIndex - 1, blocks.length - 1)
  for (let i = start; i >= 0; i -= 1) {
    const b = blocks[i]
    if (b?.role === 'user' && String(b.text ?? '').trim()) return i
  }
  return -1
}

/**
 * Keep only real conversation blocks (user/assistant) with clean copies for the forked timeline.
 * @param {Array<object>} list
 * @returns {Array<object>}
 */
function sanitizeRetained(list) {
  return list
    .filter((b) => b && (b.role === 'user' || b.role === 'assistant'))
    .map((b) => ({
      role: b.role,
      text: String(b.text ?? ''),
      at: b.at ?? Date.now(),
      ...(Array.isArray(b.tools) && b.tools.length ? { tools: b.tools } : {}),
      ...(b.mid != null ? { mid: b.mid } : {}),
    }))
    .filter((b) => b.text.trim().length > 0 || (b.tools && b.tools.length > 0))
}

/**
 * Slice conversation turns for a recovery mode.
 *
 * - `edit`: retains turns strictly before the edited user message; returns original prompt text.
 * - `regenerate`: retains turns strictly before the preceding user message; returns that user prompt.
 * - `fork`: retains turns up to and including the selected message; no immediate prompt.
 *
 * @param {Array<object>} blocks
 * @param {number} targetIndex
 * @param {'edit'|'regenerate'|'fork'} mode
 * @returns {{ ok: boolean, retained: Array<object>, promptText: string, anchorIndex: number }}
 */
export function sliceRetainedBlocks(blocks, targetIndex, mode) {
  if (!Array.isArray(blocks) || !Number.isInteger(targetIndex) || targetIndex < 0 || targetIndex >= blocks.length) {
    return { ok: false, retained: [], promptText: '', anchorIndex: -1 }
  }
  const target = blocks[targetIndex]
  if (mode === 'edit') {
    if (target?.role !== 'user') return { ok: false, retained: [], promptText: '', anchorIndex: -1 }
    return {
      ok: true,
      retained: sanitizeRetained(blocks.slice(0, targetIndex)),
      promptText: String(target.text ?? ''),
      anchorIndex: targetIndex,
    }
  }
  if (mode === 'regenerate') {
    if (target?.role !== 'assistant') return { ok: false, retained: [], promptText: '', anchorIndex: -1 }
    const userIdx = findPrecedingUserIndex(blocks, targetIndex)
    if (userIdx === -1) return { ok: false, retained: [], promptText: '', anchorIndex: -1 }
    return {
      ok: true,
      retained: sanitizeRetained(blocks.slice(0, userIdx)),
      promptText: String(blocks[userIdx].text ?? ''),
      anchorIndex: userIdx,
    }
  }
  return {
    ok: true,
    retained: sanitizeRetained(blocks.slice(0, targetIndex + 1)),
    promptText: '',
    anchorIndex: targetIndex,
  }
}

/**
 * Summarize/truncate tool executions attached to an assistant turn so replay payloads
 * stay compact and readable.
 *
 * @param {Array<object>|undefined} tools
 * @param {number} [maxToolChars]
 * @returns {string}
 */
export function summarizeToolRows(tools, maxToolChars = DEFAULT_TOOL_CHAR_BUDGET) {
  if (!Array.isArray(tools) || !tools.length) return ''
  const budget = Math.max(40, Number(maxToolChars) || DEFAULT_TOOL_CHAR_BUDGET)
  const parts = tools.map((row) => {
    const name = String(row?.name ?? 'tool').trim() || 'tool'
    const detail = String(row?.detail ?? row?.full ?? '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 60)
    return detail ? `${name}(${detail})` : name
  })
  const joined = `[Tools: ${parts.join(', ')}]`
  if (joined.length <= budget) return joined
  const namesOnly = `[Tools (${tools.length}): ${tools.map((r) => String(r?.name ?? 'tool')).join(', ')}]`
  if (namesOnly.length <= budget) return namesOnly
  return `${namesOnly.slice(0, Math.max(20, budget - 2))}…]`
}

function truncateText(text, limit) {
  const s = String(text ?? '').trim()
  if (s.length <= limit) return s
  if (limit <= 20) return s.slice(0, Math.max(0, limit))
  return `${s.slice(0, limit - 12).trimEnd()}… [truncated]`
}

function formatTurn(block, { toolBudget, turnBudget }) {
  const roleLabel = block.role === 'user' ? 'User' : 'Assistant'
  const toolSummary = block.role === 'assistant' ? summarizeToolRows(block.tools, toolBudget) : ''
  const rawBody = String(block.text ?? '').trim()
  const bodyBudget = Math.max(60, turnBudget - (toolSummary ? toolSummary.length + 1 : 0) - roleLabel.length - 2)
  const body = truncateText(rawBody, bodyBudget)
  const lines = []
  if (toolSummary) lines.push(toolSummary)
  if (body) lines.push(body)
  return `${roleLabel}: ${lines.join('\n')}`
}

/**
 * Build a budgeted context replay prompt for `prompt.submit`.
 *
 * - If there are no retained turns, returns `nextPrompt` directly (no wrapper overhead).
 * - Otherwise prepends prior turns up to `maxChars`, keeping the newest turns and
 *   truncating/summarizing older tool output first, then omitting oldest turns with a
 *   concise marker if still over budget.
 *
 * @param {object} opts
 * @param {Array<object>} opts.retainedBlocks
 * @param {string} opts.nextPrompt
 * @param {number} [opts.maxChars]
 * @param {number} [opts.maxToolChars]
 * @returns {string}
 */
export function buildForkReplayPrompt({
  retainedBlocks = [],
  nextPrompt = '',
  maxChars = DEFAULT_REPLAY_CHAR_BUDGET,
  maxToolChars = DEFAULT_TOOL_CHAR_BUDGET,
} = {}) {
  const prompt = String(nextPrompt ?? '').trim()
  const retained = sanitizeRetained(retainedBlocks)
  if (!retained.length) return prompt

  const budget = Math.max(400, Number(maxChars) || DEFAULT_REPLAY_CHAR_BUDGET)
  const header = 'Continuing from a forked conversation branch. Prior conversation context:\n\n'
  const footer = prompt ? `\n\n---\nNow respond to this user message:\n${prompt}` : ''
  const overhead = header.length + footer.length
  const available = budget - overhead

  if (available <= 80) {
    return prompt || truncateText(header, budget)
  }

  // Build turns from newest to oldest so recent context is always preserved.
  const turnCap = Math.max(240, Math.floor(available * 0.6))
  const chosen = []
  let used = 0
  let omitted = 0

  for (let i = retained.length - 1; i >= 0; i -= 1) {
    const isOlder = i < retained.length - 4
    const toolBudget = isOlder ? Math.min(80, maxToolChars) : maxToolChars
    const formatted = formatTurn(retained[i], { toolBudget, turnBudget: turnCap })
    const sepLen = chosen.length ? 2 : 0
    const reserveOmitted = i > 0 ? 64 : 0
    if (used + sepLen + formatted.length + reserveOmitted <= available) {
      chosen.push(formatted)
      used += sepLen + formatted.length
    } else if (!chosen.length) {
      const clipped = truncateText(formatted, Math.max(60, available - reserveOmitted))
      chosen.push(clipped)
      used += clipped.length
    } else {
      omitted = i + 1
      break
    }
  }

  chosen.reverse()
  const omittedLine = omitted > 0 ? `[... ${omitted} earlier turn${omitted === 1 ? '' : 's'} omitted to fit context budget ...]\n\n` : ''
  const combined = `${header}${omittedLine}${chosen.join('\n\n')}${footer}`
  return combined.length <= budget ? combined : combined.slice(0, budget)
}

/**
 * Determine whether a fork target profile is available (including from read-only sessions).
 *
 * @param {object} opts
 * @param {object|null} opts.readonly
 * @param {string|null|undefined} opts.profile
 * @param {string|null|undefined} opts.pilotDefault
 * @param {Array<string>} [opts.profiles]
 * @returns {{ canFork: boolean, targetProfile: string|null }}
 */
export function resolveForkTargetProfile({ readonly, profile, pilotDefault, profiles = [] } = {}) {
  const validList = Array.isArray(profiles) ? profiles.filter((p) => typeof p === 'string' && p.trim()) : []
  const candidates = readonly
    ? [readonly.profile, profile, pilotDefault, validList[0]]
    : [profile, pilotDefault, validList[0], 'default']
  for (const cand of candidates) {
    const clean = typeof cand === 'string' ? cand.trim() : ''
    if (!clean) continue
    // If a non-empty profile list is known for a read-only session, ensure the chosen profile exists or is default/pilotDefault.
    if (readonly && validList.length && !validList.includes(clean) && clean !== 'default' && clean !== pilotDefault) {
      continue
    }
    return { canFork: true, targetProfile: clean }
  }
  return { canFork: false, targetProfile: null }
}

/**
 * Determine which recovery actions are visible for a given bubble menu context.
 */
export function recoveryActionsForMenu({ menu, blocks, readonly, profile, pilotDefault, profiles = [] } = {}) {
  const blockIndex = findBlockIndex(blocks, menu)
  const { canFork, targetProfile } = resolveForkTargetProfile({ readonly, profile, pilotDefault, profiles })
  const hasBlock = blockIndex !== -1
  if (readonly) {
    return {
      blockIndex,
      precedingUserIndex: -1,
      canFork: hasBlock && canFork,
      targetProfile,
      showEditFork: false,
      showRegenerate: false,
      showForkHere: hasBlock && canFork,
    }
  }
  const isUser = menu?.role === 'user'
  const isAssistant = menu?.role === 'assistant'
  const precedingUserIndex = isAssistant && hasBlock ? findPrecedingUserIndex(blocks, blockIndex) : -1
  return {
    blockIndex,
    precedingUserIndex,
    canFork: hasBlock && canFork,
    targetProfile,
    showEditFork: hasBlock && isUser && canFork,
    showRegenerate: hasBlock && isAssistant && precedingUserIndex !== -1 && canFork,
    showForkHere: hasBlock && (isUser || isAssistant) && canFork,
  }
}

/**
 * Format a concise forked session title without duplicating the `Fork:` prefix.
 *
 * @param {string|null|undefined} sourceTitle
 * @param {string|null|undefined} fallbackText
 * @returns {string}
 */
export function buildForkTitle(sourceTitle, fallbackText = '') {
  const raw = String(sourceTitle ?? '').trim() || String(fallbackText ?? '').trim().split('\n')[0] || 'Conversation'
  const base = raw.replace(/^Fork:\s*/i, '').trim() || 'Conversation'
  const titled = `Fork: ${base}`
  return titled.length > MAX_FORK_TITLE ? `${titled.slice(0, MAX_FORK_TITLE - 1).trimEnd()}…` : titled
}
