#!/usr/bin/env node
/**
 * レスポンシブ実測監査（SPEC-i18n-resp §2 B5・決定 Q4=A）。
 *
 * 目視では「甘い」部分（境界の外側・横向き・狭い 2 ペイン）を毎回の機械測定にする。
 * **npm 依存を足さない**: Chrome を `--headless=new --remote-debugging-port=0` で起動し、
 * stderr の `DevTools listening on ws://…` を読んで Node 22 標準の `WebSocket` で CDP 接続する。
 *
 * 測るもの（<viewport> <lang> <tab> <kind> <detail> の 1 行 1 違反）:
 *  - `h-overflow`  `documentElement.scrollWidth > clientWidth`（ページの横溢れ）→ 常に違反
 *  - `clip`        `scrollWidth > clientWidth + 1` の可視要素（文字切れ）→ baseline 外だけ違反
 *  - `tap`         タップ対象（`button` / `a[href]` / `input` / `[role=button]` …）の
 *                 **実効の当たり判定**が 44px 未満 → baseline 外だけ違反
 *                 （見た目の箱に加えて、透明な `::before` / `::after` で広げた当たり判定も数える）
 *  - `console`     その組み合わせを見ている間の `console.error` / `console.warn` → 常に違反
 *  - `pageerror`   捕捉されなかった例外 → 常に違反
 *  - `structure`   **タブ別の構造チェック**（`STRUCTURE_CHECKS`・SPEC-ver-0-2-1 §2.4）:
 *                 メモタブ = 既定が二列でカード高さ 220px・本文 clamp 4（820x1180 / 1180x820）、
 *                 チャットタブ = 2 カラムの右が「最小ヘッダ＋`.chat-body`」だけ（バナー・チップ・
 *                 定型チップ帯・入力欄が右に無い）。**データ依存で測れない回は情報行**にして違反にしない。
 *
 * **44px 未満のタップ対象と文字切れは baseline 方式**: `scripts/audit-responsive.baseline.json` に
 * 受理済みのパターン（`tag.class1.class2`）を列挙し、**新しく増えたものだけ**落とす（ラチェット）。
 * 現行デザインには意図的に細いピル・チップ・リンクが多数あり、初日から全部赤にすると監査が
 * 読まれなくなるため。baseline から消えた項目（stale）も違反にするので、修正したら項目も消える。
 * ただし `tap` は「新顔を落とす」ラチェットとして使い、baseline にあって今回測れなかった項目は
 * `baseline-absent` / `baseline-stale` の**情報行**にする（ライブのデータ量で描画されない回があるため、
 * そこを違反にすると verify がデータで揺れる）。整理は `--update-baseline` で行う。
 * 再生成は `--update-baseline`（差分をレビューすること）。
 *
 * 使い方:
 *   node scripts/audit-responsive.mjs [--url http://127.0.0.1:4097] [--token <app token>]
 *                                     [--viewport 390x844]... [--lang en]... [--tab tasks]...
 *                                     [--update-baseline]
 *   `--viewport` / `--lang` / `--tab` は繰り返し指定で対象を絞れる（既定は全組み合わせ）。
 *   `AUDIT_DEBUG=1` で進捗を stderr に出す。
 *
 * 終了コード: 違反 0 で 0、違反ありで 1。次の 3 つは**測定不能**として 1 行出して 0（可視化して緑）:
 *  - `skipped: chrome not found`      Chrome/Chromium が無い環境
 *  - `skipped: bridge not reachable`  ブリッジが落ちている
 *  - `skipped: no token`              アプリトークンが無い（認証画面を測っても意味がない）
 *
 * トークンの探索順: `--token` → 環境変数 `HERMES_PILOT_TOKEN` →
 * `~/.hermes/plugin-data/hermes-pilot/token` → `~/.hermes/mobile-pwa/token`。
 * 値は決して出力しない（`POST /api/auth/login` は CDP の中だけで使う）。
 */

import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** 既定の対象 URL（ローカル ブリッジ）。 */
const DEFAULT_URL = 'http://127.0.0.1:4097'

/** Chrome の探索候補（macOS の既定インストール先 → Linux のよくあるパス）。 */
const CHROME_CANDIDATES = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
]

/** viewport（SPEC §2 B5 の 7 通り）。iPad mini 縦・横向き・スマホ横向きを含む。 */
const VIEWPORTS = ['390x844', '744x1024', '768x1024', '820x1180', '1180x820', '844x390', '640x960']

/** 言語（`localStorage['hm.lang']` に書いてから読み直す）。 */
const LANGS = ['en', 'ja']

/** 下部ナビのタブ id（`App.jsx` の `TABS` と同じ並び）。 */
const TABS = ['tasks', 'review', 'chat', 'notes', 'term', 'settings']

/**
 * 既知の「44px 未満のタップ対象」「文字切れ」の受理リスト（baseline）。
 *
 * 44px 未満の細い UI（ピル・チップ・リンク）はこのアプリの現行デザインで意図的に使われており、
 * 監査を「毎回赤」にすると誰も見なくなる。そこで **パターン（`tag.class1.class2`）で明示的に受理**し、
 * 新しい小さいタップ対象が増えたときだけ落とす（ラチェット）。行番号・文字列・サイズに依存しないので
 * 文言や並びが変わっても壊れない。`--update-baseline` で再生成し、差分をレビューする。
 */
const BASELINE_PATH = path.join(import.meta.dirname, 'audit-responsive.baseline.json')

/** baseline ファイル先頭に書く説明（人が読む）。 */
const BASELINE_NOTE =
  'acceptance baseline: 44px 未満のタップ対象と文字切れの受理済みパターン。新顔は違反、消えた項目は stale。生成: node scripts/audit-responsive.mjs --update-baseline'

/**
 * タップ対象とみなすセレクタは `measureInPage()` の中に直書きしている
 * （関数を文字列化してブラウザ側で評価するため、モジュール定数を参照できない）。
 * 変更するときは `measureInPage` の `querySelectorAll` とこの 1 行を揃える:
 * `button, a[href], input:not([type=hidden]), select, textarea, summary, [role=button], [role=tab], [role=switch]`
 */

/** アプリ起動（下部ナビが出るまで）の待ち上限。 */
const BOOT_TIMEOUT_MS = 15000

/** `AUDIT_DEBUG=1` のときだけ進捗を stderr に出す（既定は無言）。 */
const debug = process.env.AUDIT_DEBUG ? (msg) => console.error(`[audit] ${msg}`) : () => {}

/** タブ切り替え後にレイアウトが落ち着くのを待つ時間。 */
const TAB_SETTLE_MS = 900

/**
 * タブ別の構造チェック（SPEC-ver-0-2-1 §2.4）。`<viewport>:<tab>` で 1 つ選ぶ。
 *
 * 文字切れ・タップ対象のラチェットでは表せない「並び」の契約を測る:
 *  - メモタブ: 既定が二列で、二列カードの高さが 220px・本文 clamp 4 行（Q2=A / Q4=A）
 *  - チャットタブ: 820px 以上で 2 カラムになり、右カラムが「最小ヘッダ＋タイムライン」だけ（Q1=A）
 *
 * データ依存の部分（メモが 0 件など）は違反にせず情報行にする。ライブのデータ量で
 * `npm run verify` が揺れると監査が読まれなくなるため（`baseline-absent` と同じ扱い）。
 */
const STRUCTURE_CHECKS = {
  '820x1180:notes': 'memos-two-column',
  '1180x820:notes': 'memos-two-column',
  '820x1180:chat': 'chat-split-chrome',
  '1180x820:chat': 'chat-split-chrome',
}

/** 二列カードの高さ（Q4=A）。 */
const MEMO_CARD_HEIGHT_PX = 220

/** 右カラムで `.chat-body` 以外に許す高さ（最小ヘッダ 1 行＝44px タップ + 上下パディング）。 */
const CHAT_DETAIL_CHROME_MAX_PX = 72

/** 構造チェックの情報行（違反ではない）。main の最後にまとめて出す。 */
const structureNotes = []

/**
 * コマンドライン引数を読む。
 * @param {string[]} argv `process.argv.slice(2)`
 * @returns {{url: string, token: string, viewports: string[], langs: string[], tabs: string[]}}
 */
function parseArgs(argv) {
  const out = { url: DEFAULT_URL, token: '', viewports: [], langs: [], tabs: [], updateBaseline: false, shots: [] }
  const take = (i, inline) => {
    if (inline !== undefined) return [inline, i]
    if (i + 1 >= argv.length) throw new Error(`${argv[i]} に値が無い`)
    return [argv[i + 1], i + 1]
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    const eq = arg.indexOf('=')
    const name = eq > 0 ? arg.slice(0, eq) : arg
    const inline = eq > 0 ? arg.slice(eq + 1) : undefined
    if (name === '--url' || name === '--token') {
      const [value, next] = take(i, inline)
      out[name.slice(2)] = value
      i = next
    } else if (name === '--viewport' || name === '--lang' || name === '--tab') {
      const [value, next] = take(i, inline)
      out[`${name.slice(2)}s`].push(value)
      i = next
    } else if (name === '--update-baseline') {
      out.updateBaseline = true
    } else if (name === '--shot') {
      const [value, next] = take(i, inline)
      out.shots.push(parseShot(value))
      i = next
    } else if (name === '--help' || name === '-h') {
      console.log(
        'usage: node scripts/audit-responsive.mjs [--url <base>] [--token <t>] [--viewport WxH]... [--lang en|ja]... [--tab tasks|review|chat|notes|term|settings]... [--update-baseline] [--shot WxH:tab:path[:lang]]...',
      )
      process.exit(0)
    } else {
      throw new Error(`未知の引数: ${arg}`)
    }
  }
  if (!out.viewports.length) out.viewports = [...VIEWPORTS]
  if (!out.langs.length) out.langs = [...LANGS]
  if (!out.tabs.length) out.tabs = [...TABS]
  return out
}

/**
 * `--shot WxH:tab:path[:lang[:click]]` を分解する（SPEC-ver-0-2-1 §2.4 の目視用スクショ）。
 *
 * `click` はタブを開いた後にその CSS セレクタを 1 回クリックする（会話を選んでタイムラインを
 * 写したい時など）。**セレクタに `:` を含めると分解できない**ので、その場合は使わない。
 *
 * @param {string} spec 指定文字列
 * @returns {{viewport: string, tab: string, out: string, lang: string, click: string}} 分解結果
 */
function parseShot(spec) {
  const parts = String(spec).split(':')
  if (parts.length < 3) throw new Error(`--shot の書式は WxH:tab:path[:lang[:click]]: ${spec}`)
  const [viewport, tab, out, lang = 'ja', click = ''] = parts
  if (!/^\d+x\d+$/.test(viewport)) throw new Error(`--shot の viewport が WxH でない: ${viewport}`)
  if (!TABS.includes(tab)) throw new Error(`--shot の tab が未知: ${tab}（${TABS.join('|')}）`)
  if (!LANGS.includes(lang)) throw new Error(`--shot の lang が未知: ${lang}（${LANGS.join('|')}）`)
  return { viewport, tab, out: path.resolve(out), lang, click }
}

/**
 * アプリトークンを探す（値は出力しない）。
 * @param {string} explicit `--token` の値
 * @returns {string} トークン（無ければ空文字）
 */
function resolveToken(explicit) {
  if (explicit) return explicit.trim()
  if (process.env.HERMES_PILOT_TOKEN) return String(process.env.HERMES_PILOT_TOKEN).trim()
  const home = os.homedir()
  const files = [
    path.join(home, '.hermes', 'plugin-data', 'hermes-pilot', 'token'),
    path.join(home, '.hermes', 'mobile-pwa', 'token'),
  ]
  for (const file of files) {
    try {
      const value = fs.readFileSync(file, 'utf8').trim()
      if (value) return value
    } catch {
      /* 無ければ次 */
    }
  }
  return ''
}

/**
 * Chrome/Chromium の実行ファイルを探す。
 * @returns {string} パス（無ければ空文字）
 */
function findChrome() {
  const fromEnv = process.env.CHROME_PATH
  if (fromEnv && fs.existsSync(fromEnv)) return fromEnv
  return CHROME_CANDIDATES.find((p) => fs.existsSync(p)) ?? ''
}

/**
 * baseline を読む（無ければ空）。
 * @returns {{tap: string[], clip: string[], _note?: string}} 受理済みパターン
 */
function readBaseline() {
  try {
    const raw = JSON.parse(fs.readFileSync(BASELINE_PATH, 'utf8'))
    return {
      _note: raw._note,
      tap: Array.isArray(raw.tap) ? raw.tap : [],
      clip: Array.isArray(raw.clip) ? raw.clip : [],
    }
  } catch {
    return { tap: [], clip: [] }
  }
}

/**
 * ブリッジが応答するか（TCP/HTTP の疎通だけ見る）。
 * @param {string} base 基点 URL
 * @returns {Promise<boolean>} 到達できたか
 */
async function bridgeReachable(base) {
  try {
    const res = await fetch(base, { signal: AbortSignal.timeout(3000) })
    return res.status > 0
  } catch {
    return false
  }
}

/**
 * 最小の CDP クライアント（Node 標準 `WebSocket` のみ）。
 *
 * フラットセッション（`Target.attachToTarget { flatten: true }`）を使うので、
 * ページ系コマンドは `sessionId` 付きで送る。イベントは `sessionId` を見て振り分ける。
 */
class Cdp {
  /**
   * @param {WebSocket} socket ブラウザの DevTools WebSocket
   */
  constructor(socket) {
    this.socket = socket
    this.nextId = 1
    this.pending = new Map()
    this.listeners = new Set()
    this.closed = false
    socket.addEventListener('message', (event) => {
      let msg
      try {
        msg = JSON.parse(typeof event.data === 'string' ? event.data : '')
      } catch {
        return
      }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id)
        this.pending.delete(msg.id)
        if (msg.error) reject(new Error(`${msg.error.message} (${msg.error.code})`))
        else resolve(msg.result)
        return
      }
      if (msg.method) for (const fn of this.listeners) fn(msg)
    })
    socket.addEventListener('close', () => {
      this.closed = true
      for (const { reject } of this.pending.values()) reject(new Error('CDP が切断された'))
      this.pending.clear()
    })
  }

  /**
   * コマンドを送る。
   * @param {string} method CDP メソッド
   * @param {Record<string, unknown>} [params] 引数
   * @param {string} [sessionId] フラットセッション id
   * @returns {Promise<any>} 結果
   */
  send(method, params = {}, sessionId) {
    if (this.closed) return Promise.reject(new Error('CDP が切断された'))
    const id = this.nextId++
    const payload = { id, method, params }
    if (sessionId) payload.sessionId = sessionId
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.socket.send(JSON.stringify(payload))
    })
  }

  /**
   * イベントを購読する。
   * @param {(msg: {method: string, params: any, sessionId?: string}) => void} fn ハンドラ
   * @returns {() => void} 解除
   */
  on(fn) {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }
}

/**
 * 指定ミリ秒待つ。
 * @param {number} ms ミリ秒
 * @returns {Promise<void>} 待機
 */
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * 条件が満たされるまで待つ。
 * @param {() => Promise<boolean>} check 判定
 * @param {number} timeoutMs 上限
 * @param {number} [stepMs] 間隔
 * @returns {Promise<boolean>} 満たされたか
 */
async function waitFor(check, timeoutMs, stepMs = 100) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    if (await check()) return true
    if (Date.now() > deadline) return false
    await sleep(stepMs)
  }
}

/**
 * タブ別の構造を測る式（SPEC-ver-0-2-1 §2.4。戻り値は JSON）。
 *
 * `measureInPage` と同じく**関数を文字列化してブラウザ側で評価する**ので、モジュール定数は
 * 参照できない。閾値は `opts` で受け取り、正本はスクリプト側に置く。
 *
 * @param {'memos-two-column'|'chat-split-chrome'} kind チェック種別
 * @param {{cardHeight: number, chromeMax: number}} opts 閾値
 * @returns {{kind: string, failures: string[], info: string[], measured: object}} 結果
 */
function checkStructureInPage(kind, opts) {
  const round = (v) => Math.round(v * 10) / 10
  const out = { kind, failures: [], info: [], measured: {} }
  const fail = (msg) => out.failures.push(msg)

  if (kind === 'memos-two-column') {
    const grid = document.querySelector('.memos-grid')
    if (!grid) {
      out.info.push('memos-two-column: .memos-grid が無い（この回は描画されず未測定）')
      return out
    }
    out.measured.gridClass = grid.className
    if (!grid.classList.contains('view-two')) fail(`既定の二列になっていない（class="${grid.className}"）`)
    const tracks = getComputedStyle(grid).gridTemplateColumns.trim().split(/\s+/).filter(Boolean)
    out.measured.columns = tracks.length
    if (tracks.length !== 2) fail(`二列グリッドでない（${tracks.length} 列: ${tracks.join(' ')}）`)
    const cards = [...grid.querySelectorAll('.memo-card')]
    out.measured.cards = cards.length
    if (!cards.length) {
      out.info.push('memos-two-column: .memo-card が 0 件（データ無し・高さは未測定）')
      return out
    }
    const heights = cards.map((card) => round(card.getBoundingClientRect().height))
    out.measured.heights = heights
    const off = heights.filter((h) => Math.abs(h - opts.cardHeight) > 1)
    if (off.length) fail(`カード高さが ${opts.cardHeight}px でない: ${heights.join(', ')}`)
    const body = grid.querySelector('.memo-card .memo-card-body')
    if (body) {
      const clamp = getComputedStyle(body).webkitLineClamp || getComputedStyle(body).lineClamp
      out.measured.bodyClamp = clamp
      if (String(clamp) !== '4') fail(`二列の本文 clamp が 4 でない（${clamp}）`)
    } else {
      out.info.push('memos-two-column: 本文のある .memo-card が 0 件（clamp は未測定）')
    }
    return out
  }

  if (kind === 'chat-split-chrome') {
    const pane = document.querySelector('.pane.chat')
    if (!pane) {
      out.info.push('chat-split-chrome: .pane.chat が無い（この回は描画されず未測定）')
      return out
    }
    const master = pane.querySelector('.chat-split-master')
    const detail = pane.querySelector('.chat-split-detail')
    out.measured.splitLayout = pane.classList.contains('split-layout')
    out.measured.master = Boolean(master)
    out.measured.detail = Boolean(detail)
    if (!pane.classList.contains('split-layout') || !master || !detail) {
      fail(`2 カラムになっていない（split-layout=${out.measured.splitLayout} master=${out.measured.master} detail=${out.measured.detail}）`)
      return out
    }
    // 右カラムに残ってはいけない 4 種（バナー・チップ・スニペット帯・入力欄）
    const banned = ['.banner', '.chat-report-banner', '.action-bar', '.composer', '.composer-ro', '.prof-chip']
    out.measured.detailForbidden = {}
    for (const sel of banned) {
      const n = detail.querySelectorAll(sel).length
      out.measured.detailForbidden[sel] = n
      if (n) fail(`右カラムに ${sel} が ${n} 個ある（左カラム下端へ移す契約）`)
    }
    const bodyEl = detail.querySelector('.chat-body')
    if (!bodyEl) {
      fail('右カラムに .chat-body（タイムライン）が無い')
      return out
    }
    const chrome = round(detail.getBoundingClientRect().height - bodyEl.getBoundingClientRect().height)
    out.measured.detailChromePx = chrome
    if (chrome > opts.chromeMax) {
      fail(`右カラムのタイムライン以外が ${chrome}px（1 行ヘッダの上限 ${opts.chromeMax}px 超）`)
    }
    // 左カラム: 一覧（行）と下端スタック（入力欄）が載っていること
    const rows = master.querySelectorAll('button.row').length
    out.measured.masterRows = rows
    if (!rows) out.info.push('chat-split-chrome: 左カラムの会話行が 0 件（データ無し・未測定）')
    if (!master.querySelector('.composer, .composer-ro')) fail('左カラムに入力欄（.composer）が無い')
    return out
  }

  fail(`未知の構造チェック: ${kind}`)
  return out
}

/**
 * ページ内で測定を実行する式（戻り値は JSON）。
 *
 * 例外の切り分けは「その要素が本来スクロールする箱か」で行う:
 * `overflow-x: auto|scroll` の要素は意図的なスクロール領域なので `clip` から外す。
 * `44px` 未満の判定は「見えている要素」だけを対象にし、`display:none` の子要素や
 * `visibility:hidden` は数えない（隠れた大きな要素で誤魔化さないため）。
 *
 * @returns {object} 測定結果
 */
async function measureInPage() {
  const out = { doc: { scrollWidth: 0, clientWidth: 0 }, clip: [], tap: [], tapPresent: [], tabCount: 0 }
  const de = document.documentElement
  out.doc.scrollWidth = de.scrollWidth
  out.doc.clientWidth = de.clientWidth
  out.tabCount = document.querySelectorAll('nav .nav-item').length
  /**
   * baseline（`scripts/audit-responsive.baseline.json`）用のキー。`tag.cls1.cls2`（クラスは整列）。
   * 文字・サイズ・DOM 順に依存させないので、行がずれても baseline が壊れない。
   * クラスを持たない要素は親の `tag.classes` を添えて、`div` のような広すぎるキーにしない。
   */
  const clsKey = (el) => {
    const own = typeof el.className === 'string' ? el.className.trim().split(/\s+/).filter(Boolean).sort() : []
    const tag = el.tagName.toLowerCase()
    if (own.length) return `${tag}.${own.join('.')}`
    const parent = el.parentElement
    if (parent) return `${tag}>${clsKey(parent)}`
    return tag
  }

  /** 要素を 1 行で表す（セレクタ風の短い説明）。 */
  const describe = (el) => {
    const own = typeof el.className === 'string' ? el.className.trim().split(/\s+/).filter(Boolean).slice(0, 2) : []
    const cls = own.length ? `.${own.join('.')}` : ''
    const text = (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 40)
    return `${el.tagName.toLowerCase()}${cls}${text ? ` "${text}"` : ''}`
  }

  const isVisuallyHidden = (el, cs, r) => {
    if (el.classList?.contains('sr-only')) return true
    if (r.width <= 1 && r.height <= 1) {
      if (cs.clip === 'rect(0px, 0px, 0px, 0px)' || cs.clipPath === 'inset(50%)') return true
    }
    return false
  }

  const visible = (el) => {
    const cs = getComputedStyle(el)
    if (el.offsetParent === null && cs.position !== 'fixed') return false
    const r = el.getBoundingClientRect()
    if (!(r.width > 0 && r.height > 0)) return false
    // タブを切り替えても React はペインをマウントしたまま `.pane-host.is-hidden`
    // （visibility: hidden）に退避させる。見えない・タップできない要素は数えない。
    if (cs.visibility !== 'visible') return false
    if (isVisuallyHidden(el, cs, r)) return false
    return true
  }

  // 文字切れ: 「テキストだけを持つ葉」の箱より中身（文字）が広い要素。
  // 子要素を持つ箱（アイコンのバッジ等）は中身が意図的に重なるので対象外。
  //
  // **文字の実寸（Range の矩形）で測る**: `scrollWidth` は当たり判定を広げる透明な
  // 疑似要素（`::before`）でも膨らむので、それを「文字切れ」と誤検出してしまう。
  const textWidth = (el) => {
    const range = document.createRange()
    range.selectNodeContents(el)
    let widest = 0
    for (const r of range.getClientRects()) if (r.width > widest) widest = r.width
    return widest
  }
  const clipSeen = new Map()
  for (const el of document.querySelectorAll('body *')) {
    if (clipSeen.size >= 12) break
    if (el.childElementCount > 0) continue
    if (!(el.textContent || '').trim()) continue
    if (!visible(el)) continue
    const cs = getComputedStyle(el)
    if (cs.overflowX === 'auto' || cs.overflowX === 'scroll') continue
    if (cs.textOverflow === 'ellipsis') continue
    // インライン要素は clientWidth を持たない（0）ので箱の比較ができない（元の scrollWidth 判定も同じ）
    if (cs.display === 'inline') continue
    if (textWidth(el) > el.clientWidth + 1) {
      const key = clsKey(el)
      if (clipSeen.has(key)) continue
      clipSeen.set(key, el)
    }
  }

  // タップ対象: 実効の当たり判定が 44px 未満なら違反（WCAG 2.5.5 の目安）。
  //
  // 見た目の箱は小さいまま、透明な `::before` で当たり判定だけ 44px に広げている要素がある
  // （styles.css の「タップ対象 44px」節）。getBoundingClientRect() は疑似要素を含まないので、
  // 疑似要素の computed width/height も読んで**大きいほう**を当たり判定とする。
  // `content: none`（規則なし）と `pointer-events: none`（当たらない）は数えない。
  // 幅・高さが `auto` の疑似要素は実寸が取れないため無視する（固定値で書く決まり）。
  //
  // **広げた分が本当に当たるかを確かめる**: 疑似要素は中央に置く決まりなので、広げた端の
  // 中点を `elementFromPoint` で叩き、自分（か子孫）が返らなければ広げていないものとして扱う
  // （`overflow-x: auto` の親に縦を切られている場合など、computed 上は 44px でも実際は
  // 30px しか当たらない）。次の 3 つは叩かずに computed の寸法を使う:
  //  - 要素自身が `overflow: hidden`（自分の箱で疑似要素を切っている）
  //  - スクロールで一部しか見えていない（箱が祖先のクリップ領域からはみ出している）
  //  - 画面外（叩けない）
  // 固定された下部ナビに覆われているだけの点は「スクロールすれば当たる」ので通す。
  const hitBox = (el, r) => {
    let width = r.width
    let height = r.height
    const own = getComputedStyle(el)
    const onScreen = (x, y) => x >= 0 && y >= 0 && x <= window.innerWidth - 1 && y <= window.innerHeight - 1
    // 固定された下部ナビ等に覆われているだけなら、スクロールすれば当たるので違反にしない。
    // 隣のボタンが食っている（同じスクロール面の兄弟）場合は本当に押せないので違反にする。
    const underFixed = (node) => {
      for (let p = node; p; p = p.parentElement) {
        const pos = getComputedStyle(p).position
        if (pos === 'fixed' || pos === 'sticky') return true
      }
      return false
    }
    const taps = (x, y) => {
      const hit = document.elementFromPoint(x, y)
      if (!hit) return true
      if (hit === el || el.contains(hit)) return true
      return underFixed(hit)
    }
    const isClippedByAncestors = (startNode, box) => {
      let clipL = -Infinity
      let clipT = -Infinity
      let clipR = Infinity
      let clipB = Infinity
      for (let p = startNode; p; p = p.parentElement) {
        const cs = getComputedStyle(p)
        if (cs.overflowX === 'visible' && cs.overflowY === 'visible') continue
        const pr = p.getBoundingClientRect()
        if (cs.overflowX !== 'visible') {
          clipL = Math.max(clipL, pr.left + p.clientLeft)
          clipR = Math.min(clipR, pr.left + p.clientLeft + p.clientWidth)
        }
        if (cs.overflowY !== 'visible') {
          clipT = Math.max(clipT, pr.top + p.clientTop)
          clipB = Math.min(clipB, pr.top + p.clientTop + p.clientHeight)
        }
      }
      return !(box.left >= clipL - 0.5 && box.right <= clipR + 0.5 && box.top >= clipT - 0.5 && box.bottom <= clipB + 0.5)
    }

    for (const pseudo of ['::before', '::after']) {
      const cs = getComputedStyle(el, pseudo)
      if (!cs) continue
      const content = cs.content
      if (!content || content === 'none' || content === 'normal') continue
      if (cs.display === 'none' || cs.pointerEvents === 'none') continue
      const pw = Number.parseFloat(cs.width)
      const ph = Number.parseFloat(cs.height)
      let candW = Number.isFinite(pw) && pw > r.width ? pw : r.width
      let candH = Number.isFinite(ph) && ph > r.height ? ph : r.height
      if (candW === r.width && candH === r.height) continue

      const isAbs = cs.position === 'absolute'
      const cb = isAbs
        ? own.position !== 'static'
          ? el
          : el.offsetParent || document.documentElement
        : el
      if (cb === el) {
        if (own.overflowX !== 'visible') candW = r.width
        if (own.overflowY !== 'visible') candH = r.height
      }

      // position: absolute な疑似要素は包含ブロック（cb）と計算済み top/left/right/bottom + transform から実矩形を算出する
      const pseudoW = Number.isFinite(pw) && pw > 0 ? pw : candW
      const pseudoH = Number.isFinite(ph) && ph > 0 ? ph : candH
      let pLeft = r.left + r.width / 2 - pseudoW / 2
      let pTop = r.top + r.height / 2 - pseudoH / 2
      if (isAbs && cb) {
        const cbRect = cb.getBoundingClientRect()
        const cbLeft = cbRect.left + cb.clientLeft
        const cbTop = cbRect.top + cb.clientTop
        const cbW = cb.clientWidth
        const cbH = cb.clientHeight
        const leftPx = Number.parseFloat(cs.left)
        const rightPx = Number.parseFloat(cs.right)
        const topPx = Number.parseFloat(cs.top)
        const bottomPx = Number.parseFloat(cs.bottom)
        if (Number.isFinite(leftPx)) pLeft = cbLeft + leftPx
        else if (Number.isFinite(rightPx)) pLeft = cbLeft + cbW - rightPx - pseudoW
        if (Number.isFinite(topPx)) pTop = cbTop + topPx
        else if (Number.isFinite(bottomPx)) pTop = cbTop + cbH - bottomPx - pseudoH
        if (cs.transform && cs.transform !== 'none' && typeof window.DOMMatrixReadOnly === 'function') {
          try {
            const m = new window.DOMMatrixReadOnly(cs.transform)
            pLeft += m.m41
            pTop += m.m42
          } catch {
            /* ignore */
          }
        }
      }

      const clipped = isClippedByAncestors(cb === el ? el.parentElement : cb.parentElement, r)
      if (!clipped) {
        const pCx = pLeft + pseudoW / 2
        const pCy = pTop + pseudoH / 2
        const [left, right, top, bottom] = [
          [pLeft + 1, pCy],
          [pLeft + pseudoW - 1, pCy],
          [pCx, pTop + 1],
          [pCx, pTop + pseudoH - 1],
        ]
        if (candW > r.width && onScreen(left[0], left[1]) && onScreen(right[0], right[1]) && !(taps(...left) && taps(...right))) {
          candW = r.width
        }
        if (candH > r.height && onScreen(top[0], top[1]) && onScreen(bottom[0], bottom[1]) && !(taps(...top) && taps(...bottom))) {
          candH = r.height
        }
      }
      if (candW > width) width = candW
      if (candH > height) height = candH
    }
    return { width, height }
  }

  const tapSeen = new Map()
  // 「この回に描画されていた」候補キー（サイズは問わない）。
  // baseline の stale 判定に使う: **描画されていない**要素は「データが無くて測れない」だけなので
  // 違反にせず、**描画されていて 44px 以上に直った**ものだけ stale（= ratified 済みの修正）とする。
  const tapPresent = new Set()
  for (const el of document.querySelectorAll(
    'button, a[href], input:not([type=hidden]), select, textarea, summary, [role=button], [role=tab], [role=switch]',
  )) {
    if (tapSeen.size >= 12) break
    if (!visible(el)) continue
    if (el.disabled) continue
    const elCs = getComputedStyle(el)
    if (elCs.pointerEvents === 'none' || Number.parseFloat(elCs.opacity) === 0) continue
    const elRect = el.getBoundingClientRect()
    if (
      elCs.position === 'fixed' &&
      (elRect.bottom <= 0 || elRect.right <= 0 || elRect.top >= window.innerHeight || elRect.left >= window.innerWidth)
    ) {
      continue
    }
    // xterm が文字入力を受けるための不可視の textarea（見た目のタップ対象ではない）
    if (el.classList.contains('xterm-helper-textarea')) continue
    // チェックボックス・ラジオは <label> で行ごと包んで当たり判定にしている。
    // 実効のタップ対象は label なので、label の当たり判定で測る。
    const isToggle = el.tagName === 'INPUT' && (el.type === 'checkbox' || el.type === 'radio')
    const target = (isToggle && el.closest('label')) || el
    const key = clsKey(target)
    if (tapPresent.size < 200) tapPresent.add(key)
    const hit = hitBox(target, target.getBoundingClientRect())
    if (hit.width >= 44 && hit.height >= 44) continue
    if (tapSeen.has(key)) continue
    tapSeen.set(key, target)
  }

  // 読み込み直後の過渡状態（フェードイン途中・データ到着前）で一瞬だけ崩れる要素を
  // 違反にしないため、250ms 後にもう一度測って**まだ崩れているものだけ**残す。
  await new Promise((resolve) => setTimeout(resolve, 250))

  out.clip = [...clipSeen].filter(([, el]) => el.isConnected && textWidth(el) > el.clientWidth + 1).map(([key, el]) => ({
    key,
    detail: `${describe(el)} textWidth=${Math.round(textWidth(el))} clientWidth=${el.clientWidth}`,
  }))
  out.tap = [...tapSeen]
    .filter(([, el]) => {
      if (!el.isConnected) return false
      const hit = hitBox(el, el.getBoundingClientRect())
      return hit.width < 44 || hit.height < 44
    })
    .map(([key, el]) => {
      const r = el.getBoundingClientRect()
      const hit = hitBox(el, r)
      const box = `${Math.round(r.width)}x${Math.round(r.height)}`
      const target = `${Math.round(hit.width)}x${Math.round(hit.height)}`
      return { key, detail: `${describe(el)} ${box}${target === box ? '' : ` (hit ${target})`}` }
    })
  out.tapPresent = [...tapPresent]
  return out
}

/**
 * 1 組み合わせ分の違反を集める。
 * @param {Cdp} cdp CDP クライアント
 * @param {string} sessionId ページセッション
 * @param {string} base 基点 URL
 * @param {string} token アプリトークン
 * @param {string} viewport `WxH`
 * @param {string} lang `en` | `ja`
 * @param {string[]} tabs タブ id の並び
 * @param {Map<string, Set<string>>} noise 組み合わせごとの console/pageerror 集約
 * @param {{tap: Map<string, {detail: string, where: string}>, clip: Map<string, {detail: string, where: string}>}} found
 *    44px 未満のタップ対象と文字切れの集約（key → 最初に見た詳細）
 * @returns {Promise<string[]>} `lang tab kind detail` 形式の違反行
 */
async function auditCombo(cdp, sessionId, base, token, viewport, lang, tabs, noise, found, present) {
  const [w, h] = viewport.split('x').map(Number)
  const violations = []
  const errors = []
  const started = Date.now()
  const off = cdp.on((msg) => {
    if (msg.sessionId !== sessionId) return
    if (msg.method === 'Runtime.exceptionThrown') {
      const d = msg.params?.exceptionDetails
      const text = d?.exception?.description ?? d?.text ?? 'exception'
      errors.push(`pageerror ${String(text).split('\n')[0].slice(0, 160)}`)
    } else if (msg.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(msg.params?.type)) {
      const text = (msg.params.args || [])
        .map((a) => a.value ?? a.description ?? a.unserializableValue ?? '')
        .join(' ')
        .replace(/\s+/g, ' ')
        .slice(0, 160)
      errors.push(`console.${msg.params.type} ${text}`)
    }
  })

  try {
    await cdp.send(
      'Emulation.setDeviceMetricsOverride',
      { width: w, height: h, deviceScaleFactor: 2, mobile: w < 1000, screenWidth: w, screenHeight: h },
      sessionId,
    )
    // 言語は localStorage。読み直してから測る（辞書の切り替えで幅が変わる）
    await cdp.send(
      'Runtime.evaluate',
      { expression: `localStorage.setItem('hm.lang', ${JSON.stringify(lang)})`, returnByValue: true },
      sessionId,
    )
    await cdp.send('Page.navigate', { url: `${base}/?audit=${viewport}-${lang}` }, sessionId)
    debug(`navigate ${viewport} ${lang} (t=${Date.now() - started}ms)`)
    const booted = await waitFor(async () => {
      const r = await cdp.send(
        'Runtime.evaluate',
        {
          expression: `document.querySelectorAll('nav .nav-item').length === ${TABS.length} && document.readyState === 'complete'`,
          returnByValue: true,
        },
        sessionId,
      )
      return r.result?.value === true
    }, BOOT_TIMEOUT_MS)
    if (!booted) {
      violations.push(`${lang} - boot-timeout 下部ナビ（${TABS.length} タブ）が出ない`)
      return violations
    }
    debug(`booted ${viewport} ${lang} (t=${Date.now() - started}ms)`)
    await sleep(TAB_SETTLE_MS)

    for (let i = 0; i < tabs.length; i += 1) {
      const tab = tabs[i]
      // 既定タブ（`TABS[0]`）以外は毎回クリックする。以前は「2 個目以降だけ」押していたため
      // `--tab notes` のように 1 つだけ指定すると tasks タブを測ってしまっていた。
      if (TABS.indexOf(tab) > 0) {
        const clicked = await cdp.send(
          'Runtime.evaluate',
          {
            expression: `(() => { const b = document.querySelectorAll('nav .nav-item')[${TABS.indexOf(tab)}]; if (!b) return false; b.click(); return true })()`,
            returnByValue: true,
          },
          sessionId,
        )
        if (clicked.result?.value !== true) {
          violations.push(`${lang} ${tab} nav-missing タブボタンが押せない`)
          continue
        }
        await sleep(TAB_SETTLE_MS)
      }
      const before = errors.length
      const res = await cdp.send(
        'Runtime.evaluate',
        { expression: `(${measureInPage.toString()})()`, returnByValue: true, awaitPromise: true },
        sessionId,
      )
      if (res.exceptionDetails) {
        violations.push(`${lang} ${tab} measure-error ${String(res.exceptionDetails.text).slice(0, 120)}`)
        continue
      }
      const m = res.result?.value
      if (!m) {
        violations.push(`${lang} ${tab} measure-empty 測定結果が空`)
        continue
      }
      // 2 ペイン（タスク / レビュー）が広い画面で痩せていないか（SPEC-ver-0-2-2 §2.1 / 案A+）。
      // 820px 以上の共通規則 `max-width: 840px` が 2 ペインにも効いていて、1920px で
      // 左右 540px ずつが空白・詳細は 480px しか無かった（実測）。1200px 以上は 75% 以上を使う。
      if (tab === 'tasks' || tab === 'review') {
        const sp = await cdp.send(
          'Runtime.evaluate',
          {
            expression:
              "(() => { const e = document.querySelector('.pane-host:not(.is-hidden) .pane.split-layout'); if (!e) return null; const r = e.getBoundingClientRect(); return { w: Math.round(r.width), vw: innerWidth } })()",
            returnByValue: true,
          },
          sessionId,
        )
        const sv = sp.result?.value
        if (sv && sv.vw >= 1180 && sv.w < sv.vw * 0.75) {
          violations.push(`${lang} ${tab} split-underfilled 2 ペインが画面幅を使っていない (${sv.w}/${sv.vw}px)`)
        }
      }
      const overflow = m.doc.scrollWidth - m.doc.clientWidth
      if (overflow > 0) {
        violations.push(`${lang} ${tab} h-overflow scrollWidth=${m.doc.scrollWidth} clientWidth=${m.doc.clientWidth}`)
      }
      for (const detail of m.clip) {
        if (!found.clip.has(detail.key))
          found.clip.set(detail.key, { detail: detail.detail, where: `${viewport} ${lang} ${tab}` })
      }
      for (const detail of m.tap) {
        if (!found.tap.has(detail.key))
          found.tap.set(detail.key, { detail: detail.detail, where: `${viewport} ${lang} ${tab}` })
      }
      for (const key of m.tapPresent ?? []) present.add(key)
      // タブ別の構造チェック（SPEC-ver-0-2-1 §2.4）。ペインは API 取得後に描画されるので、
      // 対象の目印が出るまで待ってから測る（待たないと「未測定」で揺れる）
      const structureKind = STRUCTURE_CHECKS[`${viewport}:${tab}`]
      if (structureKind) {
        const marker = structureKind === 'memos-two-column' ? '.memos-grid' : '.pane.chat.split-layout'
        await waitFor(async () => {
          const r = await cdp.send(
            'Runtime.evaluate',
            { expression: `!!document.querySelector(${JSON.stringify(marker)})`, returnByValue: true },
            sessionId,
          )
          return r.result?.value === true
        }, 6000, 200)
        const sres = await cdp.send(
          'Runtime.evaluate',
          {
            expression: `(${checkStructureInPage.toString()})(${JSON.stringify(structureKind)}, ${JSON.stringify({
              cardHeight: MEMO_CARD_HEIGHT_PX,
              chromeMax: CHAT_DETAIL_CHROME_MAX_PX,
            })})`,
            returnByValue: true,
          },
          sessionId,
        )
        const s = sres.result?.value
        if (sres.exceptionDetails || !s) {
          violations.push(
            `${lang} ${tab} structure-error ${String(sres.exceptionDetails?.text ?? '結果が空').slice(0, 120)}`,
          )
        } else {
          for (const line of s.failures) violations.push(`${lang} ${tab} [${s.kind}] ${line}`)
          for (const line of s.info) structureNotes.push(`- ${viewport} ${lang} ${line}`)
          structureNotes.push(`- ${viewport} ${lang} ${s.kind} measured ${JSON.stringify(s.measured)}`)
        }
      }
      // 待つ間に増えた console/pageerror を集計（同じ文は 1 回だけ）
      for (const line of errors.slice(before)) noise.get(`${lang} ${tab}`).add(line)
      debug(`tab ${tab} done (t=${Date.now() - started}ms)`)
    }
  } finally {
    off()
  }
  return violations
}

/**
 * 1 枚のスクショを撮る（`--shot` 指定 1 件）。
 *
 * 監査と同じ CDP 経路を使う（npm 依存を足さない）。`deviceScaleFactor: 2` で撮るので
 * PNG の画素数は指定 viewport の 2 倍になる（Retina 相当・目視確認用）。
 *
 * @param {Cdp} cdp CDP クライアント
 * @param {string} sessionId ページセッション
 * @param {string} base 基点 URL
 * @param {{viewport: string, tab: string, out: string, lang: string}} shot 指示
 * @returns {Promise<boolean>} 撮れたか
 */
async function takeShot(cdp, sessionId, base, shot) {
  const [w, h] = shot.viewport.split('x').map(Number)
  await cdp.send(
    'Emulation.setDeviceMetricsOverride',
    { width: w, height: h, deviceScaleFactor: 2, mobile: w < 1000, screenWidth: w, screenHeight: h },
    sessionId,
  )
  await cdp.send(
    'Runtime.evaluate',
    { expression: `localStorage.setItem('hm.lang', ${JSON.stringify(shot.lang)})`, returnByValue: true },
    sessionId,
  )
  await cdp.send('Page.navigate', { url: `${base}/?shot=${shot.viewport}-${shot.tab}` }, sessionId)
  const booted = await waitFor(async () => {
    const r = await cdp.send(
      'Runtime.evaluate',
      {
        expression: `document.querySelectorAll('nav .nav-item').length === ${TABS.length} && document.readyState === 'complete'`,
        returnByValue: true,
      },
      sessionId,
    )
    return r.result?.value === true
  }, BOOT_TIMEOUT_MS)
  if (!booted) return false
  await sleep(TAB_SETTLE_MS)
  const index = TABS.indexOf(shot.tab)
  if (index > 0) {
    const clicked = await cdp.send(
      'Runtime.evaluate',
      {
        expression: `(() => { const b = document.querySelectorAll('nav .nav-item')[${index}]; if (!b) return false; b.click(); return true })()`,
        returnByValue: true,
      },
      sessionId,
    )
    if (clicked.result?.value !== true) return false
    await sleep(TAB_SETTLE_MS)
  }
  // `click` 指定があれば 1 回クリックし、タイムラインに中身が載るまで待つ（会話を選ぶ用途）
  if (shot.click) {
    const clicked = await cdp.send(
      'Runtime.evaluate',
      {
        expression: `(() => { const el = document.querySelector(${JSON.stringify(shot.click)}); if (!el) return false; el.click(); return true })()`,
        returnByValue: true,
      },
      sessionId,
    )
    if (clicked.result?.value !== true) return false
    await sleep(TAB_SETTLE_MS)
    await waitFor(async () => {
      const r = await cdp.send(
        'Runtime.evaluate',
        {
          expression: `(() => { const b = document.querySelector('.chat-body'); return !!b && (b.textContent || '').length > 200 })()`,
          returnByValue: true,
        },
        sessionId,
      )
      return r.result?.value === true
    }, 8000, 250)
  }
  // Web フォントの読み込みを待ってから撮る（文字の差し替わりで撮り直さないため）
  await cdp.send(
    'Runtime.evaluate',
    { expression: 'document.fonts && document.fonts.ready ? document.fonts.ready.then(() => true) : true', awaitPromise: true, returnByValue: true },
    sessionId,
  )
  const res = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }, sessionId)
  if (!res?.data) return false
  fs.mkdirSync(path.dirname(shot.out), { recursive: true })
  fs.writeFileSync(shot.out, Buffer.from(res.data, 'base64'))
  return true
}

/**
 * 監査を実行する。
 * @returns {Promise<number>} 終了コード
 */
async function main() {
  const args = parseArgs(process.argv.slice(2))
  const base = args.url.replace(/\/+$/, '')
  const chrome = findChrome()
  if (!chrome) {
    console.log('skipped: chrome not found')
    return 0
  }
  if (!(await bridgeReachable(base))) {
    console.log('skipped: bridge not reachable')
    return 0
  }
  const token = resolveToken(args.token)
  if (!token) {
    console.log('skipped: no token')
    return 0
  }

  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pilot-audit-'))
  const child = spawn(
    chrome,
    [
      '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${profileDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-sync',
      '--disable-background-networking',
      '--disable-features=Translate,MediaRouter',
      '--mute-audio',
      'about:blank',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  )

  let wsUrl = ''
  const cleanup = () => {
    try {
      child.kill('SIGKILL')
    } catch {
      /* 既に終了 */
    }
    try {
      fs.rmSync(profileDir, { recursive: true, force: true })
    } catch {
      /* 消せなくても致命的ではない */
    }
  }
  process.on('exit', cleanup)

  const browserWs = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Chrome の DevTools エンドポイントが出ない（10 秒）')), 10000)
    const onData = (chunk) => {
      const text = String(chunk)
      const m = /DevTools listening on (ws:\/\/\S+)/.exec(text)
      if (m) {
        wsUrl = m[1]
        clearTimeout(timer)
        child.stderr.off('data', onData)
        resolve(wsUrl)
      }
    }
    child.stderr.on('data', onData)
    child.on('exit', (code) => {
      clearTimeout(timer)
      if (!wsUrl) reject(new Error(`Chrome が起動直後に終了した (exit ${code})`))
    })
  })
  if (!wsUrl) throw new Error('DevTools エンドポイントを取得できなかった')

  const socket = new WebSocket(browserWs)
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true })
    socket.addEventListener('error', () => reject(new Error('DevTools に接続できない')), { once: true })
  })
  const cdp = new Cdp(socket)

  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' })
  debug(`target ${targetId}`)
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true })
  debug(`session ${sessionId}`)
  await cdp.send('Page.enable', {}, sessionId)
  await cdp.send('Runtime.enable', {}, sessionId)
  debug('page session enabled')

  // 認証: POST /api/auth/login で Cookie を確立する（トークンは URL や出力に出さない）
  debug('auth post')
  await cdp.send('Page.navigate', { url: `${base}/auth` }, sessionId)
  await waitFor(async () => {
    const r = await cdp.send('Runtime.evaluate', { expression: 'document.readyState', returnByValue: true }, sessionId)
    return r.result?.value === 'complete'
  }, 10000)
  await cdp.send(
    'Runtime.evaluate',
    {
      expression: `fetch('/api/auth/login', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', 'x-client': 'mobile' }, body: JSON.stringify({ token: ${JSON.stringify(token)} }) }).then((r) => r.ok)`,
      awaitPromise: true,
      returnByValue: true,
    },
    sessionId,
  )

  // `--shot` を指定したら監査はせず、スクショだけ撮って終わる（§2.4 の目視用 2 枚）
  if (args.shots.length) {
    let failed = 0
    for (const shot of args.shots) {
      const ok = await takeShot(cdp, sessionId, base, shot)
      if (ok) {
        const rel = path.relative(process.cwd(), shot.out) || shot.out
        console.log(`shot ${shot.viewport} ${shot.lang} ${shot.tab} → ${rel}`)
      } else {
        console.error(`audit:responsive: shot 失敗 ${shot.viewport} ${shot.lang} ${shot.tab}`)
        failed += 1
      }
    }
    try {
      await cdp.send('Target.closeTarget', { targetId })
      socket.close()
    } catch {
      /* 終了処理の失敗は無視 */
    }
    cleanup()
    process.exit(failed ? 1 : 0)
  }

  const violations = []
  const noise = new Map()
  const found = { tap: new Map(), clip: new Map() }
  const present = new Set()
  let combos = 0
  for (const viewport of args.viewports) {
    for (const lang of args.langs) {
      combos += 1
      debug(`combo ${viewport} ${lang}`)
      for (const tab of args.tabs) noise.set(`${lang} ${tab}`, new Set())
      const rows = await auditCombo(cdp, sessionId, base, token, viewport, lang, args.tabs, noise, found, present)
      for (const row of rows) violations.push(`${viewport} ${row}`)
    }
  }
  // console / pageerror は「組 × タブ」で 1 行にまとめる
  for (const [key, set] of noise) {
    for (const line of set) violations.push(`- ${key} ${line.replace(/\s+$/, '')}`)
  }

  // タップ対象・文字切れは baseline と突き合わせる（新顔だけ落とす）
  const baseline = readBaseline()
  /** この回に描画されなかった受理済み tap（データ依存。違反にせず情報行で出す）。 */
  const absent = []
  if (args.updateBaseline) {
    const next = {
      _note: BASELINE_NOTE,
      tap: [...found.tap.keys()].sort(),
      clip: [...found.clip.keys()].sort(),
    }
    fs.writeFileSync(BASELINE_PATH, `${JSON.stringify(next, null, 2)}\n`)
    for (const line of violations) console.log(line)
    for (const [kind, map] of Object.entries(found)) {
      for (const [key, info] of map) console.log(`measured ${kind} ${key} — ${info.where} ${info.detail}`)
    }
    console.log(`audit:responsive: baseline を更新した（tap ${next.tap.length} / clip ${next.clip.length}）`)
    cleanup()
    process.exit(0)
  }
  for (const kind of ['clip', 'tap']) {
    const accepted = new Set(baseline[kind] ?? [])
    for (const [key, info] of found[kind]) {
      if (!accepted.has(key)) violations.push(`- ${info.where} ${kind} ${info.detail} [key=${key}]`)
    }
    for (const key of accepted) {
      if (found[kind].has(key)) continue
      // `tap` の「もう測れない」は情報行にする（違反にしない）。受理リストは
      // **新しく増えた小さいタップ対象を落とす**ためのラチェットで、ライブのデータ量で
      // 描画されない回（メッセージ 0 件・レポート 0 件・バナー無しなど）まで赤にすると
      // verify がデータで揺れる。整理したいときは `--update-baseline` で作り直す。
      if (kind === 'tap') {
        absent.push(
          present.has(key)
            ? `- baseline-stale tap ${key}（44px 以上に直った／この回は小さい実測が出ない。baseline から消してよい）`
            : `- baseline-absent tap ${key}（この回は描画されず未測定。データ依存なので違反にしない）`,
        )
        continue
      }
      violations.push(`- baseline-stale ${kind} ${key}（もう測れないので baseline から消す）`)
    }
  }
  const acceptedCount = (baseline.tap?.length ?? 0) + (baseline.clip?.length ?? 0)
  for (const line of absent) console.log(line)
  for (const line of structureNotes) console.log(line)

  try {
    await cdp.send('Target.closeTarget', { targetId })
    socket.close()
  } catch {
    /* 終了処理の失敗は無視 */
  }

  if (violations.length) {
    for (const line of violations) console.log(line)
    console.error(`audit:responsive: ${violations.length} violation(s) / ${combos} combination(s)`)
  } else {
    console.log(
      `audit:responsive: ok — ${combos} combination(s) = ${args.viewports.length} viewport x ${args.langs.length} lang x ${args.tabs.length} tab, 0 violation(s), ${acceptedCount} accepted (baseline)`,
    )
  }
  // Chrome と WebSocket が残ると Node が終了しないので、後始末してから確実に落とす
  const code = violations.length ? 1 : 0
  cleanup()
  process.exit(code)
}

main().catch((err) => {
  console.error(`audit:responsive: ${err?.message ?? err}`)
  process.exit(1)
})
