/**
 * Dedicated unit tests for canonical path containment helpers
 * (`apps/bridge/src/lib/path-containment.js`).
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  isPathInside,
  isSymlinkSync,
  realpathSafe,
  realpathSafeAsync,
  resolveCanonicalPath,
} from '../src/lib/path-containment.js'

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hm-path-containment-'))
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

function fsError(code, message = code) {
  return Object.assign(new Error(message), { code })
}

test('isPathInside: handles nullish inputs, exact matches, nested paths, sibling prefixes, and trailing separators', () => {
  // Nullish and empty inputs
  assert.equal(isPathInside(null, '/repo/file.js'), false)
  assert.equal(isPathInside(undefined, '/repo/file.js'), false)
  assert.equal(isPathInside('', '/repo/file.js'), false)
  assert.equal(isPathInside('/repo', null), false)
  assert.equal(isPathInside('/repo', undefined), false)
  assert.equal(isPathInside('/repo', ''), false)
  assert.equal(isPathInside(null, null), false)

  // Exact root match
  assert.equal(isPathInside('/repo', '/repo'), true)

  // Nested path inside root
  assert.equal(isPathInside('/repo', '/repo/src/index.js'), true)

  // Sibling prefix collision must not match
  assert.equal(isPathInside('/repo', '/repo-other/index.js'), false)
  assert.equal(isPathInside('/repo', '/other/index.js'), false)

  // Roots ending with path.sep (filesystem root and explicit trailing separator)
  const fsRoot = path.parse(process.cwd()).root
  assert.equal(isPathInside(fsRoot, path.join(fsRoot, 'etc', 'hosts')), true)
  assert.equal(isPathInside(`/repo${path.sep}`, `/repo${path.sep}src${path.sep}index.js`), true)
  assert.equal(isPathInside(`/repo${path.sep}`, `/repo-other${path.sep}index.js`), false)
})

test('realpathSafe: resolves existing paths and symlinks, returns null for missing or dangling targets', (t) => {
  const tmp = makeTempDir(t)
  const canonicalTmp = fs.realpathSync(tmp)
  const file = path.join(tmp, 'file.txt')
  fs.writeFileSync(file, 'ok')

  const validLink = path.join(tmp, 'valid-link')
  fs.symlinkSync(file, validLink)

  const missing = path.join(tmp, 'does-not-exist.txt')
  const danglingLink = path.join(tmp, 'dangling-link')
  fs.symlinkSync(missing, danglingLink)

  assert.equal(realpathSafe(file), path.join(canonicalTmp, 'file.txt'))
  assert.equal(realpathSafe(validLink), path.join(canonicalTmp, 'file.txt'))
  assert.equal(realpathSafe(missing), null)
  assert.equal(realpathSafe(danglingLink), null)
})

test('realpathSafeAsync: resolves existing paths and symlinks, returns null for missing or dangling targets', async (t) => {
  const tmp = makeTempDir(t)
  const canonicalTmp = fs.realpathSync(tmp)
  const file = path.join(tmp, 'async.txt')
  fs.writeFileSync(file, 'ok')

  const validLink = path.join(tmp, 'valid-async-link')
  fs.symlinkSync(file, validLink)

  const missing = path.join(tmp, 'missing-async.txt')
  const danglingLink = path.join(tmp, 'dangling-async-link')
  fs.symlinkSync(missing, danglingLink)

  assert.equal(await realpathSafeAsync(file), path.join(canonicalTmp, 'async.txt'))
  assert.equal(await realpathSafeAsync(validLink), path.join(canonicalTmp, 'async.txt'))
  assert.equal(await realpathSafeAsync(missing), null)
  assert.equal(await realpathSafeAsync(danglingLink), null)
})

test('isSymlinkSync: distinguishes valid/dangling symlinks from regular files, directories, and missing paths', (t) => {
  const tmp = makeTempDir(t)
  const file = path.join(tmp, 'regular.txt')
  const subdir = path.join(tmp, 'subdir')
  fs.writeFileSync(file, 'ok')
  fs.mkdirSync(subdir)

  const validLink = path.join(tmp, 'valid-link')
  fs.symlinkSync(file, validLink)

  const danglingLink = path.join(tmp, 'dangling-link')
  fs.symlinkSync(path.join(tmp, 'nonexistent'), danglingLink)

  assert.equal(isSymlinkSync(validLink), true)
  assert.equal(isSymlinkSync(danglingLink), true)
  assert.equal(isSymlinkSync(file), false)
  assert.equal(isSymlinkSync(subdir), false)
  assert.equal(isSymlinkSync(path.join(tmp, 'missing')), false)
})

test('resolveCanonicalPath: handles nullish targetPath, negative hopsLeft, existing paths, missing leaves, and ENOTDIR', (t) => {
  const tmp = makeTempDir(t)
  const canonicalTmp = fs.realpathSync(tmp)
  const file = path.join(tmp, 'existing.txt')
  fs.writeFileSync(file, 'ok')

  // Nullish targetPath falls back to '' -> path.resolve('') -> process.cwd()
  const canonicalCwd = fs.realpathSync(process.cwd())
  assert.equal(resolveCanonicalPath(null), canonicalCwd)
  assert.equal(resolveCanonicalPath(undefined), canonicalCwd)

  // Negative hopsLeft returns null immediately
  assert.equal(resolveCanonicalPath(file, -1), null)

  // Existing file
  assert.equal(resolveCanonicalPath(file), path.join(canonicalTmp, 'existing.txt'))

  // Missing leaf and multi-level missing descendants under an existing directory
  assert.equal(
    resolveCanonicalPath(path.join(tmp, 'new-dir', 'nested', 'leaf.txt')),
    path.join(canonicalTmp, 'new-dir', 'nested', 'leaf.txt'),
  )

  // Missing leaf under a symlinked directory resolves through the symlinked ancestor
  const realDir = path.join(tmp, 'real-dir')
  fs.mkdirSync(realDir)
  const dirLink = path.join(tmp, 'dir-link')
  fs.symlinkSync(realDir, dirLink)
  assert.equal(
    resolveCanonicalPath(path.join(dirLink, 'future', 'file.txt')),
    path.join(canonicalTmp, 'real-dir', 'future', 'file.txt'),
  )

  // ENOTDIR: path beneath a regular file resolves the file ancestor and rejoins trailing segments
  assert.equal(
    resolveCanonicalPath(path.join(file, 'not-a-dir', 'child.txt')),
    path.join(canonicalTmp, 'existing.txt', 'not-a-dir', 'child.txt'),
  )
})

test('resolveCanonicalPath: follows dangling symlinks and rejects symlink cycles and excessive hop chains', (t) => {
  const tmp = makeTempDir(t)
  const canonicalTmp = fs.realpathSync(tmp)

  // Dangling relative symlink pointing to a missing file
  const danglingRel = path.join(tmp, 'dangling-rel')
  fs.symlinkSync('./missing-target.txt', danglingRel)
  assert.equal(
    resolveCanonicalPath(danglingRel),
    path.join(canonicalTmp, 'missing-target.txt'),
  )

  // Dangling chain within hop limit
  const hop2 = path.join(tmp, 'hop-2')
  const hop1 = path.join(tmp, 'hop-1')
  fs.symlinkSync(path.join(tmp, 'final-missing.txt'), hop2)
  fs.symlinkSync(hop2, hop1)
  assert.equal(
    resolveCanonicalPath(hop1),
    path.join(canonicalTmp, 'final-missing.txt'),
  )

  // Same dangling chain exceeding explicit hop budget returns null via recursive hopsLeft < 0
  assert.equal(resolveCanonicalPath(hop1, 1), null)

  // Dangling chain exceeding default MAX_SYMLINK_HOPS (40) returns null
  const chainDir = path.join(tmp, 'long-chain')
  fs.mkdirSync(chainDir)
  let nextTarget = path.join(chainDir, 'terminal-missing.txt')
  for (let i = 41; i >= 0; i -= 1) {
    const linkPath = path.join(chainDir, `link-${i}`)
    fs.symlinkSync(nextTarget, linkPath)
    nextTarget = linkPath
  }
  assert.equal(resolveCanonicalPath(path.join(chainDir, 'link-0')), null)

  // Direct symlink cycle triggers ELOOP -> returns null
  const cycleA = path.join(tmp, 'cycle-a')
  const cycleB = path.join(tmp, 'cycle-b')
  fs.symlinkSync(cycleB, cycleA)
  fs.symlinkSync(cycleA, cycleB)
  assert.equal(resolveCanonicalPath(cycleA), null)

  // Missing path inside a symlink cycle returns null when ancestor resolves to null
  assert.equal(resolveCanonicalPath(path.join(cycleA, 'child.txt')), null)
})

test('resolveCanonicalPath: handles mocked EACCES on realpathSync, lstatSync, and readlinkSync', (t) => {
  const tmp = makeTempDir(t)
  const target = path.join(tmp, 'secret.txt')

  // EACCES from fs.realpathSync -> returns null
  t.mock.method(fs, 'realpathSync', () => {
    throw fsError('EACCES', 'permission denied on realpath')
  })
  assert.equal(resolveCanonicalPath(target), null)
  t.mock.restoreAll()

  // ENOENT from fs.realpathSync + EACCES from fs.lstatSync -> returns null
  t.mock.method(fs, 'realpathSync', () => {
    throw fsError('ENOENT', 'not found')
  })
  t.mock.method(fs, 'lstatSync', () => {
    throw fsError('EACCES', 'permission denied on lstat')
  })
  assert.equal(resolveCanonicalPath(target), null)
  t.mock.restoreAll()

  // Dangling symlink where fs.readlinkSync throws -> returns null
  const dangling = path.join(tmp, 'unreadable-link')
  fs.symlinkSync(path.join(tmp, 'missing-leaf'), dangling)
  t.mock.method(fs, 'readlinkSync', () => {
    throw fsError('EACCES', 'permission denied on readlink')
  })
  assert.equal(resolveCanonicalPath(dangling), null)
})

test('resolveCanonicalPath: handles filesystem root termination, non-symlink lstat fallback, and null ancestor', (t) => {
  const fsRoot = path.parse(process.cwd()).root

  // Filesystem root where realpathSync and lstatSync both report ENOENT terminates at parent === resolved
  t.mock.method(fs, 'realpathSync', () => {
    throw fsError('ENOENT', 'root missing')
  })
  t.mock.method(fs, 'lstatSync', () => {
    throw fsError('ENOENT', 'root missing')
  })
  assert.equal(resolveCanonicalPath(fsRoot), fsRoot)
  t.mock.restoreAll()

  // Parent fails with EACCES while child fails with ENOENT -> canonicalParent is null -> returns null
  const childPath = path.join(fsRoot, 'blocked-parent', 'missing-child')
  const parentPath = path.dirname(childPath)
  t.mock.method(fs, 'realpathSync', (p) => {
    if (p === parentPath) throw fsError('EACCES', 'parent denied')
    throw fsError('ENOENT', 'child missing')
  })
  t.mock.method(fs, 'lstatSync', () => {
    throw fsError('ENOENT', 'missing')
  })
  assert.equal(resolveCanonicalPath(childPath), null)
  t.mock.restoreAll()

  // Non-symlink lstat result after ENOENT from realpathSync falls through to ancestor resolution
  const tmp = makeTempDir(t)
  const canonicalTmp = fs.realpathSync(tmp)
  const file = path.join(tmp, 'race.txt')
  fs.writeFileSync(file, 'ok')
  const origRealpath = fs.realpathSync.bind(fs)
  t.mock.method(fs, 'realpathSync', (p) => {
    if (p === path.resolve(file)) throw fsError('ENOENT', 'simulated race')
    return origRealpath(p)
  })
  assert.equal(resolveCanonicalPath(file), path.join(canonicalTmp, 'race.txt'))
})
