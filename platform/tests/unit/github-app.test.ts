import { describe, it, expect, vi, beforeEach } from 'vitest'

const mockGetRef = vi.fn()
const mockCreateRef = vi.fn()
const mockGetContent = vi.fn()
const mockCreateOrUpdateFileContents = vi.fn()
const mockPullsCreate = vi.fn()
const mockPullsMerge = vi.fn()
const mockChecksList = vi.fn()
const mockGraphql = vi.fn()

vi.mock('@octokit/rest', () => ({
  Octokit: vi.fn().mockImplementation(() => ({
    git: { getRef: mockGetRef, createRef: mockCreateRef },
    repos: { getContent: mockGetContent, createOrUpdateFileContents: mockCreateOrUpdateFileContents },
    pulls: { create: mockPullsCreate, merge: mockPullsMerge },
    checks: { listForRef: mockChecksList },
    graphql: mockGraphql,
  })),
}))

vi.mock('@octokit/auth-app', () => ({
  createAppAuth: vi.fn(),
}))

process.env.GITHUB_APP_ID = '12345'
process.env.GITHUB_APP_PRIVATE_KEY = 'mock-key-for-stubbed-auth'
process.env.GITHUB_APP_INSTALLATION_ID = '99999'
process.env.GITHUB_REPO_OWNER = 'test-owner'
process.env.GITHUB_REPO_NAME = 'test-repo'

import {
  octokit, getMainHeadSha, getFileContent, createBranch, commitFile,
  openDraftPullRequest, getCheckStatus, squashMergePullRequest,
  _resetGithubAppCacheForTests,
} from '@/lib/github-app'

beforeEach(() => {
  _resetGithubAppCacheForTests()
  vi.clearAllMocks()
})

describe('octokit()', () => {
  it('returns a cached Octokit instance + config', () => {
    const a = octokit()
    const b = octokit()
    expect(a.octokit).toBe(b.octokit)
    expect(a.cfg.owner).toBe('test-owner')
    expect(a.cfg.repo).toBe('test-repo')
  })
})

describe('getMainHeadSha', () => {
  it('returns the sha of refs/heads/main', async () => {
    mockGetRef.mockResolvedValueOnce({ data: { object: { sha: 'abc123' } } })
    expect(await getMainHeadSha()).toBe('abc123')
    expect(mockGetRef).toHaveBeenCalledWith({
      owner: 'test-owner',
      repo: 'test-repo',
      ref: 'heads/main',
    })
  })
})

describe('getFileContent', () => {
  it('decodes base64 file content', async () => {
    const content = 'export const x = 1\n'
    mockGetContent.mockResolvedValueOnce({
      data: {
        content: Buffer.from(content).toString('base64'),
        sha: 'blob123',
      },
    })
    const result = await getFileContent('src/lib/foo.ts')
    expect(result).toEqual({ content, sha: 'blob123' })
  })

  it('returns null for 404', async () => {
    const err: any = new Error('Not Found')
    err.status = 404
    mockGetContent.mockRejectedValueOnce(err)
    expect(await getFileContent('nope.ts')).toBeNull()
  })

  it('returns null when path resolves to a directory', async () => {
    mockGetContent.mockResolvedValueOnce({ data: [{ type: 'dir' }] })
    expect(await getFileContent('src/lib')).toBeNull()
  })
})

describe('createBranch', () => {
  it('creates a fresh branch from a sha', async () => {
    mockCreateRef.mockResolvedValueOnce({})
    await createBranch('claude/fix-abc-i1', 'sha456')
    expect(mockCreateRef).toHaveBeenCalledWith({
      owner: 'test-owner',
      repo: 'test-repo',
      ref: 'refs/heads/claude/fix-abc-i1',
      sha: 'sha456',
    })
  })

  it('is idempotent when branch already exists with the same sha', async () => {
    const err: any = new Error('Reference already exists')
    err.status = 422
    mockCreateRef.mockRejectedValueOnce(err)
    mockGetRef.mockResolvedValueOnce({ data: { object: { sha: 'sha456' } } })
    await expect(createBranch('claude/fix-abc-i1', 'sha456')).resolves.toBeUndefined()
  })

  it('throws when branch exists with a different sha', async () => {
    const err: any = new Error('Reference already exists')
    err.status = 422
    mockCreateRef.mockRejectedValueOnce(err)
    mockGetRef.mockResolvedValueOnce({ data: { object: { sha: 'OTHER' } } })
    await expect(createBranch('claude/fix-abc-i1', 'sha456')).rejects.toThrow(/exists with sha OTHER/)
  })
})

describe('commitFile', () => {
  it('passes base64-encoded content + oldSha', async () => {
    mockCreateOrUpdateFileContents.mockResolvedValueOnce({
      data: { commit: { sha: 'newcommit' } },
    })
    const newSha = await commitFile({
      branch: 'claude/fix-x-i1',
      path: 'src/lib/foo.ts',
      newContent: 'new code\n',
      oldSha: 'blob123',
      message: 'claude: fix x',
    })
    expect(newSha).toBe('newcommit')
    const call = mockCreateOrUpdateFileContents.mock.calls[0][0]
    expect(call.path).toBe('src/lib/foo.ts')
    expect(Buffer.from(call.content, 'base64').toString('utf8')).toBe('new code\n')
    expect(call.sha).toBe('blob123')
  })
})

describe('openDraftPullRequest', () => {
  it('opens with draft=true', async () => {
    mockPullsCreate.mockResolvedValueOnce({
      data: { number: 42, html_url: 'https://github.com/test-owner/test-repo/pull/42' },
    })
    const pr = await openDraftPullRequest({
      branch: 'claude/fix-x-i1',
      title: '[claude-fix] foo',
      body: 'body',
    })
    expect(pr.number).toBe(42)
    expect(mockPullsCreate.mock.calls[0][0].draft).toBe(true)
  })
})

describe('getCheckStatus', () => {
  it('returns success when all required checks pass', async () => {
    mockChecksList.mockResolvedValueOnce({
      data: {
        check_runs: [
          { name: 'build', status: 'completed', conclusion: 'success' },
          { name: 'test', status: 'completed', conclusion: 'success' },
        ],
      },
    })
    const r = await getCheckStatus('sha', ['build', 'test'])
    expect(r.state).toBe('success')
  })

  it('returns pending when a required check is still running', async () => {
    mockChecksList.mockResolvedValueOnce({
      data: {
        check_runs: [
          { name: 'build', status: 'completed', conclusion: 'success' },
          { name: 'test', status: 'in_progress', conclusion: null },
        ],
      },
    })
    expect((await getCheckStatus('sha', ['build', 'test'])).state).toBe('pending')
  })

  it('returns failure when a required check failed', async () => {
    mockChecksList.mockResolvedValueOnce({
      data: {
        check_runs: [
          { name: 'build', status: 'completed', conclusion: 'success' },
          { name: 'test', status: 'completed', conclusion: 'failure' },
        ],
      },
    })
    expect((await getCheckStatus('sha', ['build', 'test'])).state).toBe('failure')
  })

  it('returns pending when a required check is missing entirely', async () => {
    mockChecksList.mockResolvedValueOnce({
      data: { check_runs: [{ name: 'build', status: 'completed', conclusion: 'success' }] },
    })
    expect((await getCheckStatus('sha', ['build', 'test'])).state).toBe('pending')
  })
})

describe('squashMergePullRequest', () => {
  it('uses merge_method: squash', async () => {
    mockPullsMerge.mockResolvedValueOnce({ data: { merged: true, sha: 'mergecommit' } })
    const r = await squashMergePullRequest(42)
    expect(r.merged).toBe(true)
    expect(r.sha).toBe('mergecommit')
    expect(mockPullsMerge.mock.calls[0][0].merge_method).toBe('squash')
  })
})
