import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const source = (path: string) =>
  readFileSync(resolve(process.cwd(), path), 'utf8')

const db = source('src/lib/db.ts')
const discord = source('src/lib/discord.ts')

describe('customer payout artifacts require terminal proof', () => {
  it('does not claim processing/paid mail from snapshot-less or REVIEW rows', () => {
    const start = db.indexOf('export async function claimPayoutCustomerNotice')
    const end = db.indexOf('/**', start + 10)
    const claim = db.slice(start, end)

    expect(claim).toContain('validatePayoutApprovalRecord')
    expect(claim).toContain("pr.ai_eval_status = 'complete'")
    expect(claim).toContain(
      "pr.ai_eval_evidence->'adjudication'->>'decision' = 'APPROVE'",
    )
    expect(claim).not.toContain('pr.trade_data_snapshot IS NULL')
    expect(claim).not.toContain("'APPROVE_WITH_WARNING', 'REVIEW'")
  })

  it('requires the shared full approval validator before granting Payout Club', () => {
    expect(discord).toContain('validatePayoutApprovalRecord({')
    expect(discord).toContain("allowedStatuses: ['approved', 'paid']")
    expect(discord).toContain(
      "status IN ('approved', 'paid')",
    )
    expect(discord).not.toContain(
      "('APPROVE', 'APPROVE_WITH_WARNING', 'REVIEW', 'HOLD_VERIFICATION')",
    )
  })

  it('uses the full validator plus an evidence/generation CAS for certificates', () => {
    const start = db.indexOf('export async function claimEligiblePayoutCertificate')
    const end = db.indexOf(
      'export async function getPayoutCertificateByToken',
      start,
    )
    const claim = db.slice(start, end)

    expect(claim).toContain('validatePayoutApprovalRecord({')
    expect(claim).toContain('AND ai_eval_generation = $9')
    expect(claim).toContain('AND ai_eval_evidence = $10::jsonb')
  })

  it('prevents the generic certificate primitive from accepting a payout id', () => {
    const start = db.indexOf('export async function createPayoutCertificate')
    const end = db.indexOf(
      'export async function claimEligiblePayoutCertificate',
      start,
    )
    const create = db.slice(start, end)

    expect(create).toContain('if (data.payoutRequestId)')
    expect(create).toContain('use claimEligiblePayoutCertificate')
    expect(create).toContain('return null')
  })
})
