/**
 * Static regression check for `sep()` interpolation defects in `apps/web/src/`.
 *
 * Prevents two recurring mistakes:
 *  1. Passing a StringLiteral containing `${sep()}` (e.g. `.join(' ${sep()} ')`)
 *     instead of a backtick TemplateLiteral.
 *  2. Writing a literal `$` (with optional trailing spaces) in JSXText right
 *     before `{sep()}` (e.g. `{a} ${sep()} {b}` instead of `{a} {sep()} {b}`).
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from '@babel/parser'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '../../..')
const WEB_SRC = path.join(ROOT, 'apps/web/src')

function walkFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', 'dist', 'dist-demo', 'dist.prev', 'dist.next'].includes(e.name)) continue
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walkFiles(p, out)
    else if (/\.(js|jsx|mjs)$/.test(e.name)) out.push(p)
  }
  return out
}

function walkAst(node, fn) {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) {
    for (const item of node) walkAst(item, fn)
    return
  }
  if (!node.type) return
  fn(node)
  for (const [k, v] of Object.entries(node)) {
    if (!['loc', 'start', 'end', 'type', 'leadingComments', 'trailingComments', 'innerComments'].includes(k)) {
      walkAst(v, fn)
    }
  }
}

function isSepCall(expr) {
  return (
    expr?.type === 'CallExpression' &&
    expr.callee?.type === 'Identifier' &&
    expr.callee.name === 'sep'
  )
}

function findSepInterpolationIssues(source, label = '<input>') {
  const ast = parse(source, { sourceType: 'module', plugins: ['jsx', 'importAttributes'] })
  const issues = []

  walkAst(ast.program, (node) => {
    if (node.type === 'StringLiteral' && /\$\{\s*sep\s*\(/.test(node.value)) {
      issues.push(`${label}:L${node.loc?.start?.line} StringLiteral contains literal \${sep()}`)
    }

    if (node.type === 'JSXElement' || node.type === 'JSXFragment') {
      const children = node.children || []
      for (let i = 1; i < children.length; i += 1) {
        const cur = children[i]
        const prev = children[i - 1]
        if (
          cur?.type === 'JSXExpressionContainer' &&
          isSepCall(cur.expression) &&
          prev?.type === 'JSXText' &&
          /\$\s*$/.test(prev.value)
        ) {
          issues.push(`${label}:L${cur.loc?.start?.line} JSXText places literal '$' before {sep()}`)
        }
      }
    }
  })

  return issues
}

test('detector catches StringLiteral containing ${sep()}', () => {
  const single = `const s = parts.join(' \${sep()} ')`
  const dbl = `const s = parts.join(" \${sep()} ")`
  assert.equal(findSepInterpolationIssues(single, 'single.jsx').length, 1)
  assert.equal(findSepInterpolationIssues(dbl, 'double.jsx').length, 1)
})

test('detector catches bare $ and spaced $ before {sep()} in JSXText', () => {
  const bare = `const el = <span>{a} \${sep()} {b}</span>`
  const spaced = `const el = <span>{a} $  {sep()} {b} \${sep()} {c}</span>`
  const frag = `const el = <>{a} \${sep()} {b}</>`
  assert.equal(findSepInterpolationIssues(bare, 'bare.jsx').length, 1)
  assert.equal(findSepInterpolationIssues(spaced, 'spaced.jsx').length, 2)
  assert.equal(findSepInterpolationIssues(frag, 'frag.jsx').length, 1)
})

test('detector allows valid template literals, valid JSX {sep()}, and comments', () => {
  const valid = `
    // Comment mentioning '\${sep()}' and \${sep()}
    /* Block comment: {a} \${sep()} {b} */
    const joined = parts.join(\` \${sep()} \`)
    const el = <span>{a} {sep()} {b}{c ? \` \${sep()} \${c}\` : ''}</span>
  `
  assert.deepEqual(findSepInterpolationIssues(valid, 'valid.jsx'), [])
})

test('no sep() interpolation bugs exist anywhere under apps/web/src/', () => {
  const issues = []
  for (const file of walkFiles(WEB_SRC)) {
    const src = fs.readFileSync(file, 'utf8')
    issues.push(...findSepInterpolationIssues(src, path.relative(ROOT, file)))
  }
  assert.deepEqual(issues, [])
})
