/**
 * 共通フォーカスリングと outline 抑止禁止の回帰防止テスト
 * （WCAG 2.2 SC 2.4.7 Focus Visible / SC 1.4.11 Non-text Contrast / C45 / G195 / F78）。
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '../../..')
const WEB_STYLES_DIR = path.join(ROOT, 'apps/web/src/styles')
const DASHBOARD_CSS = path.join(ROOT, 'apps/dashboard/style.css')

/**
 * プログラム的フォーカス移動先（tabindex="-1" のランドマーク／セクション見出し枠）のみ例外。
 * 操作可能なコントロールでの outline: none / outline: 0 は一切許可しない（W3C Failure F78）。
 */
const ALLOWED_PROGRAMMATIC_OUTLINE_NONE = new Set([
  'apps/web/src/styles/shell.css::.panes:focus',
  'apps/dashboard/style.css::.hp-card:focus:not(:focus-visible)',
])

function stripComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, '')
}

function collectCssFiles(dir) {
  const out = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...collectCssFiles(full))
    else if (entry.name.endsWith('.css')) out.push(full)
  }
  return out.sort()
}

function normalizeSelector(sel) {
  return sel.replace(/\s+/g, ' ').trim()
}

function parseTopLevelAndNestedRules(css) {
  const clean = stripComments(css)
  const rules = []
  let i = 0
  const len = clean.length

  function scan(endChar) {
    let headerStart = i
    while (i < len) {
      const ch = clean[i]
      if (ch === endChar) {
        i++
        return
      }
      if (ch === '{') {
        const selector = normalizeSelector(clean.slice(headerStart, i))
        i++ // skip '{'
        if (selector.startsWith('@media') || selector.startsWith('@supports') || selector.startsWith('@layer')) {
          scan('}')
        } else {
          const bodyStart = i
          let depth = 1
          while (i < len && depth > 0) {
            if (clean[i] === '{') depth++
            else if (clean[i] === '}') depth--
            i++
          }
          const body = clean.slice(bodyStart, i - 1)
          rules.push({ selector, body })
        }
        headerStart = i
      } else if (ch === ';') {
        i++
        headerStart = i
      } else {
        i++
      }
    }
  }

  scan(null)
  return rules
}

function block(css, selector) {
  const at = css.indexOf(selector)
  assert.notEqual(at, -1, `${selector} が見つからない`)
  const open = css.indexOf('{', at)
  const close = css.indexOf('}', open)
  assert.ok(open !== -1 && close !== -1, `${selector} のブロックが閉じていない`)
  return css.slice(open + 1, close)
}

function tokens(body) {
  const out = {}
  for (const m of body.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) out[m[1]] = m[2].trim()
  return out
}

function hexToRgb(hex) {
  const h = hex.replace('#', '').trim()
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h
  assert.match(full, /^[0-9a-f]{6}$/i, `色として読めない: ${hex}`)
  return [0, 2, 4].map((idx) => parseInt(full.slice(idx, idx + 2), 16))
}

function luminance(rgb) {
  const [r, g, b] = rgb.map((v) => {
    const s = v / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrast(a, b) {
  const la = luminance(hexToRgb(a))
  const lb = luminance(hexToRgb(b))
  const [hi, lo] = la >= lb ? [la, lb] : [lb, la]
  return (hi + 0.05) / (lo + 0.05)
}

test('No stylesheet suppresses focus outlines with outline: none or outline: 0 (W3C Failure F78)', () => {
  const files = [...collectCssFiles(WEB_STYLES_DIR), DASHBOARD_CSS]
  const offenders = []
  const suppressRe = /\b(?:outline\s*:\s*(?:none|0(?:px)?)|outline-style\s*:\s*none)\b/i

  for (const file of files) {
    const rel = path.relative(ROOT, file)
    const css = fs.readFileSync(file, 'utf8')
    for (const { selector, body } of parseTopLevelAndNestedRules(css)) {
      if (!suppressRe.test(body)) continue
      const key = `${rel}::${selector}`
      if (ALLOWED_PROGRAMMATIC_OUTLINE_NONE.has(key)) continue
      offenders.push(`${rel} (${selector})`)
    }
  }

  assert.deepEqual(
    offenders,
    [],
    `outline: none / outline: 0 を含むスタイル規則が見つかりました:\n${offenders.join('\n')}`,
  )
})

test('tokens.css defines shared focus ring tokens with >= 3:1 contrast in Dark and Light themes', () => {
  const css = stripComments(fs.readFileSync(path.join(WEB_STYLES_DIR, 'tokens.css'), 'utf8'))
  const dark = tokens(block(css, ':root {'))
  const light = tokens(block(css, "html[data-theme='light'] {"))

  for (const [label, theme] of [
    ['Dark', dark],
    ['Light', light],
  ]) {
    assert.ok(theme['--focus-ring'], `${label} に --focus-ring が無い`)
    assert.equal(theme['--focus-ring-width'], '2px', `${label} の --focus-ring-width は 2px`)
    assert.ok(theme['--focus-ring-offset'], `${label} に --focus-ring-offset が無い`)

    for (const surface of ['--bg', '--bg-elev', '--surface', '--surface-2']) {
      const ratio = contrast(theme['--focus-ring'], theme[surface])
      assert.ok(
        ratio >= 3,
        `${label} --focus-ring (${theme['--focus-ring']}) on ${surface} (${theme[surface]}) = ${ratio.toFixed(2)}:1 < 3:1`,
      )
    }
  }
})

test('tokens.css defines low-specificity :where(...):focus-visible base rule', () => {
  const css = stripComments(fs.readFileSync(path.join(WEB_STYLES_DIR, 'tokens.css'), 'utf8'))
  assert.match(
    css,
    /:where\(button,\s*a,\s*input,\s*textarea,\s*select,\s*summary,\s*\[tabindex\]\):focus-visible\s*\{[^}]*outline:\s*var\(--focus-ring-width\)\s+solid\s+var\(--focus-ring\);[^}]*outline-offset:\s*var\(--focus-ring-offset\);/,
  )
})

test('nav.css and shell.css apply inset outline-offset: -2px to prevent overflow clipping', () => {
  const navCss = stripComments(fs.readFileSync(path.join(WEB_STYLES_DIR, 'nav.css'), 'utf8'))
  const shellCss = stripComments(fs.readFileSync(path.join(WEB_STYLES_DIR, 'shell.css'), 'utf8'))

  assert.match(
    navCss,
    /\.nav-item:focus-visible\s*\{[^}]*outline:\s*var\(--focus-ring-width\)\s+solid\s+var\(--focus-ring\);[^}]*outline-offset:\s*-2px;/,
  )
  assert.match(
    shellCss,
    /\.t-pill:focus-visible\s*\{[^}]*outline:\s*var\(--focus-ring-width\)\s+solid\s+var\(--focus-ring\);[^}]*outline-offset:\s*-2px;/,
  )
})

test('apps/dashboard/style.css defines shared .hp-root :where(...):focus-visible rule', () => {
  const css = stripComments(fs.readFileSync(DASHBOARD_CSS, 'utf8'))
  assert.match(
    css,
    /\.hp-root\s+:where\(button,\s*a,\s*input,\s*textarea,\s*select,\s*summary,\s*\[tabindex\]\):focus-visible\s*\{[^}]*outline:\s*2px\s+solid\s+var\(--hp-primary\);/,
  )
})

test('tokens.css and chat.css apply inset outline-offset: -2px to focusable scroll regions', () => {
  const tokensCss = stripComments(fs.readFileSync(path.join(WEB_STYLES_DIR, 'tokens.css'), 'utf8'))
  const chatCss = stripComments(fs.readFileSync(path.join(WEB_STYLES_DIR, 'chat.css'), 'utf8'))

  const tokensRule = parseTopLevelAndNestedRules(tokensCss).find(
    ({ selector }) =>
      selector.includes('.scroll-region:focus-visible') &&
      selector.includes('.md-table-wrap:focus-visible') &&
      selector.includes('.sheet-body:focus-visible'),
  )
  assert.ok(tokensRule, 'tokens.css must define inset :focus-visible rule for .scroll-region, .md-table-wrap, and .sheet-body')
  assert.match(tokensRule.body, /outline:\s*var\(--focus-ring-width\)\s+solid\s+var\(--focus-ring\);/)
  assert.match(tokensRule.body, /outline-offset:\s*-2px;/)

  assert.match(
    chatCss,
    /\.code-block pre:focus-visible\s*\{[^}]*outline:\s*var\(--focus-ring-width\)\s+solid\s+var\(--focus-ring\);[^}]*outline-offset:\s*-2px;/,
  )
})
