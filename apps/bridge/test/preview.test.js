import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { clearStaticRootCache, detectProjectPreview, readPreviewFile, readPreviewFileAsync } from '../src/preview.js'
import { createRepos } from '../src/repos.js'

test('preview: detectProjectPreview と readPreviewFile は dist/index.html を検出し同一オリジン配信する', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pilot-prev-'))
  const dist = path.join(dir, 'dist')
  const assets = path.join(dist, 'assets')
  fs.mkdirSync(assets, { recursive: true })
  fs.writeFileSync(
    path.join(dist, 'index.html'),
    '<html><head><title>B News</title></head><body><script src="/assets/app.js"></script></body></html>',
  )
  fs.writeFileSync(path.join(assets, 'app.js'), 'console.log("ok")')
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: { dev: 'vite' } }))

  const info = detectProjectPreview(dir, 'b-news')
  assert.equal(info.kind, 'static')
  assert.equal(info.url, '/api/boards/b-news/preview-files/')
  assert.equal(info.entry, 'dist/index.html')
  assert.equal(info.launchCmd, 'npm run dev')

  const html = readPreviewFile(dir, 'b-news', '')
  assert.equal(html.ok, true)
  const text = html.data.toString('utf8')
  assert.match(text, /<base href="\/api\/boards\/b-news\/preview-files\/">/)
  assert.match(text, /src="\/api\/boards\/b-news\/preview-files\/assets\/app\.js"/)

  const js = readPreviewFile(dir, 'b-news', 'assets/app.js')
  assert.equal(js.ok, true)
  assert.match(js.type, /javascript/)

  // PR #167253 レビュー1: プレビューは必ず不透明オリジン（sandbox に allow-same-origin を付けない）。
  // ここを緩めると、リポジトリ内のスクリプトがブリッジの Cookie で /api と terminal を叩ける。
  const csp = html.headers['content-security-policy']
  assert.match(csp, /^sandbox allow-scripts allow-forms/)
  assert.ok(!csp.includes('allow-same-origin'), 'preview CSP must never allow same-origin')
  assert.equal(js.headers['content-security-policy'], csp, 'サブアセットにも同じ CSP を付ける')

  assert.equal(readPreviewFile(dir, 'b-news', '../package.json').ok, false)

  // シンボリックリンク脱出も拒否する
  const outside = path.join(os.tmpdir(), `secret-${Date.now()}.txt`)
  fs.writeFileSync(outside, 'secret')
  try {
    fs.symlinkSync(outside, path.join(dist, 'leak.txt'))
    assert.equal(readPreviewFile(dir, 'b-news', 'leak.txt').ok, false)
  } finally {
    fs.rmSync(outside, { force: true })
  }
})

test('preview: 静的成果物が無く scripts だけある場合は kind=app を返す', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pilot-app-'))
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: { start: 'node index.js' } }))
  const info = detectProjectPreview(dir, 'cli-app')
  assert.equal(info.kind, 'app')
  assert.equal(info.url, null)
  assert.equal(info.launchCmd, 'npm start')
})

test('preview: readPreviewFileAsync は HTML 書き換え・サブアセット・不透明オリジン CSP・脱出拒否を非同期で行う', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pilot-prev-async-'))
  const dist = path.join(dir, 'dist')
  const assets = path.join(dist, 'assets')
  fs.mkdirSync(assets, { recursive: true })
  fs.writeFileSync(
    path.join(dist, 'index.html'),
    '<html><head><title>Async App</title></head><body><script src="/assets/app.js"></script><link rel="stylesheet" href="/assets/app.css"></body></html>',
  )
  fs.writeFileSync(path.join(assets, 'app.js'), 'console.log("async-ok")')
  fs.writeFileSync(path.join(assets, 'app.css'), 'body { color: #111; }')
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: { dev: 'vite' } }))

  const html = await readPreviewFileAsync(dir, 'async-app', '')
  assert.equal(html.ok, true)
  const text = html.data.toString('utf8')
  assert.match(text, /<base href="\/api\/boards\/async-app\/preview-files\/">/)
  assert.match(text, /src="\/api\/boards\/async-app\/preview-files\/assets\/app\.js"/)
  assert.match(text, /href="\/api\/boards\/async-app\/preview-files\/assets\/app\.css"/)

  const js = await readPreviewFileAsync(dir, 'async-app', 'assets/app.js')
  assert.equal(js.ok, true)
  assert.match(js.type, /javascript/)
  assert.equal(js.data.toString('utf8'), 'console.log("async-ok")')

  const csp = html.headers['content-security-policy']
  assert.equal(csp, "sandbox allow-scripts allow-forms; frame-ancestors 'self'")
  assert.equal(html.headers['x-content-type-options'], 'nosniff')
  assert.equal(html.headers['referrer-policy'], 'no-referrer')
  assert.equal(html.headers['cache-control'], 'no-store')
  assert.equal(js.headers['content-security-policy'], csp)

  const traversal = await readPreviewFileAsync(dir, 'async-app', '../package.json')
  assert.equal(traversal.ok, false)
  assert.equal(traversal.code, 'BAD_REQUEST')

  const outside = path.join(os.tmpdir(), `secret-async-${Date.now()}.txt`)
  fs.writeFileSync(outside, 'secret')
  try {
    fs.symlinkSync(outside, path.join(dist, 'leak.txt'))
    const escaped = await readPreviewFileAsync(dir, 'async-app', 'leak.txt')
    assert.equal(escaped.ok, false)
    assert.equal(escaped.code, 'NOT_FOUND')
  } finally {
    fs.rmSync(outside, { force: true })
  }
})

test('preview: readPreviewFileAsync / readPreviewFile は package.json を読まず、ファイルミス時にキャッシュを破棄して新規ビルドを拾う', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pilot-prev-cache-'))
  const pubDir = path.join(dir, 'public')
  fs.mkdirSync(pubDir, { recursive: true })
  fs.writeFileSync(path.join(pubDir, 'index.html'), '<html><body>old public</body></html>')
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: { preview: 'vite preview' } }))
  clearStaticRootCache(dir)

  const readSyncSpy = t.mock.method(fs, 'readFileSync')
  const readAsyncSpy = t.mock.method(fs.promises, 'readFile')

  const first = await readPreviewFileAsync(dir, 'rebuilt', '')
  assert.equal(first.ok, true)
  assert.match(first.data.toString('utf8'), /old public/)

  const syncRes = readPreviewFile(dir, 'rebuilt', '')
  assert.equal(syncRes.ok, true)

  const pkgReadsSync = readSyncSpy.mock.calls.filter((c) => String(c.arguments[0]).endsWith('package.json'))
  const pkgReadsAsync = readAsyncSpy.mock.calls.filter((c) => String(c.arguments[0]).endsWith('package.json'))
  assert.equal(pkgReadsSync.length, 0, 'readPreviewFile must not read package.json')
  assert.equal(pkgReadsAsync.length, 0, 'readPreviewFileAsync must not read package.json')

  // public を削除して dist/index.html へ再ビルドしても、キャッシュミス経由で即座に新しい成果物を返す
  fs.rmSync(pubDir, { recursive: true, force: true })
  const distDir = path.join(dir, 'dist')
  fs.mkdirSync(distDir, { recursive: true })
  fs.writeFileSync(path.join(distDir, 'index.html'), '<html><body>fresh dist</body></html>')

  const rebuilt = await readPreviewFileAsync(dir, 'rebuilt', '')
  assert.equal(rebuilt.ok, true)
  assert.match(rebuilt.data.toString('utf8'), /fresh dist/)
})

test('repos.createNew は新規ディレクトリ + git init + repo登録 + board作成を一気に行う', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pilot-newproj-'))
  const scanDir = path.join(root, 'projects')
  fs.mkdirSync(scanDir, { recursive: true })
  const configPath = path.join(root, 'repos.json')
  const gitCalls = []
  const kanbanCalls = []

  const repos = createRepos(
    { reposPath: configPath },
    {
      boards: () => [],
      cwds: () => [],
      runner: (args) => {
        kanbanCalls.push(args)
        return { code: 0, stdout: 'created', stderr: '' }
      },
      runGit: (args, cwd) => {
        gitCalls.push({ args, cwd })
        fs.mkdirSync(path.join(cwd, '.git'), { recursive: true })
        return { code: 0, stdout: '', stderr: '' }
      },
    },
  )
  repos.setScanDirs([scanDir])

  const bad = await repos.createNew({ name: '///' })
  assert.equal(bad.ok, false)
  assert.equal(bad.code, 'BOARD_NAME_INVALID')

  const created = await repos.createNew({ name: 'B News Site' })
  assert.equal(created.ok, true)
  assert.equal(created.board.slug, 'b-news-site')
  assert.equal(fs.existsSync(path.join(scanDir, 'b-news-site', 'README.md')), true)
  assert.equal(gitCalls.length, 1)
  assert.ok(kanbanCalls.some((c) => c[0] === 'kanban' && c[2] === 'create' && c[3] === 'b-news-site'))

  const dup = await repos.createNew({ name: 'b-news-site' })
  assert.equal(dup.ok, false)
  assert.equal(dup.code, 'CONFLICT')
})
