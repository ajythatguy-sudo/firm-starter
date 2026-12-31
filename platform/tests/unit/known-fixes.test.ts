import { describe, it, expect, beforeEach } from 'vitest'
import path from 'path'
import {
  loadKnownFixes, matchKnownFix, summarizeMatch,
  _resetKnownFixesCacheForTests,
} from '@/lib/known-fixes'

const FIXTURE = path.join(process.cwd(), 'config', 'bot', 'known-fixes.yaml')

describe('loadKnownFixes', () => {
  beforeEach(() => _resetKnownFixesCacheForTests())

  it('reads + validates the production YAML', () => {
    const fixes = loadKnownFixes(FIXTURE)
    expect(fixes.length).toBeGreaterThan(0)
    expect(fixes[0]).toHaveProperty('id')
    expect(fixes[0]).toHaveProperty('match')
    expect(fixes[0]).toHaveProperty('action')
  })

  it('caches across calls', () => {
    const a = loadKnownFixes(FIXTURE)
    const b = loadKnownFixes(FIXTURE)
    expect(a).toBe(b)
  })
})

describe('matchKnownFix', () => {
  beforeEach(() => _resetKnownFixesCacheForTests())

  it('matches the Vol HistoricalTrades wrapper bug', () => {
    const fixes = loadKnownFixes(FIXTURE)
    const result = matchKnownFix({
      message: 'TypeError: result.data.map is not a function',
      filePath: 'src/app/api/cron/sync-trades/route.ts',
    }, fixes)
    expect(result).not.toBeNull()
    expect(result!.fix.id).toBe('vol-historical-trades-wrapper')
    expect(result!.matchedFilePath).toBe(true)
  })

  it('matches the Authnet refId bug by signature', () => {
    const fixes = loadKnownFixes(FIXTURE)
    const result = matchKnownFix({
      message: 'E00114 — refId too long',
    }, fixes)
    expect(result).not.toBeNull()
    expect(result!.fix.id).toBe('authnet-refid-truncation')
  })

  it('matches the Mercury write-attempt block', () => {
    const fixes = loadKnownFixes(FIXTURE)
    const result = matchKnownFix({
      message: 'TypeError: mercury.RequestSendMoney is not a function',
      filePath: 'src/lib/mercury-read.ts',
    }, fixes)
    expect(result).not.toBeNull()
    expect(result!.fix.action.type).toBe('block')
  })

  it('returns null for unrelated errors', () => {
    const fixes = loadKnownFixes(FIXTURE)
    const result = matchKnownFix({
      message: 'completely random error nothing matches',
      filePath: 'src/components/SomeFile.tsx',
    }, fixes)
    expect(result).toBeNull()
  })

  it('requires file_path narrowing when declared', () => {
    const fixes = loadKnownFixes(FIXTURE)

    const result = matchKnownFix({
      message: 'result.data.map is not a function',
      filePath: 'src/components/UnrelatedFile.tsx',
    }, fixes)
    expect(result).toBeNull()
  })

  it('skips disabled entries', () => {
    const customFixes = [
      {
        id: 'disabled-rule',
        enabled: false,
        name: 'should not match',
        description: '',
        match: { message_contains: ['always_match'] },
        action: { type: 'notify_admin' as const, runbook_link: '', message: '' },
      },
    ]
    expect(matchKnownFix({ message: 'always_match' }, customFixes)).toBeNull()
  })

  it('case-insensitive substring matching', () => {
    const fixes = loadKnownFixes(FIXTURE)
    const result = matchKnownFix({
      message: 'WEBHOOK RETURNED 500 from Authnet',
      filePath: 'src/app/api/webhooks/authnet/route.ts',
    }, fixes)
    expect(result).not.toBeNull()
    expect(result!.fix.id).toBe('webhook-500-causes-deactivation')
  })
})

describe('summarizeMatch', () => {
  it('renders a Discord-embed-friendly summary with runbook link', () => {
    const fixes = loadKnownFixes(FIXTURE)
    const result = matchKnownFix({
      message: 'E00114',
    }, fixes)
    const summary = summarizeMatch(result!)
    expect(summary).toContain('📒')
    expect(summary).toContain('Authnet refId')
    expect(summary).toContain('Runbook')
  })

  it('flags blocked actions clearly', () => {
    const customMatch = {
      fix: {
        id: 'x',
        enabled: true,
        name: 'X',
        description: 'foo',
        match: {},
        action: { type: 'block' as const, runbook_link: '', message: '' },
      },
      matchedSubstrings: [],
      matchedFilePath: false,
      matchedSignature: false,
    }
    expect(summarizeMatch(customMatch)).toContain('⛔')
  })
})
