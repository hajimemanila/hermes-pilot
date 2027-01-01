import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import {
  LIVE_REGION_HELPER_JS,
  SHEET_A11Y_CONTRAST_PAIRS,
  SHEET_A11Y_TOKENS,
  buildBridgeStyleCss,
  buildDataSheetStyleCss,
  buildTemplateTokenCss,
  buildViewStyleCss,
} from '../src/review/sheet-a11y.js'
import {
  injectReviewBridge,
  renderSheetHtmlFromData,
  reviewViewHtml,
} from '../src/review/sheet-html.js'
import { TEMPLATE_REL, syncSheetTemplate } from '../../../scripts/sync-sheet-template.mjs'

const REPO = path.resolve(import.meta.dirname, '..', '..', '..')
const TEMPLATE_PATH = path.join(REPO, TEMPLATE_REL)

function hexToRgb(hex) {
  const clean = String(hex).replace(/^#/, '')
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean
  assert.match(full, /^[0-9a-f]{6}$/i, `expected 6-digit hex color, got ${hex}`)
  return [
    parseInt(full.slice(0, 2), 16),
    parseInt(full.slice(2, 4), 16),
    parseInt(full.slice(4, 6), 16),
  ]
}

function relativeLuminance(hex) {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const s = v / 255
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrastRatio(fg, bg) {
  const l1 = relativeLuminance(fg)
  const l2 = relativeLuminance(bg)
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
}

test('SHEET_A11Y_CONTRAST_PAIRS: every light and dark text pair meets WCAG 2.2 SC 1.4.3 (>= 4.5:1)', () => {
  assert.ok(SHEET_A11Y_CONTRAST_PAIRS.length >= 30, 'covers all light and dark review sheet pairs')
  for (const pair of SHEET_A11Y_CONTRAST_PAIRS) {
    const ratio = contrastRatio(pair.fg, pair.bg)
    assert.ok(
      ratio >= pair.minRatio,
      `${pair.name} (${pair.fg} on ${pair.bg}) contrast ${ratio.toFixed(2)}:1 < ${pair.minRatio}:1`,
    )
  }

  // Spot-check key dark-mode tokens against WCAG targets
  const td = SHEET_A11Y_TOKENS.template.dark
  assert.ok(contrastRatio(td.ink, td.checkedBg) >= 14.9)
  assert.ok(contrastRatio(td.muted, td.checkedBg) >= 8.6)
  assert.ok(contrastRatio(td.redText, td.paper) >= 6.0)
  assert.ok(contrastRatio(td.redBtnInk, td.redBg) >= 6.4)
  assert.ok(contrastRatio(td.statusOk, td.paper) >= 11.0)
  assert.ok(contrastRatio(td.statusErr, td.paper) >= 8.8)

  const dd = SHEET_A11Y_TOKENS.dataSheet.dark
  assert.ok(contrastRatio(dd.muted, dd.bg) >= 7.1)

  const bd = SHEET_A11Y_TOKENS.bridge.dark
  assert.ok(contrastRatio(dd.ink, bd.markerBand) >= 11.2)
  assert.ok(contrastRatio(td.ink, bd.markerBand) >= 11.2)
})

test('sheet-a11y.js emitted CSS and JS snippets are pure ASCII', () => {
  const nonAscii = /[^\x00-\x7f]/
  for (const [name, text] of [
    ['buildTemplateTokenCss', buildTemplateTokenCss()],
    ['buildDataSheetStyleCss', buildDataSheetStyleCss()],
    ['buildViewStyleCss', buildViewStyleCss()],
    ['buildBridgeStyleCss', buildBridgeStyleCss()],
    ['LIVE_REGION_HELPER_JS', LIVE_REGION_HELPER_JS],
  ]) {
    assert.equal(nonAscii.test(text), false, `${name} must remain ASCII-only`)
  }
})

test('sync-sheet-template.mjs confirms sheet-template.html is synchronized and detects drift', () => {
  const check = syncSheetTemplate({ root: REPO, check: true })
  assert.deepEqual(check.missing, [])
  assert.deepEqual(check.stale, [])

  // Drift detection and repair in a temp copy
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sheet-sync-'))
  const tmpTemplate = path.join(tmp, TEMPLATE_REL)
  fs.mkdirSync(path.dirname(tmpTemplate), { recursive: true })
  const original = fs.readFileSync(TEMPLATE_PATH, 'utf8')
  const drifted = original.replace('--checked-bg:#2a1820', '--checked-bg:#FFF7F7')
  fs.writeFileSync(tmpTemplate, drifted, 'utf8')

  const bad = syncSheetTemplate({ root: tmp, check: true })
  assert.deepEqual(bad.stale, [`${TEMPLATE_REL}#tokens`])

  const fixed = syncSheetTemplate({ root: tmp, check: false })
  assert.deepEqual(fixed.written, [TEMPLATE_REL])
  assert.equal(fs.readFileSync(tmpTemplate, 'utf8'), original)
})

test('sheet-template.html has fieldset/legend radio groups, labeled textareas, accessible tokens, and persistent live regions', () => {
  const html = fs.readFileSync(TEMPLATE_PATH, 'utf8')

  // Radio groups use <fieldset class="q" data-q="..."> with <legend>
  assert.match(html, /<fieldset class="q" data-q="q1">[\s\S]*?<legend>Q1\./)
  assert.match(html, /<fieldset class="q" data-q="q2">[\s\S]*?<legend>Q2\./)
  assert.equal(html.includes('<section class="q"'), false, 'radio groups must use fieldset, not section')

  // All four textareas have matching <label for="...">
  for (const id of ['note-q1', 'note-q2', 'global_note', 'out']) {
    assert.match(html, new RegExp(`<label[^>]*\\bfor="${id}"[^>]*>`), `missing <label for="${id}">`)
    assert.match(html, new RegExp(`<textarea[^>]*\\bid="${id}"[^>]*>`), `missing <textarea id="${id}">`)
  }

  // Checked radio style uses var(--checked-bg), not hardcoded #FFF7F7
  assert.match(html, /:has\(input:checked\)\{[^}]*background:var\(--checked-bg\)/)
  assert.equal(/has\(input:checked\)\{[^}]*#FFF7F7/i.test(html), false)

  // Persistent live regions for status (polite) and alert (assertive)
  assert.match(html, /<div id="status"[^>]*role="status"[^>]*aria-live="polite"[^>]*aria-atomic="true"/)
  assert.match(html, /<div id="statusAlert"[^>]*role="alert"[^>]*aria-live="assertive"[^>]*aria-atomic="true"/)
  assert.equal(/\.status\{[^}]*display\s*:\s*none/i.test(html), false, 'status live region must not use display:none')
})

test('renderSheetHtmlFromData() outputs sequential h1 -> h2 headings and dark-mode .empty contrast', () => {
  const html = renderSheetHtmlFromData(
    {
      title: 'Decision Sheet',
      questions: [
        { id: 'q1', text: 'First question', options: [{ id: 'A', label: 'Option A', recommended: true }] },
        { id: 'q2', text: 'Second question', options: [{ id: 'A', label: 'Option A' }] },
      ],
    },
    { label: 'a11y-01', round: 1 },
    'en',
  )

  const headings = [...html.matchAll(/<h([1-6])\b/g)].map((m) => Number(m[1]))
  assert.deepEqual(headings, [1, 2, 2], 'heading hierarchy must move sequentially from h1 to h2')
  assert.equal(html.includes('<h3>'), false, 'must not skip h2 to h3')

  // Dark-mode .empty overrides color to #a0a0aa
  assert.match(html, /@media \(prefers-color-scheme:dark\)\{[\s\S]*\.empty\{color:#a0a0aa\}/)
})

test('injectReviewBridge() styles h2/h3/legend with dark-mode highlight and pre-mounts persistent live regions', () => {
  const html = injectReviewBridge(
    '<html><body><form id="akForm"><fieldset class="q"><legend>Q1</legend></fieldset><textarea id="out"></textarea></form></body></html>',
    't_a11y01',
    'en',
  )

  // #akBridgeStyle matches h2, legend, and h3, with dark-mode #3d3210 highlight
  assert.match(html, /#akForm \.q h2,\s*#akForm \.q legend,\s*#akForm \.q h3\{[^}]*linear-gradient/)
  assert.match(html, /@media \(prefers-color-scheme:dark\)\{[\s\S]*#3d3210/)
  assert.equal(/#akBridgeStatus[^}]*display\s*:\s*none/i.test(html), false)

  // Execute injected script in vm to verify pre-mount and live-region routing
  const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/)
  assert.ok(scriptMatch)

  const nodes = new Map()
  const makeNode = (id = '') => {
    const attrs = new Map()
    return {
      id,
      className: '',
      textContent: '',
      value: '',
      children: [],
      setAttribute(k, v) {
        attrs.set(k, v)
      },
      getAttribute(k) {
        return attrs.get(k) ?? null
      },
      appendChild(child) {
        this.children.push(child)
        if (child.id) nodes.set(child.id, child)
        return child
      },
    }
  }

  const formEl = makeNode('akForm')
  const outEl = makeNode('out')
  outEl.value = '[Review Answer] a11y-01\nQ1: A\n---'
  nodes.set('akForm', formEl)
  nodes.set('out', outEl)

  const rafQueue = []
  const posted = []
  const win = {
    parent: {
      postMessage(payload) {
        posted.push(payload)
      },
    },
  }
  const sandbox = {
    window: win,
    document: {
      readyState: 'complete',
      body: makeNode('body'),
      getElementById: (id) => nodes.get(id) ?? null,
      querySelector: () => null,
      createElement: () => makeNode(),
      addEventListener: () => {},
    },
    requestAnimationFrame: (cb) => rafQueue.push(cb),
    setTimeout: () => 1,
  }
  vm.runInNewContext(scriptMatch[1], sandbox)

  // Both regions are pre-mounted BEFORE any submit click
  const statusEl = nodes.get('akBridgeStatus')
  const alertEl = nodes.get('akBridgeAlert')
  assert.ok(statusEl, '#akBridgeStatus is pre-mounted on load')
  assert.ok(alertEl, '#akBridgeAlert is pre-mounted on load')
  assert.equal(statusEl.getAttribute('role'), 'status')
  assert.equal(statusEl.getAttribute('aria-live'), 'polite')
  assert.equal(statusEl.getAttribute('aria-atomic'), 'true')
  assert.equal(alertEl.getAttribute('role'), 'alert')
  assert.equal(alertEl.getAttribute('aria-live'), 'assertive')
  assert.equal(alertEl.getAttribute('aria-atomic'), 'true')

  // Success path routes to #akBridgeStatus on next frame
  win.__reviewSubmit()
  assert.equal(posted.length, 1)
  assert.equal(statusEl.className, 'show ok')
  assert.equal(statusEl.textContent, '', 'cleared before rAF write for reliable re-announcement')
  rafQueue.shift()()
  assert.match(statusEl.textContent, /Sent the answer/)
  assert.equal(alertEl.textContent, '')

  // Standalone / error path routes to #akBridgeAlert (role="alert")
  win.parent = win
  win.__reviewSubmit()
  assert.equal(alertEl.className, 'show err')
  assert.equal(statusEl.textContent, '')
  rafQueue.shift()()
  assert.match(alertEl.textContent, /cannot send directly/)
})

test('reviewViewHtml() keeps #akViewStatus and #akViewAlert mounted without display:none and routes errors to alert', () => {
  const html = reviewViewHtml('t_view01', 'en')

  assert.equal(/#akViewStatus[^}]*display\s*:\s*none/i.test(html), false, '#akViewStatus must not use display:none')
  assert.match(html, /<div id="akViewStatus" role="status" aria-live="polite" aria-atomic="true"><\/div>/)
  assert.match(html, /<div id="akViewAlert" role="alert" aria-live="assertive" aria-atomic="true"><\/div>/)
  assert.match(html, /@media \(prefers-color-scheme:dark\)/)

  const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/)
  assert.ok(scriptMatch)

  const statusEl = { textContent: '', className: '' }
  const alertEl = { textContent: '', className: '' }
  const frameListeners = new Map()
  const frameEl = {
    contentWindow: {},
    addEventListener(type, fn) {
      frameListeners.set(type, fn)
    },
  }
  const rafQueue = []
  const sandbox = {
    document: {
      getElementById(id) {
        if (id === 'akViewSheet') return frameEl
        if (id === 'akViewStatus') return statusEl
        if (id === 'akViewAlert') return alertEl
        return null
      },
    },
    window: { addEventListener() {} },
    fetch: () => Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true }) }),
    requestAnimationFrame: (cb) => rafQueue.push(cb),
    setTimeout: () => 1,
    clearTimeout: () => {},
  }
  vm.runInNewContext(scriptMatch[1], sandbox)

  // Iframe error routes to #akViewAlert (role="alert")
  frameListeners.get('error')()
  assert.equal(alertEl.className, 'show ng')
  assert.equal(statusEl.className, '')
  rafQueue.shift()()
  assert.match(alertEl.textContent, /Could not load the sheet/)
})
