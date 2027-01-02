/**
 * Inline spec markdown editor tests (`apps/web/src/lib/specEdit.js` + `SpecMarkdownSheet.jsx` contracts).
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { SPEC_CONTENT_MAX, getSpecEditability, parseSpecDraft } from '../src/lib/specEdit.js'

const root = path.resolve(import.meta.dirname, '../../..')
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8')

test('parseSpecDraft extracts title, unique batch headings, and UTF-8 byte size', () => {
  const md = [
    '# SPEC: Inline Editor',
    '',
    '### 1.1 Context',
    'Numbered headings are ignored.',
    '',
    '### Batch B1: Bridge route',
    '- **Objective**: Add PUT /api/specs/content',
    '',
    '### B2 — Sheet UI',
    '- 日本語テキスト',
    '',
    '### Batch B1: Duplicate reference',
    '- Should not be double-counted',
  ].join('\n')

  const meta = parseSpecDraft(md)
  assert.equal(meta.title, 'SPEC: Inline Editor')
  assert.equal(meta.batchCount, 2)
  assert.deepEqual(
    meta.batches.map((b) => b.id),
    ['B1', 'B2'],
  )
  assert.equal(meta.bytes, Buffer.byteLength(md, 'utf8'))
  assert.equal(meta.overLimit, false)
})

test('parseSpecDraft flags drafts exceeding SPEC_CONTENT_MAX (256 KiB)', () => {
  const big = '# Big\n' + 'x'.repeat(SPEC_CONTENT_MAX + 1)
  const meta = parseSpecDraft(big)
  assert.equal(meta.overLimit, true)
  assert.ok(meta.bytes > SPEC_CONTENT_MAX)
})

test('getSpecEditability enforces active, non-truncated SPEC*.md rules', () => {
  assert.deepEqual(
    getSpecEditability({ path: 'docs/SPEC-DEMO.md', markdown: '# Hi', truncated: false, archived: false }, 'docs/SPEC-DEMO.md'),
    { editable: true, showEditButton: true, reason: null },
  )
  assert.deepEqual(
    getSpecEditability({ path: 'docs/SPEC-BIG.md', markdown: '# Big', truncated: true, archived: false }, 'docs/SPEC-BIG.md'),
    { editable: false, showEditButton: true, reason: 'truncated' },
  )
  assert.deepEqual(
    getSpecEditability({ path: 'docs/SPEC-OLD.md', markdown: '# Old', truncated: false, archived: true }, 'docs/SPEC-OLD.md'),
    { editable: false, showEditButton: false, reason: 'archived' },
  )
  assert.deepEqual(
    getSpecEditability({ path: 'docs/README.md', markdown: '# Readme', truncated: false, archived: false }, 'docs/README.md'),
    { editable: false, showEditButton: false, reason: 'notSpec' },
  )
})

test('SpecMarkdownSheet wires PUT /api/specs/content, FormField, conflict reload, and unsaved confirmation', () => {
  const sheet = read('apps/web/src/components/SpecMarkdownSheet.jsx')
  assert.match(sheet, /api\('\/api\/specs\/content',\s*\{[\s\S]*?method:\s*'PUT'/)
  assert.match(sheet, /expectedMtime:\s*data\.mtime/)
  assert.match(sheet, /<FormField\s+label=\{t\('tasks\.specMdEditorLabel'\)\}\s+visuallyHiddenLabel>/)
  assert.match(sheet, /role="alertdialog"/)
  assert.match(sheet, /historyKey=\{sheetArm\}/)
  assert.match(sheet, /SPEC_MTIME_CONFLICT/)
  assert.match(sheet, /spec-md-reload/)

  const tasksPane = read('apps/web/src/features/TasksPane.jsx')
  assert.match(tasksPane, /onSaved=\{onSpecSaved\}/)

  const chatChrome = read('apps/web/src/features/chat/ChatChrome.jsx')
  assert.match(chatChrome, /onSaved=\{\(\)\s*=>\s*loadSpecJobs\(\)\}/)
})
