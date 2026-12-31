import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { stableState } from '../src/lib/stableState.js'

const ROOT = path.resolve(import.meta.dirname, '../../..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

test('stableState returns previous reference for deeply equal polled payloads', () => {
  const prevOverview = {
    bridge: { ok: true, version: '0.3.2' },
    runningTasks: 2,
    system: { memory: { used: 1024, total: 4096 }, disk: { free: 2048 } },
    kanban: { todo: 3, running: 2, done: 10 },
  }
  const nextOverview = {
    kanban: { done: 10, running: 2, todo: 3 },
    system: { disk: { free: 2048 }, memory: { total: 4096, used: 1024 } },
    runningTasks: 2,
    bridge: { version: '0.3.2', ok: true },
  }
  assert.equal(stableState(prevOverview, nextOverview), prevOverview)

  const prevReports = [
    { sessionId: 's1', at: 1700000000000, kind: 'pipeline', label: 'Batch 1', meta: { ok: true } },
    { sessionId: 's2', at: 1700000005000, kind: 'review', label: 'Task 2', meta: { ok: false } },
  ]
  const nextReports = structuredClone(prevReports)
  assert.equal(stableState(prevReports, nextReports), prevReports)

  const prevLiveTurns = [{ sessionId: 's1', tool: 'read_file', startedAt: 1700000001000 }]
  const nextLiveTurns = [{ sessionId: 's1', tool: 'read_file', startedAt: 1700000001000 }]
  assert.equal(stableState(prevLiveTurns, nextLiveTurns), prevLiveTurns)

  const prevUsage = { cacheHitRate: 0.82, costUsd: 1.24, tokens: { in: 1000, out: 500 } }
  const nextUsage = { cacheHitRate: 0.82, costUsd: 1.24, tokens: { in: 1000, out: 500 } }
  assert.equal(stableState(prevUsage, nextUsage), prevUsage)
})

test('stableState returns new reference when nested fields, arrays, or key sets change', () => {
  const prev = {
    bridge: { ok: true },
    items: [{ id: 'a', count: 1 }, { id: 'b', count: 2 }],
  }

  const changedNested = {
    bridge: { ok: true },
    items: [{ id: 'a', count: 1 }, { id: 'b', count: 3 }],
  }
  assert.equal(stableState(prev, changedNested), changedNested)

  const shorterArray = {
    bridge: { ok: true },
    items: [{ id: 'a', count: 1 }],
  }
  assert.equal(stableState(prev, shorterArray), shorterArray)

  const extraKey = { ...prev, extra: true }
  assert.equal(stableState(prev, extraKey), extraKey)

  const missingKey = { bridge: { ok: true } }
  assert.equal(stableState(prev, missingKey), missingKey)

  assert.equal(stableState(null, prev), prev)
  assert.equal(stableState(prev, null), null)
  const emptyObj = {}
  assert.equal(stableState([], emptyObj), emptyObj)
  const emptyArr = []
  assert.equal(stableState({}, emptyArr), emptyArr)
})

test('stableState handles primitives, NaN, undefined values, and does not mutate inputs', () => {
  assert.equal(stableState(0, 0), 0)
  assert.equal(stableState(null, null), null)
  assert.ok(Number.isNaN(stableState(NaN, NaN)))

  const a = { k: undefined }
  const b = { m: undefined }
  assert.equal(stableState(a, b), b)

  const frozenPrev = Object.freeze({ nested: Object.freeze({ value: 1 }), list: Object.freeze([1, 2]) })
  const frozenNext = Object.freeze({ nested: Object.freeze({ value: 1 }), list: Object.freeze([1, 2]) })
  assert.equal(stableState(frozenPrev, frozenNext), frozenPrev)
})

test('App.jsx gates all five polled root state setters with stableState', () => {
  const app = read('apps/web/src/App.jsx')
  assert.match(app, /import \{ stableState \} from '\.\/lib\/stableState\.js'/)
  assert.match(app, /setOverview\(\(prev\) => stableState\(prev, data\)\)/)
  assert.match(app, /setChatReportItems\(\(prev\) => stableState\(prev, items\)\)/)
  assert.equal((app.match(/setReviewItems\(\(prev\) => stableState\(prev, items\)\)/g) || []).length, 2)
  assert.match(app, /setUsageData\(\(prev\) => stableState\(prev, data\)\)/)
  assert.match(app, /setLiveTurnsList\(\(prev\) => stableState\(prev, e\.detail\.items\)\)/)
})

test('App.jsx memoizes mounted pane boundaries and FxLayer and stabilizes pane callbacks', () => {
  const app = read('apps/web/src/App.jsx')
  assert.match(app, /const TasksPane = memo\(TasksPaneBase\)/)
  assert.match(app, /const FxLayer = memo\(FxLayerBase\)/)
  assert.match(app, /const lazyNamed = \(importer, name\) =>\s*memo\(/)
  assert.match(app, /const MemoTermPane = memo\(TermPane\)/)

  for (const name of [
    'onConsumedFocusBoard',
    'onConsumedTaskTool',
    'onConsumedPendingInboxOpen',
    'onConsumedFocus',
    'onOpenChat',
    'onConsumedOpen',
    'onConsumedDiscuss',
  ]) {
    assert.match(app, new RegExp(`const ${name} = useCallback\\(`), `${name} must be stabilized with useCallback`)
  }
})

test('SettingsPane.jsx and TaskListView.jsx memoize repeated render transforms', () => {
  const settings = read('apps/web/src/features/SettingsPane.jsx')
  assert.match(settings, /const auditNewestFirst = useMemo\(/)
  assert.match(settings, /const auditFold = useMemo\(/)

  const taskList = read('apps/web/src/features/tasks/TaskListView.jsx')
  for (const name of [
    'archivedShown',
    'shownTasks',
    'organizeTargets',
    'brokenSelection',
    'running',
    'currentBoard',
  ]) {
    assert.match(taskList, new RegExp(`const ${name} = useMemo\\(`), `${name} must be memoized with useMemo`)
  }
})

test('stableState preserves references for identical Tasks tab payloads and updates on nested changes', () => {
  const prevBoards = [
    { slug: 'main', name: 'Main', current: true, archived: false },
    { slug: 'ops', name: 'Ops', current: false, archived: false },
  ]
  assert.equal(stableState(prevBoards, structuredClone(prevBoards)), prevBoards)
  const changedBoards = structuredClone(prevBoards)
  changedBoards[1].archived = true
  assert.equal(stableState(prevBoards, changedBoards), changedBoards)

  const prevTasks = [
    { id: 't1', title: 'B1: Build', status: 'running', description: 'Spec: docs/SPEC.md\nBatch: B1' },
    { id: 't2', title: 'B2: Test', status: 'todo', description: 'Spec: docs/SPEC.md\nBatch: B2' },
  ]
  assert.equal(stableState(prevTasks, structuredClone(prevTasks)), prevTasks)
  const changedTasks = structuredClone(prevTasks)
  changedTasks[0].status = 'done'
  assert.equal(stableState(prevTasks, changedTasks), changedTasks)

  const prevArchitectJobs = {
    ok: true,
    jobs: [{ id: 'j1', board: 'main', status: 'running', step: 2 }],
    specReady: [{ spec: 'docs/SPEC.md', batchCount: 3, launched: false }],
    pending: [],
  }
  assert.equal(stableState(prevArchitectJobs, structuredClone(prevArchitectJobs)), prevArchitectJobs)
  const changedJobs = structuredClone(prevArchitectJobs)
  changedJobs.jobs[0].step = 3
  assert.equal(stableState(prevArchitectJobs, changedJobs), changedJobs)

  const prevSpecsInfo = {
    repo: 'hermes-pilot',
    path: '/repo/hermes-pilot',
    board: 'main',
    active: [{ path: 'docs/SPEC.md', title: 'SPEC', mtime: 1000, batches: [{ id: 'B1', title: 'Batch 1' }] }],
    archived: [{ path: 'docs/OLD.md', title: 'OLD', mtime: 500, batches: [{ id: 'B0', title: 'Old' }] }],
    archivedCount: 1,
    archivedLoaded: true,
  }
  assert.equal(stableState(prevSpecsInfo, structuredClone(prevSpecsInfo)), prevSpecsInfo)
  const changedSpecs = structuredClone(prevSpecsInfo)
  changedSpecs.active[0].mtime = 2000
  assert.equal(stableState(prevSpecsInfo, changedSpecs), changedSpecs)

  const prevCoherence = { ok: true, alerts: [{ id: 'c1', severity: 'warn', count: 2 }] }
  assert.equal(stableState(prevCoherence, structuredClone(prevCoherence)), prevCoherence)
  const changedCoherence = { ok: true, alerts: [{ id: 'c1', severity: 'warn', count: 3 }] }
  assert.equal(stableState(prevCoherence, changedCoherence), changedCoherence)

  const prevLatestReport = { sessionId: 's1', at: 1700000000000, board: 'main', label: 'SPEC', markdown: '# OK' }
  assert.equal(stableState(prevLatestReport, structuredClone(prevLatestReport)), prevLatestReport)
  const changedReport = { ...prevLatestReport, markdown: '# Updated' }
  assert.equal(stableState(prevLatestReport, changedReport), changedReport)
})

test('useTasksData.js gates all seven polled state setters with stableState', () => {
  const tasksData = read('apps/web/src/features/tasks/useTasksData.js')
  assert.match(tasksData, /import \{ stableState \} from '\.\.\/\.\.\/lib\/stableState\.js'/)
  assert.match(tasksData, /setBoards\(\(prev\) => stableState\(prev, list\)\)/)
  assert.match(tasksData, /setArchitectJobs\(\(prev\) => stableState\(prev, d\)\)/)
  assert.match(tasksData, /setTasks\(\(prev\) => stableState\(prev, list\)\)/)
  assert.match(tasksData, /setUsageData\(\(prev\) => stableState\(prev, d\)\)/)
  assert.match(tasksData, /setSpecsInfo\(\(prev\) => \{[\s\S]*?return stableState\(prev, next\)/)
  assert.match(tasksData, /setCoherenceReport\(\(prev\) => stableState\(prev, next\)\)/)
  assert.match(tasksData, /setLatestReport\(\(prev\) => stableState\(prev, next\)\)/)
})

test('useSpecLaunchpad.js memoizes all derived spec selectors', () => {
  const launchpad = read('apps/web/src/features/tasks/useSpecLaunchpad.js')
  for (const name of [
    'specParts',
    'activeSpecRun',
    'specList',
    'currentSpec',
    'specProg',
    'filedBatchIds',
    'openBatchIds',
    'historySpecList',
    'historySpec',
    'historyProg',
  ]) {
    assert.match(launchpad, new RegExp(`const ${name} = useMemo\\(`), `${name} must be memoized with useMemo`)
  }
})
