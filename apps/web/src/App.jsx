import React, { Suspense, lazy, memo, useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { flushSync } from 'react-dom'
import { readDeepLink } from './lib/deeplink.js'
import { appBadgeCount, navBadgeState, pendingCount, runningCount, unseenNotices, waitingCount } from './lib/reviewView.js'
import { cachePercent, gwState, latestToolName, reviewJumpTarget, runningTotal } from './lib/telemetry.js'
import { SEEN_MAP_KEY, SEEN_NAV_KEY, newerThan, otherUnreadReports, readActiveChatId, readSeenMap, unseenPipelineReports } from './lib/chatReports.js'
import { switchLensWithTransition } from './lib/modeTransition.js'
import { rememberLens, resolveInitialLens } from './lib/lens.js'
import { TasksPane as TasksPaneBase } from './features/TasksPane.jsx'
import { AutopilotLensToggle } from './components/AutopilotControls.jsx'
import { ActionToast, AlertBanner, DescribedButton, FormField, Icon, LiveAnnouncerProvider, Loader, SkipLink, useAnnounce } from './components/Ui.jsx'
import { FxLayer as FxLayerBase } from './components/FxLayer.jsx'
import { haptic } from './lib/haptic.js'
import { getActiveMotion, initMotion, onMotionChange, toggleMotion } from './lib/motion.js'
import { celebrate, getActiveVibe, initVibe } from './lib/vibe.js'
import { useI18n } from './i18n/index.js'
import { t as tGlobal } from './i18n/lang.js'
import { initTheme } from './lib/theme.js'
import { consumePairToken, loginWithToken } from './lib/pairing.js'
import { isChunkLoadError, reloadForChunkError, retryImport } from './lib/lazyRetry.js'
import { HM_EVENTS, emitHmEvent } from './contracts/events.js'
import { HM_STORAGE } from './contracts/storage.js'
import { WAKE_THROTTLE_MS, isConnectivityRecovery } from './lib/netRecovery.js'
import { shouldShowBanner, transport } from './lib/transport.js'
import { createSyncScheduler } from './lib/syncScheduler.js'
import { createSyncSources, installSyncRuntime } from './lib/syncSources.js'
import { stableState } from './lib/stableState.js'
import { UNDO_EXTEND_MS, UNDO_MAX_EXTENSIONS, normalizeToast } from './lib/undoCommit.js'
import { GLOBAL_SEARCH_SHORTCUT, isGlobalSearchShortcut } from './lib/shortcuts.js'

const TasksPane = memo(TasksPaneBase)
const FxLayer = memo(FxLayerBase)

/*
 * 非既定ペイン・モーダルシートは初回表示時のみ読み込む。チャンク喪失・空 200（undefined 解決）も
 * `retryImport` + `expect` で自動復旧させる（`lib/lazyRetry.js`）。
 */
const lazyNamed = (importer, name) =>
  memo(
    lazy(() =>
      retryImport(importer, { expect: (m) => Boolean(m && m[name]) }).then((m) => ({ default: m[name] })),
    ),
  )

const TermPane = lazy(() =>
  retryImport(() => import('./features/TermPane.jsx'), { expect: (m) => Boolean(m && m.TermPane) }).then((m) => ({ default: memo(m.TermPane) })),
)
const MemoTermPane = memo(TermPane)
const ReviewPane = lazyNamed(() => import('./features/ReviewPane.jsx'), 'ReviewPane')
const ChatPane = lazyNamed(() => import('./features/ChatPane.jsx'), 'ChatPane')
const MemosPane = lazyNamed(() => import('./features/MemosPane.jsx'), 'MemosPane')
const SettingsPane = lazyNamed(() => import('./features/SettingsPane.jsx'), 'SettingsPane')
const AutopilotView = lazyNamed(() => import('./features/autopilot/AutopilotView.jsx'), 'AutopilotView')
const SearchSheet = lazyNamed(() => import('./features/SearchSheet.jsx'), 'SearchSheet')
const UsageSheet = lazyNamed(() => import('./features/UsageSheet.jsx'), 'UsageSheet')
const LiveSheet = lazyNamed(() => import('./features/LiveSheet.jsx'), 'LiveSheet')

const TABS = [
  { id: 'tasks', key: 'nav.tasks', icon: 'grid' },
  { id: 'review', key: 'nav.review', icon: 'pen' },
  { id: 'chat', key: 'nav.chat', icon: 'chat' },
  { id: 'notes', key: 'nav.notes', icon: 'memo' },
  { id: 'term', key: 'nav.term', icon: 'term' },
  { id: 'settings', key: 'nav.settings', icon: 'gear' },
]

/**
 * タブ共通のホスト（非アクティブ時は `display:none` ではなく `visibility:hidden + inert` で隠し、
 * スクロール位置・入力欄・端末セッションなどをそのまま保持する）。
 */
function TabHost({ active, children }) {
  const hostRef = useRef(null)
  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const hidden = !active
    if ('inert' in host) host.inert = hidden
    if (hidden) {
      const el = document.activeElement
      if (el && host.contains(el) && typeof el.blur === 'function') el.blur()
    }
  }, [active])

  return (
    <div ref={hostRef} className={`pane-host${active ? '' : ' is-hidden'}`} aria-hidden={active ? undefined : 'true'}>
      {children}
    </div>
  )
}

/** タブ内の描画エラー画面（フックを使うため関数コンポーネントに切り出す）。 */
function TabError({ error, onRetry }) {
  const { t } = useI18n()
  return (
    <div className="pane">
      <div className="card" role="alert">
        <div className="row-title">{t('app.tabError')}</div>
        <div className="row-sub" style={{ marginTop: 6, lineHeight: 1.7 }}>
          {String(error?.message ?? error)}
        </div>
        <button className="btn" style={{ marginTop: 12 }} onClick={onRetry}>
          {t('common.retry')}
        </button>
        <div className="row-sub" style={{ marginTop: 8 }}>
          {t('app.tabErrorLog')}
        </div>
      </div>
    </div>
  )
}

/**
 * タブ内の描画エラーを1画面に閉じ込める（下部ナビは絶対に残す）。
 * 発生したら内容とスタックをブリッジに送って記録する。
 */
class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props)
    this.state = { error: null, retryKey: 0 }
  }

  static getDerivedStateFromError(error) {
    return { error }
  }

  componentDidCatch(error, info) {
    try {
      fetch('/api/client-error', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', 'x-client': 'mobile' },
        body: JSON.stringify({
          message: String(error?.message ?? error),
          stack: String(error?.stack ?? '').slice(0, 4000),
          componentStack: String(info?.componentStack ?? '').slice(0, 4000),
          tab: this.props.tab,
          ua: navigator.userAgent,
          url: location.href,
        }),
      }).catch(() => {})
    } catch {
      /* noop */
    }
  }

  /**
   * 「再試行」の中身。チャンクが取れなかっただけの失敗は `React.lazy` が reject を
   * 握ったままなので、state を戻して描き直しても同じ失敗を即座に再生する。
   * その場合だけページを 1 回読み直す（30 秒クールダウン中なら読み直さず、
   * 下の再描画に任せる＝無限リロードにしない）。実装バグは `retryKey` を上げて
   * 子を作り直すだけにする。
   */
  retry() {
    if (isChunkLoadError(this.state.error) && reloadForChunkError()) return
    this.setState((prev) => ({ error: null, retryKey: prev.retryKey + 1 }))
  }

  render() {
    if (this.state.error) {
      return <TabError error={this.state.error} onRetry={() => this.retry()} />
    }
    // `retryKey` を key に載せ、再試行で子（reject 済み lazy を含む）を作り直す
    return <React.Fragment key={`${this.props.tab}:${this.state.retryKey}`}>{this.props.children}</React.Fragment>
  }
}

const httpSnapshot = () => transport.sourceState('http')

export function App() {
  return (
    <LiveAnnouncerProvider>
      <AppShell />
    </LiveAnnouncerProvider>
  )
}

function AppShell() {
  const { t } = useI18n()
  const announce = useAnnounce()
  const [deepLink] = useState(() => readDeepLink())

  /* テーマ初期化と `prefers-color-scheme` 監視の再購読（SPEC §7.1・`initTheme` は冪等）。 */
  useEffect(() => initTheme(), [])

  /*
   * Vite の動的 import 失敗（再デプロイ・スリープ復帰で古いハッシュを掴んだ時）は
   * `vite:preloadError` として飛んでくる。`ErrorBoundary` まで落ちる前に、
   * 30 秒クールダウン付きの単発リロードで拾う（`lib/lazyRetry.js`）。
   * リロードしない（＝クールダウン中）ときは preventDefault せず、例外を
   * そのまま `ErrorBoundary` に渡してタブ内のエラー表示に落とす。
   */
  useEffect(() => {
    const onPreloadError = (event) => {
      if (reloadForChunkError()) event.preventDefault?.()
    }
    window.addEventListener('vite:preloadError', onPreloadError)
    return () => window.removeEventListener('vite:preloadError', onPreloadError)
  }, [])

  /*
   * Vibe Mode（Dopamine ⇄ Serotonin・SPEC-PILOT-V5 §3.1 / D24）。
   * 保存値 → 無ければ端末の `prefers-reduced-motion` で自動選択し、`<html data-vibe>` を当てる。
   * 冪等なので再マウントしても安全。Serotonin でもハプティック（`haptic.js`）は止めない。
   */
  useEffect(() => {
    initVibe()
    initMotion()
  }, [])
  const [motionMode, setMotionMode] = useState(() => getActiveMotion())
  useEffect(() => onMotionChange(setMotionMode), [])
  const motionReduced = motionMode === 'reduced'

  const [tab, setTab] = useState(
    deepLink?.open === 'inbox' || deepLink?.open === 'tasks' ? 'tasks' : deepLink?.open === 'chat' ? 'chat' : 'tasks',
  )
  const [overview, setOverview] = useState(null)
  /*
   * 接続状態の正本は `lib/transport.js`（SPEC-EXECUTION-MODE-INTEGRITY / D96）。
   * HTTP は `refresh()` が `ok` / `timeout` / `error` / `auth` を報告し、丸・赤帯・GW ピルは
   * 集約値（chat / term も含む）を見る。以前はこの画面が `conn` を自前で持っていた。
   */
  const conn = useSyncExternalStore(transport.subscribe, transport.state)
  const httpConn = useSyncExternalStore(transport.subscribe, httpSnapshot)
  const overviewRef = useRef(null)
  overviewRef.current = overview
  const [authNeeded, setAuthNeeded] = useState(false)
  const [tokenInput, setTokenInput] = useState('')
  const [showToken, setShowToken] = useState(false)
  const [loginError, setLoginError] = useState(null)
  const [loginBusy, setLoginBusy] = useState(false)
  const [toast, setToast] = useState(null)
  const [booting, setBooting] = useState(true)
  const [searchOpen, setSearchOpen] = useState(false)
  useEffect(() => {
    if (booting || authNeeded) return undefined
    const onKeyDown = (e) => {
      if (!isGlobalSearchShortcut(e)) return
      e.preventDefault()
      setSearchOpen((open) => !open)
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [booting, authNeeded])
  /*
   * チャットはタブを移っても畳まない（レビュー chat-keepalive-01: q1=A 画面を残す / q2=A 裏でも受ける）。
   * 一度開いたら「隠すだけ」にして、スクロール位置・ツール使用ログ・書きかけ・WS の受信をそのまま残す。
   * 起動直後にチャットへ繋がないよう、初回にチャットタブを開くまでマウントしない。
   * 書きかけはメモリのみ（q3=B）なので localStorage には保存しない。
   */
  const [mountedTabs, setMountedTabs] = useState(() => ({ [tab]: true }))
  const chatMounted = Boolean(mountedTabs.chat)
  // 下部ナビのレビュータブに出す判断待ち件数（注釈 1377.jpg の赤 = 小さい丸に数字）。
  // タブ内の表示は ReviewPane の持ち物なので、ここでは数えるだけ。
  const [reviewWaiting, setReviewWaiting] = useState(0)
  // 下部ナビのタスクタブに出す承認待ち件数（同じ赤の指示。承認待ちは全ボード横断）。
  const [inboxPending, setInboxPending] = useState(0)
  // レビューの進行中件数と、作業フィード（完了・停止の 1 行ログ）の未読数。
  // 「押すまで分からない」を無くすため、判断待ちの数字とは別に 点 で出す。
  const [reviewRunning, setReviewRunning] = useState(0)
  const [reviewUnseen, setReviewUnseen] = useState(0)
  const lastSeenRef = useRef(0)
  /*
   * チャットの新着（レビューの完了報告が起票した会話に戻る 1 行。レビュー chat-badge-01）。
   * q1=A で「紐づけと新着バッジの両方」、q2=A で「チャットタブと会話一覧の行の両方」、
   * q3=B で「点だけ（数字を出さない）」。数字は判断待ち専用のままにする。
   */
  const [chatReportItems, setChatReportItems] = useState([])
  /**
   * 未見のパイプライン完了レポート数（ナビのタスクタブに出す）。
   *
   * 報告カードはタスクタブに出るのに、ナビには何も出ていなかった（実機フィードバック）。
   * 宛先セッションが会話一覧に無い報告でも「まだ見ていない成果」なので数える。
   */
  const [pipelineUnseen, setPipelineUnseen] = useState(0)
  const [chatUnread, setChatUnread] = useState(0)
  const [otherChatUnread, setOtherChatUnread] = useState(0)
  const [liveTurns, setLiveTurns] = useState(0)
  const [liveTurnsList, setLiveTurnsList] = useState([])
  // 稼働中の Architect（仕様策定・Hermes Native）ジョブ数。ボード横断で
  // ⚡ 実行中 に数えるため `/api/live` の `counts.architect` を購読する（SPEC V9 §3.2 / D43）。
  const [liveArchitect, setLiveArchitect] = useState(0)
  const [reviewItems, setReviewItems] = useState([])
  const [chatStreaming, setChatStreaming] = useState(false)
  const [reviewFocus, setReviewFocus] = useState(null)
  const [pendingChatOpen, setPendingChatOpen] = useState(null)
  const [pendingTaskTool, setPendingTaskTool] = useState(null)
  // インボックスを開く要求。以前は `setTimeout` で `hm:open-inbox` を投げていたが、
  // タスクタブが未マウントだと 200ms では届かず、マウント済みなら不要という不安定な橋だった。
  // いまは prop で TasksPane に渡し、消費されたら null に戻す（`reviewFocus` と同じ形）。
  const [pendingInboxOpen, setPendingInboxOpen] = useState(null)
  const requestInboxOpen = useCallback((task = null) => {
    setPendingInboxOpen({ task: task ?? null, nonce: Date.now() })
  }, [])

  const [lens, setLens] = useState(() => resolveInitialLens(deepLink))
  const lensRef = useRef(lens)
  lensRef.current = lens
  useEffect(() => {
    const open = typeof deepLink?.open === 'string' ? deepLink.open.trim() : ''
    if (!open || open === 'autopilot') return
    try {
      rememberLens(globalThis.localStorage, 'cockpit')
    } catch {
      /* noop */
    }
  }, [deepLink])
  const switchLens = useCallback((next, ev) => {
    switchLensWithTransition(
      next,
      lensRef.current,
      (v) => {
        try {
          rememberLens(globalThis.localStorage, v)
        } catch {
          /* noop */
        }
        try {
          flushSync(() => setLens(v))
        } catch {
          setLens(v)
        }
      },
      ev,
    )
  }, [])

  useEffect(() => {
    const onOpenBrainstorm = (e) => {
      setPendingTaskTool({ kind: 'brainstorm', ...(e?.detail || {}) })
      if (lensRef.current !== 'cockpit') switchLens('cockpit')
      setTab('tasks')
    }
    const onOpenSeed = (e) => {
      setPendingTaskTool({ kind: 'seed', ...(e?.detail || {}) })
      if (lensRef.current !== 'cockpit') switchLens('cockpit')
      setTab('tasks')
    }
    window.addEventListener(HM_EVENTS.OPEN_BRAINSTORM, onOpenBrainstorm)
    window.addEventListener(HM_EVENTS.OPEN_SEED, onOpenSeed)
    return () => {
      window.removeEventListener(HM_EVENTS.OPEN_BRAINSTORM, onOpenBrainstorm)
      window.removeEventListener(HM_EVENTS.OPEN_SEED, onOpenSeed)
    }
  }, [switchLens])
  /*
   * パイプライン完走サマリの導線（SPEC-PILOT-V4 §3.3 ③ / D20③）。
   *  - pendingDiscuss: Tasks タブのバナー「💬 チャットで次の一手を相談」→ ChatPane が会話を開いて相談文を置く
   *  - focusBoard: ChatPane の「📋 ボードを見る」→ Tasks タブがそのボードへ切り替える
   * どちらも nonce 付きで持つ（同じ内容の連打でも 1 回ずつ効かせる）。
   */
  const [pendingDiscuss, setPendingDiscuss] = useState(null)
  const [focusBoard, setFocusBoard] = useState(null)
  // 計器盤（SPEC §5.5）: 使用量（60 秒キャッシュ）と、そこから開くシート
  const [usageData, setUsageData] = useState(null)
  const [usageLoading, setUsageLoading] = useState(true)
  const [usageError, setUsageError] = useState(null)
  const [usageOpen, setUsageOpen] = useState(false)
  const [liveOpen, setLiveOpen] = useState(false)
  const chatMountedRef = useRef(chatMounted)
  chatMountedRef.current = chatMounted
  const chatSeenRef = useRef(0)
  // 直近に知らせた報告の時刻（同じ行で二度トーストを出さない）。
  // 初回の取得では 0 のまま入れ直すだけにして、過去の報告を「今来た」として出さない。
  const chatReportedAtRef = useRef(null)
  const tabRef = useRef(tab)
  tabRef.current = tab
  useEffect(() => {
    try {
      chatSeenRef.current = Number(localStorage.getItem(SEEN_NAV_KEY)) || 0
    } catch {
      chatSeenRef.current = 0
    }
  }, [])

  /**
   * タスクタブを開いたら、その上部に出ている完了報告カードを「見た」ことにする。
   * 既読は `SEEN_MAP_KEY`（会話ごとの既読時刻）に報告の `at` で書き、ナビのバッジを消す。
   */
  useEffect(() => {
    if (tab !== 'tasks' || !pipelineUnseen) return
    try {
      const seenMap = readSeenMap(localStorage.getItem(SEEN_MAP_KEY))
      const now = Date.now()
      const next = { ...seenMap }
      for (const r of unseenPipelineReports(chatReportItems, seenMap)) {
        next[r.sessionId] = Math.max(now, Number(r.at) || 0)
      }
      localStorage.setItem(SEEN_MAP_KEY, JSON.stringify(next))
      setPipelineUnseen(0)
    } catch {
      /* 保存できなくても表示は続ける */
    }
  }, [tab, pipelineUnseen, chatReportItems])

  /** チャットタブを開いた時刻を「見た」として端末に残す（ナビの点を消す）。 */
  const markChatSeen = useCallback(() => {
    const at = Date.now()
    chatSeenRef.current = at
    setChatUnread(0)
    try {
      localStorage.setItem(SEEN_NAV_KEY, String(at))
    } catch {
      /* 保存できなくても表示は続ける */
    }
  }, [])

  /*
   * 定期同期の正本は `lib/syncScheduler.js` の宣言表 + 1 本のスケジューラ（SPEC-EXECUTION-MODE-INTEGRITY D97）。
   * 「何秒で・どのタブで止めるか」は表にだけ書き、ここではトピックごとの `fn` を購読するだけにする
   * （以前は 7 本の `setInterval` と `registerSyncer` / 1,500ms スロットルが呼び出し側に散っていた）。
   */
  const schedulerRef = useRef(null)
  const syncSourcesRef = useRef(null)
  if (!schedulerRef.current) {
    // 取得関数は `lib/syncSources.js` が唯一の置き場。ここはアプリ 1 つに 1 本を配線するだけ。
    const sourceSet = createSyncSources()
    syncSourcesRef.current = sourceSet
    const scheduler = createSyncScheduler({
      sources: sourceSet.sources,
      isVisible: () => document.visibilityState === 'visible',
      currentTab: () => tabRef.current,
    })
    schedulerRef.current = scheduler
    installSyncRuntime({ scheduler, sources: sourceSet })
  }
  const scheduler = schedulerRef.current
  // 自分が流した `WAKE_SYNC` で自分がもう一度走らないよう印を付ける（同じ 1 周を 2 回叩かない）
  const selfWakeRef = useRef(false)
  /** パネルへ「最新化して」を流す。自分が流した合図では自分は走らない。 */
  const emitWake = useCallback(() => {
    selfWakeRef.current = true
    try { emitHmEvent(HM_EVENTS.WAKE_SYNC) } catch { /* noop */ } finally { selfWakeRef.current = false }
  }, [])
  /** 復帰時の 1 周。`overview` は `refresh()` 自身が復帰を検知して取り直すので skip する。 */
  const wakeSync = useCallback(() => {
    if (scheduler.wake({ skip: 'overview', minGapMs: WAKE_THROTTLE_MS }).length) emitWake()
  }, [scheduler, emitWake])
  /** 画面復帰／フォーカス／online シグナル起点の同期（スロットル付き・`overview` も含む）。 */
  const wakeFromSignal = useCallback(() => {
    if (scheduler.wake({ minGapMs: WAKE_THROTTLE_MS }).length) emitWake()
  }, [scheduler, emitWake])
  /** 手動の再試行（GW ピル・赤帯の「再試行」）: `overview` も含めて表を 1 周する。 */
  const resyncAll = useCallback(() => {
    scheduler.forceAll()
    emitWake()
  }, [scheduler, emitWake])
  // アンマウント後に届いた応答で state を触らない（旧: 各 effect が持っていた `alive`）
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  // 下部タブの切替: 出てきた画面の数字を待たせない（停止規則に従い可視・対象トピックだけ回す）
  useEffect(() => { scheduler.tickVisible() }, [tab, scheduler])

  // チャットタブへ移ったら既読（開いている＝見ている）。タブを離れている間に届いた分だけ点になる。
  useEffect(() => {
    if (tab === 'chat') markChatSeen()
  }, [tab, markChatSeen])

  // ChatPane からの別会話未読数・応答中状態・レビュータブ誘導・セッション遷移イベントを連携する
  useEffect(() => {
    const onOtherUnread = (e) => setOtherChatUnread(Number(e.detail?.count) || 0)
    const onChatStreaming = (e) => setChatStreaming(Boolean(e.detail?.streaming))
    const onOpenReview = (e) => {
      if (lensRef.current !== 'cockpit') switchLens('cockpit')
      setTab('review')
      setReviewFocus({ ...(e.detail || {}), nonce: Date.now() })
    }
    const onOpenSession = (e) => {
      if (lensRef.current !== 'cockpit') switchLens('cockpit')
      setTab('chat')
      if (!chatMountedRef.current && e.detail) setPendingChatOpen(e.detail)
    }
    // 統合レポートの導線はチャットをアンマウントしない設計なので、pending で渡せば届く
    const onDiscussPipeline = (e) => {
      if (lensRef.current !== 'cockpit') switchLens('cockpit')
      setTab('chat')
      setPendingDiscuss({ ...(e.detail || {}), nonce: Date.now() })
    }
    const onOpenBoard = (e) => {
      if (lensRef.current !== 'cockpit') switchLens('cockpit')
      setTab('tasks')
      setFocusBoard({ board: e.detail?.board ?? null, nonce: Date.now() })
    }
    // どの画面からでも 1 タップで「いま何が動いているか」（LiveSheet）を開ける逃げ道。
    // ArchitectJobBar / LiveSheet 自身 / デモの導線が同じイベントを使う（SPEC V9 §3.2）。
    const onOpenLive = () => setLiveOpen(true)
    // 特定のタスクを開きたい（LiveSheet の「📋 タスク」）。ボード切替は済ませ、
    // タスク詳細を開くのは TasksPane 側（V9-B3）が受ける。
    const onOpenTask = (e) => {
      if (lensRef.current !== 'cockpit') switchLens('cockpit')
      setTab('tasks')
      setFocusBoard({
        board: e.detail?.board ?? null,
        taskId: e.detail?.taskId ?? e.detail?.id ?? null,
        nonce: Date.now(),
      })
    }
    window.addEventListener(HM_EVENTS.CHAT_UNREAD, onOtherUnread)
    window.addEventListener(HM_EVENTS.CHAT_STREAMING, onChatStreaming)
    window.addEventListener(HM_EVENTS.OPEN_REVIEW, onOpenReview)
    window.addEventListener(HM_EVENTS.OPEN_SESSION, onOpenSession)
    window.addEventListener(HM_EVENTS.DISCUSS_PIPELINE, onDiscussPipeline)
    window.addEventListener(HM_EVENTS.OPEN_BOARD, onOpenBoard)
    window.addEventListener(HM_EVENTS.OPEN_LIVE, onOpenLive)
    window.addEventListener(HM_EVENTS.OPEN_TASK, onOpenTask)
    const onOpenAutopilot = () => switchLens('autopilot')
    window.addEventListener(HM_EVENTS.OPEN_AUTOPILOT, onOpenAutopilot)
    return () => {
      window.removeEventListener(HM_EVENTS.CHAT_UNREAD, onOtherUnread)
      window.removeEventListener(HM_EVENTS.CHAT_STREAMING, onChatStreaming)
      window.removeEventListener(HM_EVENTS.OPEN_REVIEW, onOpenReview)
      window.removeEventListener(HM_EVENTS.OPEN_SESSION, onOpenSession)
      window.removeEventListener(HM_EVENTS.DISCUSS_PIPELINE, onDiscussPipeline)
      window.removeEventListener(HM_EVENTS.OPEN_BOARD, onOpenBoard)
      window.removeEventListener(HM_EVENTS.OPEN_LIVE, onOpenLive)
      window.removeEventListener(HM_EVENTS.OPEN_TASK, onOpenTask)
      window.removeEventListener(HM_EVENTS.OPEN_AUTOPILOT, onOpenAutopilot)
    }
  }, [switchLens])

  // 完了報告の即時同期（`HM_EVENTS.REFRESH_REPORTS`）は表の `reports` を 1 回走らせるだけ。
  // 定期取得の間隔・停止規則は表（`lib/syncScheduler.js`）が持つ。
  useEffect(() => {
    const onManual = () => scheduler.tick('reports')
    window.addEventListener(HM_EVENTS.REFRESH_REPORTS, onManual)
    return () => window.removeEventListener(HM_EVENTS.REFRESH_REPORTS, onManual)
  }, [scheduler])

  useEffect(() => {
    try {
      lastSeenRef.current = Number(localStorage.getItem(HM_STORAGE.REVIEW_SEEN_AT)) || 0
    } catch {
      lastSeenRef.current = 0
    }
  }, [])

  // ディープリンクのシートは、タスクタブへ **prop で渡して** 開く（`setTimeout` の橋は廃止）。
  // タスクタブが未マウントでも、マウント直後の最初のレンダーで消費される。
  useEffect(() => {
    if (booting || deepLink?.open !== 'inbox') return
    if (lensRef.current !== 'cockpit') switchLens('cockpit')
    setTab('tasks')
    requestInboxOpen(deepLink.task ?? null)
  }, [booting, deepLink, requestInboxOpen, switchLens])

  // Handle initial #review[:task] and #chat deep links (e.g. from Web Push notification clicks)
  useEffect(() => {
    if (booting || !deepLink?.open) return
    if (deepLink.open === 'review') {
      if (lensRef.current !== 'cockpit') switchLens('cockpit')
      setTab('review')
      if (deepLink.task) setReviewFocus({ taskId: deepLink.task, nonce: Date.now() })
    } else if (deepLink.open === 'chat') {
      if (lensRef.current !== 'cockpit') switchLens('cockpit')
      setTab('chat')
    }
  }, [booting, deepLink, switchLens])

  // ハッシュでの要求（#inbox[:task], #review[:task], #chat）は同一ドキュメント遷移なので取りこぼさない
  useEffect(() => {
    const onHash = () => {
      const hash = window.location.hash.replace(/^#/, '')
      if (hash.startsWith('inbox')) {
        const task = hash.includes(':') ? hash.split(':')[1] : null
        if (lensRef.current !== 'cockpit') switchLens('cockpit')
        setTab('tasks')
        requestInboxOpen(task)
        return
      }
      if (hash.startsWith('review')) {
        const task = hash.includes(':') ? hash.split(':')[1] : null
        if (lensRef.current !== 'cockpit') switchLens('cockpit')
        setTab('review')
        if (task) setReviewFocus({ taskId: task, nonce: Date.now() })
        return
      }
      if (hash === 'chat' || hash.startsWith('chat:')) {
        if (lensRef.current !== 'cockpit') switchLens('cockpit')
        setTab('chat')
      }
    }
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [requestInboxOpen, switchLens])

  // Handle Service Worker notificationclick navigation messages when an open PWA window is focused
  useEffect(() => {
    const sw = navigator?.serviceWorker
    if (!sw || typeof sw.addEventListener !== 'function') return undefined
    const onSwMessage = (event) => {
      const msg = event?.data
      if (msg?.type !== 'push-navigate' || typeof msg.url !== 'string') return
      const hashIdx = msg.url.indexOf('#')
      if (hashIdx >= 0) {
        const nextHash = msg.url.slice(hashIdx)
        if (window.location.hash === nextHash) {
          window.dispatchEvent(new Event('hashchange'))
        } else {
          window.location.hash = nextHash
        }
      }
    }
    sw.addEventListener('message', onSwMessage)
    return () => sw.removeEventListener('message', onSwMessage)
  }, [])

  const toastTimer = useRef(null)
  const toastStateRef = useRef({
    current: null,
    remainingMs: null,
    startedAt: null,
    paused: false,
    extensionsUsed: 0,
    maxExtensions: UNDO_MAX_EXTENSIONS,
  })
  const [toastMeta, setToastMeta] = useState({
    canExtend: false,
    extensionsUsed: 0,
    maxExtensions: UNDO_MAX_EXTENSIONS,
  })
  // 各タブは初回表示時にマウントし、以降は切替で破棄せず保持する
  useEffect(() => {
    setMountedTabs((prev) => (prev[tab] ? prev : { ...prev, [tab]: true }))
  }, [tab])

  // タブが増えても選択中が見えるように、切替時に横スクロールで寄せる
  const navRef = useRef(null)
  useEffect(() => {
    const el = navRef.current?.querySelector('.nav-item.on')
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' })
    }
  }, [tab, lens])

  const clearToastTimer = useCallback(() => {
    clearTimeout(toastTimer.current)
    toastTimer.current = null
  }, [])

  const startToastTimer = useCallback(
    (ms, toastObj) => {
      clearToastTimer()
      if (ms === null || !toastObj) return
      const waitMs = Math.max(0, ms)
      toastStateRef.current.remainingMs = waitMs
      toastStateRef.current.startedAt = Date.now()
      toastStateRef.current.paused = false
      toastTimer.current = setTimeout(() => {
        toastTimer.current = null
        if (toastStateRef.current.current?.at !== toastObj.at) return
        toastStateRef.current.current = null
        setToast(null)
        toastObj.timerControl?.flush?.()
        toastObj.onExpire?.()
      }, waitMs)
    },
    [clearToastTimer],
  )

  const notify = useCallback(
    (msg, opts) => {
      const next = normalizeToast(msg, opts)
      clearToastTimer()
      setToast(next)
      if (next.action) {
        const announcementText =
          next.announcement ||
          (next.durationMs === null
            ? t('toast.undoManualAnnouncement', {
                msg: next.msg,
                action: next.action.label,
                commit: next.commitLabel || t('common.commitAction'),
              })
            : t('toast.undoTimedAnnouncement', {
                msg: next.msg,
                action: next.action.label,
                seconds: Math.max(1, Math.round(next.durationMs / 1000)),
              }))
        if (announcementText) announce(announcementText, { politeness: 'polite' })
      } else if (next?.msg) {
        announce(next.msg, { politeness: 'polite' })
      }

      const ctrlState = next.timerControl?.getState?.()
      const maxExt = ctrlState?.maxExtensions ?? UNDO_MAX_EXTENSIONS
      const extUsed = ctrlState?.extensionsUsed ?? 0
      const remaining = next.durationMs === null ? null : (ctrlState?.remainingMs ?? next.durationMs)
      toastStateRef.current = {
        current: next,
        remainingMs: remaining,
        startedAt: null,
        paused: false,
        extensionsUsed: extUsed,
        maxExtensions: maxExt,
      }
      setToastMeta({
        canExtend: Boolean(next.action && next.durationMs !== null && extUsed < maxExt),
        extensionsUsed: extUsed,
        maxExtensions: maxExt,
      })
      if (remaining !== null) {
        startToastTimer(remaining, next)
      }
    },
    [announce, clearToastTimer, startToastTimer, t],
  )

  const pauseToast = useCallback(() => {
    const st = toastStateRef.current
    if (!st.current?.action || st.remainingMs === null || st.paused) return
    st.current.timerControl?.pause?.()
    clearToastTimer()
    const ctrlState = st.current.timerControl?.getState?.()
    if (typeof ctrlState?.remainingMs === 'number') {
      st.remainingMs = ctrlState.remainingMs
    } else if (st.startedAt !== null) {
      st.remainingMs = Math.max(0, st.remainingMs - Math.max(0, Date.now() - st.startedAt))
    }
    st.startedAt = null
    st.paused = true
  }, [clearToastTimer])

  const resumeToast = useCallback(() => {
    const st = toastStateRef.current
    if (!st.current?.action || st.remainingMs === null || !st.paused) return
    st.current.timerControl?.resume?.()
    const ctrlState = st.current.timerControl?.getState?.()
    const nextRemaining = typeof ctrlState?.remainingMs === 'number' ? ctrlState.remainingMs : st.remainingMs
    startToastTimer(nextRemaining, st.current)
  }, [startToastTimer])

  const extendToast = useCallback(() => {
    const st = toastStateRef.current
    if (!st.current?.action || st.remainingMs === null) return
    if (typeof st.current.timerControl?.extend === 'function') {
      const res = st.current.timerControl.extend(UNDO_EXTEND_MS)
      if (!res?.extended) return
      st.remainingMs = res.remainingMs
      st.extensionsUsed = res.extensionsUsed
      st.maxExtensions = res.maxExtensions
    } else {
      if (st.extensionsUsed >= st.maxExtensions) return
      const currentRemaining =
        st.paused || st.startedAt === null
          ? st.remainingMs
          : Math.max(0, st.remainingMs - Math.max(0, Date.now() - st.startedAt))
      st.remainingMs = currentRemaining + UNDO_EXTEND_MS
      st.extensionsUsed += 1
    }
    setToastMeta({
      canExtend: st.extensionsUsed < st.maxExtensions,
      extensionsUsed: st.extensionsUsed,
      maxExtensions: st.maxExtensions,
    })
    if (!st.paused) {
      startToastTimer(st.remainingMs, st.current)
    }
    announce(
      t('toast.extendedAnnouncement', { seconds: Math.max(1, Math.round(st.remainingMs / 1000)) }),
      { politeness: 'polite' },
    )
  }, [announce, startToastTimer, t])

  const handleToastAction = useCallback(() => {
    const current = toastStateRef.current.current
    clearToastTimer()
    toastStateRef.current.current = null
    setToast(null)
    current?.action?.onClick?.()
  }, [clearToastTimer])

  const handleToastCommit = useCallback(() => {
    const current = toastStateRef.current.current
    clearToastTimer()
    toastStateRef.current.current = null
    setToast(null)
    current?.timerControl?.flush?.()
    current?.onDismiss?.()
  }, [clearToastTimer])

  useEffect(() => {
    const current = toastStateRef.current.current
    if (current?.timerControl && current.timerControl.getState?.().pending === false) {
      clearToastTimer()
      toastStateRef.current.current = null
      setToast(null)
    }
  }, [tab, lens, clearToastTimer])

  useEffect(() => () => clearToastTimer(), [clearToastTimer])

  const connRef = useRef('ok')
  /**
   * `overview` の応答を状態へ反映する（取得そのものは `lib/syncSources.js` の `overview`）。
   * 復帰（オフライン／未認証 → ok）を検知したら他トピックを 1 周させる。
   */
  const applyOverview = useCallback(
    (data, error) => {
      if (error) {
        if (error.status === 401) {
          connRef.current = 'error'
          // 401 は「繋がっているが認証が要る」。`ok` が来るまで auth のまま固定する
          transport.report('http', 'auth')
          setAuthNeeded(true)
          return null
        }
        const next = error.code === 'OFFLINE' ? 'offline' : 'error'
        connRef.current = next
        transport.report('http', error.code === 'OFFLINE' ? 'timeout' : 'error')
        return null
      }
      const prevHttp = transport.sourceState('http')
      const recovered = isConnectivityRecovery(connRef.current, 'ok')
      connRef.current = 'ok'
      setOverview((prev) => stableState(prev, data))
      transport.report('http', 'ok')
      setAuthNeeded(false)
      // 本当のオフライン／初回未取得からの回復時だけ他トピックを一斉同期する（1 回の揺らぎは無音）
      if (recovered && (prevHttp === 'offline' || prevHttp === 'auth' || !overviewRef.current)) wakeSync()
      return data
    },
    [wakeSync],
  )

  /** 起動時と手動再試行の 1 回（単発。定期取得は表の `overview`）。 */
  const refresh = useCallback(async () => {
    try {
      const data = await syncSourcesRef.current.sources.overview()
      return applyOverview(data, null)
    } catch (e) {
      return applyOverview(undefined, e)
    }
  }, [applyOverview])

  // 起動時の 1 回（QR ペアリング → overview）。以降の 5 秒は表の `overview` が持つ。
  useEffect(() => {
    ;(async () => {
      // QR ペアリング（`?token=` / `#token=`）: 失敗理由をログイン画面に表示する
      try {
        const pairRes = await consumePairToken()
        if (mountedRef.current && pairRes?.handled && !pairRes.ok) {
          if (pairRes.status === 429) setLoginError(tGlobal('app.loginRateLimited'))
          else if (pairRes.error === 'OFFLINE') setLoginError(tGlobal('app.loginOffline'))
          else setLoginError(tGlobal('app.loginPairExpired'))
        }
      } catch {
        /* noop */
      }
      if (!mountedRef.current) return
      await refresh()
      if (mountedRef.current) setBooting(false)
    })()
  }, [refresh])

  /*
   * トピックごとの「受け取った値を state へ反映する」処理（表の `id` と 1:1）。
   * 取得は `lib/syncSources.js` が 1 トピック 1 回だけ行い、その値を購読者へ配る。
   * ここは値を反映するだけで、`api()` を定期には呼ばない。
   */
  const applyReports = useCallback(
    (data) => {
      if (!mountedRef.current) return
      const items = Array.isArray(data?.items) ? data.items : []
      // チャットタブを開いている間は常に既読（点が出ても意味がない）
      if (tabRef.current === 'chat') markChatSeen()
      setChatReportItems((prev) => stableState(prev, items))
      setChatUnread(newerThan(items, chatSeenRef.current).length)
      try {
        const seenMap = readSeenMap(localStorage.getItem(SEEN_MAP_KEY))
        // 未見のパイプライン報告はナビのタスクバッジに出す
        setPipelineUnseen(unseenPipelineReports(items, seenMap).length)
        if (!chatMountedRef.current) {
          const activeId = readActiveChatId(localStorage)
          setOtherChatUnread(otherUnreadReports(items, seenMap, activeId ? [activeId] : []).length)
        }
      } catch {
        /* noop */
      }
      /*
       * チャットタブを開いたままでも気づけるように、新しい報告が届いたらトーストを出す
       * （点は「開いている間は既読」で消えるため、開いたまま待つと何も出なかった。実測）。
       * 出すのは**チャットタブを見ているとき**だけ — 他のタブでは点が役目を果たす。
       */
      const newest = items.reduce((a, i) => (Number(i?.at) > Number(a?.at ?? -1) ? i : a), null)
      const newestAt = Number(newest?.at) || 0
      if (chatReportedAtRef.current === null) {
        chatReportedAtRef.current = newestAt // 初回は「今の最新」を基準にするだけ
      } else if (tabRef.current === 'chat' && newestAt > chatReportedAtRef.current) {
        chatReportedAtRef.current = newestAt
        const label = newest.label || newest.taskId || ''
        // 15 秒ごとの間隔から呼ばれるので、翻訳は現在の言語を読む tGlobal を使う
        notify(label ? tGlobal('app.reviewDoneLabel', { label }) : tGlobal('app.reviewDone'))
      } else if (newestAt > chatReportedAtRef.current) {
        chatReportedAtRef.current = newestAt
      }
    },
    [markChatSeen, notify],
  )

  const applyReviewWaiting = useCallback((data, meta) => {
    // 取れないときは前の値を保つ（バッジは補助情報なので画面を壊さない）
    if (meta?.error || !mountedRef.current) return
    const items = Array.isArray(data?.items) ? data.items : []
    setReviewItems((prev) => stableState(prev, items))
    setReviewWaiting(waitingCount(items))
    setReviewRunning(runningCount(items))
  }, [])

  const applyReviewFeed = useCallback((data, meta) => {
    if (meta?.error || !mountedRef.current) return
    setReviewUnseen(unseenNotices(data?.items, lastSeenRef.current).length)
  }, [])

  const applyUsage = useCallback((data, meta) => {
    if (!mountedRef.current) return
    setUsageLoading(false)
    if (meta?.error) {
      setUsageError(meta.error)
      return
    }
    if (data) {
      setUsageError(null)
      setUsageData((prev) => stableState(prev, data))
    }
  }, [])

  const retryUsage = useCallback(async () => {
    setUsageLoading(true)
    setUsageError(null)
    const r = await scheduler.refresh('usage')
    if (!mountedRef.current) return
    setUsageLoading(false)
    if (r?.error) setUsageError(r.error)
    else if (r?.value) setUsageData((prev) => stableState(prev, r.value))
  }, [scheduler])

  /**
   * 購読はここ 1 本だけ。`start()` は表の間隔でタイマーを張るだけで、再レンダーでは張り直さない。
   * `inbox` / `live` の購読はペイン（TasksPane / InboxSheet / LiveSheet）が持つ
   * — 取得は 1 回で、`hm:inbox-items` / `hm:live-turns` のイベントでバッジへ届く。
   */
  useEffect(() => {
    const offs = [
      scheduler.subscribe('overview', (data, meta) => applyOverview(data, meta?.error ?? null)),
      scheduler.subscribe('reports', applyReports),
      scheduler.subscribe('reviewWaiting', applyReviewWaiting),
      scheduler.subscribe('reviewFeed', applyReviewFeed),
      scheduler.subscribe('usage', applyUsage),
    ]
    scheduler.start()
    // 初回は各画面を待たせない（`overview` は起動 effect が取るので二重にしない）
    scheduler.forceAll({ skip: 'overview' })
    return () => {
      for (const off of offs) off()
      scheduler.stop()
    }
  }, [scheduler, applyOverview, applyReports, applyReviewWaiting, applyReviewFeed, applyUsage])

  /*
   * 復帰の合図: 表示に戻った / ページ復元 / フォーカスした / オンラインに戻った → 表を 1 周（`wakeSync`）。
   * 他のパネルが流した `WAKE_SYNC` は同じ 1 周を overview 抜きで走らせる（自分が流した合図では走らない）。
   */
  useEffect(() => {
    const onVis = () => {
      if (document.visibilityState === 'visible') wakeFromSignal()
    }
    const onFocus = () => wakeFromSignal()
    const onOnline = () => wakeFromSignal()
    const onWake = () => {
      if (selfWakeRef.current) return
      scheduler.forceAll({ skip: 'overview' })
    }
    document.addEventListener('visibilitychange', onVis)
    window.addEventListener('pageshow', onVis)
    window.addEventListener('focus', onFocus)
    window.addEventListener('online', onOnline)
    window.addEventListener(HM_EVENTS.WAKE_SYNC, onWake)
    return () => {
      document.removeEventListener('visibilitychange', onVis)
      window.removeEventListener('pageshow', onVis)
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('online', onOnline)
      window.removeEventListener(HM_EVENTS.WAKE_SYNC, onWake)
    }
  }, [wakeFromSignal, scheduler])

  /*
   * OS アプリアイコンバッジ（SPEC-PILOT-V3 §3.2 / D17①）。
   * 出すのは「人が対応すべき合計」= レビュー判断待ち ＋ 承認待ち。実行中タスク数は出さない
   * （裏で動いているだけで数字が残り、逆に答えるべきものがあっても 0 のままだった）。
   * 0 のときは `clearAppBadge()` — 0 の丸は「何かある」と誤読させる。
   */
  const badgeCount = appBadgeCount({ reviewWaiting, inboxPending })
  useEffect(() => {
    try {
      if (badgeCount > 0) navigator.setAppBadge?.(badgeCount)
      else navigator.clearAppBadge?.()
    } catch {
      /* 未対応端末 */
    }
  }, [badgeCount])

  // レビュー待ちの件数と進行中件数をナビのバッジに出す。ReviewPane が一覧を取り直したら
  // `hm:review-items` で同じ items を流してくるので、15 秒待たずに同期する（定期取得は表の `reviewWaiting`）。
  useEffect(() => {
    const onItems = (e) => {
      const items = Array.isArray(e.detail?.items) ? e.detail.items : []
      setReviewItems((prev) => stableState(prev, items))
      setReviewWaiting(waitingCount(items))
      setReviewRunning(runningCount(items))
    }
    window.addEventListener(HM_EVENTS.REVIEW_ITEMS, onItems)
    return () => window.removeEventListener(HM_EVENTS.REVIEW_ITEMS, onItems)
  }, [])

  // 作業フィードの未読既読同期（定期取得は表の `reviewFeed`）。
  useEffect(() => {
    // レビュータブを開いている間は「見ている＝既読」。開いた時点を端末に残す
    const onSeen = (e) => {
      const at = Number(e.detail?.at) || Date.now()
      lastSeenRef.current = at
      setReviewUnseen(0)
      try {
        localStorage.setItem(HM_STORAGE.REVIEW_SEEN_AT, String(at))
      } catch {
        /* 保存できなくても表示は続ける */
      }
    }
    window.addEventListener(HM_EVENTS.REVIEW_SEEN, onSeen)
    return () => window.removeEventListener(HM_EVENTS.REVIEW_SEEN, onSeen)
  }, [])

  // 承認待ちの件数をタスクタブのバッジに出す。TasksPane が一覧を取り直したら
  // `hm:inbox-items` で同じ items を流してくるので、15 秒待たずに同期する（定期取得は表の `inbox`）。
  useEffect(() => {
    const onItems = (e) => setInboxPending(pendingCount(e.detail?.items))
    window.addEventListener(HM_EVENTS.INBOX_ITEMS, onItems)
    return () => window.removeEventListener(HM_EVENTS.INBOX_ITEMS, onItems)
  }, [])

  // 稼働中のライブターン数をタスクタブの進行中ドットに出す。
  // TasksPane が `hm:live-turns` で全量（turns / items / architect）を運ぶ（契約の `required` で機械検査）。
  // 定期取得は表の `live`（`pauseOnTabs: ['tasks']`）。タスクタブでは TasksPane の 10 秒が全量を運ぶ。
  useEffect(() => {
    const onTurns = (e) => {
      setLiveTurns(Number(e.detail?.turns ?? 0))
      if (Array.isArray(e.detail?.items)) setLiveTurnsList((prev) => stableState(prev, e.detail.items))
      if (e.detail?.architect !== undefined) setLiveArchitect(Number(e.detail.architect) || 0)
    }
    window.addEventListener(HM_EVENTS.LIVE_TURNS, onTurns)
    return () => window.removeEventListener(HM_EVENTS.LIVE_TURNS, onTurns)
  }, [])

  // 計器盤の値（純関数で組み立てる。lib/telemetry.js）
  const gw = gwState({ conn: httpConn, bridge: overview?.bridge ?? null })
  const waitingTotal = reviewWaiting + inboxPending
  const running = runningTotal({ tasksRunning: overview?.runningTasks, turns: liveTurns, architectRunning: liveArchitect })
  const lastTool = latestToolName(liveTurnsList)
  const cachePct = cachePercent(usageData?.cacheHitRate)

  /**
   * 🔔 タップ。判断待ちがあればそのタスクを Review タブで開き、
   * 承認待ちしか無ければタスクタブのインボックスを開く（どこにいても 1 タップ）。
   */
  const jumpToWaiting = useCallback(() => {
    haptic('tap')
    const target = reviewJumpTarget({ reviewItems, inboxPending })
    if (!target) return
    if (lensRef.current !== 'cockpit') switchLens('cockpit')
    if (target.kind === 'review') {
      setTab('review')
      setReviewFocus({ taskId: target.taskId, nonce: Date.now() })
      return
    }
    setTab('tasks')
    requestInboxOpen(null)
  }, [reviewItems, inboxPending, requestInboxOpen, switchLens])

  const onConsumedFocusBoard = useCallback(() => setFocusBoard(null), [])
  const onConsumedTaskTool = useCallback(() => setPendingTaskTool(null), [])
  const onConsumedPendingInboxOpen = useCallback(() => setPendingInboxOpen(null), [])
  const onConsumedFocus = useCallback(() => setReviewFocus(null), [])
  const onOpenChat = useCallback((chatId) => {
    if (lensRef.current !== 'cockpit') switchLens('cockpit')
    setPendingChatOpen({ id: chatId })
    setTab('chat')
  }, [switchLens])
  const onConsumedOpen = useCallback(() => setPendingChatOpen(null), [])
  const onConsumedDiscuss = useCallback(() => setPendingDiscuss(null), [])

  // 殻は公開・データは認証の内側なので、未ログインならここでトークンを入れる
  if (authNeeded) {
    const submitLogin = async (e) => {
      e.preventDefault()
      const clean = tokenInput.trim()
      if (!clean || loginBusy) return
      setLoginBusy(true)
      setLoginError(null)
      const res = await loginWithToken(clean)
      if (!mountedRef.current) return
      setLoginBusy(false)
      if (res.ok) {
        setTokenInput('')
        setShowToken(false)
        setAuthNeeded(false)
        await refresh()
        return
      }
      if (res.status === 429) setLoginError(t('app.loginRateLimited'))
      else if (res.error === 'OFFLINE') setLoginError(t('app.loginOffline'))
      else setLoginError(t('app.loginInvalid'))
    }
    return (
      <main>
        <form className="login" onSubmit={submitLogin}>
          <h1>Hermes Pilot</h1>
          <p>{t('app.loginPrompt')}</p>
          <FormField label={t('app.loginTokenLabel')} error={loginError} errorClassName="login-error">
            {(id, { errorId, invalid }) => (
              <div className="login-token-row">
                <input
                  id={id}
                  type={showToken ? 'text' : 'password'}
                  value={tokenInput}
                  onChange={(e) => {
                    setTokenInput(e.target.value)
                    if (loginError) setLoginError(null)
                  }}
                  placeholder={t('app.loginTokenPlaceholder')}
                  autoComplete="off"
                  autoCapitalize="off"
                  autoCorrect="off"
                  spellCheck={false}
                  aria-invalid={invalid ? 'true' : undefined}
                  aria-describedby={errorId}
                />
                <button
                  type="button"
                  className="login-toggle"
                  aria-pressed={showToken}
                  onClick={() => setShowToken((v) => !v)}
                >
                  {showToken ? t('app.loginHideToken') : t('app.loginShowToken')}
                </button>
              </div>
            )}
          </FormField>
          <button type="submit" disabled={loginBusy || !tokenInput.trim()}>
            {t('app.loginButton')}
          </button>
          <p className="hint">{t('app.loginHint')}</p>
        </form>
      </main>
    )
  }

  const connLabel =
    conn === 'ready'
      ? t('app.connected')
      : conn === 'offline' || conn === 'auth'
        ? t('app.disconnected')
        : t('app.connRecovering')
  const activeTabItem = TABS.find((item) => item.id === tab) ?? TABS[0]
  const activeViewTitle = lens === 'autopilot' ? t('autopilot.lens.autopilot') : t(activeTabItem.key)

  return (
    <div className="app" data-transport={conn} data-lens={lens}>
      <SkipLink />
      <header className="topbar">
        <span
          className="brand"
          onDoubleClick={(e) => {
            if (getActiveVibe() !== 'dopamine') return
            const rect = e.currentTarget.getBoundingClientRect()
            celebrate('allClear', {
              x: Math.round(rect.left + rect.width / 2),
              y: Math.round(rect.bottom + 8),
              width: Math.round(rect.width),
              height: Math.round(rect.height),
            })
          }}
        >
          Hermes <b>Pilot</b>
        </span>
        <AutopilotLensToggle lens={lens} onChange={switchLens} waitingCount={waitingTotal} runningCount={running} />
        <span style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          <button
            type="button"
            className="icon-btn motion-toggle-btn"
            aria-pressed={motionReduced}
            aria-label={motionReduced ? t('app.resumeMotion') : t('app.pauseMotion')}
            title={motionReduced ? t('app.resumeMotion') : t('app.pauseMotion')}
            onClick={() => {
              haptic('tap')
              toggleMotion()
            }}
          >
            <Icon name={motionReduced ? 'play' : 'pause'} size={18} />
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label={t('app.search')}
            aria-keyshortcuts={GLOBAL_SEARCH_SHORTCUT}
            onClick={() => {
              haptic('tap')
              setSearchOpen(true)
            }}
          >
            <Icon name="search" size={18} />
          </button>
          <span
            className={`conn ${conn === 'ready' ? 'ok' : conn === 'offline' ? 'offline' : 'error'}`}
            title={connLabel}
          >
            <span aria-hidden="true">{conn === 'ready' ? '●' : '○'}</span>
            <span className="sr-only">{connLabel}</span>
          </span>
        </span>
      </header>

      {/*
        コックピット計器盤（SPEC §5.5 / D15⑤）。パイロットが 1 秒で状況を見て
        ボトルネックへ飛べるようにする: GW / 判断待ち / 稼働 / キャッシュ燃費。
        数字は 0 のとき出さない（0 のピルは「何かある」と誤読させる）。
        Autopilot レンズではカードレビューに集中するため非表示にする。
      */}
      {lens !== 'autopilot' ? (
        <div className="telemetry">
          <DescribedButton
            className={`t-pill gw ${gw}`}
            onClick={() => {
              haptic('tap')
              resyncAll()
            }}
            description={gw === 'ok' ? t('app.gwOkAria') : t('app.gwDownAria')}
            title={gw === 'ok' ? t('app.connected') : t('app.bridgeOffline')}
          >
            {gw === 'ok' ? (
              <>
                <i className="t-dot ok" aria-hidden="true" />
                {t('status.gw')}
              </>
            ) : (
              <span className="t-gw-bad">
                {t('status.gw')} · {gw === 'offline' ? t('status.offline') : t('app.gwError')}
              </span>
            )}
          </DescribedButton>

          {waitingTotal > 0 ? (
            <DescribedButton
              className="t-pill warn pill-warn-pulse"
              onClick={jumpToWaiting}
              description={t('app.jumpWaitingAria', { n: waitingTotal })}
            >
              <i aria-hidden="true" style={{ fontStyle: 'normal' }}>🔔</i>
              {t('status.reviewWaiting', { n: waitingTotal })}
            </DescribedButton>
          ) : null}

          {running > 0 ? (
            <DescribedButton
              className="t-pill run"
              onClick={() => {
                haptic('tap')
                setLiveOpen(true)
              }}
              description={t('app.jumpRunningAria', { n: running })}
            >
              <i className="t-dot live" aria-hidden="true" />
              <i aria-hidden="true" style={{ fontStyle: 'normal' }}>⚡</i>
              {t('status.running', { n: running })}
              {lastTool ? <span className="t-tool"> · {lastTool}</span> : null}
            </DescribedButton>
          ) : null}

          {cachePct !== null ? (
            <button
              className="t-pill gem"
              onClick={() => {
                haptic('tap')
                setUsageOpen(true)
              }}
              aria-label={t('app.cacheAria', { pct: cachePct })}
            >
              💎 {cachePct}%
            </button>
          ) : null}
        </div>
      ) : null}

      <AlertBanner
        message={shouldShowBanner(httpConn) ? t('app.bridgeOffline') : null}
        className="banner"
        buttonClassName=""
        onRetry={resyncAll}
      />

      <main className="panes" id="main-content" tabIndex={-1}>
        <h1 className="sr-only">{activeViewTitle}</h1>
        {booting ? <Loader label={t('common.loading')} /> : lens === 'autopilot' ? (
          <div id="ap-lens-panel-autopilot" role="tabpanel" aria-labelledby="ap-lens-tab-autopilot" className="lens-tabpanel">
            <ErrorBoundary tab="autopilot">
              <Suspense fallback={<Loader label={t('common.loading')} />}>
                <AutopilotView overview={overview} notify={notify} onSwitchCockpit={(e) => switchLens('cockpit', e)} />
              </Suspense>
            </ErrorBoundary>
          </div>
        ) : (
          <div id="ap-lens-panel-cockpit" role="tabpanel" aria-labelledby="ap-lens-tab-cockpit" className="lens-tabpanel">
            {mountedTabs.tasks ? (
              <TabHost active={tab === 'tasks'}>
                <ErrorBoundary tab="tasks">
                  <TasksPane
                    overview={overview}
                    refresh={refresh}
                    notify={notify}
                    initialInbox={deepLink?.open === 'inbox' ? deepLink : null}
                    focusBoard={focusBoard}
                    onConsumedFocusBoard={onConsumedFocusBoard}
                    taskToolRequest={pendingTaskTool}
                    onConsumedTaskTool={onConsumedTaskTool}
                    pendingInboxOpen={pendingInboxOpen}
                    onConsumedPendingInboxOpen={onConsumedPendingInboxOpen}
                    active={tab === 'tasks'}
                  />
                </ErrorBoundary>
              </TabHost>
            ) : null}

            {mountedTabs.review ? (
              <TabHost active={tab === 'review'}>
                <ErrorBoundary tab="review">
                  <Suspense fallback={<Loader label={t('common.loading')} />}>
                    <ReviewPane
                      notify={notify}
                      focusRequest={reviewFocus}
                      onConsumedFocus={onConsumedFocus}
                      active={tab === 'review'}
                    />
                  </Suspense>
                </ErrorBoundary>
              </TabHost>
            ) : null}

            {mountedTabs.notes ? (
              <TabHost active={tab === 'notes'}>
                <ErrorBoundary tab="notes">
                  <Suspense fallback={<Loader label={t('common.loading')} />}>
                    <MemosPane
                      notify={notify}
                      active={tab === 'notes'}
                      onOpenChat={onOpenChat}
                    />
                  </Suspense>
                </ErrorBoundary>
              </TabHost>
            ) : null}

            {mountedTabs.term ? (
              <TabHost active={tab === 'term'}>
                <ErrorBoundary tab="term">
                  <Suspense fallback={<Loader label={t('app.termLoading')} />}>
                    <MemoTermPane notify={notify} active={tab === 'term'} />
                  </Suspense>
                </ErrorBoundary>
              </TabHost>
            ) : null}

            {mountedTabs.settings ? (
              <TabHost active={tab === 'settings'}>
                <ErrorBoundary tab="settings">
                  <Suspense fallback={<Loader label={t('common.loading')} />}>
                    <SettingsPane overview={overview} notify={notify} refresh={refresh} active={tab === 'settings'} />
                  </Suspense>
                </ErrorBoundary>
              </TabHost>
            ) : null}

            {mountedTabs.chat ? (
              <TabHost active={tab === 'chat'}>
                <ErrorBoundary tab="chat">
                  <Suspense fallback={<Loader label={t('common.loading')} />}>
                    <ChatPane
                      notify={notify}
                      chatReports={chatReportItems}
                      reviewItems={reviewItems}
                      liveTurns={liveTurnsList}
                      active={tab === 'chat'}
                      openRequest={pendingChatOpen}
                      onConsumedOpen={onConsumedOpen}
                      discussRequest={pendingDiscuss}
                      onConsumedDiscuss={onConsumedDiscuss}
                    />
                  </Suspense>
                </ErrorBoundary>
              </TabHost>
            ) : null}
          </div>
        )}
      </main>

      {lens !== 'autopilot' ? (
        <nav className="nav" ref={navRef} aria-label={t('app.primaryNav')}>
          {TABS.map((item) => {
            // 丸バッジはタスクタブ（承認待ち）とレビュータブ（判断待ち）にだけ出す。
            // タブ内の表示とは別物で、ここは下部ナビのアイコン右上の小さな丸。
            const label = t(item.key)
            // タスクタブは「承認待ち」に加えて、未見のパイプライン完了レポートも数える
            // （報告カードはタスクタブに出るのにナビに何も出ていなかった・実機）
            const tasksBadge = inboxPending + pipelineUnseen
            const badge = item.id === 'review' ? reviewWaiting : item.id === 'tasks' ? tasksBadge : 0
            const tasksRunning = (Number(overview?.runningTasks) || 0) + liveTurns + liveArchitect
            // レビュータブは「判断待ち（数字） > 未読の完了（緑の点） > 反映中（青の点）」の順で 1 つだけ出す。
            // タスクタブは「承認待ち（数字） > 稼働中（青の点）」、チャットタブは「未読完了（緑の点） > 応答中（青の点）」。
            const state =
              item.id === 'review'
                ? navBadgeState({ waiting: reviewWaiting, unseen: reviewUnseen, running: reviewRunning })
                : item.id === 'tasks'
                  ? navBadgeState({ waiting: tasksBadge, running: tasksRunning })
                  : item.id === 'chat'
                    ? navBadgeState({ unseen: Math.max(chatUnread, otherChatUnread), running: chatStreaming ? 1 : 0 })
                    : null
            const dot = !badge && state === 'done' ? 'done' : !badge && state === 'running' ? 'running' : null
            const aria = badge
              ? t(item.id === 'review' ? 'app.navWaiting' : 'app.navApproval', { label, n: badge })
              : dot === 'done'
                ? t('app.navDone', { label })
                : dot === 'running'
                  ? t(item.id === 'review' ? 'app.navReflecting' : 'app.navRunning', { label })
                  : undefined
            return (
              <DescribedButton
                key={item.id}
                className={`nav-item${tab === item.id ? ' on' : ''}`}
                aria-current={tab === item.id ? 'page' : undefined}
                description={aria}
                onClick={() => {
                  if (tab !== item.id) haptic('tap')
                  setTab(item.id)
                }}
              >
                <span className="nav-icon" aria-hidden="true">
                  <Icon name={item.icon} />
                  {badge ? (
                    <span className="nav-badge" aria-hidden="true">
                      {badge}
                    </span>
                  ) : null}
                  {dot ? <span className={`nav-dot ${dot}`} aria-hidden="true" /> : null}
                </span>
                <span>{label}</span>
              </DescribedButton>
            )
          })}
        </nav>
      ) : null}

      {/* トーストの位置はレンズ・タブで変える（Autopilot は下部ナビ無し、チャット/端末は入力欄とスニペット帯がある・SPEC P5） */}
      {toast ? (
        toast.action ? (
          <ActionToast
            toast={toast}
            className={lens === 'autopilot' ? 'autopilot' : tab}
            isManual={toast.durationMs === null}
            canExtend={toastMeta.canExtend}
            extendLabel={toast.extendLabel || undefined}
            commitLabel={toast.commitLabel || undefined}
            onAction={handleToastAction}
            onExtend={extendToast}
            onCommit={handleToastCommit}
            onPause={pauseToast}
            onResume={resumeToast}
          />
        ) : (
          <div className={`toast ${lens === 'autopilot' ? 'autopilot' : tab}`} aria-hidden="true">
            <span className="toast-msg">{toast.msg}</span>
          </div>
        )
      ) : null}

      {searchOpen ? (
        <ErrorBoundary tab="search">
          <Suspense fallback={<Loader label={t('common.loading')} />}>
            <SearchSheet
              notify={notify}
              onClose={() => setSearchOpen(false)}
              tabs={TABS.map((item) => ({ id: item.id, label: t(item.key), icon: item.icon }))}
              activeTab={lens === 'cockpit' ? tab : null}
              onSelectTab={(tabId) => {
                if (lensRef.current !== 'cockpit') switchLens('cockpit')
                setTab(tabId)
                setSearchOpen(false)
              }}
              onOpenSession={(hit) => {
                // チャットタブへ切り替え、開く会話は prop で渡す（`setTimeout` + イベントの橋は廃止）。
                // ChatPane は未マウントでも `openRequest` を最初のレンダーで消費する。
                if (lensRef.current !== 'cockpit') switchLens('cockpit')
                setTab('chat')
                setPendingChatOpen({
                  id: hit.sessionId,
                  messageId: hit.messageId,
                  profile: hit.profile,
                })
              }}
            />
          </Suspense>
        </ErrorBoundary>
      ) : null}

      {/* 計器盤の ⚡ / 💎 から開くシート（どのタブにいても同じものが出る） */}
      {liveOpen ? (
        <ErrorBoundary tab="live">
          <Suspense fallback={<Loader label={t('common.loading')} />}>
            <LiveSheet notify={notify} onClose={() => setLiveOpen(false)} onAbortTask={refresh} />
          </Suspense>
        </ErrorBoundary>
      ) : null}
      {usageOpen ? (
        <ErrorBoundary tab="usage">
          <Suspense fallback={<Loader label={t('common.loading')} />}>
            <UsageSheet
              data={usageData}
              loading={usageLoading}
              error={usageError}
              onRetry={retryUsage}
              hours={24}
              onClose={() => setUsageOpen(false)}
            />
          </Suspense>
        </ErrorBoundary>
      ) : null}

      {/* Dopamine のパーティクル・コンボ・オールクリア演出（Serotonin では何も出さない） */}
      <FxLayer />
    </div>
  )
}
