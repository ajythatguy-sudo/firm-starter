import { readFileSync } from 'fs'
import { describe, expect, it } from 'vitest'

import {
  resolveWealthchartsEvidenceWindow,
  wealthchartsContinuityProvesWindow,
} from '@/lib/wealthcharts-evidence-window'

const read = (rel: string) => readFileSync(new URL('../../' + rel, import.meta.url), 'utf8')

const REQUEST = '2026-07-14T16:13:05.556Z'
const ADDED = {
  cursor: '1782954643293-0',
  observedAt: '2026-07-02T01:10:43.293Z',
  source: 'provider_account_added_event' as const,
}

const LATE_WATERMARK = '1785198155839-0'
const LIVE_PREFIX = '1785351439277-0'

describe('wealthchartsContinuityProvesWindow (the shared union rule)', () => {
  const START = ADDED.cursor
  const END = '1784045585556-18446744073709551615'

  it('live alone proves when the watermark reaches back to the start', () => {
    const r = wealthchartsContinuityProvesWindow(null, START, END,
      { watermark: '1782954643292-0', prefix: LIVE_PREFIX })
    expect(r).toMatchObject({ proven: true, source: 'live', floor: '1782954643292-0' })
  })

  it('a checkpoint spanning the whole window proves ALONE, even with live broken', () => {
    const r = wealthchartsContinuityProvesWindow(
      { verifiedFromCursor: '1782954643292-0', verifiedThroughCursor: '1784045586000-0' },
      START, END, { watermark: null, prefix: null })
    expect(r).toMatchObject({ proven: true, source: 'checkpoint', floor: '1782954643292-0' })
  })

  it('OVERLAPPING union proves: checkpoint reaches the start, live covers the end', () => {
    const r = wealthchartsContinuityProvesWindow(
      { verifiedFromCursor: '1782954643292-0', verifiedThroughCursor: '1783000000000-0' },
      START, END,
      { watermark: '1782999999999-0', prefix: LIVE_PREFIX })
    expect(r).toMatchObject({ proven: true, source: 'union', floor: '1782954643292-0' })
  })

  it('DISJOINT intervals NEVER merge — the P0 trap', () => {

    const r = wealthchartsContinuityProvesWindow(
      { verifiedFromCursor: '1782954643292-0', verifiedThroughCursor: '1783000000000-0' },
      START, END,
      { watermark: '1784000000000-0', prefix: LIVE_PREFIX })
    expect(r.proven).toBe(false)
  })

  it('a checkpoint that misses the start proves nothing', () => {
    const r = wealthchartsContinuityProvesWindow(
      { verifiedFromCursor: '1782954643294-0', verifiedThroughCursor: '1785000000000-0' },
      START, END, { watermark: null, prefix: null })
    expect(r.proven).toBe(false)
  })

  it('malformed cursors behave exactly like no checkpoint', () => {
    for (const bad of ['garbage', '', '123'] as const) {
      const r = wealthchartsContinuityProvesWindow(
        { verifiedFromCursor: bad, verifiedThroughCursor: '1785000000000-0' },
        START, END, { watermark: null, prefix: null })
      expect(r.proven).toBe(false)
    }
  })
})

describe('resolver slot (b): recovered first cycle via checkpoint', () => {
  const liveBrokenPrefix = {
    cursor: LIVE_PREFIX,
    continuousSinceCursor: LATE_WATERMARK,
  }

  it('without a checkpoint, the stuck-payout shape still refuses (0/24 wrongly rescued)', () => {
    const result = resolveWealthchartsEvidenceWindow({
      requestCreatedAt: REQUEST,
      firstCycle: true,
      currentVerifiedPrefix: liveBrokenPrefix,
      accountIngestLowerBound: ADDED,
    })
    expect(result.source).toBe('unverified')
    expect(result.failureReason).toBe('retained_stream_starts_after_account_added')
  })

  it('a checkpoint spanning [added, request] recovers it', () => {
    const result = resolveWealthchartsEvidenceWindow({
      requestCreatedAt: REQUEST,
      firstCycle: true,
      currentVerifiedPrefix: liveBrokenPrefix,
      accountIngestLowerBound: ADDED,
      accountCheckpoint: {
        verifiedFromCursor: '1782954643292-0',
        verifiedThroughCursor: '1784045586000-0',
      },
    })
    expect(result).toMatchObject({
      source: 'recovered_first_cycle',
      startVerified: true,
      ingestPrefixVerified: true,
      retainedFirstCursorAtProof: '1782954643292-0',
    })
  })

  it('a checkpoint short of the request needs the OVERLAPPING live prefix', () => {
    const shortCp = {
      verifiedFromCursor: '1782954643292-0',
      verifiedThroughCursor: '1783500000000-0',
    }

    const disjoint = resolveWealthchartsEvidenceWindow({
      requestCreatedAt: REQUEST,
      firstCycle: true,
      currentVerifiedPrefix: liveBrokenPrefix,
      accountIngestLowerBound: ADDED,
      accountCheckpoint: shortCp,
    })
    expect(disjoint.source).toBe('unverified')

    const overlapping = resolveWealthchartsEvidenceWindow({
      requestCreatedAt: REQUEST,
      firstCycle: true,
      currentVerifiedPrefix: { cursor: LIVE_PREFIX, continuousSinceCursor: '1783400000000-0' },
      accountIngestLowerBound: ADDED,
      accountCheckpoint: shortCp,
    })
    expect(overlapping.source).toBe('recovered_first_cycle')
  })

  it('a checkpoint can never substitute the account-added proof itself', () => {
    const result = resolveWealthchartsEvidenceWindow({
      requestCreatedAt: REQUEST,
      firstCycle: true,
      currentVerifiedPrefix: liveBrokenPrefix,
      accountIngestLowerBound: null,
      accountCheckpoint: {
        verifiedFromCursor: '1782954643292-0',
        verifiedThroughCursor: '1785400000000-0',
      },
    })
    expect(result.source).toBe('unverified')
    expect(result.failureReason).toBe('provider_account_added_proof_missing')
  })

  it('a checkpoint can never rescue a LATER cycle without its frozen cursor', () => {
    const result = resolveWealthchartsEvidenceWindow({
      requestCreatedAt: REQUEST,
      firstCycle: false,
      currentVerifiedPrefix: liveBrokenPrefix,
      accountIngestLowerBound: null,
      accountCheckpoint: {
        verifiedFromCursor: '1782954643292-0',
        verifiedThroughCursor: '1785400000000-0',
      },
    })
    expect(result.source).toBe('unverified')
    expect(result.failureReason).toBe('later_cycle_cursor_not_frozen')
  })
})

describe('resolver slot (a): frozen-window rescue via checkpoint', () => {
  const frozenWindow = {
    startExclusive: ADDED.cursor,
    endInclusive: '1784045585000-2',
    startVerified: true,
    ingestPrefixVerified: true,
    riskResetVerified: true,

    continuityFloorCursorAtFreeze: '1783999999999-0',
  }

  it('a frozen verified window whose floor failed at freeze verifies from a spanning checkpoint, live broken', () => {
    const result = resolveWealthchartsEvidenceWindow({
      requestCreatedAt: REQUEST,
      firstCycle: true,
      frozenWindow,
      currentVerifiedPrefix: null,
      accountIngestLowerBound: null,
      accountCheckpoint: {
        verifiedFromCursor: '1782954643292-0',
        verifiedThroughCursor: '1784045586000-0',
      },
    })
    expect(result.source).toBe('frozen_verified')
    expect(result.ingestPrefixVerified).toBe(true)
  })

  it('a checkpoint short of the frozen end does NOT rescue when live is broken', () => {
    const result = resolveWealthchartsEvidenceWindow({
      requestCreatedAt: REQUEST,
      firstCycle: true,
      frozenWindow,
      currentVerifiedPrefix: null,
      accountIngestLowerBound: null,
      accountCheckpoint: {
        verifiedFromCursor: '1782954643292-0',
        verifiedThroughCursor: '1784045584000-0',
      },
    })
    expect(result.source).toBe('unverified')
  })

  it('a checkpoint must NOT rescue a frozen window whose own flags were false', () => {
    const result = resolveWealthchartsEvidenceWindow({
      requestCreatedAt: REQUEST,
      firstCycle: true,
      frozenWindow: { ...frozenWindow, ingestPrefixVerified: false, startVerified: false },
      currentVerifiedPrefix: null,
      accountIngestLowerBound: null,
      accountCheckpoint: {
        verifiedFromCursor: '1782954643292-0',
        verifiedThroughCursor: '1785400000000-0',
      },
    })

    expect(result.source).toBe('unverified')
    expect(result.ingestPrefixVerified).toBe(false)
  })
})

describe('cron SQL guards (source pins — the money lines)', () => {
  const db = read('src/lib/db.ts')

  it('the advance UPDATE requires contiguity AND strict advance', () => {
    const at = db.indexOf('UPDATE wc_account_evidence_checkpoints')
    expect(at).toBeGreaterThan(0)
    const stmt = db.slice(at, at + 500)

    expect(stmt).toMatch(/ROW\(\$3::numeric, \$4::numeric\) <= ROW/)

    expect(stmt).toMatch(/ROW\(\$5::numeric, \$6::numeric\)\s*>\s*ROW/)

    expect(stmt).not.toContain('verified_from_cursor =')
  })

  it('the INSERT is gated on watermark <= added cursor (backlog rescue impossible)', () => {
    const at = db.indexOf('INSERT INTO wc_account_evidence_checkpoints')
    expect(at).toBeGreaterThan(0)
    const region = db.slice(at - 2200, at)
    expect(region).toContain('ROW($1::numeric, $2::numeric) <= ROW(a.cursor_ms, a.cursor_sequence)')

    expect(region).toContain('ff.cursor_ms IS NULL')
  })

  it('the cron stamps NOTHING without a fresh proof carrying a chained watermark', () => {
    const at = db.indexOf('export async function advanceWealthchartsAccountEvidenceCheckpoints')
    const body = db.slice(at, at + 1600)
    expect(body).toContain("skipped: 'no_fresh_verified_prefix'")
    expect(body).toContain('continuousSinceCursor')
  })
})

describe('submit-route merge (source pins)', () => {
  const src = read('src/app/api/payouts/route.ts')

  it('merges the checkpoint floor only on OVERLAP', () => {
    const at = src.indexOf('const accountCheckpointAtFreeze')
    expect(at).toBeGreaterThan(0)
    const block = src.slice(at, at + 1200)
    expect(block).toContain('verifiedThroughCursor')
    expect(block).toContain('overlap != null && overlap <= 0')
  })

  it('freezes the merged checkpoint for audit', () => {
    expect(src).toContain('checkpointAtFreeze: accountCheckpointAtFreeze')
  })
})
