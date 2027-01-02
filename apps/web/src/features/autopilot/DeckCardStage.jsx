import React, { useEffect, useId, useRef, useState } from 'react'
import { DisclosureButton, useRovingTablist } from '../../components/Ui.jsx'
import { MockCompareStage } from './MockCompareStage.jsx'

const STACK_BACK_REST_STYLE = Object.freeze({
  transform: 'scale(0.94) translate3d(0, 14px, 0)',
})

/**
 * デッキのステージ（スタック 3 枚 ＋ 前面カード）だけを持つ提示専用の葉。
 * 下部テキスト領域（`.ap-card-copy`）は独立縦スクロール＋可視スクロールノブを持ち、
 * 横スワイプと干渉せず快適に全文を読める（AP3-4）。
 */
export const DeckCardStage = React.memo(function DeckCardStage({
  thirdQuestion,
  nextOptionView,
  cardView,
  question,
  index,
  cards,
  optIndex,
  isDragging = false,
  swipeDirection = null,
  swipeStamp = null,
  initialStampOpacity = 0,
  frontCardRef,
  stackBackRef,
  stampRef,
  glowCls,
  flyCls,
  shotUrl,
  annotationsByVariant,
  liveSandbox,
  remixPending,
  remixBarId,
  onPointerDown,
  onPointerMove,
  onPointerEnd,
  onSelectOption,
  onPickVariant,
  onToggleSandbox,
  onToggleGacha,
  t,
}) {
  const copyRef = useRef(null)
  const copyId = useId()
  const [expanded, setExpanded] = useState(false)
  const [scrollState, setScrollState] = useState({ hasOverflow: false, thumbPct: 0, ratioPct: 40 })
  const variantTabs = useRovingTablist({
    items: question?.options || [],
    activeId: question?.options?.[optIndex]?.id ?? cardView?.option?.id ?? '',
    onSelect: (_id, nextIdx) => onPickVariant?.(nextIdx),
  })

  const syncScrollMetrics = () => {
    const el = copyRef.current
    if (!el) return
    const sh = el.scrollHeight
    const ch = el.clientHeight
    const maxScroll = Math.max(0, sh - ch)
    const hasOverflow = maxScroll > 2
    const ratioPct = sh > 0 ? Math.max(22, Math.min(85, Math.round((ch / sh) * 100))) : 100
    const thumbPct = maxScroll > 0 ? Math.round((el.scrollTop / maxScroll) * (100 - ratioPct)) : 0
    setScrollState({ hasOverflow, thumbPct, ratioPct })
  }

  useEffect(() => {
    setExpanded(false)
    if (copyRef.current) copyRef.current.scrollTop = 0
    const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(syncScrollMetrics) : 0
    return () => {
      if (raf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf)
    }
  }, [question?.key, optIndex])

  useEffect(() => {
    syncScrollMetrics()
  }, [expanded])

  return (
    <div className="ap-deck-stage">
      {thirdQuestion && (
        <div className="ap-card ap-stack-back ap-stack-3" aria-hidden="true" />
      )}
      {nextOptionView && (
        <div
          ref={stackBackRef}
          className="ap-card ap-stack-back ap-stack-2"
          style={STACK_BACK_REST_STYLE}
          aria-hidden="true"
        >
          <header className="ap-card-head">
            <span className="ap-opt-pill">{nextOptionView.option.id}</span>
            <span className="ap-card-topic">{nextOptionView.option.label}</span>
          </header>
        </div>
      )}

      <article
        ref={frontCardRef}
        className={`ap-card ap-card-front${isDragging ? ' dragging' : ''}${glowCls}${flyCls}`}
        tabIndex={-1}
        aria-label={t('autopilot.cardAria', {
          index: index + 1,
          total: cards.length,
          id: cardView.option.id,
          label: cardView.option.label || question.text,
        })}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
      >
        <div className="ap-card-glint" aria-hidden="true" />

        {swipeStamp && (
          <div
            ref={stampRef}
            className={`ap-stamp ap-stamp-${swipeDirection}`}
            style={{ opacity: initialStampOpacity }}
          >
            {swipeDirection === 'left' && !cardView.isLastOption
              ? `${t('autopilot.btn.nextOpt')} ${question.options[optIndex + 1]?.id || ''}`
              : swipeStamp}
          </div>
        )}

        <header className="ap-card-head">
          <span className="ap-card-counter">
            Q{index + 1} / {cards.length}
          </span>
          <div className="ap-variant-dots" role="tablist" aria-label={t('autopilot.variantAria')}>
            {question.options.map((opt, idx) => (
              <button
                key={opt.id}
                type="button"
                {...variantTabs.getTabProps(opt.id, idx, {
                  onKeyDown: (e) => e.stopPropagation(),
                })}
                className={`ap-var-pill${idx === optIndex ? ' active' : ''}`}
                onClick={(e) => {
                  e.stopPropagation()
                  onPickVariant(idx)
                }}
              >
                {opt.id}
              </button>
            ))}
          </div>
          {cardView.option.recommended && (
            <span className="ap-rec-badge">★ {t('review.recommended')}</span>
          )}
          <DisclosureButton
            expanded={Boolean(remixPending)}
            controls={remixPending ? remixBarId : undefined}
            className={`ap-gacha-btn${remixPending ? ' active' : ''}`}
            aria-label={t('autopilot.gacha.title')}
            title={t('autopilot.gacha.title')}
            onClick={(e) => {
              e.stopPropagation()
              onToggleGacha()
            }}
          >
            🎲
          </DisclosureButton>
        </header>

        <div className="ap-card-tabpanel" {...variantTabs.getPanelProps(cardView.option.id)}>
          <div className="ap-card-media">
            <MockCompareStage
              question={question}
              cardView={cardView}
              optIndex={optIndex}
              shotUrl={shotUrl}
              mockUrl={cardView.mockUrl}
              annotationCount={(() => {
                const ann = annotationsByVariant[`${question.key}:${cardView.option.id}`]
                if (!ann) return 0
                return Array.isArray(ann.marks) && ann.marks.length > 0 ? ann.marks.length : 1
              })()}
              onSelectOption={onSelectOption}
              onToggleSandbox={onToggleSandbox}
              liveSandbox={liveSandbox}
              t={t}
            />
          </div>

          <div className="ap-card-copy-wrap">
            <div
              ref={copyRef}
              id={copyId}
              className={`ap-card-copy${expanded ? ' expanded' : ''}`}
              tabIndex={0}
              role="region"
              aria-label={cardView.option.label ? `${cardView.option.id}: ${cardView.option.label}` : question.text}
              onScroll={syncScrollMetrics}
              onPointerDown={(e) => e.stopPropagation()}
            >
              <p className="ap-card-q-sub">{question.text}</p>
              <h2 className="ap-card-opt-hero">
                <span className="ap-opt-id-chip">{cardView.option.id}</span>
                <span>{cardView.option.label}</span>
              </h2>
              {cardView.option.detail && <p className="ap-card-opt-detail">{cardView.option.detail}</p>}
            </div>

            {scrollState.hasOverflow && (
              <div
                className="ap-copy-scrollbar"
                aria-hidden="true"
                onClick={(e) => {
                  e.stopPropagation()
                  const el = copyRef.current
                  if (!el) return
                  const rect = e.currentTarget.getBoundingClientRect()
                  const ratio = rect.height > 0 ? Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height)) : 0
                  el.scrollTop = ratio * Math.max(0, el.scrollHeight - el.clientHeight)
                }}
              >
                <span
                  className="ap-copy-thumb"
                  style={{ top: `${scrollState.thumbPct}%`, height: `${scrollState.ratioPct}%` }}
                />
              </div>
            )}

            {(scrollState.hasOverflow || expanded) && (
              <DisclosureButton
                expanded={expanded}
                controls={copyId}
                className="ap-copy-more-btn"
                onClick={(e) => {
                  e.stopPropagation()
                  setExpanded((v) => !v)
                }}
              >
                {expanded ? t('autopilot.copy.less') : t('autopilot.copy.more')}
              </DisclosureButton>
            )}
          </div>
        </div>
      </article>
    </div>
  )
})
