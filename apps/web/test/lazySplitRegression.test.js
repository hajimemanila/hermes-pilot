/**
 * Regression test for cold-start bundle splitting:
 * - Non-default panes and on-demand modal sheets must NOT be statically imported in App.jsx or TasksPane.jsx
 * - Locale JSON dictionaries (en.json / ja.json) must NOT be statically imported in i18n/lang.js
 * - ensureLangLoaded loads dictionaries on demand and caches them cleanly
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { DICTS, ensureLangLoaded, translate } from '../src/i18n/lang.js'

const ROOT = path.resolve(import.meta.dirname, '../../..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

/** Extract all static ES module import specifiers from a source file. */
function staticImportSpecifiers(source) {
  const withoutComments = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1')
  const specs = []
  const re = /^\s*import\s+(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/gm
  for (const m of withoutComments.matchAll(re)) {
    specs.push(m[1])
  }
  return specs
}

test('App.jsx does not statically import non-default panes or modal sheets', () => {
  const specs = staticImportSpecifiers(read('apps/web/src/App.jsx'))
  const forbidden = [
    'ReviewPane',
    'ChatPane',
    'MemosPane',
    'SettingsPane',
    'AutopilotView',
    'TermPane',
    'SearchSheet',
    'UsageSheet',
    'LiveSheet',
  ]
  for (const name of forbidden) {
    const hit = specs.find((s) => s.includes(name))
    assert.equal(hit, undefined, `App.jsx must lazy-load ${name}, but statically imports "${hit}"`)
  }
  assert.ok(
    specs.some((s) => s.includes('TasksPane')),
    'App.jsx should keep TasksPane eagerly imported for the default tasks route',
  )
  assert.ok(
    specs.some((s) => s.includes('AutopilotControls')),
    'App.jsx should import AutopilotLensToggle from shared AutopilotControls',
  )
})

test('TasksPane.jsx does not statically import on-demand modal sheets', () => {
  const specs = staticImportSpecifiers(read('apps/web/src/features/TasksPane.jsx'))
  const forbidden = [
    'CaptureSheet',
    'UsageSheet',
    'MissionReceiptSheet',
    'SpecSeedSheet',
    'TaskToolSheets',
    'SpecMarkdownSheet',
    'LiveSheet',
    'InboxSheet',
  ]
  for (const name of forbidden) {
    const hit = specs.find((s) => s.includes(name))
    assert.equal(hit, undefined, `TasksPane.jsx must lazy-load ${name}, but statically imports "${hit}"`)
  }
})

test('i18n/lang.js does not statically import en.json or ja.json', () => {
  const specs = staticImportSpecifiers(read('apps/web/src/i18n/lang.js'))
  for (const locale of ['en.json', 'ja.json']) {
    const hit = specs.find((s) => s.includes(locale))
    assert.equal(hit, undefined, `i18n/lang.js must dynamically import ${locale}, but statically imports "${hit}"`)
  }
})

test('ensureLangLoaded populates DICTS[lang] on demand and preserves fallback', async () => {
  const prevJa = DICTS.ja
  try {
    DICTS.ja = {}
    assert.equal(translate('ja', 'nav.tasks'), DICTS.en['nav.tasks'])
    const loaded = await ensureLangLoaded('ja')
    assert.equal(loaded['nav.tasks'], prevJa['nav.tasks'])
    assert.equal(translate('ja', 'nav.tasks'), prevJa['nav.tasks'])
  } finally {
    DICTS.ja = prevJa
  }
})
