import React, { useCallback, useEffect, useId, useMemo, useState } from 'react'
import { api } from '../api.js'
import { FormField, HoldButton, InlineError, Loader, Sheet, relTime } from './Ui.jsx'
import { haptic } from '../lib/haptic.js'
import { renderMarkdown } from '../lib/markdown.js'
import { getSpecEditability, parseSpecDraft } from '../lib/specEdit.js'
import { useInlineFocusHandoff } from '../lib/useModalDialog.js'
import { useI18n } from '../i18n/index.js'

/**
 * 仕様書（`docs/SPEC-*.md`）の全文プレビュー・インライン編集（SPEC-PILOT-V6 §3.4 ② / D30）。
 *
 * 3 つの入口（Launchpad シート・バッチ履歴シート・新着 SPEC バナー）から同じ 1 枚を開く。
 * 本文は `GET /api/specs/content?board=&repo=&path=` で取得し、アクティブかつ非切り詰めの
 * `SPEC*.md` は `PUT /api/specs/content` でアトミックに保存できる（`expectedMtime` 楽観ロック）。
 *
 * @param {{board?: string|null, repo?: string|null, path: string, title?: string|null,
 *          onClose: Function, onArchived?: Function, onSaved?: Function}} props 対象（`board` か `repo` のどちらかは必須）
 * @returns {any} シート
 */
export function SpecMarkdownSheet({
  board = null,
  repo = null,
  path,
  title = null,
  onClose,
  onArchived = null,
  onSaved = null,
}) {
  const { t } = useI18n()
  const unsavedTitleId = useId()
  const unsavedDescId = useId()
  const [state, setState] = useState({ loading: true, data: null, error: null })
  const [copied, setCopied] = useState(false)
  // アーカイブ退避の結果（D92）。成功したら退避ボタンを消す。
  const [archived, setArchived] = useState(false)
  const [archiveBusy, setArchiveBusy] = useState(false)
  const [note, setNote] = useState('')

  // インライン編集状態
  const [editing, setEditing] = useState(false)
  const [editTab, setEditTab] = useState('edit')
  const [draft, setDraft] = useState('')
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [conflict, setConflict] = useState(false)
  const [confirmAction, setConfirmAction] = useState(null) // 'close' | 'cancel' | null
  const [sheetArm, setSheetArm] = useState(0)

  const fetchContent = useCallback(async () => {
    const qs = new URLSearchParams()
    if (board) qs.set('board', board)
    if (repo) qs.set('repo', repo)
    if (path) qs.set('path', path)
    return api(`/api/specs/content?${qs.toString()}`)
  }, [board, repo, path])

  useEffect(() => {
    let alive = true
    setState({ loading: true, data: null, error: null })
    setArchived(false)
    setNote('')
    setEditing(false)
    setEditTab('edit')
    setDraft('')
    setSaveError('')
    setConflict(false)
    setConfirmAction(null)
    fetchContent()
      .then((d) => {
        if (alive) setState({ loading: false, data: d, error: null })
      })
      .catch((e) => {
        if (alive) setState({ loading: false, data: null, error: e?.message ?? t('tasks.specMdFailed') })
      })
    return () => {
      alive = false
    }
  }, [fetchContent, t])

  /** 本文（またはコードブロック）をクリップボードへ。失敗しても画面は壊さない。 */
  const copyText = useCallback(
    async (text) => {
      try {
        await globalThis.navigator?.clipboard?.writeText?.(text)
        haptic('tap')
        setCopied(true)
        setTimeout(() => setCopied(false), 1600)
      } catch {
        /* クリップボードが使えない環境（http や権限なし）では何もしない */
      }
    },
    [],
  )

  const data = state.data
  const alreadyArchived = archived || data?.archived === true
  const editability = useMemo(() => getSpecEditability(data, path, alreadyArchived), [data, path, alreadyArchived])
  const isDirty = editing && draft !== (data?.markdown ?? '')
  const liveMeta = useMemo(() => (editing ? parseSpecDraft(draft) : null), [editing, draft])

  /**
   * この仕様書をアーカイブへ退避する（`POST /api/specs/archive`・D92）。
   *
   * ファイルは消さない（ヘッダに `- **Status**: archived` を 1 行足すだけ）。
   * 既にアーカイブ済みならサーバが `noop` を返すので、同じ文面で受ける。
   */
  const archiveSpec = useCallback(async () => {
    if (!path || archiveBusy) return
    setArchiveBusy(true)
    try {
      const r = await api('/api/specs/archive', {
        method: 'POST',
        body: { board, repo, path },
      })
      setArchived(true)
      setNote(r?.noop ? t('tasks.specArchiveNoop') : t('tasks.specArchiveDone'))
      onArchived?.(r)
    } catch (e) {
      setNote(e?.message || t('tasks.specArchiveFailed'))
    } finally {
      setArchiveBusy(false)
    }
  }, [archiveBusy, board, onArchived, path, repo, t])

  const enterEdit = useCallback(() => {
    if (!editability.editable || !data) return
    haptic('tap')
    setDraft(data.markdown ?? '')
    setEditTab('edit')
    setSaveError('')
    setConflict(false)
    setNote('')
    setConfirmAction(null)
    setEditing(true)
  }, [data, editability.editable])

  const saveEdit = useCallback(
    async ({ closeAfter = false } = {}) => {
      if (saving || !data || !editing) return false
      if (liveMeta?.overLimit) {
        setSaveError(t('tasks.specMdOverLimit', { bytes: liveMeta.bytes }))
        return false
      }
      setSaving(true)
      setSaveError('')
      setConflict(false)
      try {
        const res = await api('/api/specs/content', {
          method: 'PUT',
          body: {
            board,
            repo,
            path: data.path ?? path,
            markdown: draft,
            expectedMtime: data.mtime,
          },
        })
        haptic('action')
        setState({ loading: false, data: res, error: null })
        setArchived(Boolean(res?.archived))
        setEditing(false)
        setEditTab('edit')
        setConfirmAction(null)
        setNote(t('tasks.specMdSaved'))
        await onSaved?.(res)
        if (closeAfter) onClose?.()
        return true
      } catch (e) {
        haptic('error')
        const isConflict = e?.status === 409 || e?.code === 'SPEC_MTIME_CONFLICT'
        setConflict(isConflict)
        setSaveError(e?.message || t('tasks.specMdSaveFailed'))
        setConfirmAction(null)
        return false
      } finally {
        setSaving(false)
      }
    },
    [board, data, draft, editing, liveMeta, onClose, onSaved, path, repo, saving, t],
  )

  const reloadLatest = useCallback(async () => {
    if (saving) return
    setSaving(true)
    setSaveError('')
    try {
      const latest = await fetchContent()
      setState({ loading: false, data: latest, error: null })
      setArchived(Boolean(latest?.archived))
      setDraft(latest?.markdown ?? '')
      setConflict(false)
      setConfirmAction(null)
      if (latest?.truncated) {
        setEditing(false)
        setEditTab('edit')
      }
      setNote(t('tasks.specMdReloaded'))
    } catch (e) {
      setSaveError(e?.message || t('tasks.specMdFailed'))
    } finally {
      setSaving(false)
    }
  }, [fetchContent, saving, t])

  const requestCancelEdit = useCallback(() => {
    if (saving) return
    if (!isDirty) {
      haptic('tap')
      setEditing(false)
      setEditTab('edit')
      setSaveError('')
      setConflict(false)
      return
    }
    haptic('tap')
    setConfirmAction('cancel')
  }, [isDirty, saving])

  const requestClose = useCallback(() => {
    if (saving) return
    if (!isDirty) {
      setConfirmAction(null)
      onClose?.()
      return
    }
    haptic('tap')
    setConfirmAction('close')
  }, [isDirty, onClose, saving])

  const keepEditing = useCallback(() => {
    haptic('tap')
    setConfirmAction(null)
    setSheetArm((n) => n + 1)
  }, [])

  const discardAndContinue = useCallback(() => {
    haptic('tap')
    const action = confirmAction
    setConfirmAction(null)
    setEditing(false)
    setEditTab('edit')
    setSaveError('')
    setConflict(false)
    if (action === 'close') {
      onClose?.()
    }
  }, [confirmAction, onClose])

  const { containerRef: unsavedRef } = useInlineFocusHandoff({
    active: Boolean(confirmAction),
    onEscape: keepEditing,
  })

  const markdownOpts = useMemo(
    () => ({
      onCopyCode: copyText,
      copyLabel: t('tasks.specMdCopyCode'),
      codeLabel: t('markdown.codeBlock'),
      codeLangLabel: t('markdown.codeBlockLang'),
      tableLabel: t('markdown.table'),
    }),
    [copyText, t],
  )

  const displayedBatchCount = editing ? liveMeta?.batchCount ?? 0 : data?.batchCount ?? 0

  return (
    <Sheet title={t('tasks.specMdTitle')} onClose={requestClose} historyKey={sheetArm}>
      <div className="spec-md-meta">
        <span className="spec-md-path mono" title={data?.path ?? path}>
          {data?.path ?? path}
        </span>
        <span className="spec-md-sub">
          {[
            displayedBatchCount ? t('tasks.specBatchCount', { n: displayedBatchCount }) : null,
            data?.mtime ? t('tasks.specUpdated', { when: relTime(data.mtime) }) : null,
          ]
            .filter(Boolean)
            .join(' · ')}
        </span>
      </div>

      {confirmAction ? (
        <div
          ref={unsavedRef}
          className="spec-md-unsaved"
          role="alertdialog"
          tabIndex={-1}
          aria-labelledby={unsavedTitleId}
          aria-describedby={unsavedDescId}
        >
          <div id={unsavedTitleId} className="spec-md-unsaved-title">{t('tasks.specMdUnsavedTitle')}</div>
          <div id={unsavedDescId} className="spec-md-unsaved-sub">{t('tasks.specMdUnsavedSub')}</div>
          <div className="spec-md-unsaved-actions">
            <button
              type="button"
              className="btn primary"
              disabled={saving || Boolean(liveMeta?.overLimit)}
              onClick={() => saveEdit({ closeAfter: confirmAction === 'close' })}
            >
              {saving ? t('tasks.specMdSaving') : t('tasks.specMdSave')}
            </button>
            <button type="button" className="btn ghost" disabled={saving} onClick={discardAndContinue}>
              {t('tasks.specMdDiscard')}
            </button>
            <button type="button" className="btn" disabled={saving} onClick={keepEditing}>
              {t('tasks.specMdKeepEditing')}
            </button>
          </div>
        </div>
      ) : null}

      <div style={confirmAction ? { display: 'none' } : undefined}>
        {editing ? (
          <>
            <div className="spec-md-actions">
              <button
                type="button"
                className="btn primary spec-md-save"
                disabled={saving || !isDirty || Boolean(liveMeta?.overLimit)}
                onClick={() => saveEdit()}
              >
                {saving ? t('tasks.specMdSaving') : t('tasks.specMdSave')}
              </button>
              <button
                type="button"
                className="btn spec-md-cancel"
                disabled={saving}
                onClick={requestCancelEdit}
              >
                {t('tasks.specMdCancel')}
              </button>
            </div>
            <div className="spec-md-mode-toggle" role="group" aria-label={t('tasks.specMdTitle')}>
              <button
                type="button"
                className={`btn${editTab === 'edit' ? ' is-active' : ''}`}
                aria-pressed={editTab === 'edit'}
                onClick={() => {
                  haptic('tap')
                  setEditTab('edit')
                }}
              >
                {t('tasks.specMdEditTab')}
              </button>
              <button
                type="button"
                className={`btn${editTab === 'preview' ? ' is-active' : ''}`}
                aria-pressed={editTab === 'preview'}
                onClick={() => {
                  haptic('tap')
                  setEditTab('preview')
                }}
              >
                {t('tasks.specMdPreviewTab')}
              </button>
            </div>
            <div
              className={`spec-md-status${liveMeta?.batchCount === 0 || liveMeta?.overLimit ? ' is-warn' : ''}`}
              role="status"
              aria-live="polite"
            >
              <span>
                {liveMeta?.batchCount
                  ? t('tasks.specBatchCount', { n: liveMeta.batchCount })
                  : t('tasks.specMdNoBatches')}
              </span>
              {liveMeta?.overLimit ? (
                <span>{t('tasks.specMdOverLimit', { bytes: liveMeta.bytes })}</span>
              ) : null}
            </div>
            {saveError ? (
              <div className="spec-md-conflict-row">
                <InlineError message={saveError} className="spec-md-error" />
                {conflict ? (
                  <button
                    type="button"
                    className="btn spec-md-reload"
                    disabled={saving}
                    onClick={reloadLatest}
                  >
                    {t('tasks.specMdReload')}
                  </button>
                ) : null}
              </div>
            ) : null}
            {editTab === 'edit' ? (
              <FormField label={t('tasks.specMdEditorLabel')} visuallyHiddenLabel>
                <textarea
                  className="spec-md-editor mono"
                  value={draft}
                  onChange={(e) => {
                    setDraft(e.target.value)
                    if (saveError) setSaveError('')
                  }}
                  spellCheck={false}
                  rows={16}
                />
              </FormField>
            ) : (
              <div className="spec-md-body">{renderMarkdown(draft, markdownOpts)}</div>
            )}
          </>
        ) : (
          <>
            <div className="spec-md-actions">
              {editability.showEditButton ? (
                <button
                  type="button"
                  className="btn primary spec-md-edit"
                  disabled={!editability.editable}
                  title={editability.reason === 'truncated' ? t('tasks.specMdTruncated') : undefined}
                  onClick={enterEdit}
                >
                  {t('tasks.specMdEdit')}
                </button>
              ) : null}
              <button
                type="button"
                className="btn spec-md-copy"
                disabled={!data?.markdown}
                onClick={() => {
                  haptic('action')
                  copyText(data?.markdown ?? '')
                }}
              >
                {copied ? t('tasks.specMdCopied') : t('tasks.specMdCopy')}
              </button>
              <button
                type="button"
                className="btn spec-md-close"
                onClick={() => {
                  haptic('tap')
                  requestClose()
                }}
              >
                {t('tasks.specMdBack')}
              </button>
            </div>
            {/* 不要・テスト用 SPEC の退避（D92）。長押しの 1 操作でヘッダに 1 行足す */}
            {alreadyArchived ? (
              <div className="spec-md-note spec-md-archived">{t('tasks.specArchivedPill')}</div>
            ) : (
              <div className="spec-md-archive-row">
                <HoldButton
                  label={t('tasks.specArchiveBtn')}
                  sub={t('tasks.specArchiveSub')}
                  tone="danger"
                  disabled={archiveBusy || !data?.markdown}
                  onFire={archiveSpec}
                />
              </div>
            )}
            {note ? <div className="spec-md-note" role="status" aria-live="polite">{note}</div> : null}
            {data?.truncated ? <div className="spec-md-warn">{t('tasks.specMdTruncated')}</div> : null}
            <div className="spec-md-body">
              {state.loading ? <Loader label={t('tasks.specMdLoading')} /> : null}
              <InlineError message={state.error} className="spec-md-error" />
              {data?.markdown ? renderMarkdown(data.markdown, markdownOpts) : null}
            </div>
          </>
        )}
      </div>
    </Sheet>
  )
}
