/**
 * セッションに束縛された RPC に付ける共通の params（profile / submission_id）。
 *
 * **1 か所で付ける**: 呼び出し側（コンポーザ・drawer・停止ボタン…）は何も足さない。
 * 唯一の適用点は `lib/useChatSocket.js` の `rpc`。
 *
 * なぜ必要か（2026-12-10 実測 / `gateway/session_controls.py`）:
 * - Hermes の `/api/ws` は `params.profile` を**名乗ったフレームだけ**をその
 *   プロファイルの権限（sibling）へ流す（`_sibling_for`）。名乗らないフレームは
 *   接続の既定プロファイルで処理され、`session.resume` が登録した購読
 *   （`subscriptions`）が見えない。結果 `prompt.submit` は
 *   `permission_denied {reason:'permission_denied', field:'subscription', detail:'resume required'}`
 *   で拒否される＝端末では「permission denied」。
 *   実測: 別プロファイルの会話で `session.info` が profile 無し=`not_found` /
 *   `profile:'mobile'` 付き=`ok`。`prompt.submit` も同じ（profile 無し=`permission_denied`）。
 * - `prompt.submit` は admission の識別子（`submission_id`）が必須。無いと `invalid_params`。
 *   再送では**同じ値**を使う（gateway は request_id で重複 admission を畳む）。
 *
 * プロファイルは**会話ごと**に覚える（1 端末で複数プロファイルの会話を開くため）。
 * 覚える場所を 1 つにするので、`session.resume` / `session.create` を通した所
 * （`useChatSession.resumeInto` と `useChatComposer` の新規作成）が `bindSessionProfile` を呼ぶ。
 * `ChatPane.jsx` へ ref を足さないのは行数ラチェット（`docs/SPEC-COHERENCE-SWEEP-3.md`）のため。
 */

/** `session_id` で対象が決まり、プロファイル側の権限で処理される RPC。 */
export const PROFILE_SCOPED_RPC = new Set([
  'session.resume',
  'session.info',
  'session.mutate',
  'session.stats',
  'session.account_usage',
  'session.interrupt',
  'session.events.since',
  'prompt.submit',
  'prompt.receipt',
  'prompt.cancel',
  'prompt.resolve_unknown',
  'prompt.steer_queued',
  'prompt.replace_queued',
  'prompt.resume_queue',
  'approval.respond',
  'clarify.respond',
  'image.attach_bytes',
])

/** admission を新しく作る RPC（`submission_id` が必須）。 */
export const ADMISSION_RPC = new Set(['prompt.submit', 'prompt.replace_queued'])

/** 既定プロファイル。この名前は `profile` を付けない（gateway の既定に任せる）。 */
const DEFAULT_PROFILE = 'default'

/** session_id -> profile（この端末が resume / create した会話だけ）。 */
const sessionProfiles = new Map()
const SESSION_PROFILE_CAP = 200

/**
 * 会話のプロファイルを覚える（`session.create` / `session.resume` の応答で呼ぶ）。
 * @param {string|null|undefined} sessionId
 * @param {string|null|undefined} profile 省略・空は既定として扱う
 */
export function bindSessionProfile(sessionId, profile) {
  if (typeof sessionId !== 'string' || !sessionId) return
  const name = typeof profile === 'string' && profile ? profile : DEFAULT_PROFILE
  sessionProfiles.delete(sessionId) // 挿入順を更新（古いものから捨てる）
  sessionProfiles.set(sessionId, name)
  while (sessionProfiles.size > SESSION_PROFILE_CAP) {
    sessionProfiles.delete(sessionProfiles.keys().next().value)
  }
}

/** 覚えているプロファイル（未学習は `null`＝既定として送る）。 */
export function profileForSession(sessionId) {
  if (typeof sessionId !== 'string' || !sessionId) return null
  return sessionProfiles.get(sessionId) ?? null
}

/** テスト・プロファイル切替用の初期化。 */
export function resetSessionProfiles() {
  sessionProfiles.clear()
}

/**
 * admission の識別子を作る。
 * 端末は secure context（`http://127.0.0.1` は secure）なので `crypto.randomUUID` がある。
 * 無い環境向けに時刻＋乱数の退避を持つ（衝突すれば gateway が別 admission として扱うだけ）。
 */
export function newSubmissionId() {
  const crypto = globalThis.crypto
  if (crypto?.randomUUID) return crypto.randomUUID()
  const rand = () => Math.random().toString(16).slice(2, 10)
  return `${Date.now().toString(16)}${rand()}${rand()}`
}

/**
 * 送信パラメータを、gateway が要求する形に整える（純関数）。
 *
 * @param {string} method JSON-RPC メソッド名
 * @param {object} params 呼び出し側が渡した params
 * @param {{profile?: string|null, submissionId?: string}} [scope]
 *   `profile` … 会話のプロファイル（省略時は `bindSessionProfile` の記憶から引く）
 *   `submissionId` … 再送で同じ値を使いたいときに渡す
 * @returns {object} 新しい params（渡されたものは変更しない）
 */
export function scopeRpcParams(method, params, { profile, submissionId } = {}) {
  const out = { ...(params ?? {}) }
  if (PROFILE_SCOPED_RPC.has(method) && out.profile === undefined) {
    const name = profile === undefined ? profileForSession(out.session_id) : profile
    if (typeof name === 'string' && name && name !== DEFAULT_PROFILE) out.profile = name
  }
  if (ADMISSION_RPC.has(method) && !out.submission_id && !out.input_id) {
    out.submission_id = submissionId || newSubmissionId()
  }
  return out
}

/**
 * 「resume していない」ために拒否されたか（購読が無い＝別プロファイル扱い／再接続直後）。
 * このときは `session.resume` をやり直せば通る。
 */
export function needsResume(error) {
  const data = error?.data
  if (data && data.reason === 'permission_denied' && data.field === 'subscription') return true
  return error?.message === 'permission_denied'
}
