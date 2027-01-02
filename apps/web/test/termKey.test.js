import test from 'node:test'
import assert from 'node:assert/strict'
import {
  TERM_ENTER_BYTES,
  TERM_EXIT_SHORTCUT,
  TERM_SOFT_KEYS,
  applyStickyCtrl,
  isEnterKey,
  isTermExitKey,
  termKeyBytes,
  termSoftKeyBytes,
} from '../src/lib/termKey.js'

// SPEC-enter-enter-discuss-next-ste Q1/Q2 = A:
// Enter はターミナルのホストで拾って `\r` を自分で書く。IME 変換中でも実行する。

test('Enter は CR 1 バイト（PTY の実行）', () => {
  assert.equal(TERM_ENTER_BYTES, '\r')
  assert.equal(termKeyBytes({ key: 'Enter' }), '\r')
})

test('Shift+Enter / Ctrl+Enter も同じ CR（修飾で黙る分岐を作らない）', () => {
  assert.equal(termKeyBytes({ key: 'Enter', shiftKey: true }), '\r')
  assert.equal(termKeyBytes({ key: 'Enter', ctrlKey: true }), '\r')
})

test('IME 変換中の Enter でも実行する（Q2=A: 確定 Enter で止まらない）', () => {
  assert.equal(termKeyBytes({ key: 'Enter', isComposing: true }), '\r')
})

test('key を省いた IME 経路（code / keyCode だけ）でも Enter と分かる', () => {
  assert.equal(termKeyBytes({ key: 'Process', code: 'Enter', keyCode: 229 }), '\r')
  assert.equal(termKeyBytes({ keyCode: 13 }), '\r')
  assert.equal(termKeyBytes({ code: 'NumpadEnter' }), '\r')
})

test('Enter 以外は担当外（null = xterm に任せる）', () => {
  for (const e of [{ key: 'a' }, { key: 'Backspace' }, { key: 'Tab' }, { key: 'Process' }, { keyCode: 65 }, {}]) {
    assert.equal(termKeyBytes(e), null, JSON.stringify(e))
  }
  assert.equal(termKeyBytes(), null)
  assert.equal(isEnterKey(), false)
})

test('矢印・Ctrl+C などの制御キーは横取りしない（中断・履歴移動を壊さない）', () => {
  for (const key of ['ArrowUp', 'ArrowDown', 'c', 'd', 'Escape', 'Delete']) {
    assert.equal(termKeyBytes({ key, ctrlKey: true }), null)
  }
})

test('isTermExitKey は Ctrl+Shift+M と code=KeyM を認識し、他のキーを誤認しない', () => {
  assert.equal(TERM_EXIT_SHORTCUT, 'Control+Shift+M')

  // 一致するケース
  assert.equal(isTermExitKey({ key: 'M', ctrlKey: true, shiftKey: true }), true)
  assert.equal(isTermExitKey({ key: 'm', ctrlKey: true, shiftKey: true, altKey: false, metaKey: false }), true)
  assert.equal(isTermExitKey({ key: 'Process', code: 'KeyM', ctrlKey: true, shiftKey: true }), true)

  // Enter の PTY 送信とは独立（Ctrl+Shift+M は CR を返さない）
  assert.equal(termKeyBytes({ key: 'M', ctrlKey: true, shiftKey: true }), null)

  // 一致しないケース（単体キー・修飾不足・余分な修飾・別キー・空）
  for (const e of [
    { key: 'Tab' },
    { key: 'Tab', shiftKey: true },
    { key: 'Escape' },
    { key: 'F6' },
    { key: 'Enter' },
    { key: 'm' },
    { key: 'M', shiftKey: true },
    { key: 'm', ctrlKey: true },
    { key: 'M', ctrlKey: true, shiftKey: true, altKey: true },
    { key: 'M', ctrlKey: true, shiftKey: true, metaKey: true },
    { key: 'C', code: 'KeyC', ctrlKey: true, shiftKey: true },
    {},
    null,
  ]) {
    assert.equal(isTermExitKey(e), false, JSON.stringify(e))
  }
  assert.equal(isTermExitKey(), false)
})

test('TERM_SOFT_KEYS and termSoftKeyBytes map Esc, Tab, and arrow keys to ANSI bytes', () => {
  const ids = TERM_SOFT_KEYS.map((k) => k.id)
  assert.deepEqual(ids, ['esc', 'tab', 'ctrl', 'up', 'down', 'left', 'right'])

  assert.equal(termSoftKeyBytes('esc'), '\x1b')
  assert.equal(termSoftKeyBytes('tab'), '\t')
  assert.equal(termSoftKeyBytes('up'), '\x1b[A')
  assert.equal(termSoftKeyBytes('down'), '\x1b[B')
  assert.equal(termSoftKeyBytes('left'), '\x1b[D')
  assert.equal(termSoftKeyBytes('right'), '\x1b[C')

  // Sticky Ctrl and unknown/invalid ids emit no immediate bytes
  assert.equal(termSoftKeyBytes('ctrl'), null)
  assert.equal(termSoftKeyBytes('unknown'), null)
  assert.equal(termSoftKeyBytes(''), null)
  assert.equal(termSoftKeyBytes(), null)
})

test('applyStickyCtrl converts a single ASCII letter to its control byte and leaves other input unchanged', () => {
  assert.equal(applyStickyCtrl('a'), '\x01')
  assert.equal(applyStickyCtrl('c'), '\x03')
  assert.equal(applyStickyCtrl('C'), '\x03')
  assert.equal(applyStickyCtrl('d'), '\x04')
  assert.equal(applyStickyCtrl('l'), '\x0c')
  assert.equal(applyStickyCtrl('z'), '\x1a')
  assert.equal(applyStickyCtrl('Z'), '\x1a')

  // Non-letters, multi-char sequences, empty, and non-strings pass through unchanged
  for (const input of ['', '1', ' ', '\r', '\x1b[A', 'ab', 'あ', null, undefined]) {
    assert.equal(applyStickyCtrl(input), input, JSON.stringify(input))
  }
})
