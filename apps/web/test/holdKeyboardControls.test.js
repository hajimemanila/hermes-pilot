/**
 * HoldButton の二段階キーボード確認、MockCompareStage の比較トグル、
 * および TermPane / ChatChrome / ChatAttachSheets の非時間依存スニペット実行の
 * 単体＋回帰防止テスト（WCAG 2.2 SC 2.1.1 / SC 2.5.2）。
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {
  isSnippetImmediateKey,
  resolveHoldClick,
  resolveHoldKeyDown,
  resolveHoldPointerComplete,
  togglePeekIndex,
} from '../src/lib/holdConfirm.js'

const here = import.meta.dirname
const rootDir = path.resolve(here, '../../..')
const read = (rel) => fs.readFileSync(path.join(rootDir, rel), 'utf8')

test('HoldButton 状態遷移: 1 回目のクリック／Enter／Space で armed になり発火せず、2 回目で 1 回だけ発火する', () => {
  let fired = 0
  let armed = false
  let pointerFired = false

  // 1 回目の活性化 -> 確認待ち（armed）へ移行し onFire は呼ばない
  const step1 = resolveHoldClick({ armed, disabled: false, pointerFired })
  assert.equal(step1.action, 'arm')
  assert.equal(step1.nextArmed, true)
  assert.equal(step1.nextPointerFired, false)
  armed = step1.nextArmed
  pointerFired = step1.nextPointerFired
  if (step1.action === 'fire') fired++
  assert.equal(fired, 0)

  // 2 回目の活性化 -> 確定して 1 回だけ発火、idle に戻る
  const step2 = resolveHoldClick({ armed, disabled: false, pointerFired })
  assert.equal(step2.action, 'fire')
  assert.equal(step2.nextArmed, false)
  assert.equal(step2.nextPointerFired, false)
  armed = step2.nextArmed
  if (step2.action === 'fire') fired++
  assert.equal(fired, 1)
  assert.equal(armed, false)
})

test('HoldButton 状態遷移: armed 中の Escape で発火せずに解除され、idle 中の Escape は何もしない', () => {
  const cancelArmed = resolveHoldKeyDown({ key: 'Escape', armed: true })
  assert.deepEqual(cancelArmed, { cancelled: true, nextArmed: false })

  const ignoreIdle = resolveHoldKeyDown({ key: 'Escape', armed: false })
  assert.deepEqual(ignoreIdle, { cancelled: false, nextArmed: false })

  const ignoreOtherKey = resolveHoldKeyDown({ key: 'Enter', armed: true })
  assert.deepEqual(ignoreOtherKey, { cancelled: false, nextArmed: true })
})

test('HoldButton 状態遷移: ポインター長押し完了直後の合成 click は 1 回だけ抑止され二重発火しない', () => {
  let fired = 0

  // 長押しが ms 到達して確定
  const holdDone = resolveHoldPointerComplete({ disabled: false })
  assert.deepEqual(holdDone, { fired: true, nextArmed: false, nextPointerFired: true })
  if (holdDone.fired) fired++
  assert.equal(fired, 1)

  // pointerup 直後にブラウザが送る合成 click は抑止され、再武装もしない
  const synthClick = resolveHoldClick({
    armed: holdDone.nextArmed,
    disabled: false,
    pointerFired: holdDone.nextPointerFired,
  })
  assert.deepEqual(synthClick, { action: 'ignore', nextArmed: false, nextPointerFired: false })
  if (synthClick.action === 'fire') fired++
  assert.equal(fired, 1)

  // その後の新しいキーボード操作は普通に 1 回目で armed に入れる
  const nextClick = resolveHoldClick({
    armed: synthClick.nextArmed,
    disabled: false,
    pointerFired: synthClick.nextPointerFired,
  })
  assert.equal(nextClick.action, 'arm')
  assert.equal(nextClick.nextArmed, true)
})

test('HoldButton 状態遷移: disabled 時はクリックもポインター完了も発火しない', () => {
  assert.deepEqual(resolveHoldClick({ armed: true, disabled: true, pointerFired: false }), {
    action: 'ignore',
    nextArmed: false,
    nextPointerFired: false,
  })
  assert.deepEqual(resolveHoldPointerComplete({ disabled: true }), {
    fired: false,
    nextArmed: false,
    nextPointerFired: false,
  })
})

test('togglePeekIndex: 比較トグルは null と次の案を往復し、末尾では先頭に折り返す', () => {
  assert.equal(togglePeekIndex(null, 0, 3), 1)
  assert.equal(togglePeekIndex(1, 0, 3), null)
  assert.equal(togglePeekIndex(null, 2, 3), 0)
  assert.equal(togglePeekIndex(null, 0, 1), null)
})

test('isSnippetImmediateKey: Shift+Enter のみ即時実行／送信として判定する', () => {
  assert.equal(isSnippetImmediateKey({ key: 'Enter', shiftKey: true }), true)
  assert.equal(isSnippetImmediateKey({ key: 'Enter', shiftKey: false }), false)
  assert.equal(isSnippetImmediateKey({ key: ' ', shiftKey: true }), false)
  assert.equal(isSnippetImmediateKey({ key: 'Enter', shiftKey: true, ctrlKey: true }), false)
  assert.equal(isSnippetImmediateKey({ key: 'Enter', shiftKey: true, metaKey: true }), false)
  assert.equal(isSnippetImmediateKey({ key: 'Enter', shiftKey: true, altKey: true }), false)
  assert.equal(isSnippetImmediateKey(null), false)
})

test('Ui.jsx の HoldButton は pointer 長押しを維持しつつ onClick / onKeyDown / onBlur / aria-pressed / ライブ領域を備える', () => {
  const ui = read('apps/web/src/components/Ui.jsx')
  assert.match(ui, /export function HoldButton\(\{\s*onFire,\s*ms = 1500,\s*label,\s*sub,\s*hint,\s*tone = 'danger',\s*disabled\s*\}\)/)
  assert.ok(ui.includes('aria-pressed={armed}'))
  assert.ok(ui.includes('onPointerDown={start}'))
  assert.ok(ui.includes('onPointerUp={stop}'))
  assert.ok(ui.includes('onPointerLeave={stop}'))
  assert.ok(ui.includes('onPointerCancel={stop}'))
  assert.ok(ui.includes('onClick={handleClick}'))
  assert.ok(ui.includes('onKeyDown={handleKeyDown}'))
  assert.ok(ui.includes('onBlur={handleBlur}'))
  assert.ok(ui.includes('role="status" aria-live="polite" aria-atomic="true"'))
  assert.ok(ui.includes("window.addEventListener('keydown', onWindowKeyDown, true)"))
})

test('7 コンポーネント計 14 箇所の HoldButton 呼び出しがすべて維持されている', () => {
  const expectedCounts = [
    ['apps/web/src/features/TasksPane.jsx', 7],
    ['apps/web/src/components/CloseActions.jsx', 2],
    ['apps/web/src/features/AnnotationEditor.jsx', 1],
    ['apps/web/src/components/SpecMarkdownSheet.jsx', 1],
    ['apps/web/src/features/LiveSheet.jsx', 1],
    ['apps/web/src/features/tasks/TaskListView.jsx', 1],
    ['apps/web/src/features/tasks/TaskDetailSheet.jsx', 1],
  ]
  let total = 0
  for (const [rel, count] of expectedCounts) {
    const src = read(rel)
    const matches = src.match(/<HoldButton\b/g) || []
    assert.equal(matches.length, count, `${rel} should render ${count} HoldButton instance(s)`)
    total += matches.length
  }
  assert.equal(total, 14)
})

test('MockCompareStage.jsx は aria-pressed 付きフォーカス可能ボタンで peekingIndex を切り替えられる', () => {
  const src = read('apps/web/src/features/autopilot/MockCompareStage.jsx')
  assert.ok(src.includes('className={`ap-peek-toggle ap-stage-ctl${isPeeking ? \' active\' : \'\'}`}'))
  assert.ok(src.includes('aria-pressed={isPeeking}'))
  assert.ok(src.includes('togglePeekIndex(prev, optIndex, cardView.optionCount)'))
  assert.ok(src.includes('onKeyDown={handlePeekKeyDown}'))
})

test('TermPane / ChatChrome / ChatAttachSheets は Shift+Enter と明示的な実行／送信ボタンを提供する', () => {
  const term = read('apps/web/src/features/TermPane.jsx')
  assert.ok(term.includes("aria-keyshortcuts={s.run ? 'Shift+Enter' : undefined}"))
  assert.ok(term.includes('if (s.run && isSnippetImmediateKey(e))'))
  assert.ok(term.includes("{t('term.run')}"))

  const chrome = read('apps/web/src/features/chat/ChatChrome.jsx')
  assert.ok(chrome.includes("aria-keyshortcuts={canSendNow ? 'Shift+Enter' : undefined}"))
  assert.ok(chrome.includes('if (!streaming && canSendNow && isSnippetImmediateKey(e))'))

  const attach = read('apps/web/src/features/chat/ChatAttachSheets.jsx')
  assert.ok(attach.includes('if (canSendNow && isSnippetImmediateKey(e))'))
  assert.ok(attach.includes('insertSnippet(s, true)'))
  assert.ok(attach.includes("{t('chat.send')}"))
})

test('en.json と ja.json にキーボード確認・比較トグル・スニペット実行の翻訳キーが揃っている', () => {
  const en = JSON.parse(read('apps/web/src/i18n/en.json'))
  const ja = JSON.parse(read('apps/web/src/i18n/ja.json'))
  const keys = [
    'common.holdConfirmLabel',
    'common.holdConfirmHint',
    'common.holdArmedAnnouncement',
    'autopilot.flick.compareBtn',
    'autopilot.flick.compareAria',
    'term.chipRunHint',
    'chat.chipSendHint',
  ]
  for (const key of keys) {
    assert.ok(typeof en[key] === 'string' && en[key].length > 0, `en.json missing ${key}`)
    assert.ok(typeof ja[key] === 'string' && ja[key].length > 0, `ja.json missing ${key}`)
  }
})
