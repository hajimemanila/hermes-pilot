/**
 * 入力欄まわりの見た目（`ChatPane.jsx` から切り出し）。
 *
 * `ChatAttachRail` = 入力欄のすぐ上に出る添付レール、`ChatComposer` = ＋・本文・送信/停止。
 * 状態とハンドラは `useChatComposer.js` が持ち、ここは props で受け取って描くだけ。
 *
 * 設計: `docs/SPEC-COHERENCE-SWEEP-3.md` §3.3 / Batch CSW3-2（移動のみ）。
 * 2 つに分けているのは、1 カラム表示でレールが進行バー・チップ帯の**上**に来る
 * 現在の並び（`{attachNode}{jobBarNode}{specBannerNode}{actionBarNode}{composerNode}`）を
 * そのまま保つため。1 つの部品にまとめるとレールが入力欄の直下へ動いて見た目が変わる。
 */

import React, { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { FormField, Icon } from '../../components/Ui.jsx'
import { api } from '../../api.js'
import { t } from '../../i18n/lang.js'
import { haptic } from '../../lib/haptic.js'
import { shouldSendOnEnter } from '../../lib/composerKey.js'
import {
  applyFileMention,
  applySlashCommand,
  buildSlashCommands,
  detectComposerTrigger,
  filterSlashCommands,
  rankFileSuggestions,
} from '../../lib/composerAutocomplete.js'
import { fitComposer } from './ChatParts.jsx'
import { ComposerAutocomplete } from './ComposerAutocomplete.jsx'

const noopSubscribe = () => () => {}
const REPO_CACHE_TTL_MS = 15_000
const FILE_QUERY_DEBOUNCE_MS = 80

/** 添付レール（入力欄のすぐ上）。 */
export function ChatAttachRail({ attached, setAttached, objectUrlsRef }) {
  return (
    <>
      {attached.length ? (
        <div className="attach-rail">
          {attached.map((a) => (
            <div className={`attach-item${a.kind === 'image' ? ' img' : ''}`} key={a.id}>
              {a.kind === 'image' ? (
                <img src={a.preview} alt={a.name} />
              ) : (
                <span className="attach-file">
                  📎<span className="attach-file-name">{a.name}</span>
                </span>
              )}
              <button
                className="attach-x"
                aria-label={t('chat.removeAttachment')}
                onClick={() => {
                  if (a.preview) {
                    URL.revokeObjectURL(a.preview)
                    objectUrlsRef.current.delete(a.preview)
                  }
                  setAttached((prev) => prev.filter((x) => x.id !== a.id))
                }}
              >
                ×
              </button>
            </div>
          ))}
        </div>
      ) : null}
    </>
  )
}

/** 入力欄（読み取り専用のときは .composer-ro）。 */
export const ChatComposer = React.memo(function ChatComposer({
  readonly,
  streaming,
  text,
  getText,
  subscribeText,
  setText,
  attached,
  attachBusy,
  taRef,
  addFiles,
  send,
  onStop,
  onOpenAttachSheet,
  onOpenSnippetSheet,
  onOpenSeed,
  onNewChat,
  onRefresh,
  repo = null,
  snippets = [],
}) {
  const subscribedText = useSyncExternalStore(
    subscribeText ?? noopSubscribe,
    getText ?? (() => text ?? ''),
    getText ?? (() => text ?? ''),
  )
  const value = subscribeText && getText ? subscribedText : (text ?? '')

  const composerRef = useRef(null)
  const composingRef = useRef(false)
  const fileCacheRef = useRef(new Map())
  const fetchSeqRef = useRef(0)
  const listboxId = useId()

  const [trigger, setTrigger] = useState(null)
  const [dismissedKey, setDismissedKey] = useState(null)
  const [activeIndex, setActiveIndex] = useState(0)
  const [fileCandidates, setFileCandidates] = useState([])
  const [fileLoading, setFileLoading] = useState(false)

  const triggerKey = trigger ? `${trigger.kind}:${trigger.start}:${trigger.query}` : null
  const popoverOpen = Boolean(!readonly && trigger && triggerKey !== dismissedKey)
  const repoId = repo?.id ? String(repo.id) : ''
  const noRepo = Boolean(popoverOpen && trigger?.kind === 'file' && !repoId)

  const syncTriggerFromInput = useCallback((el, nextValue) => {
    if (composingRef.current) return
    const currentValue = nextValue ?? el?.value ?? ''
    const nextTrigger = detectComposerTrigger(currentValue, el?.selectionStart, el?.selectionEnd)
    setTrigger(nextTrigger)
    if (!nextTrigger) setDismissedKey(null)
  }, [])

  // Clear trigger when composer becomes readonly or value is cleared externally (e.g. after send)
  useEffect(() => {
    if (readonly || !value) {
      setTrigger(null)
      setDismissedKey(null)
    }
  }, [readonly, value])

  // Fetch repository files when @ trigger is active and a repository is bound
  useEffect(() => {
    if (!popoverOpen || trigger?.kind !== 'file' || !repoId) {
      setFileLoading(false)
      return undefined
    }
    const query = trigger.query ?? ''
    const cached = fileCacheRef.current.get(repoId)
    const cacheFresh = cached && Date.now() - cached.at < REPO_CACHE_TTL_MS
    if (cacheFresh && !cached.truncated) {
      setFileCandidates(cached.files)
      setFileLoading(false)
      return undefined
    }

    const seq = ++fetchSeqRef.current
    setFileLoading(true)
    const timer = setTimeout(async () => {
      try {
        const params = new URLSearchParams()
        if (query) params.set('q', query)
        params.set('limit', query ? '40' : '200')
        const res = await api(`/api/repos/${encodeURIComponent(repoId)}/files?${params.toString()}`)
        if (fetchSeqRef.current !== seq) return
        const files = Array.isArray(res?.files) ? res.files : []
        if (!query) {
          fileCacheRef.current.set(repoId, {
            at: Date.now(),
            files,
            truncated: Boolean(res?.truncated),
          })
        }
        setFileCandidates(files)
      } catch {
        if (fetchSeqRef.current !== seq) return
        setFileCandidates([])
      } finally {
        if (fetchSeqRef.current === seq) setFileLoading(false)
      }
    }, query ? FILE_QUERY_DEBOUNCE_MS : 0)

    return () => clearTimeout(timer)
  }, [popoverOpen, trigger?.kind, trigger?.query, repoId])

  const allCommands = useMemo(
    () => buildSlashCommands({ snippets, streaming, t }),
    [snippets, streaming],
  )

  const items = useMemo(() => {
    if (!popoverOpen || !trigger) return []
    if (trigger.kind === 'file') {
      if (!repoId) return []
      return rankFileSuggestions(fileCandidates, trigger.query, 12)
    }
    return filterSlashCommands(allCommands, trigger.query, 12)
  }, [popoverOpen, trigger, repoId, fileCandidates, allCommands])

  useEffect(() => {
    setActiveIndex(0)
  }, [trigger?.kind, trigger?.query, repoId])

  useEffect(() => {
    if (items.length > 0 && activeIndex >= items.length) {
      setActiveIndex(0)
    }
  }, [items.length, activeIndex])

  const focusAndPlaceCaret = useCallback(
    (selectionStart, selectionEnd) => {
      const apply = () => {
        const el = taRef?.current
        if (!el) return
        el.focus()
        try {
          el.setSelectionRange(selectionStart, selectionEnd)
        } catch {
          // ignore if selection API unavailable
        }
        el.style.height = 'auto'
        fitComposer(el)
      }
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(apply)
      else apply()
    },
    [taRef],
  )

  const selectItem = useCallback(
    (item) => {
      if (!item || !trigger) return
      haptic('tap')
      if (trigger.kind === 'file') {
        const { nextText, selectionStart, selectionEnd } = applyFileMention(value, trigger, item.path)
        setText(nextText)
        setTrigger(null)
        setDismissedKey(null)
        focusAndPlaceCaret(selectionStart, selectionEnd)
        return
      }

      const { nextText, selectionStart, selectionEnd, action } = applySlashCommand(value, trigger, item)
      setText(nextText)
      setTrigger(null)
      setDismissedKey(null)

      if (action === 'seed') {
        onOpenSeed?.()
        return
      }
      if (action === 'new') {
        onNewChat?.()
        return
      }
      if (action === 'attach') {
        onOpenAttachSheet?.()
        return
      }
      if (action === 'snippets') {
        onOpenSnippetSheet?.()
        return
      }
      if (action === 'refresh') {
        onRefresh?.()
        return
      }
      if (action === 'stop') {
        onStop?.()
        return
      }
      if (action === 'clear') {
        focusAndPlaceCaret(0, 0)
        return
      }
      focusAndPlaceCaret(selectionStart, selectionEnd)
    },
    [
      trigger,
      value,
      setText,
      focusAndPlaceCaret,
      onOpenSeed,
      onNewChat,
      onOpenAttachSheet,
      onOpenSnippetSheet,
      onRefresh,
      onStop,
    ],
  )

  const activeOptionId = popoverOpen && items.length > 0 ? `${listboxId}-opt-${activeIndex}` : undefined

  return (
    <>
      {readonly ? <div className="composer-ro">{t('chat.readonlyComposer')}</div> : null}
      <div ref={composerRef} className="composer" style={readonly ? { display: 'none' } : undefined}>
        <ComposerAutocomplete
          open={popoverOpen}
          listboxId={listboxId}
          anchorRef={composerRef}
          kind={trigger?.kind ?? 'file'}
          items={items}
          activeIndex={activeIndex}
          loading={fileLoading}
          noRepo={noRepo}
          repoLabel={repo?.label || repo?.id || ''}
          onSelect={selectItem}
          onHover={setActiveIndex}
        />
        <button
          className="plus"
          aria-label={t('chat.attachAria')}
          onClick={onOpenAttachSheet}
          disabled={streaming}
        >
          <span aria-hidden="true">+</span>
        </button>
        <FormField label={t('chat.composerLabel')} visuallyHiddenLabel>
          <textarea
            ref={taRef}
            rows={1}
            value={value}
            placeholder={t('chat.composerPlaceholder')}
            aria-autocomplete="list"
            aria-expanded={popoverOpen}
            aria-controls={popoverOpen && items.length > 0 ? listboxId : undefined}
            aria-activedescendant={activeOptionId}
            onCompositionStart={() => {
              composingRef.current = true
            }}
            onCompositionEnd={(e) => {
              composingRef.current = false
              syncTriggerFromInput(e.target, e.target.value)
            }}
            onChange={(e) => {
              const nextVal = e.target.value
              setText(nextVal)
              fitComposer(e.target)
              if (!composingRef.current && !e.nativeEvent?.isComposing) {
                syncTriggerFromInput(e.target, nextVal)
              }
            }}
            onSelect={(e) => {
              syncTriggerFromInput(e.target)
            }}
            onBlur={() => {
              setTrigger(null)
              setDismissedKey(null)
            }}
            onPaste={(e) => {
              const files = [...(e.clipboardData?.items ?? [])]
                .filter((i) => i.kind === 'file' && (i.type || '').startsWith('image/'))
                .map((i) => i.getAsFile())
                .filter(Boolean)
              if (!files.length) return
              e.preventDefault()
              addFiles(files)
            }}
            onKeyDown={(e) => {
              const composing = Boolean(e.nativeEvent?.isComposing || e.keyCode === 229 || composingRef.current)
              if (composing) return

              if (popoverOpen) {
                if (e.key === 'Escape') {
                  e.preventDefault()
                  setDismissedKey(triggerKey)
                  return
                }
                if (items.length > 0) {
                  if (e.key === 'ArrowDown') {
                    e.preventDefault()
                    setActiveIndex((prev) => (prev + 1) % items.length)
                    return
                  }
                  if (e.key === 'ArrowUp') {
                    e.preventDefault()
                    setActiveIndex((prev) => (prev - 1 + items.length) % items.length)
                    return
                  }
                  if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
                    e.preventDefault()
                    selectItem(items[activeIndex] ?? items[0])
                    return
                  }
                }
              }

              // Enter は改行。送信は丸ボタンと、物理キーボードの Shift+Enter だけ（レビュー enter-key-01）
              if (!shouldSendOnEnter({ key: e.key, shiftKey: e.shiftKey, isComposing: composing })) return
              e.preventDefault()
              setTrigger(null)
              setDismissedKey(null)
              send()
            }}
          />
        </FormField>
        {streaming ? (
          <button className="send stop" onClick={onStop} aria-label={t('chat.interrupt')}>
            <Icon name="stop" size={18} />
          </button>
        ) : (
          <button
            className="send"
            onClick={send}
            disabled={(!value.trim() && !attached.length) || attachBusy}
            aria-label={t('chat.sendAria')}
          >
            <Icon name="send" size={18} />
          </button>
        )}
      </div>
    </>
  )
})
