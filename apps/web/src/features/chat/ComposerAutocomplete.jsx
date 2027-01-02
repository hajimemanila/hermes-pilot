/**
 * チャット入力欄の直上に浮かぶ `@file` / `/` コマンド補完ポップオーバー。
 *
 * 2 カラム表示の `.chat-split-stack`（`overflow-y: auto`）やモバイルの仮想キーボード上でも
 * 切れないよう、`createPortal` + `position: fixed` で `.composer` の上端へアンカーし、
 * `window.visualViewport` に収まる高さ・横幅へクランプして描く。
 */

import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { t } from '../../i18n/lang.js'

const POPOVER_GAP = 6
const VIEWPORT_MARGIN = 8
const MAX_POPOVER_HEIGHT = 260
const MIN_POPOVER_HEIGHT = 96

function measurePopoverBox(anchorEl) {
  if (!anchorEl || typeof window === 'undefined') return null
  const rect = anchorEl.getBoundingClientRect()
  const vv = window.visualViewport
  const vpTop = vv ? vv.offsetTop : 0
  const vpLeft = vv ? vv.offsetLeft : 0
  const vpWidth = vv ? vv.width : window.innerWidth
  const vpHeight = vv ? vv.height : window.innerHeight

  const width = Math.min(Math.max(rect.width - 12, 220), vpWidth - VIEWPORT_MARGIN * 2)
  const rawLeft = rect.left + 6
  const maxLeft = vpLeft + vpWidth - width - VIEWPORT_MARGIN
  const left = Math.max(vpLeft + VIEWPORT_MARGIN, Math.min(rawLeft, maxLeft))

  const availableAbove = rect.top - vpTop - POPOVER_GAP - VIEWPORT_MARGIN
  const maxHeight = Math.max(MIN_POPOVER_HEIGHT, Math.min(MAX_POPOVER_HEIGHT, availableAbove))
  const bottom = Math.max(VIEWPORT_MARGIN, vpTop + vpHeight - rect.top + POPOVER_GAP)

  return { left, width, bottom, maxHeight }
}

export function ComposerAutocomplete({
  open,
  listboxId,
  anchorRef,
  kind,
  items,
  activeIndex,
  loading,
  noRepo,
  repoLabel,
  onSelect,
  onHover,
}) {
  const [box, setBox] = useState(null)
  const listRef = useRef(null)

  useLayoutEffect(() => {
    if (!open) {
      setBox(null)
      return undefined
    }
    const update = () => {
      const next = measurePopoverBox(anchorRef?.current)
      if (next) setBox(next)
    }
    update()
    const vv = typeof window !== 'undefined' ? window.visualViewport : null
    window.addEventListener('resize', update)
    window.addEventListener('scroll', update, true)
    vv?.addEventListener?.('resize', update)
    vv?.addEventListener?.('scroll', update)
    return () => {
      window.removeEventListener('resize', update)
      window.removeEventListener('scroll', update, true)
      vv?.removeEventListener?.('resize', update)
      vv?.removeEventListener?.('scroll', update)
    }
  }, [open, anchorRef, items.length, loading, noRepo])

  useEffect(() => {
    if (!open || !listRef.current) return
    const activeEl = listRef.current.querySelector('[aria-selected="true"]')
    if (activeEl && typeof activeEl.scrollIntoView === 'function') {
      activeEl.scrollIntoView({ block: 'nearest' })
    }
  }, [open, activeIndex])

  if (!open || typeof document === 'undefined' || !box) return null

  const headerLabel =
    kind === 'file'
      ? repoLabel
        ? t('chat.autocompleteFilesRepo', { repo: repoLabel })
        : t('chat.autocompleteFiles')
      : t('chat.autocompleteCommands')

  const node = (
    <div
      className="composer-ac"
      style={{
        left: `${box.left}px`,
        width: `${box.width}px`,
        bottom: `${box.bottom}px`,
        maxHeight: `${box.maxHeight}px`,
      }}
      onMouseDown={(e) => {
        // Keep focus on the textarea when tapping or clicking inside the popover
        e.preventDefault()
      }}
    >
      <div className="composer-ac-head">
        <span className="composer-ac-title">{headerLabel}</span>
        <span className="composer-ac-hint">{t('chat.autocompleteKeys')}</span>
      </div>
      {noRepo ? (
        <div className="composer-ac-empty" role="status">
          {t('chat.autocompleteNoRepo')}
        </div>
      ) : loading && items.length === 0 ? (
        <div className="composer-ac-empty" role="status">
          {t('chat.autocompleteLoading')}
        </div>
      ) : items.length === 0 ? (
        <div className="composer-ac-empty" role="status">
          {kind === 'file' ? t('chat.autocompleteNoFiles') : t('chat.autocompleteNoCommands')}
        </div>
      ) : (
        <div
          ref={listRef}
          id={listboxId}
          className="composer-ac-list"
          role="listbox"
          aria-label={headerLabel}
        >
          {items.map((item, idx) => {
            const selected = idx === activeIndex
            const optionId = `${listboxId}-opt-${idx}`
            return (
              <button
                key={item.id}
                id={optionId}
                type="button"
                role="option"
                aria-selected={selected}
                className={`composer-ac-item${selected ? ' active' : ''}`}
                onMouseEnter={() => onHover?.(idx)}
                onClick={() => onSelect?.(item)}
              >
                {kind === 'file' ? (
                  <>
                    <span className="composer-ac-main">
                      <span className="composer-ac-name">{item.name}</span>
                      {item.dir ? <span className="composer-ac-dir">{item.dir}</span> : null}
                    </span>
                  </>
                ) : (
                  <>
                    <span className="composer-ac-cmd-row">
                      <span className="composer-ac-cmd">{item.command}</span>
                      <span className="composer-ac-label">{item.label}</span>
                      {item.badge ? <span className="composer-ac-badge">{item.badge}</span> : null}
                    </span>
                    {item.description ? <span className="composer-ac-desc">{item.description}</span> : null}
                  </>
                )}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )

  return createPortal(node, document.body)
}
