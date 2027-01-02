/**
 * `writeSpecContent` (`apps/bridge/src/specs.js`) unit tests:
 * atomic write, specParseCache invalidation, path/filename/size/truncated guards,
 * and optimistic concurrency (`expectedMtime` -> HTTP 409).
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  SPEC_CONTENT_MAX,
  clearSpecCache,
  listSpecs,
  readSpecContent,
  writeSpecContent,
} from '../src/specs.js'

function mkRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hp-spec-write-'))
  fs.mkdirSync(path.join(dir, 'docs'), { recursive: true })
  return dir
}

test('writeSpecContent writes atomically, invalidates specParseCache, and returns updated metadata', () => {
  const root = mkRepo()
  try {
    const file = path.join(root, 'docs', 'SPEC-EDIT.md')
    fs.writeFileSync(
      file,
      '# SPEC: Initial Title\n\n### Batch A1: First task\n\n- **Objective**: Original goal\n',
      'utf8',
    )

    // Warm specParseCache via listSpecs
    const beforeList = listSpecs(root)
    assert.equal(beforeList.length, 1)
    assert.equal(beforeList[0].title, 'SPEC: Initial Title')
    assert.equal(beforeList[0].batches.length, 1)

    const loaded = readSpecContent(root, 'docs/SPEC-EDIT.md')
    const updatedMarkdown = [
      '# SPEC: Revised Title',
      '',
      '### Batch A1: Updated first task',
      '',
      '- **Objective**: Fix verification command',
      '- Run `npm test`',
      '',
      '### Batch A2: Second task',
      '',
      '- **Objective**: Verify UI',
      '',
    ].join('\n')

    const saved = writeSpecContent(root, 'docs/SPEC-EDIT.md', {
      markdown: updatedMarkdown,
      expectedMtime: loaded.mtime,
    })

    assert.equal(saved.ok, true)
    assert.equal(saved.path, 'docs/SPEC-EDIT.md')
    assert.equal(saved.title, 'SPEC: Revised Title')
    assert.equal(saved.batchCount, 2)
    assert.equal(saved.batches.length, 2)
    assert.equal(saved.batches[0].title, 'Updated first task')
    assert.equal(saved.batches[1].id, 'A2')
    assert.equal(saved.archived, false)
    assert.equal(saved.status, 'active')
    assert.equal(saved.truncated, false)
    assert.equal(saved.bytes, Buffer.byteLength(updatedMarkdown, 'utf8'))
    assert.equal(fs.readFileSync(file, 'utf8'), updatedMarkdown)

    // specParseCache must be invalidated so listSpecs sees the revised batches immediately
    const afterList = listSpecs(root)
    assert.equal(afterList[0].title, 'SPEC: Revised Title')
    assert.equal(afterList[0].batches.length, 2)
    assert.equal(afterList[0].batches[0].title, 'Updated first task')
  } finally {
    clearSpecCache()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('writeSpecContent rejects path traversal, external symlinks, and non-SPEC filenames with 400', () => {
  const root = mkRepo()
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hp-spec-out-'))
  try {
    const outsideSpec = path.join(outsideDir, 'SPEC-OUTSIDE.md')
    fs.writeFileSync(outsideSpec, '# Outside\n', 'utf8')
    const notesFile = path.join(root, 'docs', 'NOTES.md')
    fs.writeFileSync(notesFile, '# Notes\n', 'utf8')
    const linkPath = path.join(root, 'docs', 'SPEC-LINK.md')
    fs.symlinkSync(outsideSpec, linkPath)

    assert.throws(
      () => writeSpecContent(root, '', { markdown: '# x', expectedMtime: 1 }),
      (e) => e.code === 'SPEC_PATH_REQUIRED' && e.statusCode === 400,
    )
    assert.throws(
      () => writeSpecContent(root, '/etc/passwd', { markdown: '# x', expectedMtime: 1 }),
      (e) => e.code === 'SPEC_PATH_NOT_RELATIVE' && e.statusCode === 400,
    )
    assert.throws(
      () => writeSpecContent(root, '../SPEC-OUTSIDE.md', { markdown: '# x', expectedMtime: 1 }),
      (e) => e.code === 'SPEC_PATH_OUTSIDE' && e.statusCode === 400,
    )
    assert.throws(
      () => writeSpecContent(root, 'docs/SPEC-LINK.md', { markdown: '# x', expectedMtime: 1 }),
      (e) => e.code === 'SPEC_PATH_OUTSIDE' && e.statusCode === 400,
    )
    assert.throws(
      () => writeSpecContent(root, 'docs/NOTES.md', { markdown: '# x', expectedMtime: 1 }),
      (e) => e.code === 'SPEC_FILE_INVALID' && e.statusCode === 400,
    )
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
    fs.rmSync(outsideDir, { recursive: true, force: true })
  }
})

test('writeSpecContent rejects oversized payloads and truncated files on disk with 400', () => {
  const root = mkRepo()
  try {
    const normalFile = path.join(root, 'docs', 'SPEC-NORMAL.md')
    fs.writeFileSync(normalFile, '# Normal\n', 'utf8')
    const normalStat = fs.statSync(normalFile)

    const oversized = '# Too large\n' + 'x'.repeat(SPEC_CONTENT_MAX + 10)
    assert.throws(
      () =>
        writeSpecContent(root, 'docs/SPEC-NORMAL.md', {
          markdown: oversized,
          expectedMtime: normalStat.mtimeMs,
        }),
      (e) => e.code === 'SPEC_CONTENT_TOO_LARGE' && e.statusCode === 400,
    )
    assert.throws(
      () =>
        writeSpecContent(root, 'docs/SPEC-NORMAL.md', {
          markdown: null,
          expectedMtime: normalStat.mtimeMs,
        }),
      (e) => e.code === 'SPEC_CONTENT_REQUIRED' && e.statusCode === 400,
    )

    // File larger than SPEC_CONTENT_MAX on disk (readSpecContent reports truncated: true)
    const bigFile = path.join(root, 'docs', 'SPEC-BIG.md')
    const bigBody = '# Big\n' + 'a'.repeat(SPEC_CONTENT_MAX + 512)
    fs.writeFileSync(bigFile, bigBody, 'utf8')
    const bigLoaded = readSpecContent(root, 'docs/SPEC-BIG.md')
    assert.equal(bigLoaded.truncated, true)

    assert.throws(
      () =>
        writeSpecContent(root, 'docs/SPEC-BIG.md', {
          markdown: '# Truncated overwrite attempt\n',
          expectedMtime: bigLoaded.mtime,
        }),
      (e) => e.code === 'SPEC_TRUNCATED_READONLY' && e.statusCode === 400,
    )
    assert.equal(fs.readFileSync(bigFile, 'utf8').length, bigBody.length)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('writeSpecContent returns 409 on stale expectedMtime and 404 on missing file', () => {
  const root = mkRepo()
  try {
    const file = path.join(root, 'docs', 'SPEC-CONFLICT.md')
    fs.writeFileSync(file, '# Initial\n', 'utf8')
    const loaded = readSpecContent(root, 'docs/SPEC-CONFLICT.md')

    // Simulate concurrent external edit changing mtime
    const future = new Date(Date.now() + 5000)
    fs.writeFileSync(file, '# Externally Edited\n', 'utf8')
    fs.utimesSync(file, future, future)

    assert.throws(
      () =>
        writeSpecContent(root, 'docs/SPEC-CONFLICT.md', {
          markdown: '# Stale Save\n',
          expectedMtime: loaded.mtime,
        }),
      (e) => e.code === 'SPEC_MTIME_CONFLICT' && e.statusCode === 409,
    )
    // Disk content must remain untouched
    assert.equal(fs.readFileSync(file, 'utf8'), '# Externally Edited\n')

    assert.throws(
      () =>
        writeSpecContent(root, 'docs/SPEC-MISSING.md', {
          markdown: '# Missing\n',
          expectedMtime: 12345,
        }),
      (e) => e.code === 'SPEC_READ_FAILED' && e.statusCode === 404,
    )
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
