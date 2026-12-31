import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const dbSource = fs.readFileSync(
  path.join(process.cwd(), 'src/lib/db.ts'),
  'utf8',
)
const pollSource = fs.readFileSync(
  path.join(process.cwd(), 'src/lib/rithmic/poll.ts'),
  'utf8',
)

function exportedFunction(source: string, name: string): string {
  const start = source.indexOf(`export async function ${name}`)
  if (start === -1) {
    throw new Error(`Missing exported function ${name}`)
  }

  const next = source.indexOf('\nexport async function ', start + 1)
  return source.slice(start, next === -1 ? source.length : next)
}

function localFunction(source: string, name: string): string {
  const start = source.indexOf(`function ${name}`)
  if (start === -1) {
    throw new Error(`Missing local function ${name}`)
  }

  const next = source.indexOf('\nfunction ', start + 1)
  return source.slice(start, next === -1 ? source.length : next)
}

function compact(source: string): string {
  return source.replace(/\s+/g, ' ').trim()
}

describe('Rithmic vendor-ledger CAS contract', () => {
  it('does not overwrite terminal batch states with stale transitions', () => {
    const submitted = compact(
      exportedFunction(dbSource, 'markRithmicBatchSubmitted'),
    )
    const completed = compact(
      exportedFunction(dbSource, 'markRithmicBatchCompleted'),
    )
    const failed = exportedFunction(dbSource, 'markRithmicBatchFailed')
    const failedCompact = compact(failed)
    const unknown = compact(
      exportedFunction(dbSource, 'markRithmicBatchUnknownOutcome'),
    )
    const needsReview = compact(
      exportedFunction(dbSource, 'markRithmicBatchNeedsReview'),
    )

    expect(submitted).toContain(
      "WHERE id = $1 AND status = 'pending' RETURNING id",
    )
    expect(completed).toContain(
      "WHERE id = $1 AND status = 'completing' RETURNING id",
    )
    expect(failedCompact).toContain(
      'WHERE id = $1 AND status = ANY($3::text[]) RETURNING id',
    )
    expect(unknown).toContain(
      "WHERE id = $1 AND status IN ('pending', 'submitted') RETURNING id",
    )
    expect(needsReview).toContain(
      "WHERE id = $1 AND status IN ('submitted', 'unknown_outcome', 'completing') RETURNING id",
    )

    const failedParameters = failed.slice(
      0,
      failed.indexOf('): Promise<boolean>'),
    )
    expect(failedParameters).toContain("'pending'")
    expect(failedParameters).toContain("'submitted'")
    expect(failedParameters).toContain("'unknown_outcome'")
    expect(failedParameters).not.toContain("'completed'")
    expect(failedParameters).not.toContain("'completing'")
    expect(failedParameters).not.toContain("'needs_review'")

    expect(submitted).toContain('return rows.length > 0')
    for (const transition of [
      completed,
      failedCompact,
      unknown,
      needsReview,
    ]) {
      expect(transition).toContain('return (rowCount ?? 0) > 0')
    }
  })

  it('keeps outgoing acknowledgement transitions monotonic', () => {
    const outgoingAck = compact(
      exportedFunction(dbSource, 'markRithmicOutgoingAck'),
    )

    expect(outgoingAck).toContain(
      "ack_state = 'in_flight' AND $2 IN ( 'not_dispatched', 'submitted', 'unknown_outcome' )",
    )
    expect(outgoingAck).toContain(
      "ack_state = 'processed' AND $2 = 'processed'",
    )
    expect(outgoingAck).not.toContain(
      "ack_state = 'processed' AND $2 = 'submitted'",
    )
  })

  it('orders every unresolved outcome by its best available ledger timestamp', () => {
    const listOpen = compact(
      exportedFunction(dbSource, 'listOpenRithmicBatches'),
    )

    expect(listOpen).toContain(
      "WHERE status IN ('submitted', 'unknown_outcome')",
    )
    expect(listOpen).toContain(
      "status = 'pending' AND op_type = 'set_liq_only'",
    )
    expect(listOpen).toContain(
      "payload_json ->> 'releaseCapability' = 'case_control_write'",
    )
    expect(listOpen).toContain(
      "transport_batch.status IN ('completed', 'failed')",
    )
    expect(listOpen).toContain(
      'FROM case_vendor_hold_operations AS operation',
    )
    expect(listOpen).toContain(
      'ORDER BY COALESCE(unknown_at, submitted_at, created_at) ASC, id ASC',
    )
    expect(listOpen).not.toContain('ORDER BY submitted_at ASC')
  })

  it('uses only bounded safe filenames for both the ledger and payload fallback', () => {
    const validator = localFunction(
      dbSource,
      'safeIntendedRithmicFilename',
    )
    const mapper = compact(localFunction(dbSource, 'mapBatchRow'))

    expect(validator).toContain("typeof value === 'string'")
    expect(validator).toContain('value.length > 0')
    expect(validator).toContain('value.length <= 200')
    expect(validator).toContain('/^[A-Za-z0-9.\\-]+$/.test(value)')
    expect(mapper).toContain(
      'submittedFilename: safeIntendedRithmicFilename(r.submitted_filename) ?? safeIntendedRithmicFilename(r.payload_json?.filename),',
    )
    expect(mapper).not.toContain(
      'r.submitted_filename ?? r.payload_json?.filename',
    )
  })

  it('quarantines a claimed acknowledgement instead of replaying side effects', () => {
    const claim = compact(
      exportedFunction(dbSource, 'claimRithmicBatchForCompletion'),
    )
    const quarantine = compact(
      exportedFunction(dbSource, 'quarantineRithmicBatchClaim'),
    )

    expect(claim).toContain(
      "allowedFrom: readonly RithmicBatchStatus[] = [ 'submitted', 'unknown_outcome', ]",
    )
    expect(claim).toContain(
      "SET status = 'completing', updated_at = NOW() WHERE id = $1 AND status = ANY($2::text[]) RETURNING id",
    )
    expect(quarantine).toContain(
      "SET status = 'needs_review', review_required_at = COALESCE(review_required_at, NOW()), updated_at = NOW(), last_error = $2 WHERE id = $1 AND status = 'completing' RETURNING id",
    )
    expect(quarantine).toContain('return (rowCount ?? 0) > 0')

    expect(dbSource).not.toContain('releaseRithmicBatchClaim')
    expect(pollSource).toContain('quarantineRithmicBatchClaim,')
    expect(pollSource).toContain('await quarantineRithmicBatchClaim(')
    expect(pollSource).not.toContain('await releaseRithmicBatchClaim(')
  })
})
