/**
 * In-place task retry UI, i18n, and demo API contract tests.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { demoFetch, demoRoute, demoState, resetDemoState } from '../src/demo/mockApi.js'

const ROOT = path.resolve(import.meta.dirname, '../../..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

test('TaskDetailSheet renders retry recovery controls above CloseActions for failed tasks and wakes sync', () => {
  const src = read('apps/web/src/features/tasks/TaskDetailSheet.jsx')

  const failedBlockIdx = src.indexOf("detail.status === 'failed'")
  const retryBtnIdx = src.indexOf("t('tasks.retryAction')")
  const closeActionsIdx = src.indexOf('<CloseActions')

  assert.ok(failedBlockIdx > 0, 'TaskDetailSheet checks detail.status === failed')
  assert.ok(retryBtnIdx > failedBlockIdx, 'Retry button is inside failed recovery block')
  assert.ok(closeActionsIdx > retryBtnIdx, 'Retry controls render above CloseActions')
  assert.match(src, /<FormField label=\{t\('tasks\.retryNoteLabel'\)\}>/, 'Follow-up prompt uses accessible FormField label')
  assert.match(src, /\/retry`/, 'Calls POST /api/boards/:board/tasks/:id/retry')
  assert.match(src, /emitHmEvent\(HM_EVENTS\.WAKE_SYNC\)/, 'Emits WAKE_SYNC after retry')
  assert.match(src, /refreshSync\('taskDetail'\)/, 'Refreshes taskDetail after retry')
  assert.match(src, /detail\.comments/, 'Displays comments so follow-up notes appear after refresh')
})

test('en.json and ja.json define all task retry i18n strings', () => {
  const en = JSON.parse(read('apps/web/src/i18n/en.json'))
  const ja = JSON.parse(read('apps/web/src/i18n/ja.json'))
  const keys = [
    'tasks.retryNoteLabel',
    'tasks.retryNotePlaceholder',
    'tasks.retryAction',
    'tasks.retrying',
    'tasks.retried',
    'tasks.retryAlreadyQueued',
    'tasks.comments',
  ]
  for (const key of keys) {
    assert.equal(typeof en[key], 'string', `en.json missing ${key}`)
    assert.ok(en[key].trim().length > 0, `en.json empty ${key}`)
    assert.equal(typeof ja[key], 'string', `ja.json missing ${key}`)
    assert.ok(ja[key].trim().length > 0, `ja.json empty ${key}`)
  }
})

test('demo mock API routes and executes POST /api/boards/:board/tasks/:id/retry with idempotency', async () => {
  resetDemoState()
  const routed = demoRoute('/api/boards/mobile/tasks/t_demo_failed/retry')
  assert.equal(routed.name, 'board.taskRetry')

  const st = demoState()
  st.tasks.push({
    id: 't_demo_failed',
    board: 'mobile',
    title: 'Failed demo task',
    status: 'failed',
    createdAt: Date.now() - 60_000,
    updatedAt: Date.now() - 10_000,
  })

  const first = await demoFetch('/api/boards/mobile/tasks/t_demo_failed/retry', {
    method: 'POST',
    body: { note: 'Retry with clean cache' },
  })
  assert.equal(first.ok, true)
  assert.equal(first.status, 'ready')
  assert.equal(first.changed, true)

  const detail = await demoFetch('/api/boards/mobile/tasks/t_demo_failed')
  assert.equal(detail.status, 'ready')
  assert.equal(detail.comments[0].body, 'Retry with clean cache')

  const second = await demoFetch('/api/boards/mobile/tasks/t_demo_failed/retry', {
    method: 'POST',
    body: { note: 'Duplicate tap' },
  })
  assert.equal(second.ok, true)
  assert.equal(second.noop, true)
  assert.equal(second.status, 'ready')

  resetDemoState()
})
