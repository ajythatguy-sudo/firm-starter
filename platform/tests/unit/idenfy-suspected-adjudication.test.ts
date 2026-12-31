import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import { mapIdenfyStatus } from '@/lib/idenfy'

describe('iDenfy SUSPECTED status', () => {
  it('always routes SUSPECTED to partner review, including a final callback', () => {
    expect(mapIdenfyStatus('SUSPECTED', false)).toBe('in_review')
    expect(mapIdenfyStatus('SUSPECTED', true)).toBe('in_review')
  })
})

describe('admin adjudication contract', () => {
  it('syncs only a vendor APPROVED exact scan and disables manual overrides', () => {
    const route = readFileSync(
      resolve(process.cwd(), 'src/app/api/admin/kyc/route.ts'),
      'utf8',
    )
    const ui = readFileSync(
      resolve(process.cwd(), 'src/components/admin/LegacyAdminPage.tsx'),
      'utf8',
    )

    expect(route).toContain("action === 'adjudicate_idenfy'")
    expect(route).toContain('fetchIdenfySessionStatus(scanRef)')
    expect(route).toContain("vendorOverall === 'APPROVED'")
    expect(route).toContain('isIdenfyClientIdForUser(vendorClientId, userId)')
    expect(route).toContain('bindUserIdenfyClientIdForCurrentSession({')
    expect(route).toContain('applyIdenfyKycWebhookForCurrentSession({')
    expect(route).toContain("status: 'approved'")
    expect(route).toContain('deliverKycTerminalSideEffectsForSessionUnderLease(')
    expect(route).toContain('Provider-backed KYC cannot be manually approved or rejected')
    expect(ui).toContain("action: 'adjudicate_idenfy'")
    expect(ui).toContain("kyc.kycStatus === 'pending' || kyc.kycStatus === 'in_review'")
  })
})
