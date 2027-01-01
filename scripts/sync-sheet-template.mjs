#!/usr/bin/env node
/**
 * Synchronizes the inlined accessibility tokens and persistent live-region helper in
 * `skills/quick-review/assets/sheet-template.html` from `apps/bridge/src/review/sheet-a11y.js`.
 *
 *   node scripts/sync-sheet-template.mjs           # update sheet-template.html in place
 *   node scripts/sync-sheet-template.mjs --check   # verify sync only (exit 1 on drift)
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { LIVE_REGION_HELPER_JS, buildTemplateTokenCss } from '../apps/bridge/src/review/sheet-a11y.js'

export const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
export const TEMPLATE_REL = 'skills/quick-review/assets/sheet-template.html'

const BLOCKS = [
  {
    name: 'tokens',
    start: '  /* sheet-a11y:tokens:start */',
    end: '  /* sheet-a11y:tokens:end */',
    content: () => buildTemplateTokenCss(),
  },
  {
    name: 'live',
    start: '  /* sheet-a11y:live:start */',
    end: '  /* sheet-a11y:live:end */',
    content: () => LIVE_REGION_HELPER_JS,
  },
]

function replaceMarkedBlock(source, block) {
  const startIdx = source.indexOf(block.start)
  const endIdx = source.indexOf(block.end)
  if (startIdx === -1 || endIdx === -1 || endIdx < startIdx) {
    return { missing: true, changed: false, output: source }
  }
  const before = source.slice(0, startIdx + block.start.length)
  const after = source.slice(endIdx)
  const expected = `${before}\n${block.content()}\n${after}`
  return { missing: false, changed: expected !== source, output: expected }
}

/**
 * Checks or synchronizes `skills/quick-review/assets/sheet-template.html` against `sheet-a11y.js`.
 *
 * @param {{root?: string, check?: boolean, log?: (line: string) => void}} [opts]
 * @returns {{written: string[], stale: string[], missing: string[]}}
 */
export function syncSheetTemplate({ root = ROOT, check = false, log = () => {} } = {}) {
  const abs = path.join(root, TEMPLATE_REL)
  if (!fs.existsSync(abs)) {
    log(`! missing template: ${TEMPLATE_REL}`)
    return { written: [], stale: [], missing: [TEMPLATE_REL] }
  }

  let current = fs.readFileSync(abs, 'utf8')
  const stale = []
  const missing = []
  for (const block of BLOCKS) {
    const res = replaceMarkedBlock(current, block)
    if (res.missing) {
      missing.push(`${TEMPLATE_REL}#${block.name}`)
      log(`! missing sync markers for ${block.name} in ${TEMPLATE_REL}`)
      continue
    }
    if (res.changed) {
      stale.push(`${TEMPLATE_REL}#${block.name}`)
      current = res.output
    }
  }

  if (missing.length || !stale.length) {
    return { written: [], stale, missing }
  }

  if (check) {
    for (const item of stale) log(`x out of sync: ${item}`)
    return { written: [], stale, missing }
  }

  fs.writeFileSync(abs, current, 'utf8')
  log(`v synced ${TEMPLATE_REL} (${stale.length} block(s))`)
  return { written: [TEMPLATE_REL], stale, missing }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  const check = process.argv.slice(2).includes('--check')
  const result = syncSheetTemplate({ check, log: (line) => process.stdout.write(`${line}\n`) })
  if (result.missing.length) {
    process.stderr.write(`missing template or markers: ${result.missing.join(', ')}\n`)
    process.exit(2)
  }
  if (check && result.stale.length) {
    process.stderr.write(
      `sheet-template.html is out of sync with sheet-a11y.js:\n  ${result.stale.join('\n  ')}\n` +
        'Run `node scripts/sync-sheet-template.mjs` to synchronize.\n',
    )
    process.exit(1)
  }
  if (!check && !result.written.length) process.stdout.write('already in sync\n')
}
