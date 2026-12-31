import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const source = (path: string) =>
  readFileSync(resolve(process.cwd(), path), 'utf8')

const db = source('src/lib/db.ts')
const webhook = source('src/app/api/webhooks/idenfy/route.ts')
const terminalEffects = source('src/lib/kyc-terminal-side-effects.ts')

describe('payout identity rejection authority', () => {
  it('retires generic payout rejection writes', () => {
    const start = db.indexOf('export async function updatePayoutRequest')
    const end = db.indexOf(
      'export async function rejectAwaitingKycPayoutFromIdenfy',
      start,
    )
    const update = db.slice(start, end)

    expect(update).toContain("newStatus === 'rejected'")
    expect(update).toContain("ai_eval_reason_code IS DISTINCT FROM 'fraud_confirmed'")
    expect(update).toContain('MANUAL_REJECTION_SAFE_RAIL_SQL')
  })

  it('binds identity rejection to awaiting_kyc and a persisted iDenfy receipt', () => {
    const start = db.indexOf(
      'export async function rejectAwaitingKycPayoutFromIdenfy',
    )
    const end = db.indexOf('export async function deletePayoutRequest', start)
    const rejection = db.slice(start, end)

    expect(rejection).toContain("pr.status = 'awaiting_kyc'")
    expect(rejection).toContain("identity.kyc_status, '')) = 'rejected'")
    expect(rejection).toContain("identity.kyc_provider, '')) = 'idenfy'")
    expect(rejection).toContain('identity.kyc_provider_id = $3')
    expect(rejection).toContain('MANUAL_REJECTION_SAFE_RAIL_SQL')
  })

  it('routes the signed webhook through the durable typed identity transition', () => {
    expect(webhook).toContain(
      'deliverKycTerminalSideEffectsForSessionUnderLease(',
    )
    expect(terminalEffects).toContain("payout_requests.status = 'awaiting_kyc'")
    expect(terminalEffects).toContain("kyc_status, '')) = 'rejected'")
    expect(terminalEffects).toContain("kyc_provider, '')) = 'idenfy'")
    expect(terminalEffects).toContain('kyc_provider_id = $2')
    expect(terminalEffects).toContain('MANUAL_REJECTION_SAFE_RAIL_SQL')
    expect(webhook).not.toContain(
      "updatePayoutRequest(payout.id, {\n          status: 'rejected'",
    )
  })
})
