import test from 'node:test'
import assert from 'node:assert/strict'
import {
  ADMISSION_RPC,
  PROFILE_SCOPED_RPC,
  bindSessionProfile,
  needsResume,
  newSubmissionId,
  profileForSession,
  resetSessionProfiles,
  scopeRpcParams,
} from '../src/lib/chatRpcScope.js'

/*
 * 2026-12-10 の実測（ゲートウェイの実フレーム）:
 *   session.info   {session_id}                          -> not_found（別プロファイルの会話）
 *   session.info   {session_id, profile:'mobile'}        -> ok
 *   prompt.submit  {session_id, text}                    -> permission_denied field=subscription
 *   prompt.submit  {session_id, text, submission_id}      -> ok（既定プロファイル）
 *   prompt.submit  {session_id, text, submission_id, profile:'mobile'} -> ok
 */

test.beforeEach(() => resetSessionProfiles())

test('既定以外のプロファイルの会話ではセッション束縛 RPC に profile が付く', () => {
  bindSessionProfile('local-m', 'mobile')
  for (const method of PROFILE_SCOPED_RPC) {
    const out = scopeRpcParams(method, { session_id: 'local-m' })
    assert.equal(out.profile, 'mobile', method)
  }
})

test('既定プロファイルの会話には profile を付けない（gateway の既定に任せる）', () => {
  bindSessionProfile('local-d', 'default')
  bindSessionProfile('local-n', null)
  assert.equal('profile' in scopeRpcParams('prompt.submit', { session_id: 'local-d' }), false)
  assert.equal('profile' in scopeRpcParams('prompt.submit', { session_id: 'local-n' }), false)
})

test('知らない会話（resume していない）には付けない', () => {
  assert.equal('profile' in scopeRpcParams('prompt.submit', { session_id: 'local-unknown' }), false)
  assert.equal('profile' in scopeRpcParams('prompt.submit', {}), false)
})

test('セッションに束縛されない RPC には付けない', () => {
  bindSessionProfile('local-m', 'mobile')
  for (const method of ['session.list', 'session.create', 'bridge.ping', 'runtime.describe']) {
    const out = scopeRpcParams(method, { session_id: 'local-m' })
    assert.equal('profile' in out, false, method)
  }
})

test('呼び出し側が渡した profile は上書きしない（明示が常に勝つ）', () => {
  bindSessionProfile('local-m', 'mobile')
  assert.equal(scopeRpcParams('session.resume', { session_id: 'local-m', profile: 'ops' }).profile, 'ops')
})

test('会話ごとに別のプロファイルを覚えられる（1 端末で複数プロファイル）', () => {
  bindSessionProfile('local-m', 'mobile')
  bindSessionProfile('local-k', 'nanokvm')
  bindSessionProfile('local-d', 'default')
  assert.equal(scopeRpcParams('prompt.submit', { session_id: 'local-m' }).profile, 'mobile')
  assert.equal(scopeRpcParams('prompt.submit', { session_id: 'local-k' }).profile, 'nanokvm')
  assert.equal('profile' in scopeRpcParams('prompt.submit', { session_id: 'local-d' }), false)
})

test('同じ会話を覚え直すと最後の値になる（再 resume でプロファイルが変わった場合）', () => {
  bindSessionProfile('local-x', 'mobile')
  bindSessionProfile('local-x', 'default')
  assert.equal(profileForSession('local-x'), 'default')
  assert.equal('profile' in scopeRpcParams('prompt.submit', { session_id: 'local-x' }), false)
})

test('admission を作る RPC には submission_id が付く', () => {
  for (const method of ADMISSION_RPC) {
    const out = scopeRpcParams(method, { session_id: 's', text: 'hi' })
    assert.equal(typeof out.submission_id, 'string', method)
    assert.ok(out.submission_id.length >= 8, method)
  }
  assert.equal('submission_id' in scopeRpcParams('prompt.receipt', { admission_id: 'a' }), false)
})

test('再送では渡した submission_id を使い回す（二重 admission を作らない）', () => {
  const first = scopeRpcParams('prompt.submit', { session_id: 's', text: 'hi' }, { submissionId: 'abc123' })
  const second = scopeRpcParams('prompt.submit', { session_id: 's', text: 'hi' }, { submissionId: 'abc123' })
  assert.equal(first.submission_id, 'abc123')
  assert.equal(second.submission_id, 'abc123')
})

test('input_id を渡したときは submission_id を足さない（別名の重複を作らない）', () => {
  const out = scopeRpcParams('prompt.submit', { session_id: 's', input_id: 'in-1' })
  assert.equal('submission_id' in out, false)
  assert.equal(out.input_id, 'in-1')
})

test('渡された params を破壊しない', () => {
  bindSessionProfile('local-m', 'mobile')
  const params = { session_id: 'local-m', text: 'hi' }
  const out = scopeRpcParams('prompt.submit', params)
  assert.deepEqual(params, { session_id: 'local-m', text: 'hi' })
  assert.notEqual(out, params)
})

test('newSubmissionId は空でない一意な文字列', () => {
  const a = newSubmissionId()
  const b = newSubmissionId()
  assert.equal(typeof a, 'string')
  assert.notEqual(a, b)
})

test('needsResume は「購読が無い」拒否だけを拾う', () => {
  assert.equal(
    needsResume({
      code: 4001,
      message: 'permission_denied',
      data: { reason: 'permission_denied', field: 'subscription', detail: 'resume required' },
    }),
    true,
  )
  // data が落ちてきても message だけで拾う
  assert.equal(needsResume({ message: 'permission_denied' }), true)
  // 他の拒否は resume では直らない
  assert.equal(needsResume({ message: 'invalid_params', data: { reason: 'invalid_params' } }), false)
  assert.equal(needsResume({ message: 'not_found', data: { reason: 'not_found' } }), false)
  assert.equal(needsResume({ message: 'timeout' }), false)
  assert.equal(needsResume(null), false)
  assert.equal(needsResume(undefined), false)
})
