/**
 * Structural parity regression guard between `README.md` and `README.ja.md`.
 *
 * Checks heading structure (H2 count parity + no stale version tag on the
 * Autopilot heading), required install command snippets, and key profile/skill
 * safety identifiers so Japanese onboarding docs stay in sync with English
 * without breaking on normal phrasing edits.
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(HERE, '..', '..', '..')

const REQUIRED_INSTALL_COMMANDS = [
  'hermes plugins install hermes-pilot',
  'hermes plugins install hajimemanila/hermes-pilot --ref <40-char-sha>',
  'node bin/hermes-pilot.mjs init',
]

const REQUIRED_SAFETY_IDENTIFIERS = [
  'ensurePilotProfile',
  '~/.hermes/skills/',
  'profiles/<pilot>/skills/',
  'pilotProfile = default',
  'POST /api/pipeline/optimize',
]

/**
 * Extract level-2 (`## `) Markdown headings outside fenced code blocks.
 * @param {string} content
 * @returns {string[]}
 */
function extractH2Headings(content) {
  const headings = []
  let inFence = false
  for (const line of content.split(/\r?\n/)) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence
      continue
    }
    if (!inFence && /^##\s+/.test(line)) {
      headings.push(line.replace(/^##\s+/, '').trim())
    }
  }
  return headings
}

/**
 * Extract fenced bash/sh code blocks from Markdown text.
 * @param {string} content
 * @returns {string[]}
 */
function extractBashBlocks(content) {
  const blocks = []
  const re = /```(?:bash|sh)\r?\n([\s\S]*?)```/g
  for (const match of content.matchAll(re)) {
    blocks.push(match[1])
  }
  return blocks
}

/**
 * Compare English and Japanese READMEs for structural, command, and safety parity.
 * @param {string} enContent
 * @param {string} jaContent
 * @returns {Array<{ kind: string, detail: string }>}
 */
function checkReadmeParity(enContent, jaContent) {
  const violations = []
  const enH2 = extractH2Headings(enContent)
  const jaH2 = extractH2Headings(jaContent)

  if (enH2.length !== jaH2.length) {
    violations.push({
      kind: 'h2-count-mismatch',
      detail: `README.md has ${enH2.length} H2 headings while README.ja.md has ${jaH2.length}`,
    })
  }

  for (const [label, headings] of [
    ['README.md', enH2],
    ['README.ja.md', jaH2],
  ]) {
    const autopilot = headings.find((h) => /autopilot/i.test(h))
    if (autopilot && /[（(]v\d+\.\d+\.\d+[）)]/i.test(autopilot)) {
      violations.push({
        kind: 'stale-autopilot-version-tag',
        detail: `${label} Autopilot H2 heading carries a stale version tag: "${autopilot}"`,
      })
    }
  }

  for (const [label, content] of [
    ['README.md', enContent],
    ['README.ja.md', jaContent],
  ]) {
    const bashJoined = extractBashBlocks(content).join('\n')
    for (const cmd of REQUIRED_INSTALL_COMMANDS) {
      if (!bashJoined.includes(cmd)) {
        violations.push({
          kind: 'missing-install-command',
          detail: `${label} is missing fenced bash install command: ${cmd}`,
        })
      }
    }
    for (const ident of REQUIRED_SAFETY_IDENTIFIERS) {
      if (!content.includes(ident)) {
        violations.push({
          kind: 'missing-safety-identifier',
          detail: `${label} is missing safety identifier: ${ident}`,
        })
      }
    }
  }

  return violations
}

test('README.md and README.ja.md maintain H2, install command, and safety identifier parity', () => {
  const en = fs.readFileSync(path.join(REPO_ROOT, 'README.md'), 'utf8')
  const ja = fs.readFileSync(path.join(REPO_ROOT, 'README.ja.md'), 'utf8')
  const violations = checkReadmeParity(en, ja)
  assert.deepEqual(
    violations,
    [],
    `README parity drift detected:\n${violations.map((v) => `  - [${v.kind}] ${v.detail}`).join('\n')}`,
  )
})

test('checkReadmeParity flags H2 divergence, stale Autopilot tag, missing install snippet, and missing safety identifiers', () => {
  const en = fs.readFileSync(path.join(REPO_ROOT, 'README.md'), 'utf8')
  const ja = fs.readFileSync(path.join(REPO_ROOT, 'README.ja.md'), 'utf8')

  const extraHeadingJa = `${ja}\n\n## Extra Section\n`
  assert.ok(checkReadmeParity(en, extraHeadingJa).some((v) => v.kind === 'h2-count-mismatch'))

  const staleAutopilotJa = ja.replace('## Autopilot モード', '## Autopilot モード（v0.3.0）')
  assert.ok(checkReadmeParity(en, staleAutopilotJa).some((v) => v.kind === 'stale-autopilot-version-tag'))

  const missingRefJa = ja.replace('hermes plugins install hajimemanila/hermes-pilot --ref <40-char-sha>', '# omitted')
  assert.ok(checkReadmeParity(en, missingRefJa).some((v) => v.kind === 'missing-install-command'))

  const missingEnsureJa = ja.replaceAll('ensurePilotProfile', 'setupProfile')
  assert.ok(checkReadmeParity(en, missingEnsureJa).some((v) => v.kind === 'missing-safety-identifier'))

  const missingSkillsJa = ja.replaceAll('~/.hermes/skills/', '~/.hermes/other/')
  assert.ok(checkReadmeParity(en, missingSkillsJa).some((v) => v.kind === 'missing-safety-identifier'))
})
