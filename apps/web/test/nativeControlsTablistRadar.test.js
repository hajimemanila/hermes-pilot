/**
 * WCAG 2.2 SC 1.1.1, 2.1.1, 3.3.2, 4.1.2, 4.1.3 regression tests for:
 * - LiveRadarCard decorative aria-hidden SVG + 9 positioned native <button> overlays
 * - TermPane live status region, labeled terminal host region, and sibling snippet buttons
 * - Shared useRovingTablist hook in Ui.jsx wired into AutopilotLensToggle & DeckCardStage
 * - AutopilotCards recipe listitem wrappers & .ap-remix-input labels, DeckRemixBar input label
 * - DeckCardStage focusable .ap-card-copy region, BeforeAfterTimelapse aria-pressed, MockCompareStage aria-current
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { resolveRovingTabIndex } from '../src/lib/rovingTablist.js'
import { buildEyeAriaLabel, buildRadarSummary, buildStationAriaLabel } from '../src/lib/liveRadar.js'

const ROOT = path.resolve(import.meta.dirname, '../../..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const en = JSON.parse(read('apps/web/src/i18n/en.json'))
const ja = JSON.parse(read('apps/web/src/i18n/ja.json'))

const makeT = (dict) => (key, vars = {}) =>
  String(dict[key] ?? key).replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ''))

test('resolveRovingTabIndex handles ArrowRight, ArrowLeft, Home, End, wrapping, and bounds', () => {
  assert.equal(resolveRovingTabIndex(0, 'ArrowRight', 3), 1)
  assert.equal(resolveRovingTabIndex(2, 'ArrowRight', 3), 0)
  assert.equal(resolveRovingTabIndex(2, 'ArrowRight', 3, { loop: false }), 2)
  assert.equal(resolveRovingTabIndex(0, 'ArrowLeft', 3), 2)
  assert.equal(resolveRovingTabIndex(0, 'ArrowLeft', 3, { loop: false }), 0)
  assert.equal(resolveRovingTabIndex(1, 'Home', 3), 0)
  assert.equal(resolveRovingTabIndex(0, 'End', 3), 2)
  assert.equal(resolveRovingTabIndex(1, 'Enter', 3), -1)
  assert.equal(resolveRovingTabIndex(0, 'ArrowRight', 1), -1)
})

test('buildStationAriaLabel and buildEyeAriaLabel expose dynamic status and live metrics in EN and JA', () => {
  const summary = buildRadarSummary({
    now: 50_000,
    live: {
      counts: { turns: 1, tasks: 1 },
      telemetry: {
        contextPct: 68,
        cacheHitPct: 91,
        runCostUsd: 0.12,
        toolHistory: [
          { name: 'edit_file', at: 49_000, durationMs: 320, failed: false },
          { name: 'terminal', at: 45_000, durationMs: 1450, failed: true, errorTail: 'exit 1' },
        ],
      },
    },
    reviewItems: [{ id: 'r1', status: 'blocked' }],
  })

  for (const dict of [en, ja]) {
    const t = makeT(dict)
    const filesSt = summary.stations.find((s) => s.id === 'files')
    const shellSt = summary.stations.find((s) => s.id === 'shell')
    const youSt = summary.stations.find((s) => s.id === 'you')

    const filesLbl = buildStationAriaLabel(filesSt, { t, waitingCount: summary.waitingCount })
    assert.ok(filesLbl.includes('FILES'))
    assert.ok(filesLbl.includes(t('autopilot.radar.stageFiles')))
    assert.ok(filesLbl.includes(t('autopilot.radar.statusActive')))
    assert.ok(filesLbl.includes('edit_file'))

    const shellLbl = buildStationAriaLabel(shellSt, { t, waitingCount: summary.waitingCount })
    assert.ok(shellLbl.includes('SHELL'))
    assert.ok(shellLbl.includes(t('autopilot.radar.statusError')))

    const youLbl = buildStationAriaLabel(youSt, { t, waitingCount: summary.waitingCount })
    assert.ok(youLbl.includes('YOU'))
    assert.ok(youLbl.includes(t('autopilot.radar.waiting', { n: 1 })))

    const ctxEye = buildEyeAriaLabel(summary.eye, 'context', { t })
    assert.ok(ctxEye.includes('68%'))
    assert.ok(ctxEye.includes(t('autopilot.radar.ctxLabel')))

    const cacheEye = buildEyeAriaLabel(summary.eye, 'cache', { t })
    assert.ok(cacheEye.includes('91%'))
    assert.ok(cacheEye.includes('$0.12'))
    assert.ok(cacheEye.includes(t('autopilot.radar.cacheLabel')))
  }
})

test('LiveRadarCard.jsx hides decorative SVG with aria-hidden and renders native button overlays with aria-pressed', () => {
  const src = read('apps/web/src/features/autopilot/LiveRadarCard.jsx')
  assert.doesNotMatch(src, /<svg[^>]*role="img"/)
  assert.match(src, /<svg[\s\S]*?aria-hidden="true"/)
  assert.doesNotMatch(src, /<g[^>]*role="button"/)
  assert.doesNotMatch(src, /<g[^>]*tabIndex=\{0\}/)
  assert.ok(src.includes('className={`ap-radar-station-btn${isSelected ? \' selected\' : \'\'}`}'))
  assert.ok(src.includes('aria-pressed={isSelected}'))
  assert.ok(src.includes('aria-label={buildStationAriaLabel(st, { t, waitingCount: summary.waitingCount })}'))
  assert.ok(src.includes('className="ap-radar-eye-btn"'))
  assert.ok(src.includes('aria-pressed={!isContextCore}'))
  assert.ok(src.includes('aria-label={buildEyeAriaLabel(summary.eye, coreMode, { t })}'))

  const css = read('apps/web/src/styles/autopilot-radar.css')
  assert.match(css, /\.ap-radar-canvas\s*\{/)
  assert.match(css, /\.ap-radar-controls\s*\{/)
  assert.match(css, /\.ap-radar-station-btn\s*\{/)
  assert.match(css, /\.ap-radar-eye-btn\s*\{/)
})

test('TermPane.jsx adds live/region semantics and uses sibling native buttons for snippet rows', () => {
  const src = read('apps/web/src/features/TermPane.jsx')
  assert.ok(src.includes('className={`term-state ${state}`} role="status" aria-live="polite"'))
  assert.match(
    src,
    /<div[\s\S]*?className="term-host"[\s\S]*?ref=\{hostRef\}[\s\S]*?role="region"[\s\S]*?aria-label=\{t\('term\.title'\)\}[\s\S]*?aria-describedby=\{hintId\}[\s\S]*?aria-keyshortcuts=\{TERM_EXIT_SHORTCUT\}/,
  )
  assert.doesNotMatch(src, /<div[^>]*className="list-item"[^>]*role="button"/)
  assert.ok(src.includes('<SplitActionRow'))
  assert.ok(src.includes('onClick={() => useSnippet(s, false)}'))
  assert.ok(src.includes('onClick={() => useSnippet(s, true)}'))
})

test('Ui.jsx exports useRovingTablist and wires it into AutopilotLensToggle, App.jsx, and DeckCardStage.jsx', () => {
  const ui = read('apps/web/src/components/Ui.jsx')
  assert.match(ui, /export function useRovingTablist\s*\(/)
  assert.ok(ui.includes("'aria-controls': getPanelId(key)"))
  assert.ok(ui.includes('tabIndex: selected ? 0 : -1'))
  assert.ok(ui.includes("role: 'tabpanel'"))

  const apControls = read('apps/web/src/components/AutopilotControls.jsx')
  assert.ok(apControls.includes('useRovingTablist'))
  assert.ok(apControls.includes("getTabProps('autopilot', 0)"))
  assert.ok(apControls.includes("getTabProps('cockpit', 1)"))

  const app = read('apps/web/src/App.jsx')
  assert.ok(app.includes('id="ap-lens-panel-autopilot" role="tabpanel" aria-labelledby="ap-lens-tab-autopilot"'))
  assert.ok(app.includes('id="ap-lens-panel-cockpit" role="tabpanel" aria-labelledby="ap-lens-tab-cockpit"'))

  const deck = read('apps/web/src/features/autopilot/DeckCardStage.jsx')
  assert.ok(deck.includes('useRovingTablist'))
  assert.ok(deck.includes('variantTabs.getTabProps(opt.id, idx'))
  assert.ok(deck.includes('variantTabs.getPanelProps(cardView.option.id)'))
  assert.match(deck, /className=\{`ap-card-copy\$\{expanded \? ' expanded' : ''\}`\}[\s\S]*?tabIndex=\{0\}[\s\S]*?role="region"[\s\S]*?aria-label=/)
})

test('AutopilotCards, DeckRemixBar, BeforeAfterTimelapse, and MockCompareStage expose valid roles and states', () => {
  const cards = read('apps/web/src/features/autopilot/AutopilotCards.jsx')
  assert.doesNotMatch(cards, /<button[^>]*role="listitem"/)
  assert.ok(cards.includes('<div key={r.id} role="listitem" className="ap-recipe-item">'))
  assert.ok(
    cards.includes("aria-label={onSendNudge ? t('autopilot.nudge.label') : t('autopilot.live.memoLabel')}"),
  )

  const remix = read('apps/web/src/features/autopilot/DeckRemixBar.jsx')
  assert.ok(remix.includes("aria-label={t('autopilot.remix.noteLabel')}"))

  const tl = read('apps/web/src/features/autopilot/BeforeAfterTimelapse.jsx')
  assert.ok(tl.includes('aria-pressed={isBefore}'))
  assert.ok(tl.includes('aria-pressed={isAfter}'))
  assert.ok(tl.includes('aria-pressed={playing}'))

  const mock = read('apps/web/src/features/autopilot/MockCompareStage.jsx')
  assert.ok(mock.includes("aria-current={idx === activeIdx ? 'true' : undefined}"))
})
