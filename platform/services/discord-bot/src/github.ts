import { Octokit } from '@octokit/rest'
import { createAppAuth } from '@octokit/auth-app'

let _client: Octokit | null = null
let _config: { owner: string; repo: string } | null = null

function client(): { octokit: Octokit; cfg: { owner: string; repo: string } } {
  if (_client && _config) return { octokit: _client, cfg: _config }
  const appId = process.env.GITHUB_APP_ID
  const rawKey = process.env.GITHUB_APP_PRIVATE_KEY
  const installationId = process.env.GITHUB_APP_INSTALLATION_ID
  const owner = process.env.GITHUB_REPO_OWNER
  const repo = process.env.GITHUB_REPO_NAME
  if (!appId || !rawKey || !installationId || !owner || !repo) {
    throw new Error('[bot/github] missing GITHUB_APP_* env vars')
  }
  const privateKey = rawKey.includes('-----BEGIN')
    ? rawKey
    : Buffer.from(rawKey, 'base64').toString('utf8')
  _client = new Octokit({
    authStrategy: createAppAuth,
    auth: { appId, privateKey, installationId },
  })
  _config = { owner, repo }
  return { octokit: _client, cfg: _config }
}

export async function getCheckStatus(commitSha: string, requiredChecks: string[]): Promise<{
  state: 'success' | 'pending' | 'failure'
  details: Array<{ name: string; conclusion: string | null; status: string }>
}> {
  const { octokit, cfg } = client()
  const runs = await octokit.checks.listForRef({
    owner: cfg.owner,
    repo: cfg.repo,
    ref: commitSha,
    per_page: 100,
  })
  type CheckRun = { name: string; status: string; conclusion: string | null }
  const checks = runs.data.check_runs as unknown as CheckRun[]
  const matched = requiredChecks.map((name: string) => {
    const run = checks.find((c: CheckRun) => c.name === name)
    return {
      name,
      status: run?.status ?? 'queued',
      conclusion: run?.conclusion ?? null,
    }
  })
  if (matched.some((c: { status: string }) => c.status !== 'completed')) {
    return { state: 'pending', details: matched }
  }
  if (matched.every((c: { conclusion: string | null }) => c.conclusion === 'success')) {
    return { state: 'success', details: matched }
  }
  return { state: 'failure', details: matched }
}

export async function getPullRequestHeadSha(prNumber: number): Promise<string | null> {
  const { octokit, cfg } = client()
  try {
    const res = await octokit.pulls.get({
      owner: cfg.owner,
      repo: cfg.repo,
      pull_number: prNumber,
    })
    return res.data.head.sha
  } catch {
    return null
  }
}

export async function markReadyForReview(prNumber: number): Promise<boolean> {
  const { octokit, cfg } = client()
  try {
    const node = await octokit.graphql<{ repository: { pullRequest: { id: string } } }>(
      `query($owner:String!,$repo:String!,$num:Int!) {
         repository(owner:$owner, name:$repo) { pullRequest(number:$num) { id } }
       }`,
      { owner: cfg.owner, repo: cfg.repo, num: prNumber },
    )
    await octokit.graphql(
      `mutation($id:ID!) {
         markPullRequestReadyForReview(input:{pullRequestId:$id}) {
           pullRequest { isDraft }
         }
       }`,
      { id: node.repository.pullRequest.id },
    )
    return true
  } catch (err: any) {
    console.error('[bot/github] markReadyForReview failed:', err?.message)
    return false
  }
}

export async function squashMerge(prNumber: number, commitMessage?: string): Promise<{ merged: boolean; sha: string | null; error?: string }> {
  const { octokit, cfg } = client()
  try {
    const res = await octokit.pulls.merge({
      owner: cfg.owner,
      repo: cfg.repo,
      pull_number: prNumber,
      merge_method: 'squash',
      commit_message: commitMessage,
    })
    return { merged: !!res.data.merged, sha: res.data.sha ?? null }
  } catch (err: any) {
    return { merged: false, sha: null, error: err?.message ?? 'merge failed' }
  }
}
