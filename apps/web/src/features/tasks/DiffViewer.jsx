/**
 * Native unified diff viewer with dual line numbers, +/- row coloring,
 * lightweight syntax token tinting, full-patch expansion, and line-anchored
 * inline review comments.
 */
import React, { useMemo, useState } from 'react'
import { FormField, ScrollRegion, Spinner } from '../../components/Ui.jsx'
import { haptic } from '../../lib/haptic.js'
import { useI18n } from '../../i18n/index.js'
import { formatInlineDiffComment, parseUnifiedDiff, tokenizeCodeLine } from '../../lib/diffViewer.js'

function CodeTokens({ text }) {
  const tokens = useMemo(() => tokenizeCodeLine(text), [text])
  if (!tokens.length) return ' '
  return tokens.map((tok, i) =>
    tok.type === 'plain' ? (
      <React.Fragment key={i}>{tok.text}</React.Fragment>
    ) : (
      <span key={i} className={`diff-tok-${tok.type}`}>
        {tok.text}
      </span>
    ),
  )
}

/**
 * @param {object} props
 * @param {string} props.file File path for the patch
 * @param {{text?: string, lines?: number, truncated?: boolean, full?: boolean, loadingFull?: boolean, maxLines?: number}} props.patch Patch payload
 * @param {string} [props.taskStatus] Current task status (enables unblock option when 'blocked')
 * @param {boolean} [props.submittingComment] True while an inline comment request is in flight
 * @param {() => void} [props.onLoadFull] Load full patch (`full=1`)
 * @param {(payload: {file: string, lineNumber: number|null, lineText: string, note: string, formatted: string, createFollowUp: boolean, unblockTask: boolean}) => Promise<boolean>} [props.onSubmitComment]
 */
export function DiffViewer({
  file,
  patch,
  taskStatus,
  submittingComment = false,
  onLoadFull,
  onSubmitComment,
}) {
  const { t } = useI18n()
  const rows = useMemo(() => parseUnifiedDiff(patch?.text ?? ''), [patch?.text])
  const [activeLineId, setActiveLineId] = useState(null)
  const [note, setNote] = useState('')
  const [createFollowUp, setCreateFollowUp] = useState(false)
  const [unblockTask, setUnblockTask] = useState(false)

  const canUnblock = taskStatus === 'blocked'
  const shownLines = rows.length
  const totalLines = Number(patch?.lines ?? shownLines) || shownLines

  const toggleLine = (row) => {
    if (row.kind === 'meta' || row.kind === 'hunk') return
    haptic('tap')
    if (activeLineId === row.id) {
      setActiveLineId(null)
      return
    }
    setActiveLineId(row.id)
    setNote('')
    setCreateFollowUp(false)
    setUnblockTask(false)
  }

  const submit = async (row) => {
    const trimmed = String(note ?? '').trim()
    if (!trimmed || submittingComment || !onSubmitComment) return
    const lineNumber = row.newLine ?? row.oldLine
    const formatted = formatInlineDiffComment({
      file,
      lineNumber,
      lineText: row.content,
      note: trimmed,
    })
    const ok = await onSubmitComment({
      file,
      lineNumber,
      lineText: row.content,
      note: trimmed,
      formatted,
      createFollowUp,
      unblockTask: canUnblock && unblockTask,
    })
    if (ok) {
      setActiveLineId(null)
      setNote('')
      setCreateFollowUp(false)
      setUnblockTask(false)
    }
  }

  return (
    <div className="diff-viewer-wrap">
      {patch?.truncated ? (
        <div className="diff-trunc-banner" role="status">
          <span className="diff-trunc-text">
            {patch.full
              ? t('tasks.diffFullCapNotice', { max: patch.maxLines ?? 5000 })
              : t('tasks.diffTruncatedNotice', { shown: shownLines, total: totalLines })}
          </span>
          {!patch.full && onLoadFull ? (
            <button
              type="button"
              className="btn diff-load-full-btn hm-btn-inner"
              disabled={Boolean(patch.loadingFull)}
              aria-busy={Boolean(patch.loadingFull)}
              onClick={() => {
                haptic('tap')
                onLoadFull()
              }}
            >
              {patch.loadingFull ? <Spinner size={12} /> : null}
              <span>{patch.loadingFull ? t('common.loading') : t('tasks.loadFullDiff')}</span>
            </button>
          ) : null}
        </div>
      ) : null}

      <ScrollRegion className="patch diff-viewer" aria-label={t('tasks.patchRegion', { file })}>
        <div className="diff-table" role="list">
          {rows.map((row) => {
            const commentable = row.kind === 'add' || row.kind === 'del' || row.kind === 'ctx'
            const isOpen = activeLineId === row.id
            const lineNum = row.newLine ?? row.oldLine
            return (
              <div key={row.id} className="diff-item" role="listitem">
                {commentable ? (
                  <button
                    type="button"
                    className={`diff-line diff-line-${row.kind}${isOpen ? ' is-selected' : ''}`}
                    aria-expanded={isOpen}
                    aria-label={t('tasks.diffLineAction', { file, line: lineNum ?? '' })}
                    onClick={() => toggleLine(row)}
                  >
                    <span className="diff-ln" aria-hidden="true">
                      {row.oldLine ?? ''}
                    </span>
                    <span className="diff-ln" aria-hidden="true">
                      {row.newLine ?? ''}
                    </span>
                    <span className="diff-sign" aria-hidden="true">
                      {row.sign}
                    </span>
                    <span className="diff-code">
                      <CodeTokens text={row.content} />
                    </span>
                  </button>
                ) : (
                  <div className={`diff-line diff-line-${row.kind}`}>
                    <span className="diff-ln" aria-hidden="true" />
                    <span className="diff-ln" aria-hidden="true" />
                    <span className="diff-sign" aria-hidden="true">
                      {row.sign}
                    </span>
                    <span className="diff-code">{row.content}</span>
                  </div>
                )}

                {isOpen ? (
                  <div className="diff-inline-composer">
                    <div className="diff-inline-head">
                      <span className="mono diff-inline-ref">
                        {file}:{lineNum}
                      </span>
                      <button
                        type="button"
                        className="btn diff-inline-cancel"
                        disabled={submittingComment}
                        onClick={() => setActiveLineId(null)}
                      >
                        {t('common.cancel')}
                      </button>
                    </div>
                    <FormField label={t('tasks.inlineCommentLabel')}>
                      <textarea
                        className="inp"
                        rows={2}
                        style={{ resize: 'vertical', fontFamily: 'inherit' }}
                        placeholder={t('tasks.inlineCommentPlaceholder')}
                        value={note}
                        disabled={submittingComment}
                        onChange={(e) => setNote(e.target.value.slice(0, 1600))}
                      />
                    </FormField>
                    <div className="diff-inline-opts">
                      <label className="diff-inline-check">
                        <input
                          type="checkbox"
                          checked={createFollowUp}
                          disabled={submittingComment}
                          onChange={(e) => setCreateFollowUp(e.target.checked)}
                        />
                        <span>{t('tasks.inlineFollowUpToggle')}</span>
                      </label>
                      {canUnblock ? (
                        <label className="diff-inline-check">
                          <input
                            type="checkbox"
                            checked={unblockTask}
                            disabled={submittingComment}
                            onChange={(e) => setUnblockTask(e.target.checked)}
                          />
                          <span>{t('tasks.inlineUnblockToggle')}</span>
                        </label>
                      ) : null}
                    </div>
                    <div className="diff-inline-actions">
                      <button
                        type="button"
                        className="btn primary hm-btn-inner"
                        disabled={submittingComment || !String(note ?? '').trim()}
                        aria-busy={submittingComment}
                        onClick={() => {
                          haptic('action')
                          submit(row)
                        }}
                      >
                        {submittingComment ? <Spinner size={12} /> : null}
                        <span>{submittingComment ? t('tasks.inlineCommentSubmitting') : t('tasks.inlineCommentSubmit')}</span>
                      </button>
                    </div>
                  </div>
                ) : null}
              </div>
            )
          })}
        </div>
      </ScrollRegion>
    </div>
  )
}
