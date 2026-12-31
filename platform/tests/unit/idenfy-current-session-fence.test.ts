import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

describe('iDenfy current-session fence', () => {
  it('binds webhook verdicts to the exact active scanRef before side effects', () => {
    const route = readFileSync(
      resolve(process.cwd(), 'src/app/api/webhooks/idenfy/route.ts'),
      'utf8',
    )
    const write = route.indexOf('applyIdenfyKycWebhookForCurrentSession({')
    const lease = route.indexOf('withKycSessionSideEffectLease(user.id')
    const durableDelivery = route.indexOf(
      'deliverKycTerminalSideEffectsForSessionUnderLease(',
      write,
    )

    expect(route).toContain('const exactCurrentSession = !!scanRef')
    expect(route).toContain('user.kycProviderId === scanRef')
    expect(route).toContain("status: 'identity_mismatch_ignored'")
    expect(route).toContain('const isExactApprovedReassessment = exactCurrentSession')
    expect(route).toContain("currentStatus === 'rejected'")
    expect(route).toContain("kycStatus === 'approved'")
    expect(route).toContain('deliverKycTerminalSideEffectsForSession(user.id, scanRef)')
    expect(route).toContain("status: 'terminal_session_replayed'")
    expect(route).toContain("status: 'stale_session_ignored'")
    expect(write).toBeGreaterThan(-1)
    expect(lease).toBeGreaterThan(-1)
    expect(write).toBeGreaterThan(lease)
    expect(durableDelivery).toBeGreaterThan(write)
    expect(route).not.toContain('sendKycApprovedEmail(')
    expect(route).not.toContain('sendKycRejectedEmail(')
    expect(route).not.toContain('updatePayoutRequest(')
    expect(route).not.toContain('await updateUserKycStatus(user.id')
  })

  it('serializes support reset with the webhook side-effect lease', () => {
    const supportRoute = readFileSync(
      resolve(process.cwd(), 'src/app/api/support/kyc/retrigger/route.ts'),
      'utf8',
    )
    expect(supportRoute).toContain(
      'withKycSessionSideEffectLease(target.id',
    )

    const legacyKycRoute = readFileSync(
      resolve(process.cwd(), 'src/app/api/kyc/route.ts'),
      'utf8',
    )
    expect(legacyKycRoute).toContain(
      "String(user.kycProvider ?? '').toLowerCase() === 'idenfy'",
    )
    expect(legacyKycRoute).toContain("gate: 'idenfy_generation_required'")
  })

  it('atomically couples the exact-session terminal update to a durable outbox row', () => {
    const db = readFileSync(resolve(process.cwd(), 'src/lib/db.ts'), 'utf8')
    const start = db.indexOf('export async function applyIdenfyKycWebhookForCurrentSession')
    const end = db.indexOf('export interface KycAttemptSnapshot', start)
    const helper = db.slice(start, end)

    expect(start).toBeGreaterThan(-1)
    expect(end).toBeGreaterThan(start)
    expect(helper).toContain("LOWER(COALESCE(kyc_provider, '')) = 'idenfy'")
    expect(helper).toContain('kyc_provider_id = $2')
    expect(helper).toContain("LOWER(COALESCE(kyc_status, '')) IN ('pending', 'in_review')")
    expect(helper).toContain("$3::text = 'approved'")
    expect(helper).toContain("LOWER(COALESCE(kyc_status, '')) = 'rejected'")
    expect(helper).toContain("$3::text = 'pending'")
    expect(helper).toContain("AND NOT (")
    expect(helper).toContain('INSERT INTO kyc_terminal_side_effect_outbox')
    expect(helper).toContain('FROM applied')
    expect(helper).toContain("WHERE $3::text IN ('approved', 'rejected')")
    expect(helper).toContain('result.rows[0]?.outbox_ready === true')
  })
})
