import fs from 'node:fs'
import path from 'node:path'
import { run } from './lib/cli.js'
import { runPullRequestFlow } from './git-pr.js'
import { safeList } from './lib/safe.js'
import { expandHome } from './lib/homePath.js'

/**
 * タスクと Git の紐付け。
 *
 * 1. 旧 `kanban-sop` の履歴（`~/.hermes/state/kanban-sop/history.jsonl`）があれば優先して読む
 *    （`metadata.git` と `metadata.session_anchor` をそのまま使う）。
 * 2. 履歴に無いタスクは、Kanban ネイティブ情報（`branch_name` / `result`・`comments` 中の明示 SHA /
 *    `git log --fixed-strings --grep=<taskId>`）から厳密に解決する。
 *    該当するコミットが無いタスクは**推測で埋めない**（HEAD を勝手に当てない・バッジを出さない）。
 *
 * git は `lib/cli.js` の `run()` でシェルを介さず実行する。
 */

const MAX_PATCH_LINES = 200
const MAX_PATCH_BYTES = 60_000
const FULL_PATCH_LINES = 5_000
const FULL_PATCH_BYTES = 512_000
const RESOLVED_TTL_MS = 30_000
const REPO_STATE_TTL_MS = 5_000
const GREP_BATCH_SIZE = 100
const BATCH_GREP_MAX_BUFFER = 8_000_000
const GIT_CONCURRENCY = 6
const SHA_MENTION_RE = /\b(?:commit|head)\s+([0-9a-f]{7,40})\b/gi

/** 並列数を上限付きに制限して非同期ワーカーを回す。 */
async function mapWithConcurrency(items, limit, worker) {
  if (!items.length) return []
  const results = new Array(items.length)
  let next = 0
  const count = Math.min(Math.max(1, limit), items.length)
  await Promise.all(
    Array.from({ length: count }, async () => {
      while (next < items.length) {
        const i = next++
        results[i] = await worker(items[i], i)
      }
    }),
  )
  return results
}

export function createGitInfo(cfg = {}, deps = {}) {
  const home = cfg.home ?? ''
  const hermesHome = cfg.hermesHome ?? path.join(home, '.hermes')
  const historyPath = cfg.sopHistory ?? path.join(hermesHome, 'state', 'kanban-sop', 'history.jsonl')
  const kanban = deps.kanban ?? null
  const runImpl = typeof deps.run === 'function' ? deps.run : run
  const nowFn = typeof deps.now === 'function' ? deps.now : () => Date.now()

  /** @type {{mtimeMs: number, map: Map<string, {git: object, anchor: object|null, changedFiles?: string[]}>}} */
  let cache = { mtimeMs: -1, map: new Map() }
  /** @type {Map<string, {at: number, value: {git: object, anchor: null, changedFiles: string[]}|null}>} */
  const resolvedCache = new Map()
  /** @type {Map<string, {at: number, value: {exists: boolean, head: string, dirty: boolean}}>} */
  const repoStateCache = new Map()
  /** @type {Map<string, Promise<{exists: boolean, head: string, dirty: boolean}|null>>} */
  const repoStateInFlight = new Map()
  /** @type {Map<string, {at: number, headOid: string|null}>} */
  const headOidCache = new Map()
  /** @type {Map<string, Promise<string|null>>} */
  const headOidInFlight = new Map()
  /** @type {Map<string, {headOid: string, results: Map<string, {head: string, subject: string}|null>}>} */
  const grepCache = new Map()
  /** @type {Map<string, string>} */
  const subjectCache = new Map()
  /** @type {Map<string, Promise<string>>} */
  const subjectInFlight = new Map()
  /** @type {Map<string, {at: number, files: Array<{path: string, add: number, del: number}>, subject: string}>} */
  const numstatCache = new Map()

  /** 履歴を読み直す（mtime が変わったときだけ）。 */
  function loadHistory() {
    let st
    try {
      st = fs.statSync(historyPath)
    } catch {
      return new Map()
    }
    if (st.mtimeMs === cache.mtimeMs) return cache.map
    const map = new Map()
    let text = ''
    try {
      text = fs.readFileSync(historyPath, 'utf8')
    } catch {
      return cache.map
    }
    for (const line of text.split('\n')) {
      if (!line.trim()) continue
      let row
      try {
        row = JSON.parse(line)
      } catch {
        continue
      }
      if (row?.event !== 'done' || !row.task_id) continue
      const md = row.metadata ?? {}
      const git = md.git
      if (!git?.repo) continue
      map.set(String(row.task_id), { git, anchor: md.session_anchor ?? null, changedFiles: md.changed_files ?? [] })
    }
    cache = { mtimeMs: st.mtimeMs, map }
    return map
  }

  /** タスクIDから履歴のエントリを引く。 */
  function entryFor(taskId) {
    const map = loadHistory()
    return map.get(String(taskId)) ?? null
  }

  /** `.git`（ディレクトリまたは worktree ファイル）を持つリポジトリか判定する。 */
  function isGitRepoDir(dir) {
    if (!dir) return false
    try {
      return fs.existsSync(path.join(dir, '.git'))
    } catch {
      return false
    }
  }

  /** ボード一覧を安全に取る。 */
  function listBoards() {
    if (!kanban || typeof kanban.boards !== 'function') return []
    return safeList('gitinfo.boards', () => kanban.boards())
  }

  /** 単一ボードの workdir を取る（`boardWorkdir` があれば SQLite を開かない）。 */
  function lookupBoardWorkdir(slug) {
    if (!slug || !kanban) return null
    if (typeof kanban.boardWorkdir === 'function') {
      try {
        return kanban.boardWorkdir(slug) ?? null
      } catch {
        return null
      }
    }
    return listBoards().find((b) => b && b.slug === slug)?.workdir ?? null
  }

  /** Kanban DB からタスクと対象ボードの workdir を引く。 */
  function findKanbanTask(taskId, hintBoard = null) {
    if (!kanban || typeof kanban.task !== 'function') return { task: null, boardWorkdir: null }
    if (hintBoard) {
      try {
        const task = kanban.task(hintBoard, taskId)
        return { task, boardWorkdir: lookupBoardWorkdir(hintBoard) }
      } catch {
        return { task: null, boardWorkdir: null }
      }
    }
    const boards = listBoards()
    for (const b of boards) {
      if (!b || b.archived || !b.slug) continue
      try {
        const task = kanban.task(b.slug, taskId)
        if (task) return { task, boardWorkdir: b.workdir ?? null }
      } catch {
        /* 他のボードを探す */
      }
    }
    return { task: null, boardWorkdir: null }
  }

  /** result / comments テキスト中の明示的な commit / HEAD SHA を集める。 */
  function extractMentionedShas(task) {
    const texts = [task?.result, ...(Array.isArray(task?.comments) ? task.comments.map((c) => c?.body) : [])]
    const seen = new Set()
    const out = []
    for (const text of texts) {
      if (typeof text !== 'string' || !text) continue
      SHA_MENTION_RE.lastIndex = 0
      let m
      while ((m = SHA_MENTION_RE.exec(text)) !== null) {
        const sha = m[1].toLowerCase()
        if (!seen.has(sha)) {
          seen.add(sha)
          out.push(sha)
        }
      }
    }
    return out
  }

  /** リポジトリの現在 HEAD OID を取得（5 秒キャッシュ・同時呼び出し統合・空リポは null）。 */
  async function readRepoHeadOid(repo) {
    const cached = headOidCache.get(repo)
    if (cached && nowFn() - cached.at < REPO_STATE_TTL_MS) return cached.headOid
    const pending = headOidInFlight.get(repo)
    if (pending) return pending
    const task = (async () => {
      const res = await git(repo, ['rev-parse', '--verify', 'HEAD'])
      const headOid = res.ok ? String(res.stdout).trim().split('\n')[0]?.trim() || null : null
      headOidCache.set(repo, { at: nowFn(), headOid })
      return headOid
    })()
    headOidInFlight.set(repo, task)
    try {
      return await task
    } finally {
      headOidInFlight.delete(repo)
    }
  }

  /** `(repo, headOid)` 単位の grep 結果マップを取得する（HEAD が変われば自動リセット）。 */
  function grepMapFor(repo, headOid) {
    let bucket = grepCache.get(repo)
    if (!bucket || bucket.headOid !== headOid) {
      bucket = { headOid, results: new Map() }
      grepCache.set(repo, bucket)
    }
    return bucket.results
  }

  /** 単一タスク ID の `git log --fixed-strings --grep`（サマリも同時に回収してキャッシュ）。 */
  async function grepSingleTask(repo, tid) {
    const res = await git(repo, ['log', '-1', '--fixed-strings', `--grep=${tid}`, '--format=%h%x1f%s'])
    if (!res.ok) return null
    const line = String(res.stdout).split('\n')[0] ?? ''
    const sep = line.indexOf('\x1f')
    const head = (sep >= 0 ? line.slice(0, sep) : line).trim()
    if (!head) return null
    const subj = sep >= 0 ? line.slice(sep + 1).trim() : ''
    subjectCache.set(`${repo}@${head}`, subj)
    return { head, subject: subj }
  }

  /** 複数タスク ID を 1 回の `git log --fixed-strings --grep=...` でまとめて解決する（100 件チャンク）。 */
  async function batchGrepRepo(repo, headOid, taskIds) {
    const results = grepMapFor(repo, headOid)
    const missing = []
    const seen = new Set()
    for (const rawId of taskIds) {
      const tid = String(rawId ?? '').trim()
      if (!tid || /^-/.test(tid) || seen.has(tid) || results.has(tid)) continue
      seen.add(tid)
      missing.push(tid)
    }
    if (!missing.length) return results

    for (let i = 0; i < missing.length; i += GREP_BATCH_SIZE) {
      const chunk = missing.slice(i, i + GREP_BATCH_SIZE)
      const args = [
        'log',
        '--fixed-strings',
        ...chunk.map((tid) => `--grep=${tid}`),
        '--format=%h%x1f%s%x1f%B%x1e',
      ]
      const res = await git(repo, args, BATCH_GREP_MAX_BUFFER)
      if (!res.ok) {
        // バッチ失敗（maxBuffer 超過など）は上限付き並列の単発 grep にフォールバックする
        await mapWithConcurrency(chunk, GIT_CONCURRENCY, async (tid) => {
          const hit = await grepSingleTask(repo, tid)
          results.set(tid, hit)
        })
        continue
      }
      const remaining = new Set(chunk)
      const records = String(res.stdout).split('\x1e')
      for (const raw of records) {
        if (!remaining.size) break
        const rec = raw.replace(/^\r?\n/, '')
        if (!rec) continue
        const firstSep = rec.indexOf('\x1f')
        if (firstSep < 0) continue
        const secondSep = rec.indexOf('\x1f', firstSep + 1)
        if (secondSep < 0) continue
        const head = rec.slice(0, firstSep).trim()
        const subj = rec.slice(firstSep + 1, secondSep).trim()
        const body = rec.slice(secondSep + 1)
        if (!head) continue
        for (const tid of [...remaining]) {
          if (body.includes(tid)) {
            results.set(tid, { head, subject: subj })
            subjectCache.set(`${repo}@${head}`, subj)
            remaining.delete(tid)
          }
        }
      }
      for (const tid of remaining) {
        results.set(tid, null)
      }
    }
    return results
  }

  /** branch または result/comments 中の明示 SHA からコミットを解決する。 */
  async function resolveBranchOrSha(repo, task) {
    const br = String(task?.branch ?? '').trim()
    if (br && !/^-/.test(br) && !/\s/.test(br)) {
      const res = await git(repo, ['rev-parse', '--verify', '--short', br])
      const head = res.ok ? String(res.stdout).trim().split('\n')[0] ?? '' : ''
      if (head) return { head, branch: br }
    }
    for (const sha of extractMentionedShas(task)) {
      const res = await git(repo, ['rev-parse', '--verify', '--short', `${sha}^{commit}`])
      const head = res.ok ? String(res.stdout).trim().split('\n')[0] ?? '' : ''
      if (head) return { head, branch: br }
    }
    return null
  }

  /** タスクに厳密に紐づくコミットだけを解決する（無関係な HEAD は返さない）。 */
  async function resolveCommitFromTask(repo, taskId, task) {
    const direct = await resolveBranchOrSha(repo, task)
    if (direct) return direct
    const br = String(task?.branch ?? '').trim()
    const tid = String(taskId ?? '').trim()
    if (tid && !/^-/.test(tid)) {
      const headOid = await readRepoHeadOid(repo)
      if (!headOid) return null
      const results = grepMapFor(repo, headOid)
      let hit
      if (results.has(tid)) {
        hit = results.get(tid)
      } else {
        hit = await grepSingleTask(repo, tid)
        results.set(tid, hit)
      }
      if (hit?.head) {
        if (hit.subject !== undefined) subjectCache.set(`${repo}@${hit.head}`, hit.subject)
        return { head: hit.head, branch: br }
      }
    }
    return null
  }

  /** Kanban ネイティブ情報から Git エントリをフォールバック解決する（30 秒キャッシュ付き）。 */
  async function resolveFromKanban(taskId, opts = {}) {
    if (!kanban && !opts?.task) return null
    const hintBoard = opts?.board ? String(opts.board) : null
    const key = `${hintBoard || '*'}::${String(taskId)}`
    const hasComments = Array.isArray(opts?.task?.comments) && opts.task.comments.length > 0
    const cached = resolvedCache.get(key)
    if (cached && nowFn() - cached.at < RESOLVED_TTL_MS && (cached.value || !hasComments)) {
      return cached.value
    }

    let task = opts?.task ?? null
    let boardWorkdir = opts?.boardWorkdir ?? null
    if (task) {
      if (!boardWorkdir && hintBoard && kanban) {
        boardWorkdir = lookupBoardWorkdir(hintBoard)
      }
    } else {
      const found = findKanbanTask(taskId, hintBoard)
      task = found.task
      boardWorkdir = found.boardWorkdir
    }
    if (!task) {
      resolvedCache.set(key, { at: nowFn(), value: null })
      return null
    }
    if (String(task.status ?? '').toLowerCase() === 'ready' && !task.branch && !task.result) {
      resolvedCache.set(key, { at: nowFn(), value: null })
      return null
    }

    // `~` の展開は `lib/homePath.js`。`home` 未設定なら `os.homedir()` を使う。
    const ws = expandHome(task.workspace, home || undefined)
    const wd = expandHome(boardWorkdir, home || undefined)
    const repo = isGitRepoDir(ws) ? ws : isGitRepoDir(wd) ? wd : null
    if (!repo) {
      resolvedCache.set(key, { at: nowFn(), value: null })
      return null
    }

    const hit = await resolveCommitFromTask(repo, taskId, task)
    const value = hit
      ? {
          git: { repo, branch: hit.branch ?? '', head: hit.head, dirty: false, changed_count: 0 },
          anchor: null,
          changedFiles: [],
        }
      : null
    resolvedCache.set(key, { at: nowFn(), value })
    return value
  }

  /** 履歴を優先し、無ければ Kanban ネイティブ解決を試す。 */
  async function resolveEntry(taskId, opts = {}) {
    return entryFor(taskId) ?? (await resolveFromKanban(taskId, opts))
  }

  /**
   * `git -C repo args...` を実行する（戻り値は `lib/cli.js` の統一形）。
   * `null` で潰さない: `ok` を見れば「git が無い」「リポジトリでない」「timeout」を区別できる。
   */
  function git(repo, args, maxBuffer = 1_000_000) {
    return runImpl('git', ['-C', repo, ...args], {
      timeoutMs: 10_000,
      maxBuffer,
      env: { GIT_PAGER: 'cat', GIT_TERMINAL_PROMPT: '0' },
    })
  }

  /** コミットの1行目サマリ（キャッシュ・同時呼び出し統合付き）。 */
  async function subject(repo, head) {
    if (!repo || !head) return ''
    const key = `${repo}@${head}`
    if (subjectCache.has(key)) return subjectCache.get(key)
    const pending = subjectInFlight.get(key)
    if (pending) return pending
    const task = (async () => {
      const res = await git(repo, ['log', '-1', '--format=%s', head])
      const s = res.ok ? String(res.stdout).trim().split('\n')[0] ?? '' : ''
      subjectCache.set(key, s)
      return s
    })()
    subjectInFlight.set(key, task)
    try {
      return await task
    } finally {
      subjectInFlight.delete(key)
    }
  }

  /** 実リポジトリの現在 HEAD と作業ツリー汚損状態を取得（5 秒キャッシュ・同時呼び出し統合付き）。 */
  async function readLiveRepoState(repo) {
    if (!isGitRepoDir(repo)) return { exists: false, head: '', dirty: false }
    const cached = repoStateCache.get(repo)
    if (cached && nowFn() - cached.at < REPO_STATE_TTL_MS) return cached.value
    const pending = repoStateInFlight.get(repo)
    if (pending) return pending
    const task = (async () => {
      const res = await git(repo, ['status', '--porcelain=v2', '--branch'])
      if (!res.ok) return null
      let head = ''
      let dirty = false
      for (const line of String(res.stdout).split('\n')) {
        if (!line) continue
        if (line.startsWith('# ')) {
          if (line.startsWith('# branch.oid ')) {
            const oid = line.slice('# branch.oid '.length).trim().toLowerCase()
            if (oid && oid !== '(initial)') head = oid
          }
          continue
        }
        dirty = true
      }
      const value = { exists: true, head, dirty }
      repoStateCache.set(repo, { at: nowFn(), value })
      return value
    })()
    repoStateInFlight.set(repo, task)
    try {
      return await task
    } finally {
      repoStateInFlight.delete(repo)
    }
  }

  /**
   * 記録上の `dirty` を現在の実ツリーと突き合わせる。
   * 既にクリーン、または HEAD が対象コミットから先へ進んでいれば false を返す。
   */
  async function resolveDirty(repo, head, recordedDirty) {
    if (!recordedDirty) return false
    const live = await readLiveRepoState(repo)
    if (!live) return Boolean(recordedDirty)
    if (!live.exists || !live.dirty) return false
    const want = String(head ?? '').trim().toLowerCase()
    if (!want) return true
    return Boolean(live.head && want.length >= 4 && (live.head === want || live.head.startsWith(want) || want.startsWith(live.head)))
  }

  /** 解決済みエントリをバッジ用オブジェクトへ整形する。 */
  async function formatGitInfo(e) {
    if (!e) return null
    const { repo, branch, head, dirty, changed_count: changedCount } = e.git
    const [subj, liveDirty] = await Promise.all([subject(repo, head), resolveDirty(repo, head, dirty)])
    return {
      repo,
      branch: branch ?? '',
      head: head ?? '',
      dirty: liveDirty,
      changedCount: liveDirty ? Number(changedCount ?? 0) : 0,
      subject: subj,
    }
  }

  /**
   * タスクの git 情報（バッジ用）。履歴・Kanban 双方に無ければ null。
   * @param {string} taskId タスクID
   * @param {{board?: string|null, task?: object|null, boardWorkdir?: string|null}} [opts] 解決補助
   * @returns {Promise<{repo: string, branch: string, head: string, dirty: boolean, changedCount: number, subject: string} | null>} 情報
   */
  async function forTask(taskId, opts = {}) {
    const e = await resolveEntry(taskId, opts)
    return formatGitInfo(e)
  }

  /**
   * タスク一覧の git 情報と Discord アンカーを一括解決する。
   * - `loadHistory()` と `boardWorkdir` の解決をリクエスト単位で 1 回に抑える。
   * - 未解決タスクの `git log --grep` をリポジトリ単位でバッチ実行し、`(repo, headOid, taskId)` でキャッシュする。
   * - 残りの `rev-parse` / `subject` / `resolveDirty` は上限付きワーカープールで実行する。
   *
   * @param {Array<object>} tasks タスク一覧
   * @param {{board?: string|null, boardWorkdir?: string|null}} [opts] 解決補助
   * @returns {Promise<Map<string, {git: {repo: string, branch: string, head: string, dirty: boolean, changedCount: number, subject: string}|null, anchor: object|null}>>} タスクIDごとの結果
   */
  async function forTasks(tasks, opts = {}) {
    const out = new Map()
    if (!Array.isArray(tasks) || !tasks.length) return out

    const historyMap = loadHistory()
    const hintBoard = opts?.board ? String(opts.board) : null
    let boardWorkdir = opts?.boardWorkdir ?? null
    if (!boardWorkdir && hintBoard && kanban) {
      boardWorkdir = lookupBoardWorkdir(hintBoard)
    }
    const expandedWd = expandHome(boardWorkdir, home || undefined)
    const wdIsRepo = isGitRepoDir(expandedWd)
    /** @type {Map<string, boolean>} */
    const repoDirMemo = new Map()
    const checkRepoDir = (dir) => {
      if (!dir) return false
      if (repoDirMemo.has(dir)) return repoDirMemo.get(dir)
      const ok = isGitRepoDir(dir)
      repoDirMemo.set(dir, ok)
      return ok
    }

    const now = nowFn()
    /** @type {Map<string, {entry: object|null, anchor: object|null}>} */
    const entries = new Map()
    /** @type {Array<{taskId: string, task: object, key: string, repo: string, br: string}>} */
    const directCandidates = []
    /** @type {Array<{taskId: string, task: object, key: string, repo: string, br: string}>} */
    const needGrep = []

    for (const task of tasks) {
      const taskId = String(task?.id ?? '')
      if (!taskId || entries.has(taskId)) continue
      const hist = historyMap.get(taskId) ?? null
      if (hist) {
        entries.set(taskId, { entry: hist, anchor: hist.anchor ?? null })
        continue
      }
      const key = `${hintBoard || '*'}::${taskId}`
      const hasComments = Array.isArray(task?.comments) && task.comments.length > 0
      const cached = resolvedCache.get(key)
      if (cached && now - cached.at < RESOLVED_TTL_MS && (cached.value || !hasComments)) {
        entries.set(taskId, { entry: cached.value, anchor: null })
        continue
      }
      if (String(task?.status ?? '').toLowerCase() === 'ready' && !task?.branch && !task?.result) {
        resolvedCache.set(key, { at: now, value: null })
        entries.set(taskId, { entry: null, anchor: null })
        continue
      }
      const ws = expandHome(task?.workspace, home || undefined)
      const repo = checkRepoDir(ws) ? ws : wdIsRepo ? expandedWd : null
      if (!repo) {
        resolvedCache.set(key, { at: now, value: null })
        entries.set(taskId, { entry: null, anchor: null })
        continue
      }
      const br = String(task?.branch ?? '').trim()
      const hasValidBranch = Boolean(br && !/^-/.test(br) && !/\s/.test(br))
      const hasShaMention = extractMentionedShas(task).length > 0
      const item = { taskId, task, key, repo, br }
      if (hasValidBranch || hasShaMention) {
        directCandidates.push(item)
      } else {
        needGrep.push(item)
      }
    }

    // 1. branch / 明示 SHA は上限付きワーカープールで解決
    if (directCandidates.length) {
      await mapWithConcurrency(directCandidates, GIT_CONCURRENCY, async (item) => {
        const hit = await resolveBranchOrSha(item.repo, item.task)
        if (hit) {
          const value = {
            git: { repo: item.repo, branch: hit.branch ?? '', head: hit.head, dirty: false, changed_count: 0 },
            anchor: null,
            changedFiles: [],
          }
          resolvedCache.set(item.key, { at: nowFn(), value })
          entries.set(item.taskId, { entry: value, anchor: null })
        } else {
          needGrep.push(item)
        }
      })
    }

    // 2. 残りのタスクをリポジトリ単位でグルーピングし、HEAD OID 確認 + バッチ git log --grep
    if (needGrep.length) {
      /** @type {Map<string, Array<{taskId: string, task: object, key: string, repo: string, br: string}>>} */
      const byRepo = new Map()
      for (const item of needGrep) {
        const tid = item.taskId.trim()
        if (!tid || /^-/.test(tid)) {
          resolvedCache.set(item.key, { at: nowFn(), value: null })
          entries.set(item.taskId, { entry: null, anchor: null })
          continue
        }
        let arr = byRepo.get(item.repo)
        if (!arr) {
          arr = []
          byRepo.set(item.repo, arr)
        }
        arr.push(item)
      }

      await mapWithConcurrency([...byRepo.entries()], GIT_CONCURRENCY, async ([repo, items]) => {
        const headOid = await readRepoHeadOid(repo)
        if (!headOid) {
          const at = nowFn()
          for (const item of items) {
            resolvedCache.set(item.key, { at, value: null })
            entries.set(item.taskId, { entry: null, anchor: null })
          }
          return
        }
        const results = await batchGrepRepo(
          repo,
          headOid,
          items.map((item) => item.taskId),
        )
        const at = nowFn()
        for (const item of items) {
          const hit = results.get(item.taskId.trim()) ?? null
          if (hit?.head && hit.subject !== undefined) {
            subjectCache.set(`${repo}@${hit.head}`, hit.subject)
          }
          const value = hit?.head
            ? {
                git: { repo, branch: item.br, head: hit.head, dirty: false, changed_count: 0 },
                anchor: null,
                changedFiles: [],
              }
            : null
          resolvedCache.set(item.key, { at, value })
          entries.set(item.taskId, { entry: value, anchor: null })
        }
      })
    }

    // 3. 解決済みエントリの subject / dirty を上限付きワーカープールで補完
    const toFormat = []
    for (const [taskId, rec] of entries) {
      if (rec.entry) {
        toFormat.push([taskId, rec])
      } else {
        out.set(taskId, { git: null, anchor: rec.anchor })
      }
    }
    await mapWithConcurrency(toFormat, GIT_CONCURRENCY, async ([taskId, rec]) => {
      const gitObj = await formatGitInfo(rec.entry)
      out.set(taskId, { git: gitObj, anchor: rec.anchor })
    })

    return out
  }

  /**
   * コミットの差分サマリ（+add −del のファイル一覧）。
   * @param {string} taskId タスクID
   * @param {{board?: string|null, task?: object|null, boardWorkdir?: string|null}} [opts] 解決補助
   * @returns {Promise<object>} サマリ
   */
  async function diffSummary(taskId, opts = {}) {
    const e = await resolveEntry(taskId, opts)
    if (!e) {
      return { ok: false, code: 'NO_GIT_RECORD', reason: 'This task has no Git record yet' }
    }
    const { repo, head, dirty } = e.git
    if (!head) return { ok: false, code: 'NO_COMMITS', reason: 'No commits yet' }
    if (!fs.existsSync(repo)) return { ok: false, code: 'GIT_REPO_MISSING', reason: `The Git repository directory was not found: ${repo}` }

    const key = `${repo}@${head}`
    const cached = numstatCache.get(key)
    let files = cached?.files
    let subj = cached?.subject
    if (!files) {
      const res = await git(repo, ['show', '--numstat', '--format=%h%x09%s', head])
      if (!res.ok) return { ok: false, code: 'GIT_SHOW_FAILED', reason: 'git show failed' }
      const lines = res.stdout.split('\n')
      const headLine = lines.shift() ?? ''
      subj = headLine.split('\t')[1] ?? ''
      files = []
      for (const l of lines) {
        if (!l.trim()) continue
        const [add, del, file] = l.split('\t')
        if (!file) continue
        files.push({
          path: file,
          add: add === '-' ? 0 : Number(add) || 0,
          del: del === '-' ? 0 : Number(del) || 0,
          binary: add === '-' && del === '-',
        })
      }
      numstatCache.set(key, { at: Date.now(), files, subject: subj })
      if (subj) subjectCache.set(key, subj)
    }
    const total = files.reduce((a, f) => ({ add: a.add + f.add, del: a.del + f.del }), { add: 0, del: 0 })
    const liveDirty = await resolveDirty(repo, head, dirty)
    return {
      ok: true,
      repo,
      head,
      subject: subj ?? '',
      dirty: liveDirty,
      files: files.slice(0, 100),
      total,
      truncated: files.length > 100,
      changedFilesFallback: e.changedFiles ?? [],
    }
  }

  /**
   * 1ファイルのパッチ（そのコミットに含まれるファイルだけ許可）。
   * @param {string} taskId タスクID
   * @param {string} file パス
   * @param {{board?: string|null, task?: object|null, boardWorkdir?: string|null, full?: boolean}} [opts] 解決補助
   * @returns {Promise<object>} パッチ
   */
  async function filePatch(taskId, file, opts = {}) {
    const e = await resolveEntry(taskId, opts)
    if (!e?.git?.head) return { ok: false, code: 'NO_COMMITS', reason: 'No commits yet' }
    const { repo, head } = e.git
    const key = `${repo}@${head}`
    if (!numstatCache.has(key)) await diffSummary(taskId, opts)
    const files = numstatCache.get(key)?.files ?? []
    const allowed = files.some((f) => f.path === file)
    if (!allowed) return { ok: false, code: 'FILE_NOT_IN_COMMIT', reason: 'That file is not part of this commit' }

    const full = Boolean(opts?.full)
    const lineLimit = full ? FULL_PATCH_LINES : MAX_PATCH_LINES
    const byteLimit = full ? FULL_PATCH_BYTES : MAX_PATCH_BYTES
    const maxBuffer = full ? FULL_PATCH_BYTES * 2 : MAX_PATCH_BYTES * 4
    const res = await git(repo, ['show', '--format=', '--no-color', head, '--', file], maxBuffer)
    if (!res.ok) return { ok: false, code: 'GIT_SHOW_FAILED', reason: 'git show failed' }
    const patch = res.stdout
    const lines = patch.split('\n')
    const clipped = lines.slice(0, lineLimit).join('\n')
    const text = clipped.length > byteLimit ? clipped.slice(0, byteLimit) : clipped
    return {
      ok: true,
      path: file,
      text,
      lines: lines.length,
      truncated: lines.length > lineLimit || text.length < patch.length,
      full,
      maxLines: lineLimit,
      maxBytes: byteLimit,
    }
  }

  /**
   * タスクのブランチを origin へ push し、`gh pr create` で Pull Request を作成する。
   * すべての外部コマンドは `lib/cli.js` の `run()` 経由で配列引数実行する（シェル補間なし）。
   *
   * @param {string} taskId タスクID
   * @param {{board?: string|null, task?: object|null, boardWorkdir?: string|null, branch?: string, title?: string, body?: string, base?: string, draft?: boolean}} [opts] オプション
   * @returns {Promise<object>} 作成結果
   */
  async function createPullRequest(taskId, opts = {}) {
    const e = await resolveEntry(taskId, opts)
    if (!e?.git?.repo) {
      return { ok: false, code: 'NO_GIT_RECORD', reason: 'This task has no Git record yet' }
    }
    return runPullRequestFlow({
      repo: e.git.repo,
      head: e.git.head,
      branch: opts?.branch ?? e.git.branch ?? opts?.task?.branch ?? '',
      title: opts?.title ?? opts?.task?.title ?? '',
      body: opts?.body ?? '',
      base: opts?.base ?? '',
      draft: Boolean(opts?.draft),
      runImpl,
      subjectFn: subject,
    })
  }

  /** 起動時にサマリを温める（初回リクエストの待ちを無くす）。 */
  async function warm() {
    const map = loadHistory()
    const seen = new Set()
    for (const [, e] of map) {
      const head = e?.git?.head
      const repo = e?.git?.repo
      if (!head || !repo) continue
      const key = `${repo}@${head}`
      if (seen.has(key)) continue
      seen.add(key)
      if (seen.size > 200) break
      await subject(repo, head)
    }
  }

  return { forTask, forTasks, diffSummary, filePatch, createPullRequest, entryFor, warm }
}
