/**
 * i18n の React 層（SPEC §6）。`main.jsx` で `<App>` を包む。
 *
 * - `I18nProvider`: 言語状態（`Auto / English / 日本語`）を持ち、`<html lang>` と
 *   `HM_STORAGE.LANG`（`contracts/storage.js`）を同期する
 * - `useI18n()`: `{ lang, pref, setPref, t, locale }` を返す
 * - `t()` を直接 import しても現在の言語で訳せる（フックの外・イベントハンドラ用）
 *
 * JSX を使わない（ビルド対象の拡張子を `.js` に固定するため `createElement`）。
 */

import { createContext, createElement, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import {
  DEFAULT_LANG,
  STORAGE_KEY,
  detectLang,
  ensureLangLoaded,
  getLang,
  isLangLoaded,
  normalizePref,
  onLangChange,
  readStoredPref,
  setLang as setActiveLang,
  t as translateCurrent,
  translate,
} from './lang.js'
import { HM_EVENTS, emitHmEvent } from '../contracts/events.js'

const I18nContext = createContext(null)

/** `localStorage` へ保存する（失敗は無視）。 */
function writeStoredPref(pref) {
  try {
    localStorage.setItem(STORAGE_KEY, pref)
  } catch {
    /* プライベートモード等では保存できない。表示だけ切り替える */
  }
}

/**
 * 言語プロバイダ。
 * @param {{children: any, initial?: 'auto'|'en'|'ja'}} props 子要素と初期設定
 * @returns {any} プロバイダ要素
 */
export function I18nProvider({ children, initial }) {
  const [pref, setPrefState] = useState(() => normalizePref(initial) ?? readStoredPref() ?? 'auto')
  const [dictVersion, setDictVersion] = useState(0)
  const lang = useMemo(() => (pref === 'en' || pref === 'ja' ? pref : detectLang('auto')), [pref])
  const switchSeqRef = useRef(0)

  // 表示言語をモジュール側（Intl・api.js）へ反映し、<html lang> を同期する
  useEffect(() => {
    let alive = true
    const apply = () => {
      if (!alive) return
      setActiveLang(lang)
      if (typeof document !== 'undefined') document.documentElement.setAttribute('lang', lang)
    }
    if (isLangLoaded(lang)) {
      apply()
    } else {
      ensureLangLoaded(lang)
        .then(() => {
          if (!alive) return
          setDictVersion((v) => v + 1)
          apply()
        })
        .catch(() => {
          /* 読み込み失敗時は前の表示を維持する */
        })
    }
    return () => {
      alive = false
    }
  }, [lang])

  // モジュール側から言語が変わった場合（別タブ・テスト）も追従する
  useEffect(
    () =>
      onLangChange((next) => {
        if (next === lang) return
        if (isLangLoaded(next)) {
          setPrefState(next)
          return
        }
        ensureLangLoaded(next)
          .then(() => {
            setDictVersion((v) => v + 1)
            setPrefState(next)
          })
          .catch(() => {
            /* 読み込み失敗時は現状維持 */
          })
      }),
    [lang],
  )

  const setPref = useCallback((next) => {
    const normalized = normalizePref(next) ?? 'auto'
    const targetLang = normalized === 'auto' ? detectLang('auto') : normalized
    const seq = (switchSeqRef.current += 1)

    const commit = () => {
      if (seq !== switchSeqRef.current) return
      setPrefState(normalized)
      writeStoredPref(normalized)
      setActiveLang(targetLang)
      // スニペットは言語を URL に載せて取り直す（リロードなしで切り替える・SPEC §3.1）
      try {
        if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
          emitHmEvent(HM_EVENTS.SNIPPETS)
          emitHmEvent(HM_EVENTS.TERM_SNIPPETS)
        }
      } catch {
        /* noop */
      }
    }

    if (isLangLoaded(targetLang)) {
      commit()
      return
    }

    // 切替先辞書の取得完了まで現在の表示言語を保ち、未翻訳キーのフラッシュを防ぐ
    ensureLangLoaded(targetLang)
      .then(() => {
        if (seq !== switchSeqRef.current) return
        setDictVersion((v) => v + 1)
        commit()
      })
      .catch(() => {
        /* 取得失敗時は前の言語を維持（未翻訳キー画面にしない） */
      })
  }, [])

  const value = useMemo(
    () => ({
      lang,
      pref,
      locale: lang === 'ja' ? 'ja-JP' : 'en-US',
      setPref,
      t: (key, vars) => translate(lang, key, vars),
    }),
    [lang, pref, setPref, dictVersion],
  )

  return createElement(I18nContext.Provider, { value }, children)
}

/**
 * i18n コンテキスト。Provider の外でも落ちない既定値を返す。
 * @returns {{lang: 'en'|'ja', pref: string, locale: string, setPref: (p: string) => void, t: (key: string, vars?: object) => string}} 文脈
 */
export function useI18n() {
  const ctx = useContext(I18nContext)
  return (
    ctx ?? {
      lang: getLang() ?? DEFAULT_LANG,
      pref: 'auto',
      locale: getLang() === 'ja' ? 'ja-JP' : 'en-US',
      setPref: () => {},
      t: translateCurrent,
    }
  )
}

export { t, detectLang, ensureLangLoaded, normalizePref, placeholders, translate } from './lang.js'
