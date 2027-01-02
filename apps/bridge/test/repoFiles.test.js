import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import {
  REPO_FILES_DEFAULT_LIMIT,
  REPO_FILES_MAX_INDEX,
  REPO_FILES_MAX_LIMIT,
  REPO_FILES_TTL_MS,
  createRepoFiles,
  filterRepoFiles,
  scoreRepoFile,
} from '../src/repo-files.js'

function makeTempDir(prefix = 'hm-repo-files-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function writeFile(root, rel, content = 'ok\n') {
  const abs = path.join(root, rel)
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  fs.writeFileSync(abs, content)
  return abs
}

test('Git リポジトリで .gitignore を尊重し、追跡・未追跡ファイルを返す', async (t) => {
  const dir = makeTempDir()
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))

  execFileSync('git', ['init', '-q'], { cwd: dir })
  writeFile(dir, '.gitignore', 'ignored.log\nsecret/\n')
  writeFile(dir, 'README.md', '# demo\n')
  writeFile(dir, 'src/index.js', 'export const x = 1\n')
  writeFile(dir, 'src/features/ChatComposer.jsx', 'export default null\n')
  writeFile(dir, 'ignored.log', 'skip me\n')
  writeFile(dir, 'secret/token.txt', 'skip me too\n')
  execFileSync('git', ['add', '.gitignore', 'README.md', 'src/index.js'], { cwd: dir })

  const svc = createRepoFiles()
  const res = await svc.list(dir)
  assert.ok(res.files.includes('README.md'))
  assert.ok(res.files.includes('src/index.js'))
  assert.ok(res.files.includes('src/features/ChatComposer.jsx'))
  assert.equal(res.files.includes('ignored.log'), false)
  assert.equal(res.files.includes('secret/token.txt'), false)
  assert.equal(res.files.some((f) => f.startsWith('.git/')), false)
})

test('非 Git ディレクトリでは .git や node_modules などの依存ディレクトリを除外する', async (t) => {
  const dir = makeTempDir()
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))

  writeFile(dir, 'package.json', '{}')
  writeFile(dir, 'src/app.js', 'console.log(1)\n')
  writeFile(dir, 'node_modules/pkg/index.js', 'module.exports = 1\n')
  writeFile(dir, 'dist/bundle.js', 'minified\n')
  writeFile(dir, '.venv/bin/python', 'bin\n')

  const svc = createRepoFiles()
  const res = await svc.list(dir)
  assert.deepEqual(res.files, ['package.json', 'src/app.js'])
  assert.equal(res.total, 2)
  assert.equal(res.truncated, false)
})

test('リポジトリ外を指す symlink（ファイル・ディレクトリ）は除外し、内部 symlink のみ安全に扱う', async (t) => {
  const dir = makeTempDir()
  const outside = makeTempDir('hm-outside-')
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true })
    fs.rmSync(outside, { recursive: true, force: true })
  })

  writeFile(dir, 'inside.txt', 'safe\n')
  const outsideFile = writeFile(outside, 'secret.txt', 'do not expose\n')
  fs.symlinkSync(outsideFile, path.join(dir, 'escape-file.txt'))
  fs.symlinkSync(outside, path.join(dir, 'escape-dir'))
  fs.symlinkSync(path.join(dir, 'inside.txt'), path.join(dir, 'alias-inside.txt'))

  // 非 Git 走査での検証
  const svc = createRepoFiles()
  const resNonGit = await svc.list(dir)
  assert.ok(resNonGit.files.includes('inside.txt'))
  assert.ok(resNonGit.files.includes('alias-inside.txt'))
  assert.equal(resNonGit.files.includes('escape-file.txt'), false)
  assert.equal(resNonGit.files.some((f) => f.includes('escape-dir') || f.includes('secret.txt')), false)

  // Git 経路での検証
  execFileSync('git', ['init', '-q'], { cwd: dir })
  svc.clear()
  const resGit = await svc.list(dir)
  assert.ok(resGit.files.includes('inside.txt'))
  assert.ok(resGit.files.includes('alias-inside.txt'))
  assert.equal(resGit.files.includes('escape-file.txt'), false)
  assert.equal(resGit.files.some((f) => f.includes('escape-dir') || f.includes('secret.txt')), false)
})

test('TTL キャッシュが有効期間中は再走査せず、期限切れ後に再取得する', async (t) => {
  const dir = makeTempDir()
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))

  writeFile(dir, 'a.js', '1')
  let clock = 1000
  const svc = createRepoFiles({ ttlMs: 5000, now: () => clock })

  const first = await svc.list(dir)
  assert.deepEqual(first.files, ['a.js'])

  writeFile(dir, 'b.js', '2')
  clock += 1000
  const cached = await svc.list(dir)
  assert.deepEqual(cached.files, ['a.js'])

  clock += 6000
  const refreshed = await svc.list(dir)
  assert.deepEqual(refreshed.files, ['a.js', 'b.js'])
})

test('クエリのあいまい検索順位と上限クランプが正しく動く', () => {
  assert.ok(REPO_FILES_TTL_MS > 0)
  assert.ok(REPO_FILES_MAX_INDEX >= 1000)
  assert.equal(REPO_FILES_DEFAULT_LIMIT, 50)
  assert.equal(REPO_FILES_MAX_LIMIT, 200)

  const files = [
    'README.md',
    'apps/web/src/features/chat/ChatComposer.jsx',
    'apps/web/src/features/chat/useChatComposer.js',
    'apps/web/src/lib/composerKey.js',
    'apps/bridge/src/contracts/routes.js',
  ]

  assert.ok(scoreRepoFile('apps/web/src/features/chat/ChatComposer.jsx', 'chatcomp') > 0)
  assert.equal(scoreRepoFile('README.md', 'zzz'), -1)

  const filtered = filterRepoFiles(files, { q: 'chatcomp', limit: 2 })
  assert.equal(filtered.files.length, 2)
  assert.equal(filtered.files[0], 'apps/web/src/features/chat/ChatComposer.jsx')
  assert.equal(filtered.total, 2)
  assert.equal(filtered.truncated, false)

  const limited = filterRepoFiles(files, { limit: 2 })
  assert.equal(limited.files.length, 2)
  assert.equal(limited.total, 5)
  assert.equal(limited.truncated, true)
})
