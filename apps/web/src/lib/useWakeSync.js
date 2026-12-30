/**
 * `HM_EVENTS.WAKE_SYNC`（復帰・可視化・回線回復・手動再試行の合図）を購読する共通フック。
 *
 * 最新のハンドラを ref に保持し、リスナーの張り直し無しで再取得を走らせる。
 */
import { useEffect, useRef } from 'react'
import { HM_EVENTS, onHmEvent } from '../contracts/events.js'

/**
 * `HM_EVENTS.WAKE_SYNC` のアクティブ制御・遅延キャッチアップを担う純粋コントローラ。
 *
 * - `active === true`: `WAKE_SYNC` 受信時に即座に `handler` を実行する。
 * - `active === false`: 保留フラグだけ立て、次に `active` が `true` になった時点で 1 回だけ実行する。
 *
 * @param {() => void} handler
 * @param {{ active?: boolean }} [options]
 */
export function createWakeSyncController(handler, options) {
  let currentHandler = handler
  let isActive = options?.active ?? true
  let pending = false

  function trigger() {
    if (isActive) {
      pending = false
      currentHandler?.()
    } else {
      pending = true
    }
  }

  function setHandler(nextHandler) {
    currentHandler = nextHandler
  }

  function setActive(nextActive) {
    const next = Boolean(nextActive)
    const wasActive = isActive
    isActive = next
    if (isActive && !wasActive && pending) {
      pending = false
      currentHandler?.()
    }
  }

  function subscribe() {
    return onHmEvent(HM_EVENTS.WAKE_SYNC, trigger)
  }

  return {
    trigger,
    setHandler,
    setActive,
    subscribe,
    isPending: () => pending,
  }
}

/**
 * @param {() => void} handler `HM_EVENTS.WAKE_SYNC` 受信時に呼ぶ関数
 * @param {{ active?: boolean }} [options] `active` が `false` の間は実行を保留し、再表示時に 1 回だけ実行する
 */
export function useWakeSync(handler, options) {
  const active = options?.active ?? true
  const ctrlRef = useRef(null)
  if (!ctrlRef.current) {
    ctrlRef.current = createWakeSyncController(handler, { active })
  }
  ctrlRef.current.setHandler(handler)

  useEffect(() => ctrlRef.current.subscribe(), [])
  useEffect(() => {
    ctrlRef.current.setActive(active)
  }, [active])
}
