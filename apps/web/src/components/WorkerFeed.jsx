import React, { useEffect, useState } from 'react'
import { InlineError, ScrollRegion, fmtTime } from './Ui.jsx'
import { REVIEW_STATUS_KEY } from '../lib/reviewView.js'
import { useI18n } from '../i18n/index.js'
import { refreshSync, setSyncParams, subscribeSync } from '../lib/syncSources.js'

/** WorkerFeed の取得先はトピックが決めるので、トピック → パラメータ名の対応表を 1 つだけ持つ。 */
const WORKER_FEED_PARAM = { reviewDetail: 'reviewDetailId', workerFeed: 'workerFeedId' }

/**
 * worker（profile mobile）の進行。反映中でも「何をしているか」が見えるようにする。
 *
 * レビュー詳細とタスク詳細（任意のボード）の両方から使うので名前付きで公開する。
 * エンドポイントはトピックが決める（`reviewDetail` / `taskDetailWorker` / `workerFeed`）。
 *
 * @param {{taskId: string, open?: boolean, topic?: string}} props プロパティ
 */
export function WorkerFeed({ taskId, open = false, topic = 'reviewDetail' }) {
  const { t } = useI18n()
  const [feed, setFeed] = useState(null)
  const [error, setError] = useState(null)
  const boxRef = React.useRef(null)

  useEffect(() => {
    const apply = (value, meta) => {
      if (meta?.error) {
        // 直前に unblock した直後はワーカーの session_id がまだ書かれていない（NO_SESSION）ため、
        // 赤エラーにせず「起動待ち」の柔和な表示で次の取得を待つ。
        if (open && meta.error?.code === 'NO_SESSION') {
          setFeed((prev) => prev ?? { status: 'ready', feed: { messages: [] } })
          setError(null)
          return
        }
        setError(meta.error?.message || t('review.loadFailed'))
        return
      }
      if (value == null) return
      setFeed(value)
      setError(null)
    }
    // 取得は表のトピック（1 トピック 1 取得）。どの worker かは取得関数へ id で渡す。
    const paramKey = WORKER_FEED_PARAM[topic]
    if (paramKey) setSyncParams({ [paramKey]: taskId })
    if (!open) {
      // 完了後は開いたときの 1 回で足りる（ライブ更新はしない）
      refreshSync(topic).then((r) => apply(r.value, { error: r.error }))
      return () => {
        if (paramKey) setSyncParams({ [paramKey]: null })
      }
    }
    const off = subscribeSync(topic, apply)
    refreshSync(topic)
    return () => {
      off()
      if (paramKey) setSyncParams({ [paramKey]: null })
    }
  }, [open, taskId, topic, t])

  useEffect(() => {
    const el = boxRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [feed])

  const msgs = (feed?.feed?.messages || []).filter((m) => m.role !== 'user')
  const statusLabel = feed?.status ? (REVIEW_STATUS_KEY[feed.status] ? t(REVIEW_STATUS_KEY[feed.status]) : feed.status) : null
  const waitingStart = open || feed?.status === 'ready'
  return (
    <details className="ak-worker" open={open}>
      <summary>
        {t('review.workerProgress')}
        {statusLabel ? t('review.workerStatus', { status: statusLabel }) : ''}
        {msgs.length ? t('review.workerSteps', { n: msgs.length }) : ''}
      </summary>
      <InlineError message={error} polite />
      {!error && !msgs.length ? (
        <div className="ak-worker-empty">{waitingStart ? t('review.workerWaitingStart') : t('review.workerEmpty')}</div>
      ) : null}
      <ScrollRegion className="ak-worker-log" ref={boxRef} aria-label={t('review.workerLogRegion')}>
        {msgs.map((m) => {
          const time = fmtTime(m.at)
          const label = m.role === 'tool' ? m.toolName || 'tool' : 'agent'
          const text = String(m.text || '').replace(/\s+/g, ' ').slice(0, 220)
          return (
            <div className={`ak-worker-row ${m.role}`} key={m.id}>
              <span className="ak-worker-time">{time}</span>
              <span className="ak-worker-tag">{label}</span>
              <span className="ak-worker-text">{text}</span>
            </div>
          )
        })}
      </ScrollRegion>
    </details>
  )
}
