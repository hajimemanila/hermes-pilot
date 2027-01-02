import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

test('DEFAULT_LENS remains cockpit', () => {
  const lensSrc = read('apps/web/src/lib/lens.js')
  assert.match(lensSrc, /export\s+const\s+DEFAULT_LENS\s*=\s*'cockpit'/)
})

test('BoardPickerSheet supports inline POST /api/repos/new creation and empty-state guidance', () => {
  const src = read('apps/web/src/features/tasks/BoardPickerSheet.jsx')
  assert.match(src, /api\('\/api\/repos\/new',\s*\{\s*method:\s*'POST'/)
  assert.match(src, /<FormField\s+label=\{t\('autopilot\.project\.newLabel'\)\}>/)
  assert.match(src, /onRefreshBoards\?\.\(\)/)
  assert.match(src, /onSelect\(res\.board\.slug\)/)
  assert.match(src, /tasks\.boardEmptyHint/)
})

test('TaskListView renders TaskEmptyState when zero tasks exist and hides it when tasks load', () => {
  const listSrc = read('apps/web/src/features/tasks/TaskListView.jsx')
  assert.match(listSrc, /\{!loading && !tasks\.length \? \(\s*<TaskEmptyState/)
  assert.match(listSrc, /onOpenBoardPicker=\{\(\) => setBoardSheetOpen\(true\)\}/)
  assert.match(listSrc, /onOpenNewTask=\{\(\) => setCaptureOpen\(true\)\}/)

  const emptySrc = read('apps/web/src/features/tasks/TaskEmptyState.jsx')
  assert.match(emptySrc, /AUTOPILOT_RECIPES/)
  assert.match(emptySrc, /api\('\/api\/pipeline\/status'\)/)
  assert.match(emptySrc, /api\('\/api\/pipeline\/optimize',\s*\{\s*method:\s*'POST'/)
  assert.match(emptySrc, /HM_EVENTS\.OPEN_AUTOPILOT/)
})

test('ReviewPane renders actionable .ak-empty-card when !hasItems', () => {
  const src = read('apps/web/src/features/ReviewPane.jsx')
  const match = /\{!state\.loading && !hasItems \? \([\s\S]*?\) : null\}/.exec(src)
  assert.ok(match, 'Expected !hasItems empty block in ReviewPane.jsx')
  assert.match(match[0], /className="ak-empty-card"/)
  assert.match(match[0], /className="ak-empty-btn"/)
  assert.match(match[0], /setShowNew\(true\)/)
})

test('ChatTimeline renders starter prompt chips when no messages and no recent sessions exist', () => {
  const timelineSrc = read('apps/web/src/features/chat/ChatTimeline.jsx')
  assert.match(timelineSrc, /className="empty-starters"/)
  assert.match(timelineSrc, /className="empty-starter-chip"/)
  assert.match(timelineSrc, /onSelectStarterPrompt\(s\.prompt\)/)

  const paneSrc = read('apps/web/src/features/ChatPane.jsx')
  assert.match(paneSrc, /onSelectStarterPrompt/)
})

test('MemosPane distinguishes empty workspace from empty search filter', () => {
  const src = read('apps/web/src/features/MemosPane.jsx')
  assert.match(src, /!memos\.length && !query\.trim\(\) && filter === 'all'/)
  assert.match(src, /className="memos-empty-card"/)
  assert.match(src, /openEditor\(null\)/)
  assert.match(src, /<div className="empty">\{t\('notes\.empty'\)\}<\/div>/)
})

test('All new guided empty-state i18n keys exist in both en.json and ja.json', () => {
  const en = JSON.parse(read('apps/web/src/i18n/en.json'))
  const ja = JSON.parse(read('apps/web/src/i18n/ja.json'))
  const keys = [
    'tasks.boardEmptyHint',
    'tasks.emptyTitle',
    'tasks.emptyBadge',
    'tasks.emptySubNoBoard',
    'tasks.emptySubHasBoard',
    'tasks.emptyCreateProject',
    'tasks.emptyCreateTask',
    'tasks.emptyReadinessLabel',
    'tasks.emptyReadinessMissing',
    'tasks.emptyReadinessReady',
    'tasks.emptyReadinessOptimize',
    'tasks.emptyStartersHeading',
    'tasks.emptyOpenAutopilot',
    'chat.starterHead',
    'chat.starter1Label',
    'chat.starter1Prompt',
    'chat.starter2Label',
    'chat.starter2Prompt',
    'chat.starter3Label',
    'chat.starter3Prompt',
    'notes.emptyFirstTitle',
    'notes.emptyFirstBody',
  ]
  for (const k of keys) {
    assert.ok(typeof en[k] === 'string' && en[k].length > 0, `en.json missing ${k}`)
    assert.ok(typeof ja[k] === 'string' && ja[k].length > 0, `ja.json missing ${k}`)
  }
})
