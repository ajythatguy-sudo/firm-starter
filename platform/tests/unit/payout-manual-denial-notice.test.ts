import { readFileSync } from 'fs'
import { resolve } from 'path'
import { describe, expect, it } from 'vitest'

function manualRejectionSql(): string {
  const source = readFileSync(resolve(process.cwd(), 'src/lib/db.ts'), 'utf8')
  const start = source.indexOf("if (newStatus === 'rejected') {")
  expect(start).toBeGreaterThan(-1)
  const end = source.indexOf('SELECT * FROM denied`', start)
  expect(end).toBeGreaterThan(start)
  return source.slice(start, end)
}

describe('manual payout denial — trader notification', () => {
  it('enqueues the durable rejected_generic notice in the SAME statement as the status flip', () => {
    const block = manualRejectionSql()

    expect(block).toContain('INSERT INTO payout_customer_notice_outbox')
    expect(block).toContain("'rejected_generic'")
    expect(block).toContain("'manual_admin_denial'")

    expect(block).toContain('FROM denied')
  })

  it('never writes a notice with a NULL customer_message (the column is NOT NULL)', () => {
    const block = manualRejectionSql()
    expect(block).toContain('COALESCE($2, denied.ai_eval_message) IS NOT NULL')
  })

  it('satisfies the eval_generation > 0 CHECK for never-evaluated rows', () => {
    const block = manualRejectionSql()
    expect(block).toContain('GREATEST(COALESCE(denied.ai_eval_generation, 0), 1)')
  })

  it('cannot double-mail a trader applyDeny already notified', () => {
    const block = manualRejectionSql()
    expect(block).toContain(
      'ON CONFLICT (payout_request_id, eval_generation, notice_type) DO NOTHING',
    )
  })

  it('populates rejection_reason so the admin CSV export is not blank', () => {
    const block = manualRejectionSql()
    expect(block).toContain('rejection_reason = COALESCE($2, rejection_reason)')
  })

  it('does not send ordinary denial mail directly from the admin route', () => {
    const route = readFileSync(
      resolve(process.cwd(), 'src/app/api/admin/payouts/route.ts'),
      'utf8',
    )

    const callSites = route
      .split('\n')
      .filter(line => line.includes('sendPayoutRejectedEmail('))
      .filter(line => !line.trimStart().startsWith('//')
        && !line.trimStart().startsWith('*'))
    expect(callSites).toEqual([])
  })

  it('keeps confirmed-fraud denials on their separate provider-correct outbox', () => {
    const route = readFileSync(
      resolve(process.cwd(), 'src/app/api/admin/payouts/route.ts'),
      'utf8',
    )
    expect(route).toContain("=== 'fraud_confirmed'")
    expect(route).toContain('finalizeTypedFraudRejection')
  })
})

describe('WC equity-reset stranded-marker detector', () => {
  it('sees legacy v1 rows stranded at pending with no debit attempt', () => {

    const source = readFileSync(resolve(process.cwd(), 'src/lib/security-audit.ts'), 'utf8')
    const start = source.indexOf('async function checkWcEquityResetStuck')
    expect(start).toBeGreaterThan(-1)
    const block = source.slice(start, source.indexOf('async function', start + 10))
    expect(block).toContain("wc_equity_reset_status = 'pending'")
    expect(block).toContain('wc_equity_reset_attempt_at IS NULL')
    expect(block).toContain("wc_risk_reset_status = 'submitted'")
  })

  it('never counts a no-debit stranded row as an unknown-outcome critical', () => {
    const source = readFileSync(resolve(process.cwd(), 'src/lib/security-audit.ts'), 'utf8')
    const start = source.indexOf('async function checkWcEquityResetStuck')
    const block = source.slice(start, source.indexOf('async function', start + 10))
    const unknownStart = block.indexOf('const unknown = rows.filter')
    const unknownBlock = block.slice(unknownStart, block.indexOf(')).length', unknownStart))

    expect(unknownBlock).not.toContain("=== 'pending'")
    expect(unknownBlock).toContain("=== 'sending'")
  })
})

describe('undelivered denial-notice detector', () => {
  const audit = () =>
    readFileSync(resolve(process.cwd(), 'src/lib/security-audit.ts'), 'utf8')

  it('is wired into runSecurityAudit', () => {
    expect(audit()).toContain('checkPayoutDenialNoticesUndelivered()')
  })

  it('keys on DELIVERY, not on a row existing in the outbox', () => {

    const source = audit()
    const start = source.indexOf('async function checkPayoutDenialNoticesUndelivered')
    expect(start).toBeGreaterThan(-1)
    const block = source.slice(start, source.indexOf('async function', start + 10))
    expect(block).toContain('sent.sent_at IS NOT NULL')
    expect(block).toContain("pr.status = 'rejected'")

    expect(block).toContain("COALESCE(pr.ai_eval_reason_code, '') <> 'fraud_confirmed'")

    expect(block).toContain("severity: 'critical'")
  })
})

describe('superseded notice paging', () => {
  it('pages when a customer notice is discarded before delivery', () => {
    const source = readFileSync(
      resolve(process.cwd(), 'src/lib/payout-customer-notice-outbox.ts'),
      'utf8',
    )
    const start = source.indexOf('async function markNoticeSuperseded')
    expect(start).toBeGreaterThan(-1)
    const block = source.slice(start, source.indexOf('async function markNoticeFailed'))
    expect(block).toContain('sendOpsAlert')
    expect(block).toContain('payout-notice-superseded:')

    expect(block).toContain('catch')
  })
})

describe('undelivered-notice detector — evidence discipline', () => {
  const block = () => {
    const source = readFileSync(resolve(process.cwd(), 'src/lib/security-audit.ts'), 'utf8')
    const start = source.indexOf('async function checkPayoutDenialNoticesUndelivered')
    return source.slice(start, source.indexOf('async function', start + 10))
  }

  it('floors at the recording boundary so absence of evidence is not evidence of absence', () => {

    expect(block()).toContain("TIMESTAMPTZ '2026-07-21 00:00:00+00'")
  })

  it('accepts the pre-outbox payout_events marker as proof of delivery', () => {

    expect(block()).toContain(':customer-notice:rejected_generic')
  })
})
