import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const source = (path: string) =>
  readFileSync(resolve(process.cwd(), path), 'utf8')

describe('DeepCharts legacy reset proof', () => {
  it('uses one durable database activation instant across submit and evaluation', () => {
    const db = source('src/lib/db.ts')
    const submit = source('src/app/api/payouts/route.ts')
    const evaluator = source(
      'src/app/api/admin/payouts/evaluate/[payoutId]/route.ts',
    )

    expect(db).toContain(
      "PAYOUT_PROVIDER_PROOF_CONTRACT_ACTIVATION_KEY =\n  'payout-provider-proof-contract-activation-v1'",
    )
    expect(db).toContain(
      'getPayoutProviderProofContractActivatedAt',
    )
    expect(db).toContain(
      'runSchemaMigrationOnce(\n      PAYOUT_PROVIDER_PROOF_CONTRACT_ACTIVATION_KEY',
    )
    expect(db).toContain(
      'BEFORE INSERT OR UPDATE OF created_at, trade_data_snapshot',
    )
    expect(db).toContain(
      "NEW.trade_data_snapshot->'payoutPaymentTerms'",
    )
    expect(db).toContain(
      'payout_provider_proof_contract_activation_catalog_v1',
    )
    expect(submit).toContain(
      'proofContractActivatedAt,\n      siblingAccountUniverse',
    )
    expect(evaluator).toContain(
      'proof_contract_activated_at:\n        providerProofContractActivatedAt',
    )
    const insertAt = submit.indexOf(
      'const payout = await createPayoutRequest({',
    )
    const resetAt = submit.indexOf(
      'const fenced = await fireFencedVolReset({',
    )
    expect(insertAt).toBeGreaterThan(0)
    expect(resetAt).toBeGreaterThan(insertAt)
  })

  it('never manufactures a successful provider reset from snapshot age', () => {
    const db = source('src/lib/db.ts')
    const start = db.indexOf(
      'export async function attestLegacyDeepchartsProvenance',
    )
    const end = db.indexOf('/**', start + 10)
    const attestation = db.slice(start, end)

    expect(attestation).not.toContain('SET vol_reset_fired = TRUE')
    expect(attestation).toContain('resetFiredStamped: false')
    expect(attestation).toContain(
      'PAYOUT_PROVIDER_PROOF_CONTRACT_ACTIVATION_KEY',
    )
    expect(attestation).toContain(
      "trade_data_snapshot->'evidenceContractVersion' IS NULL",
    )
    expect(attestation).not.toMatch(
      /created_at\s*<\s*'20\d\d-/,
    )
  })

  it('does not mutate the in-memory payout into a reset-confirmed row', () => {
    const route = source(
      'src/app/api/admin/payouts/evaluate/[payoutId]/route.ts',
    )
    expect(route).not.toContain(
      ';(payout as any).volResetFired = true',
    )
    expect(route).not.toContain(
      "resetFiredInference: 'legacy_submit_always_reset'",
    )
    expect(route).toContain('legacyDeepchartsCaptureWindowValid')
    expect(route).toContain(
      'legacyDeepchartsRequestPredatesProofContract',
    )
    expect(route).not.toContain('legacyDeepchartsCutoffMs')
  })
})
