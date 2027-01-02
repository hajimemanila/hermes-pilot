/**
 * タスク詳細内のインラインフォローアップコンポーザー。
 *
 * 実行中（running）・待機中（ready）・停止中（blocked）のタスクに対して、
 * 画面遷移なしで追加コメントを送れる。停止中タスクでは「コメントして再開」
 * （`POST .../unblock`）も 1 タップで実行できる。
 */
import React from 'react'
import { FormField, Spinner } from '../../components/Ui.jsx'
import { haptic } from '../../lib/haptic.js'
import { useI18n } from '../../i18n/index.js'

/**
 * @param {object} props
 * @param {string} props.status タスクの現在ステータス
 * @param {string} props.value 下書きテキスト
 * @param {(next: string) => void} props.onChange 下書き更新
 * @param {boolean} props.busy 送信中フラグ
 * @param {() => void} props.onSend コメント送信（`POST .../comment`）
 * @param {() => void} [props.onResume] コメント付き再開（`POST .../unblock`、blocked 時のみ表示）
 * @returns {React.ReactElement} コンポーザーカード
 */
export function TaskFollowUpComposer({ status, value, onChange, busy, onSend, onResume }) {
  const { t } = useI18n()
  const trimmed = String(value ?? '').trim()
  const isBlocked = status === 'blocked'

  return (
    <div className="card followup-composer" style={{ marginTop: 12 }}>
      <FormField label={t('tasks.followUpLabel')}>
        <textarea
          className="inp"
          rows={2}
          style={{ resize: 'vertical', fontFamily: 'inherit' }}
          placeholder={isBlocked ? t('tasks.followUpBlockedPlaceholder') : t('tasks.followUpPlaceholder')}
          value={value}
          disabled={busy}
          onChange={(e) => onChange(e.target.value.slice(0, 2000))}
        />
      </FormField>
      <div className="followup-actions">
        <button
          className={`btn hm-btn-inner${isBlocked ? '' : ' primary'}`}
          type="button"
          disabled={busy || !trimmed}
          aria-busy={busy}
          onClick={() => {
            haptic('action')
            onSend()
          }}
        >
          {busy ? <Spinner size={14} /> : null}
          <span>{busy ? t('tasks.followUpSending') : t('tasks.followUpSend')}</span>
        </button>
        {isBlocked && onResume ? (
          <button
            className="btn primary hm-btn-inner"
            type="button"
            disabled={busy}
            aria-busy={busy}
            onClick={() => {
              haptic('action')
              onResume()
            }}
          >
            {busy ? <Spinner size={14} /> : null}
            <span>{busy ? t('tasks.followUpResuming') : t('tasks.commentAndResume')}</span>
          </button>
        ) : null}
      </div>
    </div>
  )
}
