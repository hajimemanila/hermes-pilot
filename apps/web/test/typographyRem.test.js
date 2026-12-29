/**
 * Static audit for WCAG 2.2 SC 1.4.4 (Resize Text) & SC 1.4.10 (Reflow):
 * - Zero hardcoded `px` font-size declarations across web & dashboard stylesheets
 * - Shared `rem` typography tokens (`--fs-2xs` .. `--fs-xl`) in tokens.css and apps/dashboard/style.css
 * - Fluid chrome heights, wrapping banner/button labels, and narrow/short zoomed viewport reflow rules
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '../../..')
const STYLES_DIR = path.join(ROOT, 'apps/web/src/styles')

function targetStylesheets() {
  const webStyles = fs
    .readdirSync(STYLES_DIR)
    .filter((f) => f.endsWith('.css'))
    .sort()
    .map((f) => path.join(STYLES_DIR, f))
  return [
    ...webStyles,
    path.join(ROOT, 'apps/web/src/demo/demo.css'),
    path.join(ROOT, 'apps/dashboard/style.css'),
    path.join(ROOT, 'dashboard/dist/style.css'),
  ]
}

test('zero hardcoded px font-size declarations remain across web and dashboard stylesheets', () => {
  const offenders = []
  for (const file of targetStylesheets()) {
    const raw = fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    const lines = raw.split('\n')
    lines.forEach((line, idx) => {
      if (/font-size\s*:[^;}\n]*\b\d+(?:\.\d+)?px\b/i.test(line)) {
        offenders.push(`${path.relative(ROOT, file)}:${idx + 1}: ${line.trim()}`)
      }
    })
  }
  assert.deepEqual(offenders, [], `Found hardcoded px font-size:\n${offenders.join('\n')}`)
})

test('shared rem typography tokens (--fs-2xs .. --fs-xl) are defined in tokens.css and dashboard style.css', () => {
  const required = ['--fs-2xs', '--fs-xs', '--fs-sm', '--fs-md', '--fs-base', '--fs-body', '--fs-lg', '--fs-xl']
  for (const rel of ['apps/web/src/styles/tokens.css', 'apps/dashboard/style.css']) {
    const css = fs.readFileSync(path.join(ROOT, rel), 'utf8')
    for (const token of required) {
      assert.match(
        css,
        new RegExp(`${token}:\\s*\\d+(?:\\.\\d+)?rem;`),
        `${rel} must define ${token} in rem`,
      )
    }
  }
})

test('fluid chrome and narrow/short zoomed viewport reflow rules are present', () => {
  const tokens = fs.readFileSync(path.join(STYLES_DIR, 'tokens.css'), 'utf8')
  const nav = fs.readFileSync(path.join(STYLES_DIR, 'nav.css'), 'utf8')
  const demo = fs.readFileSync(path.join(ROOT, 'apps/web/src/demo/demo.css'), 'utf8')

  assert.match(tokens, /--nav-h:\s*\d+(?:\.\d+)?rem;/)
  assert.match(tokens, /\.topbar\s*\{[^}]*min-height:\s*\d+(?:\.\d+)?rem;[^}]*flex-wrap:\s*wrap;/s)
  assert.match(tokens, /@media\s*\(max-width:\s*360px\),\s*\(max-height:\s*500px\)/)

  assert.match(nav, /min-height:\s*calc\(var\(--nav-h\)\s*\+\s*var\(--safe-b\)\);/)
  assert.match(nav, /\.nav-item\s*\{[^}]*flex:\s*1 1 0;[^}]*min-width:\s*0;/s)
  assert.match(nav, /@media\s*\(max-width:\s*360px\)[\s\S]*grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\)/)

  assert.match(demo, /\.demo-banner-title\s*\{[^}]*white-space:\s*normal;[^}]*overflow:\s*visible;/s)
})
