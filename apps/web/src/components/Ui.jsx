import React, { createContext, useCallback, useContext, useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { haptic } from '../lib/haptic.js'
import { resolveHoldClick, resolveHoldKeyDown, resolveHoldPointerComplete } from '../lib/holdConfirm.js'
import { getTopModal, useModalDialog } from '../lib/useModalDialog.js'
import { resolveRovingTabIndex } from '../lib/rovingTablist.js'
import { useI18n } from '../i18n/index.js'

/**
 * 最小限のアイコン（外部依存を増やさない）。
 * @param {{name: string, size?: number}} props 名前とサイズ
 */
export function Icon({ name, size = 20 }) {
  const common = {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.8,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
  }
  const paths = {
    grid: <><rect x="3" y="3" width="7" height="7" rx="1.5" /><rect x="14" y="3" width="7" height="7" rx="1.5" /><rect x="3" y="14" width="7" height="7" rx="1.5" /><rect x="14" y="14" width="7" height="7" rx="1.5" /></>,
    chat: <path d="M21 12a8 8 0 0 1-8 8H8l-5 3 1.6-4.6A8 8 0 1 1 21 12Z" />,
    term: <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="m7 9 3 3-3 3" /><path d="M13 15h4" /></>,
    gear: <><circle cx="12" cy="12" r="3.2" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-2.9 1.2 2 2 0 1 1-4 0 1.7 1.7 0 0 0-2.9-1.2l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1A1.7 1.7 0 0 0 3 15a2 2 0 1 1 0-4 1.7 1.7 0 0 0 1.5-2.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1A1.7 1.7 0 0 0 10 4a2 2 0 1 1 4 0 1.7 1.7 0 0 0 2.9 1.4l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1A1.7 1.7 0 0 0 21 11a2 2 0 1 1 0 4Z" /></>,
    send: <path d="M4 12 20 4l-6 16-3.2-6.8L4 12Z" />,
    search: <><circle cx="11" cy="11" r="7" /><path d="m20 20-3.6-3.6" /></>,
    stop: <rect x="6" y="6" width="12" height="12" rx="2" />,
    chevron: <path d="m9 6 6 6-6 6" />,
    close: <path d="M6 6l12 12M18 6 6 18" />,
    plus: <path d="M12 5v14M5 12h14" />,
    bolt: <path d="M13 2 4 14h6l-1 8 9-12h-6l1-8Z" />,
    check: <path d="m4 12 5 5L20 6" />,
    pen: <><path d="M4 20h4l10.5-10.5a2.1 2.1 0 0 0-3-3L5 17v3Z" /><path d="m14 6 4 4" /></>,
    refresh: <><path d="M21 12a9 9 0 1 1-2.64-6.36" /><path d="M21 3v6h-6" /></>,
    memo: <><path d="M9 18h6" /><path d="M10 22h4" /><path d="M12 2a7 7 0 0 0-4 12.7c.7.6 1 1.3 1 2.3h6c0-1 .3-1.7 1-2.3A7 7 0 0 0 12 2Z" /></>,
    more: <><circle cx="5" cy="12" r="1.6" /><circle cx="12" cy="12" r="1.6" /><circle cx="19" cy="12" r="1.6" /></>,
    pause: <><rect x="6" y="5" width="4" height="14" rx="1" /><rect x="14" y="5" width="4" height="14" rx="1" /></>,
    play: <path d="M7 5l12 7-12 7V5Z" />,
  }
  return <svg {...common}>{paths[name] ?? paths.grid}</svg>
}

/**
 * 軽量な回転スピナー。ボタン内や読み込み表示で共用する。
 * @param {{size?: number, className?: string}} props
 */
export function Spinner({ size = 16, className = '' }) {
  return (
    <svg
      className={`hm-spin ${className}`.trim()}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.24" strokeWidth="2.4" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
    </svg>
  )
}

/**
 * 待機中のシンプルなローダー表示（画面・シート・一覧の初期ロード向け）。
 * `active={false}` のときは `.sr-only` の空 `role="status"` ライブリージョンとして DOM に残し、
 * 非同期状態の遷移時にスクリーンリーダーの読み上げ落ちを防ぐ（WCAG 2.2 SC 4.1.3 / ARIA22）。
 * @param {{label?: string, size?: number, active?: boolean}} props
 */
export function Loader({ label, size = 18, active = true }) {
  const { t } = useI18n()
  const text = label ?? t('common.loading')
  return (
    <div className={active ? 'hm-loader' : 'sr-only'} role="status" aria-live="polite">
      {active ? <Spinner size={size} /> : null}
      {active && text ? <span>{text}</span> : null}
    </div>
  )
}

/**
 * 押下フィードバック・回転中・完了チェック（✓）を備えた共通更新ボタン。
 * @param {{
 *   onRefresh?: Function,
 *   variant?: 'btn'|'link'|'icon',
 *   label?: string,
 *   ariaLabel?: string,
 *   busy?: boolean,
 *   disabled?: boolean,
 *   className?: string,
 * }} props
 */
export function RefreshButton({
  onRefresh,
  variant = 'btn',
  label,
  ariaLabel,
  busy: externalBusy = false,
  disabled = false,
  className = '',
}) {
  const { t } = useI18n()
  const text = label ?? t('common.refresh')
  const aria = ariaLabel ?? t('common.refresh')
  const [running, setRunning] = useState(false)
  const [done, setDone] = useState(false)
  const timerRef = useRef(null)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      clearTimeout(timerRef.current)
    }
  }, [])

  const busy = running || externalBusy

  const handleClick = async () => {
    if (busy || disabled || !onRefresh) return
    haptic('tap')
    clearTimeout(timerRef.current)
    setDone(false)
    setRunning(true)
    const started = Date.now()
    let ok = true
    try {
      const res = await onRefresh()
      if (res === false) ok = false
    } catch {
      ok = false
    }
    // 一瞬で終わった場合でも、更新が走ったことを視認できるよう最低 260ms 回す
    const wait = Math.max(0, 260 - (Date.now() - started))
    if (wait) await new Promise((r) => setTimeout(r, wait))
    if (!mountedRef.current) return
    setRunning(false)
    if (ok) {
      setDone(true)
      timerRef.current = setTimeout(() => {
        if (mountedRef.current) setDone(false)
      }, 1100)
    } else {
      haptic('error')
    }
  }

  const baseClass = variant === 'icon' ? 'icon-btn' : variant === 'link' ? 'link' : 'btn'
  const iconSize = variant === 'icon' ? 18 : 14

  return (
    <button
      type="button"
      className={`${baseClass} hm-refresh-btn${done ? ' is-done' : ''} ${className}`.trim()}
      onClick={handleClick}
      disabled={busy || disabled}
      aria-busy={busy}
      aria-label={aria}
      title={aria}
    >
      <span className={`hm-refresh-ico${busy ? ' hm-spin' : ''}`} aria-hidden="true">
        <Icon name={done ? 'check' : 'refresh'} size={iconSize} />
      </span>
      {variant !== 'icon' && text ? (
        <span>{busy ? t('common.refreshing') : done ? t('common.refreshed') : text}</span>
      ) : null}
    </button>
  )
}

let sheetSeq = 0
const activeSheets = []
let sheetHistoryActive = false
let pendingBackTimer = null
let ignoringNextPop = false
let popListenerBound = false

function rearmSheetHistoryIfNeeded() {
  if (!activeSheets.length || sheetHistoryActive) return
  if (typeof window === 'undefined' || !window.history?.pushState) return
  const topSheet = activeSheets[activeSheets.length - 1]
  try {
    window.history.pushState({ ...(window.history.state ?? {}), hmSheetId: topSheet.token }, '', window.location.href)
    sheetHistoryActive = true
  } catch {
    // ignore
  }
}

function onGlobalSheetPop() {
  if (ignoringNextPop) {
    ignoringNextPop = false
    return
  }
  if (!activeSheets.length) {
    sheetHistoryActive = false
    return
  }
  sheetHistoryActive = false
  const topModal = getTopModal()
  if (topModal) {
    const idx = activeSheets.findIndex((s) => s.modalId === topModal.id)
    if (idx !== -1) activeSheets.splice(idx, 1)
    rearmSheetHistoryIfNeeded()
    topModal.close()
    return
  }
  const top = activeSheets.pop()
  rearmSheetHistoryIfNeeded()
  top?.close?.()
}

/**
 * スライドアップのシート。
 * マウント時にブラウザ履歴を 1 段積み、Android の「戻る」で閉じられるようにする
 * （`TasksPane` が `#inbox` で管理している場合は二重に積まない）。
 *
 * `historyKey` は任意。`onClose` がシートを閉じない場合（未保存の確認など）は
 * 戻るキーで積んだ履歴が 1 段消費されるので、番号を進めると履歴を積み直す。
 */
export function Sheet({ title, onClose, children, historyKey }) {
  const { t } = useI18n()
  const titleId = useId()
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  const { dialogRef, modalId } = useModalDialog({
    open: true,
    onClose: () => onCloseRef.current?.(),
  })

  useEffect(() => {
    if (typeof window === 'undefined' || !window.history?.pushState) return undefined
    // InboxSheet は TasksPane 側で #inbox ハッシュと履歴を管理しているため重複させない
    if (window.history.state?.hmSheet === 'inbox' || window.location.hash.startsWith('#inbox')) {
      return undefined
    }
    if (!popListenerBound) {
      window.addEventListener('popstate', onGlobalSheetPop)
      popListenerBound = true
    }
    if (pendingBackTimer !== null) {
      clearTimeout(pendingBackTimer)
      pendingBackTimer = null
    }
    const token = `s-${++sheetSeq}`
    const entry = { token, modalId, close: () => onCloseRef.current?.() }
    activeSheets.push(entry)
    if (!sheetHistoryActive) {
      try {
        window.history.pushState({ ...(window.history.state ?? {}), hmSheetId: token }, '', window.location.href)
        sheetHistoryActive = true
      } catch {
        const idx = activeSheets.indexOf(entry)
        if (idx !== -1) activeSheets.splice(idx, 1)
        return undefined
      }
    }
    return () => {
      const idx = activeSheets.indexOf(entry)
      if (idx !== -1) activeSheets.splice(idx, 1)
      if (activeSheets.length === 0 && sheetHistoryActive && pendingBackTimer === null) {
        pendingBackTimer = setTimeout(() => {
          pendingBackTimer = null
          if (activeSheets.length === 0 && sheetHistoryActive) {
            sheetHistoryActive = false
            ignoringNextPop = true
            try {
              window.history.back()
            } catch {
              ignoringNextPop = false
            }
          }
        }, 0)
      }
    }
  }, [historyKey, modalId])

  const handleClose = () => {
    haptic('tap')
    onClose?.()
  }

  const content = (
    <div className="sheet-wrap" onClick={handleClose}>
      <div
        ref={dialogRef}
        className="sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sheet-head">
          <h2 id={titleId} className="sheet-title">{title}</h2>
          <button type="button" className="icon-btn" onClick={handleClose} aria-label={t('common.close')}>
            <Icon name="close" size={18} />
          </button>
        </div>
        <ScrollRegion className="sheet-body" aria-labelledby={titleId}>{children}</ScrollRegion>
      </div>
    </div>
  )

  if (typeof document !== 'undefined' && document.body) {
    return createPortal(content, document.body)
  }
  return content
}

/**
 * 長押しまたは二段階キーボード／クリック確認で確定するボタン（破壊的操作の誤爆防止）。
 * ポインター長押し中は `.hold-fill` が左から伸び、離す／外れると取り消せる（SC 2.5.2）。
 * キーボード（Enter / Space）や単クリックでは確認待ち（armed）へ入り、2 回目の操作で確定、
 * Escape またはフォーカス移動で安全に取り消す（SC 2.1.1）。
 * `hint` を渡すとラベル横に小さな操作方法のピル（例: 「長押し」）を出す。
 * @param {{onFire: Function, ms?: number, label: string, sub?: string, hint?: string,
 *          tone?: string, disabled?: boolean}} props
 */
export function HoldButton({ onFire, ms = 1500, label, sub, hint, tone = 'danger', disabled }) {
  const { t } = useI18n()
  const [progress, setProgress] = useState(0)
  const [armed, setArmed] = useState(false)
  const timer = useRef(null)
  const raf = useRef(null)
  const startRef = useRef(0)
  const pointerFiredRef = useRef(false)

  const stop = useCallback(() => {
    clearTimeout(timer.current)
    cancelAnimationFrame(raf.current)
    setProgress(0)
  }, [])

  const start = useCallback(
    (e) => {
      if (disabled) return
      if (e?.pointerType === 'mouse' && e.button !== 0) return
      pointerFiredRef.current = false
      startRef.current = performance.now()
      const tick = () => {
        const p = Math.min(1, (performance.now() - startRef.current) / ms)
        setProgress(p)
        if (p < 1) raf.current = requestAnimationFrame(tick)
      }
      raf.current = requestAnimationFrame(tick)
      timer.current = setTimeout(() => {
        stop()
        const res = resolveHoldPointerComplete({ disabled })
        pointerFiredRef.current = res.nextPointerFired
        setArmed(res.nextArmed)
        if (res.fired) {
          haptic('heavy')
          onFire()
        }
      }, ms)
    },
    [disabled, ms, onFire, stop],
  )

  const handleClick = useCallback(() => {
    const res = resolveHoldClick({
      armed,
      disabled,
      pointerFired: pointerFiredRef.current,
    })
    pointerFiredRef.current = res.nextPointerFired
    setArmed(res.nextArmed)
    if (res.action === 'arm') {
      haptic('tap')
    } else if (res.action === 'fire') {
      haptic('heavy')
      onFire()
    }
  }, [armed, disabled, onFire])

  const handleKeyDown = useCallback(
    (e) => {
      const res = resolveHoldKeyDown({ key: e.key, armed })
      if (res.cancelled) {
        e.preventDefault()
        e.stopPropagation()
        setArmed(res.nextArmed)
      }
    },
    [armed],
  )

  const handleBlur = useCallback(() => {
    stop()
    setArmed(false)
  }, [stop])

  useEffect(() => {
    if (disabled) {
      stop()
      setArmed(false)
      pointerFiredRef.current = false
    }
  }, [disabled, stop])

  // Sheet などのモーダル内で armed 中に Escape を押したとき、モーダルを閉じる前に
  // 先に確認待ちだけを解除する（useModalDialog の document capture より手前の window capture）。
  useEffect(() => {
    if (!armed || typeof window === 'undefined') return undefined
    const onWindowKeyDown = (e) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      setArmed(false)
    }
    window.addEventListener('keydown', onWindowKeyDown, true)
    return () => window.removeEventListener('keydown', onWindowKeyDown, true)
  }, [armed])

  useEffect(() => stop, [stop])

  // モバイルの長押しは「コンテキストメニュー（保存・共有）」に奪われると 1.5 秒に届かない。
  // 抑止しないと押下中に `pointercancel` が来て進捗が 0 に戻る（実機で途切れる）。
  return (
    <>
      <button
        type="button"
        className={`hold ${tone}${armed ? ' armed' : ''}`}
        disabled={disabled}
        aria-pressed={armed}
        onPointerDown={start}
        onPointerUp={stop}
        onPointerLeave={stop}
        onPointerCancel={stop}
        onClick={handleClick}
        onKeyDown={handleKeyDown}
        onBlur={handleBlur}
        onContextMenu={(e) => e.preventDefault()}
        onDragStart={(e) => e.preventDefault()}
      >
        <span className="hold-fill" style={{ transform: `scaleX(${armed ? 1 : progress})` }} />
        <span className="hold-label">{armed ? t('common.holdConfirmLabel', { label }) : label}</span>
        {hint && !armed ? <span className="hold-hint">{hint}</span> : null}
        {armed ? (
          <span className="hold-sub">{t('common.holdConfirmHint')}</span>
        ) : sub ? (
          <span className="hold-sub">{sub}</span>
        ) : null}
      </button>
      <span className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {armed ? t('common.holdArmedAnnouncement', { label }) : ''}
      </span>
    </>
  )
}

/**
 * インラインエラーを ARIA ライブリージョンとして常時マウントする共通コンポーネント
 * （WCAG 2.2 SC 4.1.3 / ARIA19, ARIA22）。
 *
 * `message` が空でもライブリージョン自体を DOM に残すことで、VoiceOver / NVDA が
 * 動的挿入時の初回読み上げを落とす問題を防ぐ。空のときは `.sr-only` に落として
 * 余計なパディング・枠線・余白・フレックスギャップを出さない。
 * @param {{
 *   message?: string|null,
 *   id?: string,
 *   className?: string,
 *   style?: React.CSSProperties,
 *   polite?: boolean,
 * }} props
 */
export function InlineError({ message, id, className = 'ak-error', style, polite = false }) {
  const hasMessage = Boolean(message)
  return (
    <div
      id={id}
      role={polite ? 'status' : 'alert'}
      aria-live={polite ? 'polite' : 'assertive'}
      aria-atomic="true"
      className={hasMessage ? (className || undefined) : 'sr-only'}
      style={hasMessage ? style : undefined}
    >
      {hasMessage ? message : null}
    </div>
  )
}

/**
 * 画面上部のオフライン帯やペイン単位のロード失敗バナーを常時マウント型ライブリージョンで
 * 描画する共通コンポーネント（WCAG 2.2 SC 4.1.3 / ARIA19, ARIA22）。
 *
 * `message` が空のときは外枠の装飾クラスを外して `.sr-only` に落とし、
 * 内側の `InlineError` を同じ DOM 位置に残し続けることで VoiceOver / NVDA の
 * 動的挿入時の初回読み上げ落ちを防ぐ。
 * @param {{
 *   message?: string|null,
 *   onRetry?: Function,
 *   retryLabel?: string,
 *   retrying?: boolean,
 *   polite?: boolean,
 *   className?: string,
 *   textClassName?: string,
 *   buttonClassName?: string,
 *   style?: React.CSSProperties,
 * }} props
 */
export function AlertBanner({
  message,
  onRetry,
  retryLabel,
  retrying = false,
  polite = false,
  className = 'banner',
  textClassName = '',
  buttonClassName = 'btn',
  style,
}) {
  const { t } = useI18n()
  const hasMessage = Boolean(message)
  return (
    <div
      className={hasMessage ? (className || undefined) : 'sr-only'}
      style={hasMessage ? style : undefined}
    >
      <InlineError message={message} className={textClassName} polite={polite} />
      {hasMessage && typeof onRetry === 'function' ? (
        <button
          type="button"
          className={buttonClassName || undefined}
          disabled={retrying}
          aria-busy={retrying || undefined}
          onClick={() => {
            haptic('tap')
            onRetry()
          }}
        >
          {retryLabel ?? t('common.retry')}
        </button>
      ) : null}
    </div>
  )
}

/**
 * インラインエラーと再試行ボタンを組み合わせた共通プリミティブ。
 * `InlineError` のライブリージョン（`role="alert"` / `polite` 時は `role="status"`）を保ちつつ、
 * ワンタップで再取得できる回復導線を提供する。`message` が空のときは外枠を `.sr-only` に落として
 * レイアウト余白を出さずにライブリージョンを常時マウントする。
 * @param {{
 *   message?: string|null,
 *   onRetry?: Function,
 *   retryLabel?: string,
 *   retrying?: boolean,
 *   polite?: boolean,
 *   className?: string,
 *   errorClassName?: string,
 *   style?: React.CSSProperties,
 * }} props
 */
export function ErrorRetry({
  message,
  onRetry,
  retryLabel,
  retrying = false,
  polite = false,
  className = '',
  errorClassName = 'ak-error',
  style,
}) {
  const { t } = useI18n()
  const hasMessage = Boolean(message)
  const wrapperClass = hasMessage
    ? `hm-error-retry${className ? ` ${className}` : ''}`
    : 'sr-only'
  return (
    <div className={wrapperClass} style={hasMessage ? style : undefined}>
      <InlineError message={message} className={errorClassName} polite={polite} />
      {hasMessage && typeof onRetry === 'function' ? (
        <button
          type="button"
          className="btn hm-btn-inner hm-error-retry-btn"
          disabled={retrying}
          aria-busy={retrying}
          onClick={() => {
            haptic('tap')
            onRetry()
          }}
        >
          {retrying ? <Spinner size={14} /> : null}
          <span>{retryLabel ?? t('common.retry')}</span>
        </button>
      ) : null}
    </div>
  )
}

/**
 * 非同期データ取得の loading / error / empty / success を一元描画する共通プリミティブ。
 * `Loader`（`role="status"`）と `ErrorRetry`（`InlineError` 経由で `role="alert"`）を
 * 全状態で常時マウントし（非アクティブ時は `.sr-only`）、読み込み中の誤った 0 件表示や
 * 動的挿入によるスクリーンリーダー読み上げ落ちを防ぐ（WCAG 2.2 SC 4.1.3 / ARIA19, ARIA22）。
 * @param {{
 *   loading?: boolean,
 *   error?: string|null,
 *   onRetry?: Function,
 *   loadingLabel?: string,
 *   retryLabel?: string,
 *   empty?: boolean,
 *   emptyLabel?: string,
 *   emptyNode?: React.ReactNode,
 *   polite?: boolean,
 *   className?: string,
 *   children?: React.ReactNode | (() => React.ReactNode),
 * }} props
 */
export function AsyncState({
  loading = false,
  error = null,
  onRetry,
  loadingLabel,
  retryLabel,
  empty = false,
  emptyLabel,
  emptyNode = null,
  polite = false,
  className = '',
  children,
}) {
  const isLoading = Boolean(loading)
  const activeError = isLoading ? null : error
  return (
    <>
      <Loader active={isLoading} label={loadingLabel} />
      <ErrorRetry
        message={activeError}
        onRetry={onRetry}
        retryLabel={retryLabel}
        polite={polite}
        className={className}
      />
      {!isLoading && !error && empty
        ? (emptyNode ?? (emptyLabel ? <div className="empty">{emptyLabel}</div> : null))
        : null}
      {!isLoading && !error && !empty
        ? (typeof children === 'function' ? children() : children)
        : null}
    </>
  )
}

/**
 * ラベルと入力コントロールを `htmlFor` + `useId()` で紐づける共通ラッパー。
 * `visuallyHiddenLabel` が true のときは `.sr-only` ラベルを Fragment で並べ、
 * コンパクトなツールバー（チャット入力・検索バー等）のフレックス配置を崩さない。
 * `error` が渡されたときは `aria-invalid="true"`（ARIA21）と `aria-describedby`（ARIA1）を
 * 子コントロールへ付与し、常時マウントされた `InlineError` を関連付ける。
 * @param {{
 *   label: string,
 *   id?: string,
 *   visuallyHiddenLabel?: boolean,
 *   className?: string,
 *   style?: React.CSSProperties,
 *   error?: string|null,
 *   errorClassName?: string,
 *   children: React.ReactElement | ((id: string, meta?: { errorId?: string, invalid: boolean }) => React.ReactNode),
 * }} props
 */
export function FormField({
  label,
  id,
  visuallyHiddenLabel = false,
  className = '',
  style,
  error,
  errorClassName = 'ak-error',
  children,
}) {
  const autoId = useId()
  const errorId = useId()
  const resolvedId = id || (React.isValidElement(children) ? children.props?.id : undefined) || autoId
  const hasError = Boolean(error)
  const hasErrorWiring = error !== undefined

  let control = children
  if (typeof children === 'function') {
    control = children(resolvedId, { errorId: hasError ? errorId : undefined, invalid: hasError })
  } else if (React.isValidElement(children)) {
    const describedBy = [children.props?.['aria-describedby'], hasError ? errorId : null].filter(Boolean).join(' ') || undefined
    const nextProps = { id: resolvedId }
    if (hasError) nextProps['aria-invalid'] = 'true'
    if (describedBy) nextProps['aria-describedby'] = describedBy
    control = React.cloneElement(children, nextProps)
  }

  const inlineError = hasErrorWiring ? (
    <InlineError id={errorId} message={error} className={errorClassName} />
  ) : null

  if (visuallyHiddenLabel) {
    return (
      <>
        <label htmlFor={resolvedId} className="sr-only">
          {label}
        </label>
        {control}
        {inlineError}
      </>
    )
  }

  return (
    <div className={`hm-field${className ? ` ${className}` : ''}`} style={style}>
      <label htmlFor={resolvedId} className="hm-field-label">
        {label}
      </label>
      {control}
      {inlineError}
    </div>
  )
}

/**
 * 可視ラベルをアクセシブルネーム（WCAG 2.2 SC 2.5.3 / G211）のまま保ちつつ、
 * 補足説明を `aria-describedby` + `.sr-only`（ARIA1）で紐づける共通ボタン。
 * `description` が空のときは余計な要素を出さず通常の `<button>` として振る舞う。
 * @param {{
 *   description?: string|null,
 *   'aria-describedby'?: string,
 *   type?: 'button'|'submit'|'reset',
 *   children?: React.ReactNode,
 * } & React.ButtonHTMLAttributes<HTMLButtonElement>} props
 */
export const DescribedButton = React.forwardRef(function DescribedButton(
  { description, 'aria-describedby': describedBy, type = 'button', children, ...rest },
  ref,
) {
  const autoId = useId()
  const descId = description ? autoId : undefined
  const mergedDescribedBy = [describedBy, descId].filter(Boolean).join(' ') || undefined

  return (
    <>
      <button ref={ref} type={type} aria-describedby={mergedDescribedBy} {...rest}>
        {children}
      </button>
      {description ? (
        <span id={descId} className="sr-only">
          {description}
        </span>
      ) : null}
    </>
  )
})

/**
 * 選択状態を `aria-pressed` と `.on` クラスで一貫して公開する共通トグルチップボタン
 * （WCAG 2.2 SC 4.1.2 Name, Role, Value / G108 / F15）。
 * @param {{
 *   pressed?: boolean,
 *   className?: string,
 *   type?: 'button'|'submit'|'reset',
 *   children?: React.ReactNode,
 * } & React.ButtonHTMLAttributes<HTMLButtonElement>} props
 */
export const ToggleChip = React.forwardRef(function ToggleChip(
  { pressed = false, className = 'chip', type = 'button', children, ...rest },
  ref,
) {
  const isPressed = Boolean(pressed)
  const cls = [className, isPressed ? 'on' : ''].filter(Boolean).join(' ')
  return (
    <button ref={ref} type={type} className={cls} aria-pressed={isPressed} {...rest}>
      {children}
    </button>
  )
})

/**
 * 関連するトグルチップ群を `role="group"` とアクセシブルネーム（`aria-label` または
 * `aria-labelledby`）でまとめる共通コンテナ（WCAG 2.2 SC 1.3.1 / ARIA17）。
 * @param {{
 *   label?: string,
 *   labelledBy?: string,
 *   className?: string,
 *   children?: React.ReactNode,
 * } & React.HTMLAttributes<HTMLDivElement>} props
 */
export function ToggleChipGroup({ label, labelledBy, className = 'chips', children, ...rest }) {
  return (
    <div
      role="group"
      aria-label={labelledBy ? undefined : label}
      aria-labelledby={labelledBy || undefined}
      className={className || undefined}
      {...rest}
    >
      {children}
    </div>
  )
}

/**
 * チェックリスト行（既定 `.memo-check-row`）の共通プリミティブ
 * （WCAG 2.2 SC 4.1.2 / SC 1.3.1 / G108 / G117）。
 * - 通常モード: `<button type="button" role="checkbox" aria-checked={...}>`
 * - `readOnly` モード: 2 列カードプレビュー等の表示専用 `<span>` に
 *   ローカライズ済み `.sr-only` 完了状態を添える。
 * - `baseClassName` を指定すると `.memo-check-row` カード装飾を継承せず、
 *   `.list-item` 等の別スタイル行でも同じチェックボックスセマンティクスを再利用できる。
 * @param {{
 *   checked?: boolean,
 *   readOnly?: boolean,
 *   baseClassName?: string,
 *   checkedClassName?: string,
 *   glyphClassName?: string,
 *   className?: string,
 *   children?: React.ReactNode,
 * } & React.HTMLAttributes<HTMLElement>} props
 */
export function CheckItem({
  checked = false,
  readOnly = false,
  baseClassName = 'memo-check-row',
  checkedClassName,
  glyphClassName = '',
  className = '',
  children,
  ...rest
}) {
  const { t } = useI18n()
  const isChecked = Boolean(checked)
  const activeClass = checkedClassName ?? (baseClassName === 'memo-check-row' ? 'done' : 'on')
  const cls = [baseClassName, isChecked ? activeClass : '', className].filter(Boolean).join(' ')
  const glyph = (
    <span className={glyphClassName || undefined} aria-hidden="true">
      {isChecked ? '☑' : '☐'}
    </span>
  )

  if (readOnly) {
    return (
      <span className={cls} {...rest}>
        {glyph}
        <span>
          {children}{' '}
          <span className="sr-only">{isChecked ? t('common.checkDone') : t('common.checkTodo')}</span>
        </span>
      </span>
    )
  }

  return (
    <button type="button" role="checkbox" aria-checked={isChecked} className={cls} {...rest}>
      {glyph}
      {baseClassName === 'memo-check-row' ? <span>{children}</span> : children}
    </button>
  )
}

/**
 * 展開・折りたたみ状態を `aria-expanded` で公開する共通ディスクロージャーボタン
 * （WCAG 2.2 SC 2.1.1 Keyboard / G202, SC 4.1.2 Name, Role, Value / G108, ARIA14, ARIA16）。
 * ネイティブ `<button type="button">` を使い、キーボード（Enter / Space）と
 * スクリーンリーダーの両方から一貫して操作・状態認識できるようにする。
 * `caret` を渡すと装飾キャレット（`aria-hidden="true"`）を末尾に添える。
 * @param {{
 *   expanded?: boolean,
 *   controls?: string,
 *   'aria-controls'?: string,
 *   'aria-label'?: string,
 *   caret?: boolean,
 *   caretClassName?: string,
 *   className?: string,
 *   type?: 'button'|'submit'|'reset',
 *   children?: React.ReactNode,
 * } & React.ButtonHTMLAttributes<HTMLButtonElement>} props
 */
export const DisclosureButton = React.forwardRef(function DisclosureButton(
  {
    expanded = false,
    controls,
    'aria-controls': ariaControls,
    caret = false,
    caretClassName = 'acc-caret',
    className = '',
    type = 'button',
    children,
    ...rest
  },
  ref,
) {
  const isExpanded = Boolean(expanded)
  return (
    <button
      ref={ref}
      type={type}
      aria-expanded={isExpanded}
      aria-controls={controls || ariaControls || undefined}
      className={className || undefined}
      {...rest}
    >
      {children}
      {caret ? (
        <span className={caretClassName || undefined} aria-hidden="true">
          {isExpanded ? '▾' : '▸'}
        </span>
      ) : null}
    </button>
  )
})

/**
 * 主アクションボタンと任意の兄弟サブ操作を横並びにする共通行プリミティブ
 * （WCAG 2.2 SC 2.1.1 Keyboard / G202, SC 4.1.2 Name, Role, Value / G108, ARIA14, F15, F42）。
 * インタラクティブ要素を入れ子にせず、非インタラクティブな `<div>` コンテナ内に
 * ネイティブ `<button type="button">` と兄弟コントロール（`secondary` / `trailing`）を配置する。
 * @param {{
 *   className?: string,
 *   mainClassName?: string,
 *   mainProps?: React.ButtonHTMLAttributes<HTMLButtonElement>,
 *   onClick?: React.MouseEventHandler<HTMLButtonElement>,
 *   onKeyDown?: React.KeyboardEventHandler<HTMLButtonElement>,
 *   'aria-pressed'?: boolean | 'true' | 'false' | 'mixed',
 *   'aria-keyshortcuts'?: string,
 *   secondary?: React.ReactNode,
 *   trailing?: React.ReactNode,
 *   children?: React.ReactNode,
 * } & Omit<React.HTMLAttributes<HTMLDivElement>, 'onClick' | 'onKeyDown'>} props
 */
export function SplitActionRow({
  className = 'list-item list-item-split',
  mainClassName = 'list-item-main',
  mainProps,
  onClick,
  onKeyDown,
  'aria-pressed': ariaPressed,
  'aria-keyshortcuts': ariaKeyShortcuts,
  secondary = null,
  trailing = null,
  children,
  ...rest
}) {
  const {
    className: extraMainClass = '',
    type: mainType = 'button',
    onClick: extraMainClick,
    onKeyDown: extraMainKeyDown,
    ...restMainProps
  } = mainProps || {}
  const buttonClass = [mainClassName, extraMainClass].filter(Boolean).join(' ')
  return (
    <div className={className || undefined} {...rest}>
      <button
        type={mainType}
        className={buttonClass || undefined}
        aria-pressed={ariaPressed}
        aria-keyshortcuts={ariaKeyShortcuts}
        onClick={onClick ?? extraMainClick}
        onKeyDown={onKeyDown ?? extraMainKeyDown}
        {...restMainProps}
      >
        {children}
      </button>
      {secondary ?? trailing}
    </div>
  )
}

/**
 * ドロワー内ピッカー（`.pick-item`）の選択可能行プリミティブ
 * （WCAG 2.2 SC 4.1.2 Name, Role, Value / G108 / F15, SC 1.3.1 Info and Relationships / G115, G140）。
 * 選択状態を `aria-pressed` と `.on` クラスで公開し、装飾チェックマークは `aria-hidden="true"` で隠す。
 * @param {{
 *   selected?: boolean,
 *   className?: string,
 *   type?: 'button'|'submit'|'reset',
 *   meta?: React.ReactNode,
 *   children?: React.ReactNode,
 * } & React.ButtonHTMLAttributes<HTMLButtonElement>} props
 */
export const PickListItem = React.forwardRef(function PickListItem(
  { selected = false, className = '', type = 'button', meta, children, ...rest },
  ref,
) {
  const isSelected = Boolean(selected)
  const cls = ['pick-item', isSelected ? 'on' : '', className].filter(Boolean).join(' ')
  return (
    <button ref={ref} type={type} className={cls} aria-pressed={isSelected} {...rest}>
      {children}
      {meta !== undefined ? (
        meta
      ) : (
        <span className="pick-meta" aria-hidden="true">
          {isSelected ? '✓' : ''}
        </span>
      )}
    </button>
  )
})

/**
 * `<article>` 等のカードコンテナ内における主アクション用のネイティブ `<button type="button">`
 * プリミティブ（WCAG 2.2 SC 2.1.1 Keyboard / G202, SC 4.1.2 Name, Role, Value / G108, ARIA14, ARIA16）。
 * インタラクティブ要素を入れ子にせず、CSS の `::after` ストレッチヒット領域でカード全体の
 * ポインタークリックを受け止めつつ、兄弟ボタン（`position: relative; z-index: 1`）を独立して操作できる。
 * @param {{
 *   className?: string,
 *   type?: 'button'|'submit'|'reset',
 *   children?: React.ReactNode,
 * } & React.ButtonHTMLAttributes<HTMLButtonElement>} props
 */
export const CardPrimaryAction = React.forwardRef(function CardPrimaryAction(
  { className = '', type = 'button', children, ...rest },
  ref,
) {
  const cls = ['card-primary-action', className].filter(Boolean).join(' ')
  return (
    <button ref={ref} type={type} className={cls} {...rest}>
      {children}
    </button>
  )
})

/**
 * キーボード利用者がヘッダーや計器盤を 1 回の Tab + Enter で飛び越えて
 * メイン領域へ移動するためのスキップリンク（WCAG 2.2 SC 2.4.1 / G1）。
 * @param {{href?: string, label?: string, className?: string}} props
 */
export function SkipLink({ href = '#main-content', label, className = '' }) {
  const { t } = useI18n()
  const text = label ?? t('app.skipToMain')
  const handleClick = (e) => {
    if (typeof document === 'undefined' || !href.startsWith('#')) return
    const target = document.getElementById(href.slice(1))
    if (target && typeof target.focus === 'function') {
      e.preventDefault()
      target.focus()
    }
  }
  return (
    <a href={href} className={`skip-link${className ? ` ${className}` : ''}`} onClick={handleClick}>
      {text}
    </a>
  )
}

/**
 * 常時マウントされた ARIA ライブリージョン（WCAG 2.2 SC 4.1.3 / ARIA19, ARIA22）。
 * トースト等を都度マウントすると VoiceOver / NVDA が初回読み上げを落とすため、
 * polite / assertive の両コンテナを殻のルートに常駐させる。
 * @param {{polite?: string, assertive?: string}} props
 */
export function LiveAnnouncer({ polite = '', assertive = '' }) {
  return (
    <>
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {polite}
      </div>
      <div className="sr-only" role="alert" aria-live="assertive" aria-atomic="true">
        {assertive}
      </div>
    </>
  )
}

const NOOP_ANNOUNCE = () => {}
const LiveAnnouncerContext = createContext(NOOP_ANNOUNCE)

/**
 * シェルルートに 1 組だけ常駐させる ARIA ライブアナウンサープロバイダー（WCAG 2.2 SC 4.1.3 / ARIA19, ARIA22）。
 * 同一メッセージの再送時は一度空文字にリセットしてから再適用し、VoiceOver / NVDA の読み上げ落ちを防ぐ。
 * 連続呼び出し時は直前の未確定タイマーを取り消して最新メッセージで上書きする。
 * @param {{children?: React.ReactNode, reannounceDelayMs?: number}} props
 */
export function LiveAnnouncerProvider({ children, reannounceDelayMs = 20 }) {
  const [messages, setMessages] = useState({ polite: '', assertive: '' })
  const latestRef = useRef({ polite: '', assertive: '' })
  const timersRef = useRef({ polite: null, assertive: null })

  useEffect(
    () => () => {
      if (timersRef.current.polite) clearTimeout(timersRef.current.polite)
      if (timersRef.current.assertive) clearTimeout(timersRef.current.assertive)
    },
    [],
  )

  const announce = useCallback(
    (rawMessage, options) => {
      const text = String(rawMessage ?? '').trim()
      if (!text) return
      const channel =
        options === 'assertive' || options?.politeness === 'assertive' ? 'assertive' : 'polite'

      if (timersRef.current[channel]) {
        clearTimeout(timersRef.current[channel])
        timersRef.current[channel] = null
      }

      if (latestRef.current[channel] === text) {
        latestRef.current = { ...latestRef.current, [channel]: '' }
        setMessages(latestRef.current)
        timersRef.current[channel] = setTimeout(() => {
          timersRef.current[channel] = null
          latestRef.current = { ...latestRef.current, [channel]: text }
          setMessages(latestRef.current)
        }, reannounceDelayMs)
        return
      }

      latestRef.current = { ...latestRef.current, [channel]: text }
      setMessages(latestRef.current)
    },
    [reannounceDelayMs],
  )

  return (
    <LiveAnnouncerContext.Provider value={announce}>
      {children}
      <LiveAnnouncer polite={messages.polite} assertive={messages.assertive} />
    </LiveAnnouncerContext.Provider>
  )
}

/**
 * 共有ライブアナウンサーへ polite / assertive メッセージを送るフック。
 * `LiveAnnouncerProvider` 外（単体テスト等）では安全な no-op を返す。
 * @returns {(message: string, options?: 'polite'|'assertive'|{politeness?: 'polite'|'assertive'}) => void}
 */
export function useAnnounce() {
  return useContext(LiveAnnouncerContext)
}

/**
 * 可視ステータス文言用の常時マウント `StatusRegion` プリミティブ（WCAG 2.2 SC 4.1.3 / Technique ARIA22）。
 * 条件付きマウントを避け、コンテナを DOM に常駐させたまま中身だけを更新する。
 * @param {{
 *   as?: keyof JSX.IntrinsicElements,
 *   politeness?: 'polite'|'assertive',
 *   atomic?: boolean,
 *   className?: string,
 *   children?: React.ReactNode,
 * } & React.HTMLAttributes<HTMLElement>} props
 */
export function StatusRegion({
  as: Component = 'div',
  politeness = 'polite',
  atomic = true,
  className = '',
  children,
  ...rest
}) {
  const isAssertive = politeness === 'assertive'
  return (
    <Component
      role={isAssertive ? 'alert' : 'status'}
      aria-live={isAssertive ? 'assertive' : 'polite'}
      aria-atomic={atomic ? 'true' : undefined}
      className={className || undefined}
      {...rest}
    >
      {children}
    </Component>
  )
}

/**
 * WAI-ARIA 複合ウィジェット（tablist / radiogroup / listbox 等）共通の
 * ロービング tabindex・要素 ref・矢印キー移動フック（WCAG 2.2 SC 2.1.1 / 4.1.2）。
 * @param {{
 *   items: Array<string|number|{id: string|number}>,
 *   activeId: string|number,
 *   onSelect?: (id: string, index: number, event: KeyboardEvent) => void,
 *   orientation?: 'horizontal'|'vertical'|'both',
 *   loop?: boolean,
 *   onEscape?: (event: KeyboardEvent) => void,
 * }} opts
 */
export function useRovingGroup({
  items = [],
  activeId,
  onSelect,
  orientation = 'horizontal',
  loop = true,
  onEscape,
} = {}) {
  const itemRefs = useRef(new Map())
  const itemIds = items.map((item) =>
    typeof item === 'string' || typeof item === 'number' ? String(item) : String(item?.id ?? ''),
  )
  const activeKey = String(activeId ?? '')
  const matchedIndex = itemIds.indexOf(activeKey)
  const activeIndex = matchedIndex >= 0 ? matchedIndex : 0

  const focusItem = useCallback((id) => {
    const target = itemRefs.current.get(String(id))
    if (target && typeof target.focus === 'function') target.focus()
  }, [])

  const focusActive = useCallback(() => {
    const id = itemIds[activeIndex]
    if (id !== undefined) focusItem(id)
  }, [activeIndex, focusItem, itemIds])

  const getItemProps = useCallback(
    (id, index, extra = {}) => {
      const key = String(id)
      const selected = matchedIndex >= 0 ? key === activeKey : index === 0
      return {
        tabIndex: selected ? 0 : -1,
        ref: (node) => {
          if (node) itemRefs.current.set(key, node)
          else itemRefs.current.delete(key)
        },
        onKeyDown: (e) => {
          extra.onKeyDown?.(e)
          if (e.defaultPrevented) return
          if (e.key === 'Escape' && typeof onEscape === 'function') {
            e.preventDefault()
            e.stopPropagation?.()
            onEscape(e)
            return
          }
          const nextIdx = resolveRovingTabIndex(index, e.key, itemIds.length, { loop, orientation })
          if (nextIdx === -1 || nextIdx === index) return
          e.preventDefault()
          const nextId = itemIds[nextIdx]
          onSelect?.(nextId, nextIdx, e)
          const target = itemRefs.current.get(nextId)
          if (target && typeof target.focus === 'function') target.focus()
        },
      }
    },
    [activeKey, itemIds, loop, matchedIndex, onEscape, onSelect, orientation],
  )

  return { activeIndex, itemIds, getItemProps, focusItem, focusActive }
}

/**
 * WAI-ARIA tablist 用のロービング tabindex・キーボード移動フック（WCAG 2.2 SC 2.1.1 / 4.1.2）。
 * `useRovingGroup` をラップし、一意の tab / tabpanel ID と aria-controls を提供する。
 * @param {{
 *   items: Array<string|number|{id: string|number}>,
 *   activeId: string|number,
 *   onSelect?: (id: string, index: number, event: KeyboardEvent) => void,
 *   idPrefix?: string,
 *   loop?: boolean,
 *   orientation?: 'horizontal'|'vertical'|'both',
 * }} opts
 */
export function useRovingTablist({
  items = [],
  activeId,
  onSelect,
  idPrefix,
  loop = true,
  orientation = 'horizontal',
}) {
  const autoId = useId()
  const baseId = (idPrefix || `tablist-${autoId}`).replace(/[^a-zA-Z0-9_-]/g, '')
  const { activeIndex, itemIds, getItemProps } = useRovingGroup({
    items,
    activeId,
    onSelect,
    loop,
    orientation,
  })
  const activeKey = String(activeId ?? '')
  const matchedIndex = itemIds.indexOf(activeKey)

  const getTabId = useCallback((id) => `${baseId}-tab-${String(id)}`, [baseId])
  const getPanelId = useCallback((id) => `${baseId}-panel-${String(id)}`, [baseId])

  const getTabProps = useCallback(
    (id, index, extra = {}) => {
      const key = String(id)
      const selected = matchedIndex >= 0 ? key === activeKey : index === 0
      return {
        id: getTabId(key),
        role: 'tab',
        'aria-selected': selected,
        'aria-controls': getPanelId(key),
        ...getItemProps(key, index, extra),
      }
    },
    [activeKey, getItemProps, getPanelId, getTabId, matchedIndex],
  )

  const getPanelProps = useCallback(
    (id) => {
      const key = String(id)
      return {
        id: getPanelId(key),
        role: 'tabpanel',
        'aria-labelledby': getTabId(key),
      }
    },
    [getPanelId, getTabId],
  )

  return { activeIndex, getTabId, getPanelId, getTabProps, getPanelProps }
}

/**
 * 読み取り専用のスクロール可能領域をキーボード操作可能にする共通プリミティブ
 * （WCAG 2.2 SC 2.1.1 Keyboard / G202, SC 2.4.7 Focus Visible / C45, SC 4.1.2 Name, Role, Value / ARIA11, ARIA14）。
 * `as` で要素型（既定 `'div'`、パッチ等は `'pre'`）を切り替え、ref をそのまま転送する。
 * @param {{
 *   as?: keyof JSX.IntrinsicElements,
 *   label?: string,
 *   labelledBy?: string,
 *   'aria-label'?: string,
 *   'aria-labelledby'?: string,
 *   className?: string,
 *   children?: React.ReactNode,
 * } & React.HTMLAttributes<HTMLElement>} props
 */
export const ScrollRegion = React.forwardRef(function ScrollRegion(
  {
    as: Component = 'div',
    label,
    labelledBy,
    'aria-label': ariaLabel,
    'aria-labelledby': ariaLabelledBy,
    className = '',
    children,
    ...rest
  },
  ref,
) {
  const resolvedLabelledBy = ariaLabelledBy || labelledBy || undefined
  const resolvedLabel = resolvedLabelledBy ? undefined : (ariaLabel || label || undefined)
  const cls = ['scroll-region', className].filter(Boolean).join(' ')
  return (
    <Component
      ref={ref}
      tabIndex={0}
      role="region"
      aria-label={resolvedLabel}
      aria-labelledby={resolvedLabelledBy}
      className={cls}
      {...rest}
    >
      {children}
    </Component>
  )
})

function safeFocusEl(el) {
  if (!el || typeof el.focus !== 'function') return false
  try {
    el.focus({ preventScroll: true })
  } catch {
    el.focus()
  }
  return true
}

/**
 * リスト項目削除後にフォーカスを渡すべき次の項目キーを計算する純粋関数
 * （WCAG 2.2 SC 2.4.3 Focus Order / G59 / F85 回避）。
 * 後続項目があれば次項目、末尾削除なら直前項目、空になれば `null`（見出し等へフォールバック）を返す。
 * @param {Array<string|number>} keys 削除前の項目キー配列
 * @param {number} removedIndex 削除対象インデックス
 * @returns {string|null}
 */
export function resolveRemovalFocusTarget(keys, removedIndex) {
  if (!Array.isArray(keys) || !keys.length) return null
  if (removedIndex < 0 || removedIndex >= keys.length) return null
  if (removedIndex + 1 < keys.length) return String(keys[removedIndex + 1])
  if (removedIndex - 1 >= 0) return String(keys[removedIndex - 1])
  return null
}

/**
 * リスト行の楽観的削除・Undo 復元・確定時におけるフォーカス管理フック
 * （WCAG 2.2 SC 2.4.3 Focus Order / G59 / F85 回避）。
 * 削除ボタンのアンマウントで `document.activeElement` が `document.body` へ落ちるのを防ぎ、
 * Undo 時は復元された行のボタンへ、確定・キャンセル時は次行または見出しへフォーカスを戻す。
 */
export function useListRemovalFocus() {
  const itemRefs = useRef(new Map())
  const fallbackRef = useRef(null)
  const pendingRafRef = useRef(null)

  useEffect(
    () => () => {
      if (pendingRafRef.current != null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(pendingRafRef.current)
      }
    },
    [],
  )

  const registerItem = useCallback(
    (key) => (node) => {
      const k = String(key)
      if (node) itemRefs.current.set(k, node)
      else itemRefs.current.delete(k)
    },
    [],
  )

  const scheduleFocus = useCallback((fn) => {
    if (pendingRafRef.current != null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(pendingRafRef.current)
      pendingRafRef.current = null
    }
    if (typeof requestAnimationFrame === 'function') {
      pendingRafRef.current = requestAnimationFrame(() => {
        pendingRafRef.current = null
        fn()
      })
    } else {
      fn()
    }
  }, [])

  const focusItemOrFallback = useCallback(
    (key) => {
      scheduleFocus(() => {
        const target = key != null ? itemRefs.current.get(String(key)) : null
        if (safeFocusEl(target)) return
        safeFocusEl(fallbackRef.current)
      })
    },
    [scheduleFocus],
  )

  const focusFallback = useCallback(() => {
    scheduleFocus(() => {
      safeFocusEl(fallbackRef.current)
    })
  }, [scheduleFocus])

  return {
    fallbackRef,
    registerItem,
    focusItemOrFallback,
    focusFallback,
  }
}

/**
 * Undo / 延長 / 確定ボタンを備えたアクセシブルなアクショントースト
 * （WCAG 2.2 SC 2.2.1 Timing Adjustable / SCR16 / SCR1 / G198, SC 2.4.3 Focus Order / G59）。
 * - スクリーンリーダーの二重読み上げを防ぐため `role="region"` のみとし、`aria-live` は持たない
 *   （読み上げは常駐 `LiveAnnouncer` に一本化する）。
 * - ホバー・フォーカス中はタイマーを一時停止し、`relatedTarget` 検査でトースト内ボタン間の
 *   フォーカス移動では再開しない。
 * - `Escape` キーで確定・閉じるハンドラを呼び出し、連続操作時のフォーカス復帰を保つ。
 *
 * @param {{
 *   toast: { msg: string, action: { label: string, onClick: () => void }, durationMs: number | null, autoFocus?: boolean, at?: number },
 *   className?: string,
 *   onAction?: () => void,
 *   onExtend?: () => void,
 *   onCommit?: () => void,
 *   onPause?: () => void,
 *   onResume?: () => void,
 *   canExtend?: boolean,
 *   isManual?: boolean,
 *   extendLabel?: string,
 *   extendAriaLabel?: string,
 *   commitLabel?: string,
 * }} props
 */
export function ActionToast({
  toast,
  className = '',
  onAction,
  onExtend,
  onCommit,
  onPause,
  onResume,
  canExtend = false,
  isManual = false,
  extendLabel,
  extendAriaLabel,
  commitLabel,
}) {
  const { t } = useI18n()
  const actionBtnRef = useRef(null)
  const hoveringRef = useRef(false)
  const focusWithinRef = useRef(false)
  const suppressAutoFocusPauseRef = useRef(false)

  useEffect(() => {
    focusWithinRef.current = false
    if (!toast?.action || toast.autoFocus === false) return
    const btn = actionBtnRef.current
    if (!btn) return
    suppressAutoFocusPauseRef.current = true
    try {
      safeFocusEl(btn)
    } finally {
      suppressAutoFocusPauseRef.current = false
    }
  }, [toast?.at, toast?.action, toast?.autoFocus])

  if (!toast?.action) return null

  const resolvedExtendLabel = extendLabel || t('common.extendTime')
  const resolvedExtendAria = extendAriaLabel || t('common.extendTimeLabel')
  const resolvedCommitLabel = commitLabel || t('common.commitAction')
  const cls = ['toast', 'has-action', className].filter(Boolean).join(' ')

  const handleMouseEnter = () => {
    hoveringRef.current = true
    onPause?.()
  }

  const handleMouseLeave = () => {
    hoveringRef.current = false
    if (!focusWithinRef.current) onResume?.()
  }

  const handleFocus = () => {
    if (suppressAutoFocusPauseRef.current) {
      suppressAutoFocusPauseRef.current = false
      return
    }
    focusWithinRef.current = true
    onPause?.()
  }

  const handleBlur = (e) => {
    if (e.currentTarget && e.relatedTarget && typeof e.currentTarget.contains === 'function') {
      if (e.currentTarget.contains(e.relatedTarget)) return
    }
    const wasFocusPaused = focusWithinRef.current
    focusWithinRef.current = false
    if (wasFocusPaused && !hoveringRef.current) onResume?.()
  }

  const handleKeyDown = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      onCommit?.()
    }
  }

  return (
    <div
      className={cls}
      role="region"
      aria-label={toast.msg}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      onFocus={handleFocus}
      onBlur={handleBlur}
      onKeyDown={handleKeyDown}
    >
      <span className="toast-msg">{toast.msg}</span>
      <div className="toast-actions">
        <button
          ref={actionBtnRef}
          type="button"
          className="toast-action"
          onClick={() => onAction?.()}
        >
          {toast.action.label}
        </button>
        {!isManual && typeof onExtend === 'function' ? (
          <button
            type="button"
            className="toast-action toast-action-secondary"
            disabled={!canExtend}
            aria-label={resolvedExtendAria}
            onClick={() => onExtend()}
          >
            {resolvedExtendLabel}
          </button>
        ) : null}
        {isManual && typeof onCommit === 'function' ? (
          <button
            type="button"
            className="toast-action toast-action-secondary"
            onClick={() => onCommit()}
          >
            {resolvedCommitLabel}
          </button>
        ) : null}
      </div>
    </div>
  )
}

/**
 * バイト数・相対時刻・日時は `lib/format.js`（Intl 言語連動・SPEC §6）に移した。
 * 既存の import 元（20 箇所以上）を壊さないよう、ここから再エクスポートする。
 */
export { fmtBytes, relTime, fmtNumber, fmtDateTime, fmtTime, fmtDate } from '../lib/format.js'

