import React, { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '../api.js'
import { Spinner } from '../components/Ui.jsx'
import { useI18n } from '../i18n/index.js'
import { localizeError } from '../i18n/lang.js'
import { haptic } from '../lib/haptic.js'
import {
  getCurrentPushSubscription,
  getPushSupport,
  subscribeBrowserPush,
  unsubscribeBrowserPush,
} from '../lib/webPush.js'

const CATEGORY_ITEMS = [
  { id: 'approvals', labelKey: 'settings.pushCatApprovals', hintKey: 'settings.pushCatApprovalsHint' },
  { id: 'reviews', labelKey: 'settings.pushCatReviews', hintKey: 'settings.pushCatReviewsHint' },
  { id: 'pipelines', labelKey: 'settings.pushCatPipelines', hintKey: 'settings.pushCatPipelinesHint' },
]

const DEFAULT_PREFS = {
  enabled: false,
  categories: { approvals: true, reviews: true, pipelines: true },
}

/**
 * Native VAPID Web Push alert settings card.
 *
 * Displays notification permission state, master enable toggle, per-category
 * toggles (approvals, reviews, pipelines), test alert button, and clear
 * guidance when Web Push is unsupported (e.g. iOS Safari outside Home Screen).
 */
export function PushAlertsSection({ notify, lang, active = true }) {
  const { t } = useI18n()
  const [support, setSupport] = useState(() => getPushSupport())
  const [publicKey, setPublicKey] = useState('')
  const [prefs, setPrefs] = useState(DEFAULT_PREFS)
  const [subCount, setSubCount] = useState(0)
  const [deviceSubscribed, setDeviceSubscribed] = useState(false)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [testBusy, setTestBusy] = useState(false)
  const [error, setError] = useState(null)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const loadState = useCallback(async () => {
    const nextSupport = getPushSupport()
    if (mountedRef.current) setSupport(nextSupport)
    try {
      const [cfg, sub] = await Promise.all([
        api('/api/push/config'),
        nextSupport.supported ? getCurrentPushSubscription() : Promise.resolve(null),
      ])
      if (!mountedRef.current) return
      setPublicKey(String(cfg?.publicKey ?? ''))
      if (cfg?.preferences) {
        setPrefs({
          enabled: Boolean(cfg.preferences.enabled),
          categories: {
            approvals: cfg.preferences.categories?.approvals !== false,
            reviews: cfg.preferences.categories?.reviews !== false,
            pipelines: cfg.preferences.categories?.pipelines !== false,
          },
        })
      }
      setSubCount(Number(cfg?.subscriptionCount ?? 0))
      setDeviceSubscribed(Boolean(sub))
      setError(null)
    } catch (err) {
      if (!mountedRef.current) return
      setError(localizeError(err, lang))
    } finally {
      if (mountedRef.current) setLoading(false)
    }
  }, [lang])

  useEffect(() => {
    if (!active) return
    void loadState()
  }, [active, loadState])

  const isMasterOn = Boolean(
    support.supported &&
      support.permission === 'granted' &&
      prefs.enabled &&
      (deviceSubscribed || subCount > 0),
  )

  const toggleMaster = async () => {
    if (busy) return
    haptic('tap')
    if (!support.supported) return
    setBusy(true)
    setError(null)
    try {
      if (isMasterOn) {
        const endpoint = await unsubscribeBrowserPush()
        if (endpoint) {
          await api('/api/push/unsubscribe', { method: 'POST', body: { endpoint } })
        }
        const res = await api('/api/push/preferences', {
          method: 'PUT',
          body: { enabled: false, categories: prefs.categories },
        })
        if (!mountedRef.current) return
        setDeviceSubscribed(false)
        setSubCount(Number(res?.subscriptionCount ?? 0))
        if (res?.preferences) setPrefs(res.preferences)
        notify?.(t('settings.pushDisabledToast'))
      } else {
        let key = publicKey
        if (!key) {
          const cfg = await api('/api/push/config')
          key = String(cfg?.publicKey ?? '')
          if (mountedRef.current) setPublicKey(key)
        }
        const subResult = await subscribeBrowserPush(key)
        const refreshedSupport = getPushSupport()
        if (mountedRef.current) setSupport(refreshedSupport)
        if (!subResult.ok || !subResult.subscription) {
          if (mountedRef.current) {
            if (subResult.permission === 'denied') {
              notify?.(t('settings.pushDeniedHint'))
            } else {
              notify?.(t('settings.pushEnableFailed'))
            }
          }
          return
        }
        const res = await api('/api/push/subscribe', {
          method: 'POST',
          body: {
            subscription: subResult.subscription,
            lang,
            preferences: { enabled: true, categories: prefs.categories },
          },
        })
        if (!mountedRef.current) return
        setDeviceSubscribed(true)
        setSubCount(Number(res?.subscriptionCount ?? 1))
        if (res?.preferences) setPrefs(res.preferences)
        notify?.(t('settings.pushEnabledToast'))
      }
    } catch (err) {
      if (!mountedRef.current) return
      const msg = localizeError(err, lang)
      setError(msg)
      notify?.(msg)
    } finally {
      if (mountedRef.current) setBusy(false)
    }
  }

  const toggleCategory = async (catId) => {
    if (busy) return
    haptic('tap')
    const nextCats = { ...prefs.categories, [catId]: !prefs.categories[catId] }
    const nextPrefs = { ...prefs, categories: nextCats }
    setPrefs(nextPrefs)
    try {
      const res = await api('/api/push/preferences', {
        method: 'PUT',
        body: nextPrefs,
      })
      if (mountedRef.current && res?.preferences) setPrefs(res.preferences)
    } catch (err) {
      if (!mountedRef.current) return
      setPrefs(prefs)
      notify?.(localizeError(err, lang))
    }
  }

  const sendTest = async () => {
    if (testBusy || !isMasterOn) return
    haptic('tap')
    setTestBusy(true)
    try {
      const sub = await getCurrentPushSubscription()
      const res = await api('/api/push/test', {
        method: 'POST',
        body: { endpoint: sub?.endpoint ?? null, lang },
      })
      if (!mountedRef.current) return
      if (Number(res?.sent ?? 0) > 0) {
        notify?.(t('settings.pushTestSent'))
      } else {
        notify?.(t('settings.pushTestFailed'))
      }
    } catch (err) {
      if (!mountedRef.current) return
      notify?.(localizeError(err, lang))
    } finally {
      if (mountedRef.current) setTestBusy(false)
    }
  }

  const permissionLabel =
    !support.supported
      ? t('settings.pushPermUnsupported')
      : support.permission === 'granted'
        ? t('settings.pushPermGranted')
        : support.permission === 'denied'
          ? t('settings.pushPermDenied')
          : t('settings.pushPermDefault')

  return (
    <section id="sec-push" className="card settings-card" data-push-permission={support.permission}>
      <div className="settings-card-head">
        <span className="settings-card-icon" aria-hidden="true">🔔</span>
        <h2 className="settings-card-title">{t('settings.secPush')}</h2>
      </div>

      <p className="row-sub" style={{ marginTop: 4, marginBottom: 10, lineHeight: 1.6 }}>
        {t('settings.pushHint')}
      </p>

      <div className="kv">
        <span>{t('settings.pushPermission')}</span>
        <b className={support.permission === 'denied' ? 'bad-text' : ''}>{permissionLabel}</b>
      </div>

      {support.supported && (
        <div className="kv">
          <span>{t('settings.pushDevices')}</span>
          <b>{subCount}</b>
        </div>
      )}

      {!support.supported ? (
        <p className="row-sub" role="status" style={{ marginTop: 10, marginBottom: 0, lineHeight: 1.6 }}>
          {support.reason === 'ios-install'
            ? t('settings.pushIosInstallHint')
            : support.reason === 'insecure'
              ? t('settings.pushInsecureHint')
              : t('settings.pushUnsupportedHint')}
        </p>
      ) : (
        <>
          <div className="kv" style={{ alignItems: 'center', marginTop: 10 }}>
            <span>{t('settings.pushMasterToggle')}</span>
            <button
              type="button"
              role="switch"
              aria-checked={isMasterOn}
              aria-label={t('settings.pushMasterToggle')}
              disabled={busy || loading}
              className={`hm-switch${isMasterOn ? ' on' : ''}`}
              onClick={toggleMaster}
            >
              <span className="hm-switch-knob" />
            </button>
          </div>

          {support.permission === 'denied' && (
            <p className="row-sub bad-text" role="status" style={{ marginTop: 8, marginBottom: 0, lineHeight: 1.6 }}>
              {t('settings.pushDeniedHint')}
            </p>
          )}

          <div className="list-head" style={{ marginTop: 12 }}>
            <span>{t('settings.pushCategories')}</span>
          </div>

          {CATEGORY_ITEMS.map((cat) => {
            const on = prefs.categories[cat.id] !== false
            return (
              <div key={cat.id} className="kv" style={{ alignItems: 'center', marginTop: 8 }}>
                <span>
                  {t(cat.labelKey)}
                  <span className="row-sub" style={{ display: 'block', lineHeight: 1.5, marginTop: 2 }}>
                    {t(cat.hintKey)}
                  </span>
                </span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={on}
                  aria-label={t(cat.labelKey)}
                  data-push-category={cat.id}
                  disabled={busy || loading}
                  className={`hm-switch${on ? ' on' : ''}`}
                  onClick={() => toggleCategory(cat.id)}
                >
                  <span className="hm-switch-knob" />
                </button>
              </div>
            )
          })}

          <div style={{ marginTop: 12, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn hm-btn-inner"
              disabled={!isMasterOn || testBusy || busy}
              aria-busy={testBusy}
              onClick={sendTest}
            >
              {testBusy ? <Spinner size={14} /> : null}
              <span>{testBusy ? t('settings.pushTestSending') : t('settings.pushTestBtn')}</span>
            </button>
          </div>
        </>
      )}

      {error && (
        <p className="row-sub bad-text" role="alert" style={{ marginTop: 8, marginBottom: 0 }}>
          {error}
        </p>
      )}
    </section>
  )
}
