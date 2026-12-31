/**
 * ビルド済み Web 成果物の自動検出と同一オリジン配信（preview.js）。
 *
 * 127.0.0.1 や一時的な LAN IP（192.168.x.x:4173）をそのまま返さず、
 * Hermes Pilot ブリッジの認証済み同一オリジン `/api/boards/:board/preview-files/` から
 * 静的 HTML / JS / CSS / 画像を安全に配信する。
 */
import fs from 'node:fs'
import path from 'node:path'

const STATIC_ENTRY_CANDIDATES = [
  'dist/index.html',
  'build/index.html',
  'out/index.html',
  'public/index.html',
  'docs/index.html',
  'index.html',
  'web/dist/index.html',
  'frontend/dist/index.html',
]

const MIME_BY_EXT = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.txt': 'text/plain; charset=utf-8',
}

const STATIC_ROOT_CACHE_TTL_MS = 3_000
/** @type {Map<string, { rootDir: string, expiresAt: number }>} */
const staticRootCache = new Map()

export function clearStaticRootCache(repoPath) {
  if (repoPath) {
    staticRootCache.delete(path.resolve(repoPath))
  } else {
    staticRootCache.clear()
  }
}

function findStaticEntryRel(repoAbs) {
  for (const rel of STATIC_ENTRY_CANDIDATES) {
    const abs = path.join(repoAbs, rel)
    try {
      if (fs.statSync(abs).isFile()) return rel
    } catch {
      /* continue */
    }
  }
  // 1 階層下の apps/*/dist/index.html も探す
  try {
    const appsDir = path.join(repoAbs, 'apps')
    if (fs.existsSync(appsDir) && fs.statSync(appsDir).isDirectory()) {
      for (const name of fs.readdirSync(appsDir)) {
        const rel = path.posix.join('apps', name, 'dist/index.html')
        const abs = path.join(repoAbs, rel)
        try {
          if (fs.statSync(abs).isFile()) return rel
        } catch {
          /* continue */
        }
      }
    }
  } catch {
    /* noop */
  }
  return null
}

async function findStaticEntryRelAsync(repoAbs) {
  for (const rel of STATIC_ENTRY_CANDIDATES) {
    const abs = path.join(repoAbs, rel)
    try {
      if ((await fs.promises.stat(abs)).isFile()) return rel
    } catch {
      /* continue */
    }
  }
  // 1 階層下の apps/*/dist/index.html も探す
  try {
    const appsDir = path.join(repoAbs, 'apps')
    const st = await fs.promises.stat(appsDir)
    if (st.isDirectory()) {
      const names = await fs.promises.readdir(appsDir)
      for (const name of names) {
        const rel = path.posix.join('apps', name, 'dist/index.html')
        const abs = path.join(repoAbs, rel)
        try {
          if ((await fs.promises.stat(abs)).isFile()) return rel
        } catch {
          /* continue */
        }
      }
    }
  } catch {
    /* noop */
  }
  return null
}

function staticRootFromEntry(repoAbs, entry) {
  if (!entry) return null
  const rootRel = path.posix.dirname(entry)
  return rootRel === '.' ? repoAbs : path.resolve(repoAbs, rootRel)
}

function getCachedStaticRoot(repoAbs) {
  const cached = staticRootCache.get(repoAbs)
  if (!cached) return null
  if (Date.now() < cached.expiresAt) return cached.rootDir
  staticRootCache.delete(repoAbs)
  return null
}

function setCachedStaticRoot(repoAbs, rootDir) {
  if (rootDir) {
    staticRootCache.set(repoAbs, { rootDir, expiresAt: Date.now() + STATIC_ROOT_CACHE_TTL_MS })
  } else {
    staticRootCache.delete(repoAbs)
  }
}

function resolveStaticRootSync(repoPath) {
  if (!repoPath) return { repoAbs: null, rootDir: null, fromCache: false }
  const repoAbs = path.resolve(repoPath)
  const cached = getCachedStaticRoot(repoAbs)
  if (cached) return { repoAbs, rootDir: cached, fromCache: true }
  const rootDir = staticRootFromEntry(repoAbs, findStaticEntryRel(repoAbs))
  if (rootDir) setCachedStaticRoot(repoAbs, rootDir)
  return { repoAbs, rootDir, fromCache: false }
}

async function resolveStaticRootAsync(repoPath) {
  if (!repoPath) return { repoAbs: null, rootDir: null, fromCache: false }
  const repoAbs = path.resolve(repoPath)
  const cached = getCachedStaticRoot(repoAbs)
  if (cached) return { repoAbs, rootDir: cached, fromCache: true }
  const rootDir = staticRootFromEntry(repoAbs, await findStaticEntryRelAsync(repoAbs))
  if (rootDir) setCachedStaticRoot(repoAbs, rootDir)
  return { repoAbs, rootDir, fromCache: false }
}

function inferLaunchCommand(repoAbs) {
  const pkgPath = path.join(repoAbs, 'package.json')
  try {
    if (fs.existsSync(pkgPath)) {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))
      const scripts = pkg?.scripts || {}
      if (scripts.preview) return 'npm run preview'
      if (scripts.dev) return 'npm run dev'
      if (scripts.start) return 'npm start'
    }
  } catch {
    /* noop */
  }
  for (const py of ['app.py', 'main.py', 'server.py']) {
    if (fs.existsSync(path.join(repoAbs, py))) return `python3 ${py}`
  }
  return null
}

/**
 * リポジトリ内のプレビュー可能な成果物（静的サイト / アプリ起動コマンド）を検出する。
 * @param {string|null|undefined} repoPath
 * @param {string} boardSlug
 */
export function detectProjectPreview(repoPath, boardSlug) {
  const board = String(boardSlug || '').trim()
  const launchCmdBase = repoPath && fs.existsSync(repoPath) ? inferLaunchCommand(path.resolve(repoPath)) : null
  if (!repoPath || !fs.existsSync(repoPath)) {
    return { ok: true, kind: 'none', board, url: null, entry: null, rootRel: null, updatedAt: null, launchCmd: null }
  }
  const repoAbs = path.resolve(repoPath)
  const entry = findStaticEntryRel(repoAbs)
  if (entry) {
    const rootRel = path.posix.dirname(entry)
    setCachedStaticRoot(repoAbs, staticRootFromEntry(repoAbs, entry))
    let updatedAt = null
    try {
      updatedAt = Math.round(fs.statSync(path.join(repoAbs, entry)).mtimeMs)
    } catch {
      /* noop */
    }
    return {
      ok: true,
      kind: 'static',
      board,
      url: `/api/boards/${encodeURIComponent(board)}/preview-files/`,
      entry,
      rootRel: rootRel === '.' ? '' : rootRel,
      updatedAt,
      launchCmd: launchCmdBase,
    }
  }
  staticRootCache.delete(repoAbs)
  return {
    ok: true,
    kind: launchCmdBase ? 'app' : 'none',
    board,
    url: null,
    entry: null,
    rootRel: null,
    updatedAt: null,
    launchCmd: launchCmdBase,
  }
}

/**
 * Vite 等の root-absolute パス（`/assets/...`）を `/api/boards/:board/preview-files/...` へ書き換え、
 * `<base href="...">` を注入してサブパス配下でもそのまま動作させる。
 */
function rewritePreviewHtml(html, boardSlug) {
  const prefix = `/api/boards/${encodeURIComponent(String(boardSlug || ''))}/preview-files/`
  let out = String(html ?? '')
  // `/api/` や `//` 以外の先頭 `/` 参照をプレビュー配下へ寄せる
  out = out.replace(/(href|src)=(["'])\/(?!\/|api\/)/gi, `$1=$2${prefix}`)
  if (!/<base\b/i.test(out)) {
    if (/<head[^>]*>/i.test(out)) {
      out = out.replace(/<head([^>]*)>/i, `<head$1><base href="${prefix}">`)
    } else {
      out = `<base href="${prefix}">\n${out}`
    }
  }
  return out
}

function normalizePreviewTarget(relPath) {
  const raw = String(relPath ?? '').replace(/^\/+/, '')
  const targetRel = !raw || raw.endsWith('/') ? path.posix.join(raw, 'index.html') : raw
  if (targetRel.includes('\0') || targetRel.split(/[\\/]/).includes('..')) {
    return { ok: false, code: 'BAD_REQUEST' }
  }
  return { ok: true, targetRel }
}

function buildPreviewResponse(realFile, rawData, boardSlug) {
  const ext = path.extname(realFile).toLowerCase()
  const type = MIME_BY_EXT[ext] || 'application/octet-stream'
  let data = rawData
  if (ext === '.html' || ext === '.htm') {
    data = Buffer.from(rewritePreviewHtml(data.toString('utf8'), boardSlug), 'utf8')
  }
  return {
    ok: true,
    data,
    type,
    headers: {
      'content-type': type,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      /**
       * **不透明オリジンで配る**（PR #167253 レビュー 1）。
       *
       * これは登録リポジトリの成果物で、中身は任意のスクリプト。ブリッジのオリジンで
       * そのまま動かすと、`SameSite=Strict` のセッション Cookie が付いた状態で
       * `/api/*` と terminal の WebSocket を叩けてしまう（新しいタブで開くと top-level）。
       * `sandbox` に `allow-same-origin` を**付けない**ことで:
       *   - fetch/XHR は cross-origin 扱い（ブリッジは CORS ヘッダを返さないので通らない）
       *   - `document.cookie` は空
       *   - WebSocket は `Origin: null` になり `isAllowedWsOrigin()` が拒否する
       * `allow-scripts` / `allow-forms` は見た目の再現に必要なので残す。
       * `frame-ancestors 'self'` は Autopilot の同一オリジン iframe 用。
       */
      'content-security-policy': "sandbox allow-scripts allow-forms; frame-ancestors 'self'",
      'referrer-policy': 'no-referrer',
    },
  }
}

function readContainedFileSync(rootDir, targetRel, boardSlug) {
  try {
    const realRoot = fs.realpathSync(rootDir)
    const candidate = path.resolve(realRoot, targetRel)
    const relCheck = path.relative(realRoot, candidate)
    if (relCheck.startsWith('..') || path.isAbsolute(relCheck)) return { ok: false, code: 'NOT_FOUND' }
    const realFile = fs.realpathSync(candidate)
    const relReal = path.relative(realRoot, realFile)
    if (relReal.startsWith('..') || path.isAbsolute(relReal)) return { ok: false, code: 'NOT_FOUND' }
    if (!fs.statSync(realFile).isFile()) return { ok: false, code: 'NOT_FOUND' }
    return buildPreviewResponse(realFile, fs.readFileSync(realFile), boardSlug)
  } catch {
    return { ok: false, code: 'NOT_FOUND' }
  }
}

async function readContainedFileAsync(rootDir, targetRel, boardSlug) {
  try {
    const realRoot = await fs.promises.realpath(rootDir)
    const candidate = path.resolve(realRoot, targetRel)
    const relCheck = path.relative(realRoot, candidate)
    if (relCheck.startsWith('..') || path.isAbsolute(relCheck)) return { ok: false, code: 'NOT_FOUND' }
    const realFile = await fs.promises.realpath(candidate)
    const relReal = path.relative(realRoot, realFile)
    if (relReal.startsWith('..') || path.isAbsolute(relReal)) return { ok: false, code: 'NOT_FOUND' }
    if (!(await fs.promises.stat(realFile)).isFile()) return { ok: false, code: 'NOT_FOUND' }
    const rawData = await fs.promises.readFile(realFile)
    return buildPreviewResponse(realFile, rawData, boardSlug)
  } catch {
    return { ok: false, code: 'NOT_FOUND' }
  }
}

/**
 * ボードの静的プレビュー配下から 1 ファイルを安全に読む（同期版・realpath 監獄付き）。
 * @param {string|null|undefined} repoPath
 * @param {string} boardSlug
 * @param {string} [relPath]
 */
export function readPreviewFile(repoPath, boardSlug, relPath = '') {
  const { repoAbs, rootDir, fromCache } = resolveStaticRootSync(repoPath)
  if (!rootDir) return { ok: false, code: 'NOT_FOUND' }

  const norm = normalizePreviewTarget(relPath)
  if (!norm.ok) return norm

  const res = readContainedFileSync(rootDir, norm.targetRel, boardSlug)
  if (res.ok) return res

  // ファイルミス時はキャッシュを破棄し、ビルド先ディレクトリが変わっていた場合のみ 1 回だけ再解決する
  if (repoAbs) staticRootCache.delete(repoAbs)
  if (fromCache && repoAbs) {
    const freshRoot = staticRootFromEntry(repoAbs, findStaticEntryRel(repoAbs))
    if (freshRoot && freshRoot !== rootDir) {
      const retry = readContainedFileSync(freshRoot, norm.targetRel, boardSlug)
      if (retry.ok) {
        setCachedStaticRoot(repoAbs, freshRoot)
        return retry
      }
    }
  }
  return { ok: false, code: 'NOT_FOUND' }
}

/**
 * ボードの静的プレビュー配下から 1 ファイルを非同期に安全に読む（realpath 監獄付き）。
 * @param {string|null|undefined} repoPath
 * @param {string} boardSlug
 * @param {string} [relPath]
 */
export async function readPreviewFileAsync(repoPath, boardSlug, relPath = '') {
  const { repoAbs, rootDir, fromCache } = await resolveStaticRootAsync(repoPath)
  if (!rootDir) return { ok: false, code: 'NOT_FOUND' }

  const norm = normalizePreviewTarget(relPath)
  if (!norm.ok) return norm

  const res = await readContainedFileAsync(rootDir, norm.targetRel, boardSlug)
  if (res.ok) return res

  // ファイルミス時はキャッシュを破棄し、ビルド先ディレクトリが変わっていた場合のみ 1 回だけ再解決する
  if (repoAbs) staticRootCache.delete(repoAbs)
  if (fromCache && repoAbs) {
    const freshRoot = staticRootFromEntry(repoAbs, await findStaticEntryRelAsync(repoAbs))
    if (freshRoot && freshRoot !== rootDir) {
      const retry = await readContainedFileAsync(freshRoot, norm.targetRel, boardSlug)
      if (retry.ok) {
        setCachedStaticRoot(repoAbs, freshRoot)
        return retry
      }
    }
  }
  return { ok: false, code: 'NOT_FOUND' }
}
