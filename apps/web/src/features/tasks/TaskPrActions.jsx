/**
 * Two-step GitHub Pull Request creation control for TaskDetailSheet.
 * Uses HoldButton confirmation (matching CloseActions.jsx) and checks
 * `GET /api/capabilities` for `gh` CLI availability.
 */
import React, { useEffect, useState } from 'react'
import { api } from '../../api.js'
import { FormField, HoldButton } from '../../components/Ui.jsx'
import { useI18n } from '../../i18n/index.js'

const PROTECTED_PR_BRANCHES = new Set(['main', 'master', 'head'])

function classifyBranchBlock(raw) {
  const trimmed = String(raw ?? '').trim()
  if (!trimmed) return 'empty'
  if (PROTECTED_PR_BRANCHES.has(trimmed.toLowerCase())) return 'protected'
  if (
    trimmed.startsWith('+') ||
    trimmed.startsWith('-') ||
    trimmed.startsWith('/') ||
    trimmed.endsWith('/') ||
    trimmed.includes(':') ||
    trimmed.includes('..') ||
    trimmed.includes('@{') ||
    trimmed.includes('//') ||
    /\s/.test(trimmed) ||
    trimmed.endsWith('.lock') ||
    trimmed.endsWith('.')
  ) {
    return 'invalid'
  }
  return null
}

/**
 * @param {object} props
 * @param {string} props.board Board slug
 * @param {object} props.detail Task detail object
 * @param {{hasGhCli?: boolean, demo?: boolean}|null} [props.capabilities] Host capabilities from /api/capabilities
 * @param {(msg: string) => void} [props.notify] Toast notifier
 */
export function TaskPrActions({ board, detail, capabilities, notify }) {
  const { t } = useI18n()
  const defaultBranch = String(detail?.git?.branch || detail?.branch || '').trim()
  const defaultTitle = String(detail?.title || detail?.git?.subject || '').trim()

  const [open, setOpen] = useState(false)
  const [branch, setBranch] = useState(defaultBranch)
  const [title, setTitle] = useState(defaultTitle)
  const [body, setBody] = useState('')
  const [busy, setBusy] = useState(false)
  const [errorMsg, setErrorMsg] = useState('')
  const [errorCode, setErrorCode] = useState('')
  const [prUrl, setPrUrl] = useState('')

  useEffect(() => {
    setBranch(defaultBranch)
    setTitle(defaultTitle)
    setBody('')
    setErrorMsg('')
    setErrorCode('')
    setPrUrl('')
    setOpen(false)
  }, [detail?.id, defaultBranch, defaultTitle])

  const ghUnavailable = capabilities && !capabilities.demo && capabilities.hasGhCli === false
  const branchBlock = classifyBranchBlock(branch)
  const canSubmit = !busy && !ghUnavailable && !branchBlock && Boolean(title.trim())

  const createPr = async () => {
    if (!canSubmit || classifyBranchBlock(branch)) return
    setBusy(true)
    setErrorMsg('')
    setErrorCode('')
    try {
      const res = await api(
        `/api/boards/${encodeURIComponent(board)}/tasks/${encodeURIComponent(detail.id)}/pr`,
        {
          method: 'POST',
          body: {
            branch: branch.trim(),
            title: title.trim(),
            body: body.trim(),
          },
        },
      )
      if (res?.ok === false) {
        const msg = res?.error || res?.reason || t('err.GH_PR_CREATE_FAILED')
        setErrorCode(String(res?.code ?? ''))
        setErrorMsg(msg)
        notify?.(msg)
        return
      }
      const url = String(res?.url ?? '').trim()
      setPrUrl(url)
      notify?.(t('tasks.prCreated'))
    } catch (e) {
      setErrorCode(String(e?.code ?? ''))
      setErrorMsg(e?.message || t('err.GH_PR_CREATE_FAILED'))
      notify?.(e?.message || t('err.GH_PR_CREATE_FAILED'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="pr-actions">
      <button
        className="btn pr-toggle-btn"
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        {open ? t('tasks.prClose') : t('tasks.prOpen')}
      </button>

      {prUrl ? (
        <div className="pr-result" role="status">
          <span>{t('tasks.prCreatedLinkLabel')}</span>
          <a href={prUrl} target="_blank" rel="noopener noreferrer" className="mono pr-link">
            {prUrl}
          </a>
        </div>
      ) : null}

      {open ? (
        <div className="card pr-panel">
          {ghUnavailable ? (
            <div className="pr-warning" role="alert">
              <b>{t('tasks.prGhMissingTitle')}</b>
              <p>{t('tasks.prGhMissingHint')}</p>
            </div>
          ) : null}

          <FormField label={t('tasks.prBranchLabel')}>
            <input
              type="text"
              className="inp mono"
              value={branch}
              disabled={busy || ghUnavailable}
              placeholder="feat/my-branch"
              onChange={(e) => setBranch(e.target.value.slice(0, 120))}
            />
          </FormField>

          {branchBlock === 'protected' || branchBlock === 'invalid' ? (
            <div className="pr-warning" role="alert">
              <span>
                {branchBlock === 'protected'
                  ? t('tasks.prProtectedBranchWarning')
                  : t('tasks.prInvalidBranchWarning')}
              </span>
            </div>
          ) : null}

          <FormField label={t('tasks.prTitleLabel')}>
            <input
              type="text"
              className="inp"
              value={title}
              disabled={busy || ghUnavailable}
              placeholder={t('tasks.prTitlePlaceholder')}
              onChange={(e) => setTitle(e.target.value.slice(0, 200))}
            />
          </FormField>

          <FormField label={t('tasks.prBodyLabel')}>
            <textarea
              className="inp"
              rows={2}
              style={{ resize: 'vertical', fontFamily: 'inherit' }}
              value={body}
              disabled={busy || ghUnavailable}
              placeholder={t('tasks.prBodyPlaceholder')}
              onChange={(e) => setBody(e.target.value.slice(0, 4000))}
            />
          </FormField>

          {errorMsg ? (
            <div className="pr-warning" role="alert">
              <span>{errorMsg}</span>
              {errorCode === 'GH_AUTH_REQUIRED' || errorCode === 'GH_CLI_MISSING' ? (
                <p>{t('tasks.prGhMissingHint')}</p>
              ) : null}
            </div>
          ) : null}

          <div className="pr-hold-wrap">
            <HoldButton
              tone="safe"
              label={busy ? t('tasks.prCreating') : t('tasks.prHoldLabel')}
              sub={t('tasks.prHoldSub')}
              disabled={!canSubmit}
              onFire={createPr}
            />
          </div>
        </div>
      ) : null}
    </div>
  )
}
