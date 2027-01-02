/**
 * チャット入力欄のインライン `@file` / `/` コマンド補完の純関数ロジック。
 *
 * - `@` トリガー: 入力先頭または空白直後からカーソルまでの非空白トークン。
 * - `/` トリガー: 入力先頭（index 0）からカーソルまでの非空白トークン。
 * - ファイル候補のあいまい検索順位付け・スラッシュコマンド一覧の組み立て・
 *   選択結果のテキスト反映とカーソル位置計算を担う。
 */

const FILE_SUGGESTION_LIMIT = 12
const COMMAND_SUGGESTION_LIMIT = 12

/**
 * 現在の本文とカーソル位置からアクティブな補完トリガーを検出する。
 *
 * @param {string} text 入力欄の本文
 * @param {number} [caret] カーソル位置（selectionStart）
 * @param {number} [selectionEnd] 選択終端（選択範囲がある場合は補完を出さない）
 * @returns {{kind: 'file'|'command', start: number, end: number, query: string}|null}
 */
export function detectComposerTrigger(text, caret, selectionEnd) {
  const str = String(text ?? '')
  const pos =
    typeof caret === 'number' && Number.isFinite(caret)
      ? Math.max(0, Math.min(str.length, Math.floor(caret)))
      : str.length
  if (typeof selectionEnd === 'number' && Number.isFinite(selectionEnd) && Math.floor(selectionEnd) !== pos) {
    return null
  }

  let start = pos
  while (start > 0 && !/\s/.test(str[start - 1])) {
    start -= 1
  }
  const token = str.slice(start, pos)
  if (!token) return null

  if (start === 0 && token.startsWith('/')) {
    return { kind: 'command', start: 0, end: pos, query: token.slice(1) }
  }
  if (token.startsWith('@')) {
    return { kind: 'file', start, end: pos, query: token.slice(1) }
  }
  return null
}

/** 部分列あいまい一致スコア（不一致は -1）。 */
function subsequenceScore(haystack, needle) {
  let hi = 0
  let score = 0
  let streak = 0
  for (let ni = 0; ni < needle.length; ni += 1) {
    const idx = haystack.indexOf(needle[ni], hi)
    if (idx === -1) return -1
    if (idx === hi) {
      streak += 1
      score += 6 + streak * 2
    } else {
      streak = 0
      const prev = idx > 0 ? haystack[idx - 1] : '/'
      const isBoundary = prev === '/' || prev === '_' || prev === '-' || prev === '.'
      score += isBoundary ? 5 : 1
    }
    hi = idx + 1
  }
  return score
}

/**
 * ファイルパスをクエリに対してスコアリングする（不一致は -1）。
 * @param {string} filePath 相対パス
 * @param {string} query クエリ
 * @returns {number}
 */
export function scoreFilePath(filePath, query) {
  const q = String(query ?? '').trim().toLowerCase()
  if (!q) return 1
  const lower = String(filePath ?? '').toLowerCase()
  const slash = lower.lastIndexOf('/')
  const base = slash >= 0 ? lower.slice(slash + 1) : lower

  if (base === q) return 1000 - lower.length * 0.01
  if (base.startsWith(q)) return 850 - (base.length - q.length) - lower.length * 0.01
  const baseIdx = base.indexOf(q)
  if (baseIdx >= 0) return 700 - baseIdx * 2 - lower.length * 0.01
  if (lower.startsWith(q)) return 620 - lower.length * 0.01
  const pathIdx = lower.indexOf(q)
  if (pathIdx >= 0) return 520 - pathIdx - lower.length * 0.01

  const baseSub = subsequenceScore(base, q)
  if (baseSub >= 0) return 350 + baseSub - lower.length * 0.01
  const pathSub = subsequenceScore(lower, q)
  if (pathSub >= 0) return 200 + pathSub - lower.length * 0.01
  return -1
}

/**
 * ファイル候補をあいまい一致で順位付けし、表示用にファイル名とディレクトリを分離する。
 *
 * @param {string[]} files 相対パス一覧
 * @param {string} [query] 絞り込みクエリ
 * @param {number} [limit] 上限件数
 * @returns {Array<{id: string, kind: 'file', path: string, name: string, dir: string, score: number}>}
 */
export function rankFileSuggestions(files = [], query = '', limit = FILE_SUGGESTION_LIMIT) {
  const list = Array.isArray(files) ? files : []
  const q = String(query ?? '').trim()
  const scored = []
  for (const raw of list) {
    const filePath = String(raw ?? '').trim()
    if (!filePath) continue
    const score = q ? scoreFilePath(filePath, q) : 1
    if (score < 0) continue
    const slash = filePath.lastIndexOf('/')
    scored.push({
      id: `file:${filePath}`,
      kind: 'file',
      path: filePath,
      name: slash >= 0 ? filePath.slice(slash + 1) : filePath,
      dir: slash >= 0 ? filePath.slice(0, slash) : '',
      score,
    })
  }
  if (q) {
    scored.sort((a, b) => b.score - a.score || a.path.length - b.path.length || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  }
  return scored.slice(0, Math.max(1, limit))
}

function slugForSnippet(snippet) {
  const id = String(snippet?.id ?? '').trim()
  if (id && !snippet?.custom) return id
  const ascii = String(snippet?.label ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24)
  return ascii || id || 'snippet'
}

/**
 * スニペットとコア操作から `/` コマンド一覧を組み立てる。
 *
 * @param {{snippets?: Array<object>, streaming?: boolean, t?: (k: string) => string}} [opts]
 * @returns {Array<object>}
 */
export function buildSlashCommands({ snippets = [], streaming = false, t = (k) => k } = {}) {
  const commands = []
  const usedSlugs = new Set()

  for (const s of Array.isArray(snippets) ? snippets : []) {
    if (!s || !s.label) continue
    let slug = slugForSnippet(s)
    if (usedSlugs.has(slug)) slug = `${slug}-${s.id}`
    usedSlugs.add(slug)
    const isSeed = s.action === 'seed'
    commands.push({
      id: `snippet:${s.id ?? slug}`,
      kind: isSeed ? 'action' : 'snippet',
      action: isSeed ? 'seed' : null,
      command: `/${slug}`,
      slug,
      label: String(s.label),
      description: String(s.text ?? '').replace(/\s+/g, ' ').trim(),
      text: String(s.text ?? ''),
      snippet: s,
      badge: s.custom ? t('chat.mine') : s.hot ? t('chat.bar') : '',
    })
  }

  const core = [
    {
      id: 'action:new',
      kind: 'action',
      action: 'new',
      command: '/new',
      slug: 'new',
      label: t('chat.cmdNew'),
      description: t('chat.cmdNewSub'),
      badge: t('chat.cmdActionBadge'),
    },
    {
      id: 'action:attach',
      kind: 'action',
      action: 'attach',
      command: '/attach',
      slug: 'attach',
      label: t('chat.cmdAttach'),
      description: t('chat.cmdAttachSub'),
      badge: t('chat.cmdActionBadge'),
    },
    {
      id: 'action:snippets',
      kind: 'action',
      action: 'snippets',
      command: '/snippets',
      slug: 'snippets',
      label: t('chat.cmdSnippets'),
      description: t('chat.cmdSnippetsSub'),
      badge: t('chat.cmdActionBadge'),
    },
    {
      id: 'action:refresh',
      kind: 'action',
      action: 'refresh',
      command: '/refresh',
      slug: 'refresh',
      label: t('chat.cmdRefresh'),
      description: t('chat.cmdRefreshSub'),
      badge: t('chat.cmdActionBadge'),
    },
    {
      id: 'action:clear',
      kind: 'action',
      action: 'clear',
      command: '/clear',
      slug: 'clear',
      label: t('chat.cmdClear'),
      description: t('chat.cmdClearSub'),
      badge: t('chat.cmdActionBadge'),
    },
  ]

  if (streaming) {
    core.unshift({
      id: 'action:stop',
      kind: 'action',
      action: 'stop',
      command: '/stop',
      slug: 'stop',
      label: t('chat.cmdStop'),
      description: t('chat.cmdStopSub'),
      badge: t('chat.cmdActionBadge'),
    })
  }

  return [...commands, ...core]
}

/**
 * `/` コマンド候補をクエリで絞り込み・順位付けする。
 *
 * @param {Array<object>} commands コマンド一覧
 * @param {string} [query] クエリ（先頭の `/` は除いた文字列）
 * @param {number} [limit] 上限件数
 * @returns {Array<object>}
 */
export function filterSlashCommands(commands = [], query = '', limit = COMMAND_SUGGESTION_LIMIT) {
  const list = Array.isArray(commands) ? commands : []
  const q = String(query ?? '').trim().toLowerCase()
  if (!q) return list.slice(0, Math.max(1, limit))

  const scored = []
  for (let idx = 0; idx < list.length; idx += 1) {
    const cmd = list[idx]
    const slug = String(cmd.slug ?? '').toLowerCase()
    const label = String(cmd.label ?? '').toLowerCase()
    const desc = String(cmd.description ?? '').toLowerCase()
    let score = -1
    if (slug === q) score = 1000
    else if (slug.startsWith(q)) score = 850 - (slug.length - q.length)
    else if (slug.includes(q)) score = 700 - slug.indexOf(q)
    else if (label.startsWith(q)) score = 620
    else if (label.includes(q)) score = 540 - label.indexOf(q)
    else if (desc.includes(q)) score = 400 - Math.min(desc.indexOf(q), 100)
    else {
      const sub = subsequenceScore(slug, q)
      if (sub >= 0) score = 300 + sub
      else {
        const labelSub = subsequenceScore(label, q)
        if (labelSub >= 0) score = 200 + labelSub
      }
    }
    if (score >= 0) scored.push({ cmd, score, idx })
  }

  scored.sort((a, b) => b.score - a.score || a.idx - b.idx)
  return scored.slice(0, Math.max(1, limit)).map((x) => x.cmd)
}

/**
 * `@...` トークンをクリーンな相対パスへ置換する。
 *
 * @param {string} text 元の本文
 * @param {{start: number, end: number}} trigger アクティブなトリガー範囲
 * @param {string} filePath 選択された相対パス
 * @returns {{nextText: string, selectionStart: number, selectionEnd: number}}
 */
export function applyFileMention(text, trigger, filePath) {
  const str = String(text ?? '')
  const start = Math.max(0, Math.min(str.length, trigger?.start ?? 0))
  const end = Math.max(start, Math.min(str.length, trigger?.end ?? start))
  const before = str.slice(0, start)
  const after = str.slice(end)
  const cleanPath = String(filePath ?? '').trim()
  const needsSpace = after.length === 0 || !/^[\s.,;:!?)\]}]/.test(after)
  const inserted = needsSpace ? `${cleanPath} ` : cleanPath
  const nextText = `${before}${inserted}${after}`
  const caret = before.length + inserted.length
  return { nextText, selectionStart: caret, selectionEnd: caret }
}

/**
 * 先頭の `/...` トークンにスニペット本文またはアクションを適用する。
 *
 * @param {string} text 元の本文
 * @param {{start: number, end: number}} trigger アクティブなトリガー範囲
 * @param {object} command 選択されたコマンド
 * @returns {{nextText: string, selectionStart: number, selectionEnd: number, action: string|null}}
 */
export function applySlashCommand(text, trigger, command) {
  const str = String(text ?? '')
  const start = Math.max(0, Math.min(str.length, trigger?.start ?? 0))
  const end = Math.max(start, Math.min(str.length, trigger?.end ?? start))
  const before = str.slice(0, start)
  const after = str.slice(end).replace(/^\s+/, '')

  if (command?.kind === 'action') {
    const nextText = command.action === 'clear' ? '' : `${before}${after}`
    const caret = before.length
    return { nextText, selectionStart: caret, selectionEnd: caret, action: command.action }
  }

  const body = String(command?.text ?? '')
  const sep = after ? ' ' : ''
  const nextText = `${before}${body}${sep}${after}`
  const placeholder = /\{\{[^}]*\}\}/.exec(body)
  if (placeholder) {
    const base = before.length
    return {
      nextText,
      selectionStart: base + placeholder.index,
      selectionEnd: base + placeholder.index + placeholder[0].length,
      action: null,
    }
  }
  const caret = before.length + body.length
  return { nextText, selectionStart: caret, selectionEnd: caret, action: null }
}
