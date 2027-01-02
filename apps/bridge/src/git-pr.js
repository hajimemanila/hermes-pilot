import fs from 'node:fs'
import { outputOf } from './lib/cli.js'
import { buildAugmentedPath } from './capabilities.js'

const SAFE_REF_RE = /^[A-Za-z0-9._/@+-]+$/

/**
 * Push a task branch to origin and open a GitHub Pull Request via `gh pr create`.
 * All external CLI calls go through `runImpl` with argument arrays (zero shell interpolation).
 *
 * @param {{repo: string, head?: string, branch?: string, title?: string, body?: string, base?: string, draft?: boolean, runImpl: Function, subjectFn?: Function}} params
 * @returns {Promise<object>}
 */
export async function runPullRequestFlow({
  repo,
  head = '',
  branch = '',
  title = '',
  body = '',
  base = '',
  draft = false,
  runImpl,
  subjectFn,
}) {
  if (!repo) {
    return { ok: false, code: 'NO_GIT_RECORD', reason: 'This task has no Git record yet' }
  }
  if (!fs.existsSync(repo)) {
    return { ok: false, code: 'GIT_REPO_MISSING', reason: `The Git repository directory was not found: ${repo}` }
  }
  const rawBranch = String(branch ?? '').trim()
  if (!rawBranch || rawBranch.startsWith('-') || rawBranch.includes('..') || !SAFE_REF_RE.test(rawBranch)) {
    return { ok: false, code: 'PR_BRANCH_REQUIRED', reason: 'A valid Git branch name is required to create a pull request' }
  }
  const rawBase = String(base ?? '').trim()
  if (rawBase && (rawBase.startsWith('-') || rawBase.includes('..') || !SAFE_REF_RE.test(rawBase))) {
    return { ok: false, code: 'PR_BRANCH_REQUIRED', reason: 'The base branch name is invalid' }
  }

  const subj = head && typeof subjectFn === 'function' ? await subjectFn(repo, head) : ''
  const prTitle = String(title || subj || rawBranch).trim().slice(0, 200) || rawBranch
  const prBody = String(body ?? '').trim().slice(0, 8000)

  const pushRes = await runImpl('git', ['-C', repo, 'push', '-u', 'origin', rawBranch], {
    timeoutMs: 30_000,
    maxBuffer: 500_000,
    env: { GIT_PAGER: 'cat', GIT_TERMINAL_PROMPT: '0' },
  })
  if (!pushRes.ok) {
    const detail = outputOf(pushRes).slice(0, 400) || 'git push failed'
    return { ok: false, code: 'GIT_PUSH_FAILED', reason: detail, branch: rawBranch }
  }

  const ghArgs = ['pr', 'create', '--head', rawBranch, '--title', prTitle, '--body', prBody]
  if (rawBase) ghArgs.push('--base', rawBase)
  if (draft) ghArgs.push('--draft')

  const ghRes = await runImpl('gh', ghArgs, {
    cwd: repo,
    timeoutMs: 30_000,
    maxBuffer: 500_000,
    env: { PATH: buildAugmentedPath(), GH_PROMPT_DISABLED: '1' },
  })
  if (!ghRes.ok) {
    const out = outputOf(ghRes)
    if (ghRes.code === null && /ENOENT|spawn gh|not found/i.test(ghRes.stderr || out)) {
      return { ok: false, code: 'GH_CLI_MISSING', reason: 'GitHub CLI (gh) is not installed on the host', branch: rawBranch }
    }
    if (/not logged into|gh auth login|authentication|http 401|bad credentials|no github hosts/i.test(out)) {
      return {
        ok: false,
        code: 'GH_AUTH_REQUIRED',
        reason: out.slice(0, 400) || 'GitHub CLI (gh) is not authenticated',
        branch: rawBranch,
      }
    }
    return {
      ok: false,
      code: 'GH_PR_CREATE_FAILED',
      reason: out.slice(0, 400) || 'gh pr create failed',
      branch: rawBranch,
    }
  }

  const combined = outputOf(ghRes)
  const urlMatch = combined.match(/https?:\/\/\S+/)
  const url = urlMatch ? urlMatch[0] : String(ghRes.stdout ?? '').trim()
  return {
    ok: true,
    url,
    branch: rawBranch,
    title: prTitle,
    output: combined.slice(0, 400),
  }
}
