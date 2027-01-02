/**
 * Native colored diff viewer, syntax tokenization, inline comment formatting,
 * PR action component wiring, and demo mock API tests.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { formatInlineDiffComment, parseUnifiedDiff, tokenizeCodeLine } from '../src/lib/diffViewer.js'
import { demoFetch, demoRoute, resetDemoState } from '../src/demo/mockApi.js'

const ROOT = path.resolve(import.meta.dirname, '../../..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

test('parseUnifiedDiff parses hunk headers, dual line numbers, additions, deletions, and context', () => {
  const sample = [
    'diff --git a/src/app.js b/src/app.js',
    '--- a/src/app.js',
    '+++ b/src/app.js',
    '@@ -10,4 +10,5 @@ export function demo() {',
    ' const a = 1',
    '-const b = 2',
    '+const b = 3',
    '+const c = 4',
    ' return a + b',
  ].join('\n')

  const rows = parseUnifiedDiff(sample)
  assert.equal(rows[0].kind, 'meta')
  assert.equal(rows[3].kind, 'hunk')
  assert.deepEqual(
    rows.slice(4).map((r) => ({ kind: r.kind, oldLine: r.oldLine, newLine: r.newLine, sign: r.sign })),
    [
      { kind: 'ctx', oldLine: 10, newLine: 10, sign: ' ' },
      { kind: 'del', oldLine: 11, newLine: null, sign: '-' },
      { kind: 'add', oldLine: null, newLine: 11, sign: '+' },
      { kind: 'add', oldLine: null, newLine: 12, sign: '+' },
      { kind: 'ctx', oldLine: 12, newLine: 13, sign: ' ' },
    ],
  )
})

test('tokenizeCodeLine tints keywords, strings, numbers, and comments without dependencies', () => {
  const tokens = tokenizeCodeLine('const count = 42 // "note"')
  assert.ok(tokens.some((t) => t.type === 'keyword' && t.text === 'const'))
  assert.ok(tokens.some((t) => t.type === 'number' && t.text === '42'))
  assert.ok(tokens.some((t) => t.type === 'comment' && t.text.includes('// "note"')))

  const strTokens = tokenizeCodeLine('return "hello world"')
  assert.ok(strTokens.some((t) => t.type === 'keyword' && t.text === 'return'))
  assert.ok(strTokens.some((t) => t.type === 'string' && t.text === '"hello world"'))
})

test('formatInlineDiffComment formats structured file:line prefix and quoted snippet', () => {
  const text = formatInlineDiffComment({
    file: 'apps/web/src/App.jsx',
    lineNumber: 42,
    lineText: '  const ok = true',
    note: 'Please guard against null here',
  })
  assert.ok(text.startsWith('apps/web/src/App.jsx:42\n'))
  assert.match(text, /> const ok = true/)
  assert.match(text, /Please guard against null here/)
})

test('TaskDetailSheet wires DiffViewer, full=1 diff expansion, inline comments, and TaskPrActions with HoldButton', () => {
  const detailSrc = read('apps/web/src/features/tasks/TaskDetailSheet.jsx')
  const prSrc = read('apps/web/src/features/tasks/TaskPrActions.jsx')
  const pkg = JSON.parse(read('package.json'))

  assert.match(detailSrc, /<DiffViewer/)
  assert.match(detailSrc, /&full=1/)
  assert.match(detailSrc, /\/comment`/)
  assert.match(detailSrc, /\/api\/capabilities/)
  assert.match(detailSrc, /<TaskPrActions/)
  assert.match(prSrc, /<HoldButton/)
  assert.match(prSrc, /\/pr`/)
  assert.match(prSrc, /hasGhCli === false/)
  assert.match(prSrc, /'main'/)
  assert.match(prSrc, /'master'/)
  assert.match(prSrc, /'head'/)
  assert.match(prSrc, /tasks\.prProtectedBranchWarning/)
  assert.match(prSrc, /tasks\.prInvalidBranchWarning/)

  const en = JSON.parse(read('apps/web/src/i18n/en.json'))
  const ja = JSON.parse(read('apps/web/src/i18n/ja.json'))
  for (const key of ['tasks.prProtectedBranchWarning', 'tasks.prInvalidBranchWarning']) {
    assert.equal(typeof en[key], 'string')
    assert.equal(typeof ja[key], 'string')
  }

  // Zero new frontend dependencies added to package.json
  assert.deepEqual(Object.keys(pkg.dependencies).sort(), ['@xterm/addon-fit', '@xterm/xterm', 'node-pty', 'ws'])
})

test('demo mock API supports full=1 diff expansion, POST .../pr, and follow-up task creation', async () => {
  resetDemoState()
  assert.equal(demoRoute('/api/boards/mobile/tasks/t_demo_done/pr').name, 'board.taskPr')

  const clipped = await demoFetch('/api/boards/mobile/tasks/t_demo_done/diff?file=apps/web/src/demo/mockApi.js')
  assert.equal(clipped.ok, true)
  assert.equal(clipped.truncated, true)
  assert.equal(clipped.full, false)

  const expanded = await demoFetch('/api/boards/mobile/tasks/t_demo_done/diff?file=apps/web/src/demo/mockApi.js&full=1')
  assert.equal(expanded.ok, true)
  assert.equal(expanded.truncated, false)
  assert.equal(expanded.full, true)
  assert.match(expanded.text, /expanded full diff context/)

  const pr = await demoFetch('/api/boards/mobile/tasks/t_demo_done/pr', {
    method: 'POST',
    body: { branch: 'feat/demo', title: 'Demo PR' },
  })
  assert.equal(pr.ok, true)
  assert.match(pr.url, /^https:\/\/github\.com\//)

  const created = await demoFetch('/api/boards/mobile/tasks', {
    method: 'POST',
    body: { title: 'Follow-up (mockApi.js:12): fix edge case', body: 'details', priority: 1 },
  })
  assert.equal(created.ok, true)
  assert.equal(created.created, true)

  resetDemoState()
})
