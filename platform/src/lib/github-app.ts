import { Octokit } from '@octokit/rest'
import { createAppAuth } from '@octokit/auth-app'

export interface GitHubAppConfig {
  appId: string
  privateKey: string
  installationId: string
  owner: string
  repo: string
}

function loadConfig(): GitHubAppConfig {
  const appId = process.env.GITHUB_APP_ID
  const rawKey = process.env.GITHUB_APP_PRIVATE_KEY
  const installationId = process.env.GITHUB_APP_INSTALLATION_ID
  const owner = process.env.GITHUB_REPO_OWNER
  const repo = process.env.GITHUB_REPO_NAME
  if (!appId || !rawKey || !installationId || !owner || !repo) {
    throw new Error(
      '[github-app] Missing GITHUB_APP_ID / GITHUB_APP_PRIVATE_KEY / ' +
      'GITHUB_APP_INSTALLATION_ID / GITHUB_REPO_OWNER / GITHUB_REPO_NAME',
    )
  }

  const privateKey = rawKey.includes('-----BEGIN')
    ? rawKey
    : Buffer.from(rawKey, 'base64').toString('utf8')
  return { appId, privateKey, installationId, owner, repo }
}

let _octokit: Octokit | null = null
let _config: GitHubAppConfig | null = null

export function octokit(): { octokit: Octokit; cfg: GitHubAppConfig } {
  if (_octokit && _config) return { octokit: _octokit, cfg: _config }
  _config = loadConfig()
  _octokit = new Octokit({
    authStrategy: createAppAuth,
    auth: {
      appId: _config.appId,
      privateKey: _config.privateKey,
      installationId: _config.installationId,
    },
  })
  return { octokit: _octokit, cfg: _config }
}

export async function getMainHeadSha(): Promise<string> {
  const { octokit: o, cfg } = octokit()
  const ref = await o.git.getRef({
    owner: cfg.owner,
    repo: cfg.repo,
    ref: 'heads/main',
  })
  return ref.data.object.sha
}

export async function getFileContent(filePath: string, ref?: string): Promise<{ content: string; sha: string } | null> {
  const { octokit: o, cfg } = octokit()
  try {
    const res = await o.repos.getContent({
      owner: cfg.owner,
      repo: cfg.repo,
      path: filePath,
      ref,
    })
    if (Array.isArray(res.data)) return null
    if (!('content' in res.data) || !res.data.content) return null
    const content = Buffer.from(res.data.content, 'base64').toString('utf8')
    return { content, sha: res.data.sha }
  } catch (err: any) {
    if (err.status === 404) return null
    throw err
  }
}

export async function createBranch(branchName: string, fromSha: string): Promise<void> {
  const { octokit: o, cfg } = octokit()
  try {
    await o.git.createRef({
      owner: cfg.owner,
      repo: cfg.repo,
      ref: `refs/heads/${branchName}`,
      sha: fromSha,
    })
  } catch (err: any) {
    if (err.status !== 422) throw err

    const existing = await o.git.getRef({
      owner: cfg.owner,
      repo: cfg.repo,
      ref: `heads/${branchName}`,
    })
    if (existing.data.object.sha !== fromSha) {
      throw new Error(`[github-app] Branch ${branchName} exists with sha ${existing.data.object.sha}, expected ${fromSha}`)
    }
  }
}

export async function commitFile(input: {
  branch: string
  path: string
  newContent: string
  oldSha: string
  message: string
}): Promise<string> {
  const { octokit: o, cfg } = octokit()
  const res = await o.repos.createOrUpdateFileContents({
    owner: cfg.owner,
    repo: cfg.repo,
    path: input.path,
    message: input.message,
    content: Buffer.from(input.newContent).toString('base64'),
    branch: input.branch,
    sha: input.oldSha,
  })
  return res.data.commit?.sha ?? ''
}

export async function openDraftPullRequest(input: {
  branch: string
  title: string
  body: string
}): Promise<{ number: number; url: string }> {
  const { octokit: o, cfg } = octokit()
  const res = await o.pulls.create({
    owner: cfg.owner,
    repo: cfg.repo,
    head: input.branch,
    base: 'main',
    title: input.title,
    body: input.body,
    draft: true,
  })
  return { number: res.data.number, url: res.data.html_url }
}

export async function getCheckStatus(commitSha: string, requiredChecks: string[]): Promise<{
  state: 'success' | 'pending' | 'failure'
  details: Array<{ name: string; conclusion: string | null; status: string }>
}> {
  const { octokit: o, cfg } = octokit()
  const runs = await o.checks.listForRef({
    owner: cfg.owner,
    repo: cfg.repo,
    ref: commitSha,
    per_page: 100,
  })

  type CheckRun = { name: string; status: string; conclusion: string | null }
  const checks = runs.data.check_runs as unknown as CheckRun[]
  const matchedChecks = requiredChecks.map((name: string) => {
    const run = checks.find((c: CheckRun) => c.name === name)
    return {
      name,
      status: run?.status ?? 'queued',
      conclusion: run?.conclusion ?? null,
    }
  })

  if (matchedChecks.some((c: { status: string }) => c.status !== 'completed')) {
    return { state: 'pending', details: matchedChecks }
  }

  if (matchedChecks.every((c: { conclusion: string | null }) => c.conclusion === 'success')) {
    return { state: 'success', details: matchedChecks }
  }
  return { state: 'failure', details: matchedChecks }
}

export async function markPullRequestReadyForReview(prNumber: number): Promise<void> {
  const { octokit: o, cfg } = octokit()

  try {
    const node = await o.graphql<{ repository: { pullRequest: { id: string } } }>(
      `query($owner:String!,$repo:String!,$num:Int!) {
         repository(owner:$owner, name:$repo) { pullRequest(number:$num) { id } }
       }`,
      { owner: cfg.owner, repo: cfg.repo, num: prNumber },
    )
    await o.graphql(
      `mutation($id:ID!) { markPullRequestReadyForReview(input:{pullRequestId:$id}) {
         pullRequest { isDraft }
       } }`,
      { id: node.repository.pullRequest.id },
    )
  } catch (err: any) {

    console.error('[github-app] markPullRequestReadyForReview failed:', err?.message)
  }
}

export async function squashMergePullRequest(prNumber: number, commitMessage?: string): Promise<{ merged: boolean; sha: string | null }> {
  const { octokit: o, cfg } = octokit()
  const res = await o.pulls.merge({
    owner: cfg.owner,
    repo: cfg.repo,
    pull_number: prNumber,
    merge_method: 'squash',
    commit_message: commitMessage,
  })
  return { merged: !!res.data.merged, sha: res.data.sha ?? null }
}

export function _resetGithubAppCacheForTests(): void {
  _octokit = null
  _config = null
}
