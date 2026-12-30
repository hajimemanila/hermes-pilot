/**
 * Regression tests for `IframeForm` postMessage source validation in `ReviewForms.jsx`.
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import { transformWithEsbuild } from 'vite'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const REVIEW_FORMS_PATH = path.join(ROOT, 'apps', 'web', 'src', 'features', 'review', 'ReviewForms.jsx')

test('IframeForm attaches iframeRef to .ak-iframe and checks ev.source === iframeRef.current.contentWindow', () => {
  const src = fs.readFileSync(REVIEW_FORMS_PATH, 'utf8')
  const start = src.indexOf('export function IframeForm')
  assert.ok(start > -1, 'IframeForm exists in ReviewForms.jsx')
  const block = src.slice(start)

  assert.match(block, /const\s+iframeRef\s*=\s*useRef\(null\)/)
  assert.match(
    block,
    /if\s*\(\s*!iframeRef\.current\?\.contentWindow\s*\|\|\s*ev\.source\s*!==\s*iframeRef\.current\.contentWindow\s*\)\s*return/,
  )
  assert.match(block, /<iframe[\s\S]*?ref=\{iframeRef\}[\s\S]*?className="ak-iframe"/)
})

test('IframeForm ignores review:reply messages from non-iframe sources and accepts matching iframe contentWindow', async () => {
  const src = fs.readFileSync(REVIEW_FORMS_PATH, 'utf8')
  const { code } = await transformWithEsbuild(src, REVIEW_FORMS_PATH, {
    loader: 'jsx',
    format: 'cjs',
    jsx: 'transform',
  })

  const listeners = new Map()
  const apiCalls = []
  const submitted = []
  const notifications = []
  const refs = []
  const effects = []

  const fakeReact = {
    createElement(type, props, ...children) {
      return { type, props: props || {}, children }
    },
    useState(init) {
      let val = typeof init === 'function' ? init() : init
      return [val, (next) => { val = typeof next === 'function' ? next(val) : next }]
    },
    useRef(init) {
      const ref = { current: init }
      refs.push(ref)
      return ref
    },
    useEffect(fn) {
      effects.push(fn)
    },
  }

  const fakeRequire = (id) => {
    if (id === 'react') return fakeReact
    if (id === 'react-dom') return { createPortal: (el) => el }
    if (id === '../../api.js') {
      return {
        api: async (url, opts) => {
          apiCalls.push({ url, opts })
          return { ok: true }
        },
        withLang: (u) => u,
      }
    }
    if (id === '../../components/Ui.jsx') return { FormField: () => null, Spinner: () => null }
    if (id === '../../lib/haptic.js') return { haptic: () => {} }
    if (id === '../../lib/chatReports.js') return { readActiveChatId: () => null }
    if (id === '../../lib/reviewPaste.js') {
      return { parsePastedReply: (text) => ({ answers: [{ id: 'q1', choice: 'A', note: '' }], global: text }) }
    }
    if (id === '../../lib/reviewView.js') return { thumbCaption: () => ({ head: '', sub: '' }) }
    if (id === '../../lib/useModalDialog.js') return { useModalDialog: () => {} }
    if (id === '../../i18n/index.js') return { useI18n: () => ({ t: (k) => k }) }
    if (id === './Chip.jsx') return { Chip: () => null }
    throw new Error(`Unexpected import: ${id}`)
  }

  const module = { exports: {} }
  const fakeWindow = {
    addEventListener(type, fn) {
      listeners.set(type, fn)
    },
    removeEventListener(type, fn) {
      if (listeners.get(type) === fn) listeners.delete(type)
    },
  }
  vm.runInNewContext(code, {
    React: fakeReact,
    require: fakeRequire,
    module,
    exports: module.exports,
    window: fakeWindow,
  })

  const { IframeForm } = module.exports
  const tree = IframeForm({
    item: { id: 't_test1' },
    onSubmitted: (r) => submitted.push(r),
    notify: (m) => notifications.push(m),
  })

  // Confirm the rendered <iframe className="ak-iframe"> received the ref
  const iframeNode = tree.children.find((c) => c && c.type === 'iframe')
  assert.ok(iframeNode, 'IframeForm renders an iframe element')
  assert.equal(iframeNode.props.className, 'ak-iframe')
  assert.equal(iframeNode.props.ref, refs[0], 'iframe ref is wired to iframeRef')

  // Run useEffect to attach window message listener
  assert.equal(effects.length, 1)
  const cleanup = effects[0]()
  const onMessage = listeners.get('message')
  assert.equal(typeof onMessage, 'function')

  const trustedWindow = { name: 'review-sheet-iframe' }
  const foreignWindow = { name: 'attacker-window' }

  // 1. Before iframe mounts (iframeRef.current === null), ignore message
  await onMessage({
    origin: 'null',
    source: null,
    data: { type: 'review:reply', taskId: 't_test1', text: 'Q1. A' },
  })
  assert.equal(apiCalls.length, 0, 'message ignored when iframeRef.current is null')

  // 2. When iframe is mounted but message comes from a foreign window, ignore message
  refs[0].current = { contentWindow: trustedWindow }
  await onMessage({
    origin: 'https://untrusted.example',
    source: foreignWindow,
    data: { type: 'review:reply', taskId: 't_test1', text: 'Q1. A' },
  })
  assert.equal(apiCalls.length, 0, 'message from non-iframe source is ignored')

  // 3. When iframe contentWindow is null (unmounted), ignore message
  refs[0].current = { contentWindow: null }
  await onMessage({
    origin: 'null',
    source: null,
    data: { type: 'review:reply', taskId: 't_test1', text: 'Q1. A' },
  })
  assert.equal(apiCalls.length, 0, 'message ignored when iframe contentWindow is null')

  // 4. Legitimate sandboxed iframe message (origin: 'null', source === contentWindow) is accepted
  refs[0].current = { contentWindow: trustedWindow }
  await onMessage({
    origin: 'null',
    source: trustedWindow,
    data: { type: 'review:reply', taskId: 't_test1', text: 'Q1. A' },
  })
  assert.equal(apiCalls.length, 1, 'message from matching iframe contentWindow submits answer')
  assert.equal(apiCalls[0].url, '/api/review/t_test1/answer')
  assert.equal(apiCalls[0].opts.method, 'POST')
  assert.equal(submitted.length, 1)
  assert.equal(notifications.length, 1)

  if (typeof cleanup === 'function') cleanup()
})
