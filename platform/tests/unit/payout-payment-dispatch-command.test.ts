import { readFileSync } from 'fs'
import { resolve } from 'path'
import { describe, expect, it } from 'vitest'

function source(path: string): string {
  return readFileSync(resolve(process.cwd(), path), 'utf8')
}

const MERCURY_ARTIFACT_COLUMNS = [
  'mercury_recipient_id',
  'mercury_transaction_id',
  'mercury_status',
  'mercury_request_id',
  'mercury_execution_attempt_id',
  'mercury_send_status',
  'mercury_send_proposed_at',
  'mercury_last_polled_at',
  'mercury_send_terminal_at',
  'mercury_send_failure_reason',
] as const

describe('durable payout payment dispatch commands', () => {
  const db = source('src/lib/db.ts')
  const cron = source('src/app/api/cron/run-payout-evals/route.ts')
  const mercury = source(
    'src/app/api/admin/payouts/[payoutId]/mercury-propose/route.ts',
  )
  const wise = source(
    'src/app/api/admin/payouts/[payoutId]/wise-propose/route.ts',
  )

  it('claims only due enabled-rail commands with a single cron owner', () => {
    expect(db).toContain('claimPendingPayoutDispatchCommands')
    expect(db).toContain("action = 'dispatch_payment'")
    expect(db).toContain("status = 'pending'")
    expect(db).toContain('payment_rail = ANY($1::varchar[])')
    expect(db).toContain('next_attempt_at <= NOW()')
    expect(db).toContain('FOR UPDATE SKIP LOCKED')
  })

  it('does not burn a Wise command attempt before destination ownership passes', () => {
    const claim = db.slice(
      db.indexOf('export async function claimPendingPayoutDispatchCommands'),
      db.indexOf('export async function validatePendingPayoutDispatchCommand'),
    )
    expect(claim).toContain("payment_rail <> 'wise'")
    expect(claim).toContain('FROM users AS wise_owner')
    expect(claim).toContain('wise_owner.email_verified IS TRUE')
    expect(claim).toContain("payout.payment_details::jsonb ->> 'email'")
    expect(claim).toContain("LOWER(BTRIM(COALESCE(wise_owner.email, ''))) =")
    for (const column of MERCURY_ARTIFACT_COLUMNS) {
      expect(claim).toContain(`payout.${column} IS NULL`)
    }
  })

  it('requires the exact generation, rail, command, and stable attempt', () => {
    expect(db).toContain('validatePendingPayoutDispatchCommand')
    expect(db).toContain('payout_request_id = $2')
    expect(db).toContain('eval_generation = $3')
    expect(db).toContain('payment_rail = $4')
    expect(db).toContain('execution_attempt_id = $5')
    for (const route of [mercury, wise]) {
      expect(route).toContain('x-payout-dispatch-command-id')
      expect(route).toContain('x-payout-dispatch-attempt-id')
      expect(route).toContain('validatePendingPayoutDispatchCommand')
      expect(route).toContain('WITH authorized_command AS')
      expect(route).toContain('eval_generation = $4')
      expect(route).toContain('FOR SHARE')
    }
  })

  it('binds every Wise claim to the current payout owner email', () => {
    expect(wise).toContain('FROM users AS payout_owner')
    expect(wise.match(/payout_owner\.email_verified IS TRUE/g)?.length).toBe(2)
    expect(wise).toContain("payout.payment_details::jsonb ->> 'email'")
    expect(wise).toContain("LOWER(BTRIM(COALESCE(payout_owner.email, ''))) =")

    expect(wise.match(/FROM users AS payout_owner/g)?.length).toBe(2)
    for (const column of MERCURY_ARTIFACT_COLUMNS) {
      expect(wise.match(new RegExp(`payout\\.${column} IS NULL`, 'g'))?.length)
        .toBe(2)
    }
  })

  it('keeps both Mercury route claims pure and rejects every Wise artifact', () => {
    for (const wiseArtifact of [
      'wise_recipient_id',
      'wise_quote_id',
      'wise_transfer_id',
      'wise_execution_attempt_id',
      'wise_send_status',
      'wise_send_proposed_at',
      'wise_last_polled_at',
      'wise_send_terminal_at',
      'wise_send_failure_reason',
    ]) {
      const matches = mercury.match(
        new RegExp(`payout\\.${wiseArtifact} IS NULL`, 'g'),
      )

      expect(matches?.length).toBe(2)
    }
  })

  it('binds every money term and approval hash into the atomic command', () => {
    for (const field of [
      'gross_amount_cents',
      'net_amount_cents',
      'trader_share_bps',
      'payment_method',
      'destination_fingerprint_sha256',
      'approval_evidence_sha256',
      'payment_terms_sha256',
    ]) {
      expect(db).toContain(field)
    }
    expect(db).toContain('validatePayoutPaymentTermsBinding')
    expect(db).toContain('payoutJsonSha256(row.ai_eval_evidence)')
    for (const route of [mercury, wise]) {
      expect(route).toContain('dispatchCommand.grossAmountCents')
      expect(route).toContain('dispatchCommand.netAmountCents')
      expect(route).toContain('dispatchCommand.paymentTermsSha256')
      expect(route).toContain('dispatchCommand.approvalEvidenceSha256')
      expect(route).toContain('executionClaimProtocol: 3')
      expect(route).not.toContain('accountTraderSharePct(')
      expect(route).not.toContain('accountMaxPayoutGross(')
      expect(route).not.toContain('accountMaxPayoutNet(')
    }
  })

  it('replays only the same proposing_v2 execution attempt', () => {
    expect(mercury).toContain("payout.mercury_send_status = 'proposing_v2'")
    expect(mercury).toContain('payout.mercury_execution_attempt_id = $2')
    expect(wise).toContain("payout.wise_send_status = 'proposing_v2'")
    expect(wise).toContain('payout.wise_execution_attempt_id = $2')
    expect(mercury).toContain('const executionAttemptId = cronExecutionAttemptId')
    expect(wise).toContain('const executionAttemptId = cronExecutionAttemptId')
  })

  it('automatically replays a definite pre-provider failure with the same attempt', () => {
    expect(mercury).toContain('retryingOwnedPreProviderFailure')
    expect(mercury).toContain("payout.mercury_send_status = 'failed'")
    expect(mercury).toContain('payout.mercury_execution_attempt_id = $2')
    expect(wise).toContain('retryingOwnedPreProviderFailure')
    expect(wise).toContain("payout.wise_send_status = 'failed'")
    expect(wise).toContain('payout.wise_execution_attempt_id = $2')
  })

  it('preserves automatic rail switches without a manual dispatch switch', () => {
    expect(mercury).toContain('policy.mercury_send_enabled === true')
    expect(wise).toContain('policy.wise_send_enabled === true')
    expect(mercury).not.toContain('manual_propose_enabled')
    expect(wise).not.toContain('manual_propose_enabled')
    expect(mercury).toContain("code: 'manual_payout_dispatch_retired'")
    expect(wise).toContain("code: 'manual_payout_dispatch_retired'")
  })

  it('keeps a bot acknowledgement pending until provider identity advances', () => {
    expect(cron).toContain('claimPendingPayoutDispatchCommands')
    expect(cron).toContain("'x-payout-dispatch-command-id'")
    expect(cron).toContain("'x-payout-dispatch-attempt-id'")
    expect(cron).toContain('bot handoff accepted; awaiting provider/request receipt')
    expect(cron).toContain(
      'Boolean(payout.mercuryRequestId || payout.mercuryTransactionId)',
    )
    expect(cron).toContain('Boolean(payout.wiseTransferId)')
  })

  it('keeps the unreleased TradeSea provider fence at both money routes', () => {
    for (const route of [mercury, wise]) {
      expect(route).toContain("payoutProvider === 'tradesea'")
      expect(route).toContain("getTradeseaReleaseDecision('payout_dispatch')")
      expect(route).toContain('TRADESEA_PAYOUT_DISABLED')
    }
  })

  it('acknowledges QA suppression through the exact durable command without minting paid', () => {
    for (const route of [mercury, wise]) {
      expect(route).toContain('test-suppressed-')
      expect(route).toContain("command.action = 'dispatch_payment'")
      expect(route).toContain("command.status = 'pending'")
      expect(route).toContain('No paid state was manufactured')
      expect(route).not.toContain('Mark it paid manually')
    }
  })
})
