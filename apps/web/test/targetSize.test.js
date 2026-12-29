/**
 * WCAG 2.2 SC 2.5.8 Target Size (Minimum) (Level AA) / W3C Technique C42
 * regression tests for shared 24px target tokens and explicit box sizing.
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '../../..')

function readCss(relPath) {
  return fs
    .readFileSync(path.join(ROOT, relPath), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
}

function findRuleBody(css, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`, 'm')
  const m = css.match(re)
  assert.ok(m, `Expected CSS rule for ${selector}`)
  return m[1]
}

test('web tokens.css defines shared target-size tokens in :root', () => {
  const css = readCss('apps/web/src/styles/tokens.css')
  const root = findRuleBody(css, ':root')
  assert.match(root, /--target-min:\s*24px;/)
  assert.match(root, /--target-touch:\s*44px;/)
  assert.match(root, /--target-gap:\s*8px;/)
})

test('dashboard style.css defines --hp-target-min and --hp-target-gap in .hp-root', () => {
  const css = readCss('apps/dashboard/style.css')
  const root = findRuleBody(css, '.hp-root')
  assert.match(root, /--hp-target-min:\s*24px;/)
  assert.match(root, /--hp-target-gap:\s*8px;/)
})

test('review.css enforces 24px C42 sizing on .ak-sheetlink .ak-link and .ak-actions .ak-link', () => {
  const css = readCss('apps/web/src/styles/review.css')
  const sheetLink = findRuleBody(css, '.ak-sheetlink .ak-link')
  assert.match(sheetLink, /min-width:\s*var\(--target-min\)/)
  assert.match(sheetLink, /min-height:\s*var\(--target-min\)/)

  const actionLink = findRuleBody(css, '.ak-actions .ak-link')
  assert.match(actionLink, /min-width:\s*var\(--target-min\)/)
  assert.match(actionLink, /min-height:\s*var\(--target-min\)/)

  const actions = findRuleBody(css, '.ak-actions')
  assert.match(actions, /gap:\s*var\(--target-gap\)/)
})

test('autopilot-story.css renders .ap-story-seg as a 24px transparent box with 4px ::after bar', () => {
  const css = readCss('apps/web/src/styles/autopilot-story.css')
  const bars = findRuleBody(css, '.ap-story-bars')
  assert.match(bars, /gap:\s*var\(--target-gap\)/)

  const seg = findRuleBody(css, '.ap-story-seg')
  assert.match(seg, /min-width:\s*var\(--target-min\)/)
  assert.match(seg, /min-height:\s*var\(--target-min\)/)
  assert.match(seg, /height:\s*var\(--target-min\)/)
  assert.match(seg, /background:\s*transparent/)

  const segAfter = findRuleBody(css, '.ap-story-seg::after')
  assert.match(segAfter, /height:\s*4px/)

  const segActiveAfter = findRuleBody(css, '.ap-story-seg.active::after')
  assert.match(segActiveAfter, /background:\s*var\(--accent\)/)
})

test('attachments.css enforces 24x24px .attach-x and sufficient .attach-rail top padding', () => {
  const css = readCss('apps/web/src/styles/attachments.css')
  const attachX = findRuleBody(css, '.attach-x')
  assert.match(attachX, /min-width:\s*var\(--target-min\)/)
  assert.match(attachX, /min-height:\s*var\(--target-min\)/)
  assert.match(attachX, /width:\s*var\(--target-min\)/)
  assert.match(attachX, /height:\s*var\(--target-min\)/)

  const rail = findRuleBody(css, '.attach-rail')
  const padMatch = rail.match(/padding:\s*(\d+)px/)
  assert.ok(padMatch && Number(padMatch[1]) >= 8, '.attach-rail top padding must prevent .attach-x clipping')
})

test('dashboard style.css enforces 24px min sizing on .hp-btn-sm and .hp-toggle with >= 8px flex gaps', () => {
  const css = readCss('apps/dashboard/style.css')
  const btnSm = findRuleBody(css, '.hp-btn-sm')
  assert.match(btnSm, /min-width:\s*var\(--hp-target-min\)/)
  assert.match(btnSm, /min-height:\s*var\(--hp-target-min\)/)

  const toggle = findRuleBody(css, '.hp-toggle')
  assert.match(toggle, /min-width:\s*var\(--hp-target-min\)/)
  assert.match(toggle, /min-height:\s*var\(--hp-target-min\)/)

  for (const sel of ['.hp-repo-actions', '.hp-snippet-toggles']) {
    const body = findRuleBody(css, sel)
    assert.match(body, /gap:\s*(?:var\(--hp-target-gap\)|(?:[89]|[1-9]\d+)px)/, `${sel} must have >= 8px gap`)
  }
})

test('spec-launchpad.css unrelated 44px tap targets remain untouched', () => {
  const css = readCss('apps/web/src/styles/spec-launchpad.css')
  assert.match(css, /width:\s*44px;/)
  assert.match(css, /height:\s*44px;/)
})
