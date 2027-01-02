/**
 * ターミナル（xterm）へ流すバイト列の決定 — SPEC-enter-enter-discuss-next-ste Q1/Q2 = A。
 *
 * 症状: ターミナルタブで Enter が効かない（実行されない）。共有キー判定
 * （`lib/composerKey.js` の `shouldSendOnEnter`）は**チャット入力欄の 1 消費者だけ**で、
 * ターミナルには元からキーハンドラが無い（＝横取りではない）。原因は 2 つ:
 *   1. フォーカス: タブは `visibility:hidden + inert` で生かしたまま隠れる（`App.jsx` の `TabHost`）
 *      ので、戻ってきても xterm の隠し textarea にフォーカスが無く、キーボードが端末に繋がらない。
 *   2. IME: 日本語入力のまま確定 Enter を押すと、その Enter は PTY へ `\r` として届かない。
 *
 * 契約（レビュー round 1 / すべて A）:
 *   - **Enter はターミナルのホスト（`.term-host`）で自分で拾い、`\r` を PTY へ書く。**
 *     xterm の keydown は同じ textarea の**キャプチャ段**で登録されているので、祖先の
 *     キャプチャ段で `stopPropagation` すれば xterm 側は動かない（書き手は常に 1 つ）。
 *   - **IME 変換中でも実行する**（ターミナルは文章ではなくコマンド。日本語入力のまま
 *     Enter が死ぬのが報告された症状そのもの）。
 *
 * ここは純関数だけを持つ（DOM を触らない）ので `node --test` で固定できる。
 */

/** Enter 1 回が PTY へ書くバイト（CR）。 */
export const TERM_ENTER_BYTES = '\r'

/** ターミナルからフォーカスを抜けるショートカット（WCAG 2.2 SC 2.1.2 / G21）。 */
export const TERM_EXIT_SHORTCUT = 'Control+Shift+M'

/**
 * ターミナルのフォーカス解除ショートカット（Ctrl+Shift+M）か。
 * レイアウト差異に備えて `key` と `code: 'KeyM'` の両方を許容する。
 * @param {{key?: string, code?: string, ctrlKey?: boolean, shiftKey?: boolean, altKey?: boolean, metaKey?: boolean}} [event]
 * @returns {boolean}
 */
export function isTermExitKey(event = {}) {
  if (!event) return false
  if (!event.ctrlKey || !event.shiftKey || event.altKey || event.metaKey) return false
  if (typeof event.key === 'string' && event.key.toLowerCase() === 'm') return true
  return event.code === 'KeyM'
}

/**
 * Enter 系のキーか。`key` だけでなく `code` と旧 `keyCode` も見る
 * （Android の IME は `key` を省いたり `Process` にしたりする）。
 * @param {{key?: string, code?: string, keyCode?: number}} [event]
 * @returns {boolean}
 */
export function isEnterKey(event = {}) {
  if (!event) return false
  if (event.key === 'Enter') return true
  if (event.code === 'Enter' || event.code === 'NumpadEnter') return true
  return Number(event.keyCode) === 13
}

/**
 * ターミナルの keydown を PTY のバイト列へ変換する。担当外のキーは `null`（xterm に任せる）。
 *
 * `isComposing` は**わざと見ない**（Q2=A）。確定 Enter でも実行する。
 * @param {{key?: string, code?: string, keyCode?: number, isComposing?: boolean}} [event]
 * @returns {string|null}
 */
export function termKeyBytes(event = {}) {
  if (!isEnterKey(event)) return null
  return TERM_ENTER_BYTES
}

/** タッチ補助キーバーの定義（モバイル端末から仮想キーボードを閉じずに制御キー・矢印を送る）。 */
export const TERM_SOFT_KEYS = Object.freeze([
  Object.freeze({ id: 'esc', label: 'Esc', i18nKey: 'term.key.esc', bytes: '\x1b' }),
  Object.freeze({ id: 'tab', label: 'Tab', i18nKey: 'term.key.tab', bytes: '\t' }),
  Object.freeze({ id: 'ctrl', label: 'Ctrl', i18nKey: 'term.key.ctrl', sticky: true }),
  Object.freeze({ id: 'up', label: '↑', i18nKey: 'term.key.up', bytes: '\x1b[A' }),
  Object.freeze({ id: 'down', label: '↓', i18nKey: 'term.key.down', bytes: '\x1b[B' }),
  Object.freeze({ id: 'left', label: '←', i18nKey: 'term.key.left', bytes: '\x1b[D' }),
  Object.freeze({ id: 'right', label: '→', i18nKey: 'term.key.right', bytes: '\x1b[C' }),
])

const SOFT_KEY_BYTES_BY_ID = Object.freeze(
  Object.fromEntries(TERM_SOFT_KEYS.filter((k) => typeof k.bytes === 'string').map((k) => [k.id, k.bytes])),
)

/**
 * ソフトキー ID を PTY へ送る ANSI バイト列へ変換する。`ctrl` や未知の ID は `null`。
 * @param {string} [id]
 * @returns {string|null}
 */
export function termSoftKeyBytes(id) {
  if (typeof id !== 'string') return null
  return SOFT_KEY_BYTES_BY_ID[id] ?? null
}

/**
 * 粘着 Ctrl を次の 1 文字へ適用する。単一の ASCII 英字（a-z / A-Z）だけを制御バイト
 * （例: `c` → `\x03`）へ変換し、それ以外の入力はそのまま返す。
 * @param {string} data
 * @returns {string}
 */
export function applyStickyCtrl(data) {
  if (typeof data !== 'string' || data.length !== 1) return data
  const code = data.charCodeAt(0)
  if (code >= 0x41 && code <= 0x5a) return String.fromCharCode(code - 0x40)
  if (code >= 0x61 && code <= 0x7a) return String.fromCharCode(code - 0x60)
  return data
}
