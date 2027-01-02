import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { api } from '../../api.js'
import { useAnnounce } from '../../components/Ui.jsx'
import { useI18n } from '../../i18n/index.js'
import {
  buildRemixPayload,
  classifySwipe,
  createRemixPending,
  createUndoEntry,
  currentOptionCard,
  isInEdgeDeadZone,
  isUndoActive,
  resolveOptionSwipe,
} from '../../lib/autopilotDeck.js'
import { haptic } from '../../lib/haptic.js'
import { celebrate, celebrateAction, getActiveVibe } from '../../lib/vibe.js'
import { AnnotationEditor } from '../AnnotationEditor.jsx'
import { DeckActionBar } from './DeckActionBar.jsx'
import { DeckCardStage } from './DeckCardStage.jsx'
import { DeckRemixBar } from './DeckRemixBar.jsx'

const FLY_MS = 220
const STACK_BACK_REST_TRANSFORM = 'scale(0.94) translate3d(0, 14px, 0)'
const EMPTY_SWIPE = Object.freeze({ direction: null, stamp: null, progress: 0, committed: false })
const EMPTY_SWIPE_META = Object.freeze({ direction: null, stamp: null })

/**
 * Autopilot Option-Cycle スワイプデッキ（1 選択肢 = 1 カード / 3 枚スタック物理 / きらめき）。
 */
export function AutopilotDeck({
  cards = [],
  onCommitAction,
  onRemixCard,
  onSaveMemo,
  onUndoAction,
  pendingSubmitCount = 0,
  submitting = false,
  onSubmitPending,
  notify,
}) {
  const { t } = useI18n()
  const announce = useAnnounce()
  const remixBarId = useId()
  const [index, setIndex] = useState(0)
  const [optIndex, setOptIndex] = useState(0)
  const [isDragging, setIsDragging] = useState(false)
  const [swipeMeta, setSwipeMeta] = useState(EMPTY_SWIPE_META)
  const [flying, setFlying] = useState(null)
  const [undo, setUndo] = useState(null)
  const [remixPending, setRemixPending] = useState(null)
  const [remixNoteMode, setRemixNoteMode] = useState(false)
  const [remixNoteText, setRemixNoteText] = useState('')
  const [annotating, setAnnotating] = useState(null)
  const [liveSandbox, setLiveSandbox] = useState(false)
  const [annotationsByVariant, setAnnotationsByVariant] = useState({})
  const [gachaCountByCard, setGachaCountByCard] = useState({})
  const gestureRef = useRef({
    active: false,
    locked: null,
    detentDir: null,
    swipeDir: null,
    swipeStamp: null,
    startX: 0,
    startY: 0,
    pointerId: null,
  })
  const dragRef = useRef({ active: false, dx: 0, dy: 0, gx: 50, gy: 35, swipe: EMPTY_SWIPE })
  const rafIdRef = useRef(null)
  const frontCardRef = useRef(null)
  const remixBarRef = useRef(null)
  const emptyStateRef = useRef(null)
  const submitBtnRef = useRef(null)
  const pendingFocusRef = useRef(null)
  const pendingOptIndexRef = useRef(null)
  const stackBackRef = useRef(null)
  const stampRef = useRef(null)
  const flyTimerRef = useRef(null)
  const prevKeysRef = useRef(cards.map((c) => c.key))
  const committedKeysRef = useRef(new Set())

  let effectiveIndex = index
  if (effectiveIndex >= cards.length && cards.length > 0) {
    const firstUncommitted = cards.findIndex((c) => !committedKeysRef.current.has(c.key))
    if (firstUncommitted >= 0) effectiveIndex = firstUncommitted
  }

  const question = cards[effectiveIndex] || null
  const cardView = useMemo(() => currentOptionCard(question, optIndex), [question, optIndex])
  const nextQuestion = !cardView?.isLastOption ? question : cards[effectiveIndex + 1] || null
  const nextOptionIdx = !cardView?.isLastOption ? optIndex + 1 : 0
  const nextOptionView = useMemo(
    () => (nextQuestion ? currentOptionCard(nextQuestion, nextOptionIdx) : null),
    [nextQuestion, nextOptionIdx],
  )
  const thirdQuestion = cards[effectiveIndex + (!cardView?.isLastOption ? 1 : 2)] || null

  const applyDragStyles = useCallback(() => {
    const d = dragRef.current
    const front = frontCardRef.current
    if (front) {
      front.style.setProperty('--ap-glint-x', `${d.gx}%`)
      front.style.setProperty('--ap-glint-y', `${d.gy}%`)
      if (d.active) {
        const rotDeg = Math.max(-14, Math.min(14, d.dx / 16))
        front.style.transform = `translate3d(${d.dx}px, ${d.dy}px, 0) rotate(${rotDeg}deg)`
      } else {
        front.style.transform = ''
      }
    }
    const stackBack = stackBackRef.current
    if (stackBack) {
      const stackLift = d.active ? Math.min(1, Math.hypot(d.dx, d.dy) / 90) : 0
      stackBack.style.transform = `scale(${0.94 + stackLift * 0.04}) translate3d(0, ${14 - stackLift * 10}px, 0)`
    }
    const stamp = stampRef.current
    if (stamp && d.swipe?.stamp) {
      stamp.style.opacity = String(Math.min(1, 0.3 + d.swipe.progress * 0.7))
    }
  }, [])

  const cancelDragFrame = useCallback(() => {
    if (rafIdRef.current !== null) {
      if (typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafIdRef.current)
      }
      rafIdRef.current = null
    }
  }, [])

  const clearDragStyles = useCallback(() => {
    cancelDragFrame()
    dragRef.current = { active: false, dx: 0, dy: 0, gx: 50, gy: 35, swipe: EMPTY_SWIPE }
    const front = frontCardRef.current
    if (front) {
      front.style.transform = ''
      front.style.removeProperty('--ap-glint-x')
      front.style.removeProperty('--ap-glint-y')
    }
    const stackBack = stackBackRef.current
    if (stackBack) {
      stackBack.style.transform = STACK_BACK_REST_TRANSFORM
    }
    const stamp = stampRef.current
    if (stamp) {
      stamp.style.opacity = ''
    }
  }, [cancelDragFrame])

  const scheduleDragFrame = useCallback(() => {
    if (rafIdRef.current !== null) return
    if (typeof requestAnimationFrame === 'function') {
      rafIdRef.current = requestAnimationFrame(() => {
        rafIdRef.current = null
        applyDragStyles()
      })
    } else {
      applyDragStyles()
    }
  }, [applyDragStyles])

  useEffect(() => {
    const nextKeys = cards.map((c) => c.key)
    const nextKeySet = new Set(nextKeys)
    for (const k of [...committedKeysRef.current]) {
      if (!nextKeySet.has(k)) committedKeysRef.current.delete(k)
    }
    setUndo((cur) => (cur && !nextKeySet.has(cur.cardKey) ? null : cur))
    const prevKey = prevKeysRef.current[index]
    if (prevKey && nextKeySet.has(prevKey)) {
      const movedTo = nextKeys.indexOf(prevKey)
      if (movedTo !== index) setIndex(movedTo)
    } else if (nextKeys.length > 0) {
      const firstUncommitted = cards.findIndex((c) => !committedKeysRef.current.has(c.key))
      if (firstUncommitted >= 0) {
        if (firstUncommitted !== index) setIndex(firstUncommitted)
      } else if (index < nextKeys.length) {
        setIndex(nextKeys.length)
      }
    } else if (index !== 0) {
      setIndex(0)
    }
    prevKeysRef.current = nextKeys
  }, [cards, index])

  useEffect(() => {
    if (pendingOptIndexRef.current !== null) {
      setOptIndex(pendingOptIndexRef.current)
      pendingOptIndexRef.current = null
      return
    }
    setOptIndex(0)
  }, [question?.key])

  useEffect(() => {
    setLiveSandbox(false)
  }, [question?.key, optIndex])

  useEffect(() => () => {
    if (flyTimerRef.current) clearTimeout(flyTimerRef.current)
    clearDragStyles()
  }, [clearDragStyles])

  useEffect(() => {
    const target = pendingFocusRef.current
    if (!target) return
    if (target === 'card' && frontCardRef.current) {
      pendingFocusRef.current = null
      frontCardRef.current.focus?.({ preventScroll: true })
      return
    }
    if (target === 'remix' && remixBarRef.current) {
      pendingFocusRef.current = null
      const firstControl = remixBarRef.current.querySelector?.('button:not([disabled]), input:not([disabled])')
      ;(firstControl || remixBarRef.current).focus?.({ preventScroll: true })
      return
    }
    if (target === 'empty') {
      if (submitBtnRef.current) {
        pendingFocusRef.current = null
        submitBtnRef.current.focus?.({ preventScroll: true })
        return
      }
      if (emptyStateRef.current) {
        pendingFocusRef.current = null
        emptyStateRef.current.focus?.({ preventScroll: true })
      }
    }
  }, [question?.key, optIndex, remixPending, cardView, pendingSubmitCount])

  useEffect(() => {
    if (!undo || !Number.isFinite(undo.expiresAt)) return undefined
    const ms = Math.max(0, undo.expiresAt - Date.now())
    const id = setTimeout(() => setUndo(null), ms)
    return () => clearTimeout(id)
  }, [undo])

  const sendRemix = useCallback(async (targetCard, reason, hint = '', stylePreset = null) => {
    setUndo(null)
    setRemixPending(null)
    setRemixNoteMode(false)
    setRemixNoteText('')
    const payload = buildRemixPayload(targetCard, reason, hint, stylePreset)
    if (onRemixCard) {
      await onRemixCard(targetCard, payload)
      return
    }
    if (targetCard?.taskId) {
      await api(`/api/review/${encodeURIComponent(targetCard.taskId)}/remix`, {
        method: 'POST',
        body: payload,
      })
    }
  }, [onRemixCard])

  useEffect(() => {
    if (!remixPending || remixNoteMode || !remixPending.autoFire || !Number.isFinite(remixPending.expiresAt)) return undefined
    const ms = Math.max(0, remixPending.expiresAt - Date.now())
    const id = setTimeout(() => {
      sendRemix(remixPending.card, 'alternative', '')
    }, ms)
    return () => clearTimeout(id)
  }, [remixPending, remixNoteMode, sendRemix])

  const shotUrlFor = (shot, taskId) =>
    shot && taskId ? `/api/review/${encodeURIComponent(taskId)}/thumb/${shot}` : null

  const announceCardTransition = useCallback(
    (actionName, nextCardIndex) => {
      const actionMsg = actionName ? t('autopilot.undoPrompt', { action: actionName.toUpperCase() }) : ''
      const nextCard = cards[nextCardIndex] || null
      if (nextCard) {
        const nextOpt = nextCard.options?.[0]
        const cardMsg = t('autopilot.announce.nextCard', {
          index: nextCardIndex + 1,
          total: cards.length,
          id: nextOpt?.id || '',
          label: nextOpt?.label || nextCard.text || '',
        })
        announce(actionMsg ? `${actionMsg}. ${cardMsg}` : cardMsg)
        return true
      }
      const emptyMsg = onSubmitPending ? t('autopilot.announce.readyToSubmit') : t('autopilot.announce.deckEmpty')
      announce(actionMsg ? `${actionMsg}. ${emptyMsg}` : emptyMsg)
      return false
    },
    [announce, cards, onSubmitPending, t],
  )

  const applyOutcome = useCallback((direction, rect) => {
    if (!question || !cardView) return
    const res = resolveOptionSwipe(question, optIndex, direction)
    if (!res) return

    if (res.type === 'annotate') {
      haptic('action')
      setAnnotating({ question, option: cardView.option, shot: cardView.shot })
      return
    }

    if (flyTimerRef.current) {
      clearTimeout(flyTimerRef.current)
      flyTimerRef.current = null
    }

    if (res.type === 'next-option') {
      haptic('tap')
      setFlying('left')
      flyTimerRef.current = setTimeout(() => {
        flyTimerRef.current = null
        setFlying(null)
        pendingFocusRef.current = 'card'
        setOptIndex(res.nextOptionIndex)
        const nextOpt = question.options?.[res.nextOptionIndex]
        if (nextOpt) {
          announce(
            t('autopilot.announce.option', {
              index: effectiveIndex + 1,
              total: cards.length,
              id: nextOpt.id,
              label: nextOpt.label || question.text,
            }),
          )
        }
      }, FLY_MS)
      return
    }

    if (res.type === 'remix-chips') {
      haptic('action')
      setFlying('left')
      flyTimerRef.current = setTimeout(() => {
        flyTimerRef.current = null
        setFlying(null)
        pendingFocusRef.current = 'remix'
        setRemixPending(createRemixPending(question, Date.now(), 60_000, false))
        setRemixNoteMode(false)
        setRemixNoteText('')
        announce(t('autopilot.announce.remixOpened'))
      }, FLY_MS)
      return
    }

    if (res.type === 'hold') {
      haptic('action')
      setUndo(null)
      setFlying('down')
      flyTimerRef.current = setTimeout(() => {
        flyTimerRef.current = null
        setFlying(null)
        committedKeysRef.current.add(question.key)
        if (res.outcome.kind === 'memo') onSaveMemo?.(res.outcome.memoText, question)
        setUndo(createUndoEntry(question, 'hold', Date.now(), null, optIndex))
        const nextIdx = effectiveIndex + 1
        const hasNext = announceCardTransition('hold', nextIdx)
        pendingFocusRef.current = hasNext ? 'card' : 'empty'
        setIndex((i) => i + 1)
        setOptIndex(0)
        onCommitAction?.(question, 'hold', res.outcome)
      }, FLY_MS)
      return
    }

    // 右スワイプ（採用）
    const activeVariantKey = `${question.key}:${res.choice}`
    const savedAnnotation = annotationsByVariant[activeVariantKey] || null
    haptic('success')
    celebrateAction('approve', {
      x: rect ? Math.round(rect.left + rect.width / 2) : null,
      y: rect ? Math.round(rect.top + rect.height / 2) : null,
      sfx: true,
    })
    setUndo(null)
    setFlying('right')
    flyTimerRef.current = setTimeout(() => {
      flyTimerRef.current = null
      setFlying(null)
      committedKeysRef.current.add(question.key)
      setUndo(createUndoEntry(question, 'go', Date.now(), null, optIndex))
      const nextIdx = effectiveIndex + 1
      const hasNext = announceCardTransition('go', nextIdx)
      pendingFocusRef.current = hasNext ? 'card' : 'empty'
      setIndex((i) => i + 1)
      setOptIndex(0)
      onCommitAction?.(question, savedAnnotation ? 'annotate' : 'go', {
        choice: res.choice,
        shot: cardView.shot,
        ...(savedAnnotation ? { annotation: savedAnnotation } : {}),
      })
    }, FLY_MS)
  }, [announce, announceCardTransition, annotationsByVariant, cardView, cards.length, effectiveIndex, onCommitAction, onSaveMemo, optIndex, question, t])

  const handlePointerDown = useCallback((e) => {
    if (!cardView || flying || e.button > 0) return
    if (e.target?.closest?.('button, a, input, textarea, iframe, .ap-sandbox-active, .ap-stage-ctl, .ap-card-copy')) return
    if (isInEdgeDeadZone(e.clientX, typeof window !== 'undefined' ? window.innerWidth : 0)) return
    gestureRef.current = {
      active: true,
      locked: null,
      detentDir: null,
      swipeDir: null,
      swipeStamp: null,
      startX: e.clientX,
      startY: e.clientY,
      pointerId: e.pointerId,
    }
  }, [cardView, flying])

  const handlePointerMove = useCallback((e) => {
    const g = gestureRef.current
    if (!g.active || g.pointerId !== e.pointerId) return
    const dx = e.clientX - g.startX
    const dy = e.clientY - g.startY
    if (!g.locked) {
      if (Math.hypot(dx, dy) < 10) return
      if (Math.abs(dy) >= Math.abs(dx)) {
        g.active = false
        g.locked = 'v'
        return
      }
      g.locked = 'h'
      e.currentTarget?.setPointerCapture?.(e.pointerId)
      setIsDragging(true)
    }
    const liveSwipe = classifySwipe(dx, 0, undefined, { horizontalOnly: true })
    if (liveSwipe.committed && liveSwipe.direction) {
      if (g.detentDir !== liveSwipe.direction) {
        g.detentDir = liveSwipe.direction
        haptic('tap')
        if (getActiveVibe() === 'dopamine') {
          const rect = e.currentTarget?.getBoundingClientRect?.()
          celebrate('spark', {
            x: rect ? Math.round(liveSwipe.direction === 'right' ? rect.right - 14 : rect.left + 14) : null,
            y: rect ? Math.round(rect.top + rect.height * 0.42) : null,
            sound: false,
          })
        }
      }
    } else if (g.detentDir !== null) {
      g.detentDir = null
    }
    const gx = Math.max(10, Math.min(90, Math.round(50 + dx / 5)))
    dragRef.current = { active: true, dx, dy: 0, gx, gy: 35, swipe: liveSwipe }
    if (g.swipeDir !== liveSwipe.direction || g.swipeStamp !== liveSwipe.stamp) {
      g.swipeDir = liveSwipe.direction
      g.swipeStamp = liveSwipe.stamp
      setSwipeMeta(
        liveSwipe.direction || liveSwipe.stamp
          ? { direction: liveSwipe.direction, stamp: liveSwipe.stamp }
          : EMPTY_SWIPE_META,
      )
    }
    scheduleDragFrame()
  }, [scheduleDragFrame])

  const handlePointerEnd = useCallback((e) => {
    const g = gestureRef.current
    if (g.pointerId !== e.pointerId) return
    const wasHorizontal = g.active && g.locked === 'h'
    g.active = false
    g.locked = null
    g.detentDir = null
    g.swipeDir = null
    g.swipeStamp = null
    if (!wasHorizontal) return
    const finalSwipe = classifySwipe(e.clientX - g.startX, e.clientY - g.startY, undefined, { horizontalOnly: true })
    const rect = e.currentTarget?.getBoundingClientRect?.()
    clearDragStyles()
    setIsDragging(false)
    setSwipeMeta(EMPTY_SWIPE_META)
    if (e.type !== 'pointercancel' && finalSwipe.committed && finalSwipe.direction) {
      applyOutcome(finalSwipe.direction, rect)
    }
  }, [applyOutcome, clearDragStyles])

  const handleUndo = useCallback(() => {
    if (!isUndoActive(undo)) {
      setUndo(null)
      return
    }
    haptic('tap')
    const prev = undo
    setUndo(null)
    if (prev?.cardKey) committedKeysRef.current.delete(prev.cardKey)
    const foundIdx = prev?.cardKey ? cards.findIndex((c) => c.key === prev.cardKey) : -1
    const restoredIdx = foundIdx >= 0 ? foundIdx : Math.max(0, effectiveIndex - 1)
    const restoredOptIdx = prev.prevOptionIndex || 0
    const restoredCard = cards[restoredIdx] || null
    const restoredOpt = restoredCard?.options?.[restoredOptIdx] || restoredCard?.options?.[0] || null
    pendingFocusRef.current = 'card'
    pendingOptIndexRef.current = restoredOptIdx
    setIndex(restoredIdx)
    setOptIndex(restoredOptIdx)
    if (restoredCard) {
      announce(
        t('autopilot.announce.undone', {
          index: restoredIdx + 1,
          total: cards.length,
          id: restoredOpt?.id || '',
          label: restoredOpt?.label || restoredCard.text || '',
        }),
      )
    }
    onUndoAction?.(prev)
  }, [announce, cards, effectiveIndex, onUndoAction, t, undo])

  const handleDismissUndo = useCallback(() => {
    haptic('tap')
    setUndo(null)
  }, [])

  const handleConfirmSubmit = useCallback(() => {
    haptic('success')
    setUndo(null)
    onSubmitPending?.()
  }, [onSubmitPending])

  const handlePickVariant = useCallback((idx) => {
    haptic('tap')
    setOptIndex(idx)
  }, [])

  const handleToggleSandbox = useCallback(() => {
    setLiveSandbox((v) => !v)
  }, [])

  const handleToggleGacha = useCallback(() => {
    if (!question) return
    haptic('tap')
    setRemixNoteMode(false)
    setRemixPending((cur) =>
      cur && cur.cardKey === question.key ? null : createRemixPending(question, Date.now(), 60_000, false),
    )
  }, [question])

  const handleBackToFirst = useCallback(() => {
    haptic('tap')
    setRemixPending(null)
    pendingFocusRef.current = 'card'
    setOptIndex(0)
    const firstOpt = question?.options?.[0]
    if (firstOpt) {
      announce(
        t('autopilot.announce.option', {
          index: effectiveIndex + 1,
          total: cards.length,
          id: firstOpt.id,
          label: firstOpt.label || question.text,
        }),
      )
    }
  }, [announce, cards.length, effectiveIndex, question, t])

  const handleRemixChip = useCallback((chipId) => {
    if (chipId === 'note') setRemixNoteMode(true)
    else if (remixPending?.card) sendRemix(remixPending.card, chipId, '')
  }, [remixPending, sendRemix])

  const handleSubmitRemixNote = useCallback((text) => {
    if (remixPending?.card) sendRemix(remixPending.card, 'note', text)
  }, [remixPending, sendRemix])

  const handleRollStyle = useCallback((presetId) => {
    if (!remixPending?.card) return
    const key = remixPending.card.key
    setGachaCountByCard((prev) => ({ ...prev, [key]: (prev[key] || 0) + 1 }))
    sendRemix(remixPending.card, 'style_gacha', presetId, presetId)
  }, [remixPending, sendRemix])

  // 葉（DeckActionBar）へ渡す訳文。i18n キーは親に残す（SPEC §3.2）。
  const actionLabels = useMemo(() => ({
    aria: t('autopilot.actionsAria'),
    remix: t('autopilot.btn.remix'),
    nextOpt: t('autopilot.btn.nextOpt'),
    hold: t('autopilot.btn.hold'),
    annotate: t('autopilot.btn.annotate'),
    go: t('autopilot.btn.go'),
  }), [t])

  const undoActive = isUndoActive(undo)
  const undoLabel = undoActive ? t('autopilot.undoPrompt', { action: undo.action.toUpperCase() }) : ''

  if (!cardView) {
    if (pendingSubmitCount > 0 && onSubmitPending) {
      return (
        <section
          ref={emptyStateRef}
          tabIndex={-1}
          className="ap-stage-panel ap-live-studio"
          aria-label={t('autopilot.submit.aria')}
        >
          <div className="ap-studio-card ap-submit-card">
            <h2 className="ap-submit-title">{t('autopilot.submit.title')}</h2>
            <p className="ap-submit-summary">
              {t('autopilot.submit.summary', { count: pendingSubmitCount })}
            </p>
            <button
              ref={submitBtnRef}
              type="button"
              className="ap-submit-btn"
              disabled={submitting}
              onClick={handleConfirmSubmit}
            >
              {submitting ? t('autopilot.submit.sending') : t('autopilot.submit.btn')}
            </button>
          </div>
          {undoActive && (
            <div className="ap-undo-pill">
              <span className="ap-undo-label">{undoLabel}</span>
              <button type="button" className="ap-undo-btn" onClick={handleUndo}>
                {t('autopilot.undo')}
              </button>
              <button
                type="button"
                className="ap-undo-dismiss"
                onClick={handleDismissUndo}
                aria-label={t('autopilot.undoDismiss')}
              >
                <span aria-hidden="true">✕</span>
              </button>
            </div>
          )}
        </section>
      )
    }
    return (
      <section
        ref={emptyStateRef}
        tabIndex={-1}
        className="ap-stage-panel ap-live-studio"
        aria-label={t('autopilot.live.aria')}
      >
        <div className="ap-studio-card">
          <header className="ap-studio-head">
            <span className="ap-live-pill">
              <span className="ap-live-dot" aria-hidden="true" />
              {t('autopilot.live.badge')}
            </span>
          </header>
          <div className="ap-ticker-compact">
            <span className="ap-ticker-text">{t('autopilot.live.actWorking')}</span>
          </div>
        </div>
        {undoActive && (
          <div className="ap-undo-pill">
            <span className="ap-undo-label">{undoLabel}</span>
            <button type="button" className="ap-undo-btn" onClick={handleUndo}>
              {t('autopilot.undo')}
            </button>
            <button
              type="button"
              className="ap-undo-dismiss"
              onClick={handleDismissUndo}
              aria-label={t('autopilot.undoDismiss')}
            >
              <span aria-hidden="true">✕</span>
            </button>
          </div>
        )}
      </section>
    )
  }

  const glowCls = swipeMeta.direction ? ` glow-${swipeMeta.direction}` : ''
  const flyCls = flying ? ` fly-${flying}` : ''
  const initialStampOpacity = swipeMeta.stamp
    ? Math.min(1, 0.3 + (dragRef.current.swipe?.progress || 0) * 0.7)
    : 0
  const shotUrl = shotUrlFor(cardView.shot, question.taskId)

  return (
    <section className="ap-deck-shell" aria-label={t('autopilot.deckAria')}>
      <DeckCardStage
        thirdQuestion={thirdQuestion}
        nextOptionView={nextOptionView}
        cardView={cardView}
        question={question}
        index={effectiveIndex}
        cards={cards}
        optIndex={optIndex}
        isDragging={isDragging}
        swipeDirection={swipeMeta.direction}
        swipeStamp={swipeMeta.stamp}
        initialStampOpacity={initialStampOpacity}
        frontCardRef={frontCardRef}
        stackBackRef={stackBackRef}
        stampRef={stampRef}
        glowCls={glowCls}
        flyCls={flyCls}
        shotUrl={shotUrl}
        annotationsByVariant={annotationsByVariant}
        liveSandbox={liveSandbox}
        remixPending={remixPending}
        remixBarId={remixBarId}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerEnd={handlePointerEnd}
        onSelectOption={setOptIndex}
        onPickVariant={handlePickVariant}
        onToggleSandbox={handleToggleSandbox}
        onToggleGacha={handleToggleGacha}
        t={t}
      />

      <DeckRemixBar
        id={remixBarId}
        barRef={remixBarRef}
        pending={remixPending}
        noteMode={remixNoteMode}
        noteText={remixNoteText}
        onNoteText={setRemixNoteText}
        onBackToFirst={handleBackToFirst}
        onChip={handleRemixChip}
        onSubmitNote={handleSubmitRemixNote}
        onRollStyle={handleRollStyle}
        gachaCount={gachaCountByCard[remixPending?.card?.key] || 0}
        t={t}
      />

      <DeckActionBar
        undo={undoActive ? undo : null}
        undoLabel={undoLabel}
        undoActionLabel={t('autopilot.undo')}
        undoDismissLabel={t('autopilot.undoDismiss')}
        isLastOption={cardView.isLastOption}
        labels={actionLabels}
        onOutcome={applyOutcome}
        onUndo={handleUndo}
        onDismissUndo={handleDismissUndo}
      />

      {annotating && (
        <AnnotationEditor
          item={{ id: annotating.question.taskId, title: annotating.option?.label || annotating.question.text }}
          imageSrc={shotUrlFor(annotating.shot, annotating.question.taskId)}
          onClose={() => setAnnotating(null)}
          onCollectAnnotation={(ann) => {
            const target = annotating
            const variantKey = `${target.question.key}:${target.option?.id || 'A'}`
            committedKeysRef.current.add(target.question.key)
            setAnnotationsByVariant((prev) => ({ ...prev, [variantKey]: ann }))
            setAnnotating(null)
            celebrateAction('approve', { sfx: true })
            setUndo(createUndoEntry(target.question, 'annotate', Date.now(), null, optIndex))
            const nextIdx = effectiveIndex + 1
            const hasNext = announceCardTransition('annotate', nextIdx)
            pendingFocusRef.current = hasNext ? 'card' : 'empty'
            setIndex((i) => i + 1)
            setOptIndex(0)
            onCommitAction?.(target.question, 'annotate', {
              choice: target.option?.id,
              shot: target.shot,
              annotation: ann,
            })
          }}
          notify={notify}
        />
      )}
    </section>
  )
}
