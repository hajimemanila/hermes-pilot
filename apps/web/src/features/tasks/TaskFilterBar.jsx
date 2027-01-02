/**
 * タスク一覧のクライアント側フィルタ・検索・並び替えバー。
 *
 * ステータスチップ（件数付き）・キーワード検索・並び替えセレクト・クリア操作を
 * 1 箇所にまとめる。タップ領域は 44px 以上を保ち、横スクロールさせずに折り返す。
 */
import React from 'react'
import { haptic } from '../../lib/haptic.js'
import { useI18n } from '../../i18n/index.js'
import { TASK_SORT_MODES, TASK_STATUS_FILTERS, hasActiveTaskFilters } from '../../lib/tasksView.js'

const CHIP_LABEL_KEY = {
  all: 'tasks.filterAll',
  running: 'tasks.status.running',
  blocked: 'tasks.status.blocked',
  failed: 'tasks.status.failed',
  ready: 'tasks.status.ready',
  done: 'tasks.status.done',
}

const SORT_LABEL_KEY = {
  recent: 'tasks.sortRecent',
  status: 'tasks.sortStatus',
  failures: 'tasks.sortFailures',
}

/**
 * @param {object} props
 * @param {string} props.status 選択中のステータスフィルタ
 * @param {(next: string) => void} props.onStatusChange ステータス切替
 * @param {Record<string, number>} props.counts ステータス別件数
 * @param {string} props.query 検索語
 * @param {(next: string) => void} props.onQueryChange 検索語更新
 * @param {string} props.sortBy 並び替えモード
 * @param {(next: string) => void} props.onSortChange 並び替え更新
 * @param {() => void} props.onClear 全条件リセット
 * @returns {React.ReactElement} フィルタバー
 */
export function TaskFilterBar({
  status,
  onStatusChange,
  counts,
  query,
  onQueryChange,
  sortBy,
  onSortChange,
  onClear,
}) {
  const { t } = useI18n()
  const active = hasActiveTaskFilters({ status, query, sortBy })

  return (
    <div className="task-filters" role="region" aria-label={t('tasks.filterRegion')}>
      <div className="task-filter-chips" role="group" aria-label={t('tasks.filterStatusAria')}>
        {TASK_STATUS_FILTERS.map((key) => {
          const on = status === key
          const count = Number(counts?.[key] ?? 0)
          return (
            <button
              key={key}
              type="button"
              className={`task-filter-chip${on ? ' on' : ''}`}
              aria-pressed={on}
              onClick={() => {
                haptic('tap')
                onStatusChange(key)
              }}
            >
              <span>{t(CHIP_LABEL_KEY[key])}</span>
              <span className="task-filter-count">{count}</span>
            </button>
          )
        })}
      </div>

      <div className="task-filter-controls">
        <input
          type="search"
          className="inp task-filter-search"
          value={query}
          onChange={(e) => onQueryChange(e.target.value)}
          placeholder={t('tasks.searchPlaceholder')}
          aria-label={t('tasks.searchAria')}
        />
        <select
          className="inp task-filter-sort"
          value={sortBy}
          onChange={(e) => {
            haptic('tap')
            onSortChange(e.target.value)
          }}
          aria-label={t('tasks.sortAria')}
        >
          {TASK_SORT_MODES.map((mode) => (
            <option key={mode} value={mode}>
              {t(SORT_LABEL_KEY[mode])}
            </option>
          ))}
        </select>
        {active ? (
          <button
            type="button"
            className="btn task-filter-clear"
            onClick={() => {
              haptic('tap')
              onClear()
            }}
          >
            {t('tasks.filterClear')}
          </button>
        ) : null}
      </div>
    </div>
  )
}
