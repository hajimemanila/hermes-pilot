import test from 'node:test'
import assert from 'node:assert/strict'
import { checkFrame, isSafeProfileName, rejectionFrame, PROFILE_METHODS } from '../src/chat-profile.js'

const ALLOWED = ['default', 'mobile', 'sample-app']
const frame = (method, params, id = 1) => JSON.stringify({ jsonrpc: '2.0', id, method, params })

test('プロファイル名は英数・-・_ のみ（パス区切りと空白を弾く）', () => {
  assert.equal(isSafeProfileName('sample-app'), true)
  assert.equal(isSafeProfileName('work-2'), true)
  assert.equal(isSafeProfileName('../etc'), false)
  assert.equal(isSafeProfileName('a/b'), false)
  assert.equal(isSafeProfileName(' with space'), false)
  assert.equal(isSafeProfileName(''), false)
  assert.equal(isSafeProfileName(null), false)
  assert.equal(isSafeProfileName('x'.repeat(65)), false)
})

test('profile 省略・空は上流の既定に任せる（後方互換）', () => {
  const plain = frame('session.resume', { session_id: 's1' })
  const a = checkFrame(plain, ALLOWED)
  assert.equal(a.ok, true)
  assert.equal(a.profile, null)
  assert.equal(a.text, plain) // 触らない

  const empty = checkFrame(frame('session.create', { title: 'x', profile: '' }), ALLOWED)
  assert.equal(empty.ok, true)
  assert.equal(empty.profile, null)
  assert.equal('profile' in JSON.parse(empty.text).params, false) // 明示的な空は落とす
})

test('serve 済みの名前はそのまま通る', () => {
  const r = checkFrame(frame('session.create', { title: 'x', profile: 'sample-app' }, 7), ALLOWED)
  assert.equal(r.ok, true)
  assert.equal(r.profile, 'sample-app')
  assert.equal(r.method, 'session.create')
  const sent = JSON.parse(r.text)
  assert.equal(sent.id, 7)
  assert.equal(sent.params.profile, 'sample-app')
})

test('未知のプロファイル・注入は -32602 で止める', () => {
  for (const bad of ['../../etc', 'ghost', 'sample-app ' /* 前後空白は trim される */]) {
    const r = checkFrame(frame('session.resume', { session_id: 's1', profile: bad }), ALLOWED)
    if (bad.trim() === 'sample-app') {
      assert.equal(r.ok, true) // trim 後に既知なら通す
      continue
    }
    assert.equal(r.ok, false, bad)
    assert.equal(r.code, 'PROFILE_UNKNOWN', '表示はコード＋辞書で自言語化する')
    assert.equal(r.params.profile, bad)
    assert.doesNotMatch(r.message, /[\u3040-\u30ff\u4e00-\u9fff]/, '文言に日本語を残さない')
    const err = JSON.parse(rejectionFrame(r.id, r.message))
    assert.equal(err.id, 1)
    assert.equal(err.error.code, -32602)
    assert.match(err.error.message, /^profile:/)
  }
})

test('プロファイル一覧が取れなくても default だけは通る（退避）', () => {
  const ok = checkFrame(frame('session.create', { title: 'x', profile: 'default' }), [])
  assert.equal(ok.ok, true)
  const ng = checkFrame(frame('session.create', { title: 'x', profile: 'sample-app' }), [])
  assert.equal(ng.ok, false)
})

test('profile を持たない RPC と壊れたフレームは素通し（検証対象は2つだけ）', () => {
  assert.deepEqual([...PROFILE_METHODS].sort(), ['session.create', 'session.resume'])
  const submit = frame('prompt.submit', { session_id: 's1', text: 'hi' })
  assert.equal(checkFrame(submit, ALLOWED).text, submit)
  const broken = 'not json'
  assert.equal(checkFrame(broken, ALLOWED).ok, true)
  assert.equal(checkFrame(broken, ALLOWED).text, broken)

  // session.list は profile を受けるが、ここでは検証しない（送信系だけ守る）
  const list = frame('session.list', { profile: 'sample-app' })
  assert.equal(checkFrame(list, ALLOWED).text, list)
})

test('JSON-RPC バッチ配列（トップレベル配列）は検証迂回を防ぐため -32602 で拒否する', () => {
  const cases = [
    // 単一要素で禁止・パストラバーサルな session.create / session.resume
    [
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'session.create',
        params: { title: 'batch', profile: '../unlisted-marker' },
      },
    ],
    [
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'session.resume',
        params: { session_id: 's1', profile: '../../etc' },
      },
    ],
    [
      {
        jsonrpc: '2.0',
        id: 4,
        method: 'session.create',
        params: { title: 'batch', profile: 'ghost' },
      },
    ],
    // 正常要素と不正要素の混在バッチ
    [
      { jsonrpc: '2.0', id: 5, method: 'session.create', params: { title: 'ok', profile: 'default' } },
      { jsonrpc: '2.0', id: 6, method: 'session.resume', params: { session_id: 's1', profile: '../unlisted-marker' } },
    ],
    // 正常要素のみのバッチ（監査迂回防止のため同じく拒否）
    [{ jsonrpc: '2.0', id: 7, method: 'session.create', params: { title: 'ok', profile: 'sample-app' } }],
    // 空配列・ネスト配列・プリミティブ / null を含む配列
    [],
    [[{ jsonrpc: '2.0', id: 8, method: 'session.create', params: { profile: '../etc' } }]],
    [null, 1, 'str', true, undefined],
  ]

  for (const payload of cases) {
    const raw = JSON.stringify(payload)
    const r = checkFrame(raw, ALLOWED)
    assert.equal(r.ok, false, raw)
    assert.equal(r.id, null)
    assert.equal(r.code, 'BAD_REQUEST')
    assert.deepEqual(r.params, {})
    assert.equal(r.profile, null)
    assert.equal(r.method, null)
    assert.doesNotMatch(r.message, /[\u3040-\u30ff\u4e00-\u9fff]/, '文言に日本語を残さない')

    const err = JSON.parse(rejectionFrame(r.id, r.message))
    assert.equal(err.jsonrpc, '2.0')
    assert.equal(err.id, null)
    assert.equal(err.error.code, -32602)
    assert.match(err.error.message, /^profile: /)
  }
})

