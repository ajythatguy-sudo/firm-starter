import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const source = readFileSync(
  resolve(process.cwd(), 'src/components/admin/LegacyAdminPage.tsx'),
  'utf8',
)

describe('all-status Wise reconciliation admin surface', () => {
  it('loads the read-only report and does not expose a reconciliation mutation', () => {
    const start = source.indexOf('Wise ownership and provider reconciliation')
    const end = source.indexOf('Free-text search over the loaded payouts', start)
    const panel = source.slice(start, end)

    expect(source).toContain("fetch('/api/admin/payouts/reconcile-paid', { cache: 'no-store' })")
    expect(panel).toContain('Read-only audit across every local status')
    expect(panel).toContain('provider_confirmed_sent')
    expect(panel).toContain('requiresReconciliation')
    expect(panel).toContain("row.localStatus || 'unknown'")
    expect(panel).toContain("row.recipientOwnership === 'owner_email_unverified'")
    expect(panel).toContain('Matches owner email, but mailbox is unverified')
    expect(panel).not.toContain('No paid Wise email mismatches found')
    expect(panel).not.toContain('Loading full paid history')
    expect(panel).not.toContain("method: 'POST'")
    expect(panel).not.toContain("method: 'PUT'")
    expect(panel).not.toContain('wise-retry')
  })

  it('offers a Wise receipt only for a transfer with confirmed sent status', () => {
    const receipt = source.slice(
      source.indexOf('Receipt (print / PDF)') - 1_500,
      source.indexOf('Receipt (print / PDF)') + 1_000,
    )
    expect(receipt).toContain('p.wiseTransferId')
    expect(receipt).toContain("p.wiseSendStatus === 'outgoing_payment_sent'")
    expect(receipt).toContain('Receipt blocked — provider reconciliation required')
  })

  it('exposes no mismatch bypass or alternate manual-send coordinate', () => {
    expect(source).not.toContain('Effective email for manual Wise send')
    expect(source).toContain('p.paymentMethod === \'wise\' && p.wiseEmailMismatch')
    expect(source).not.toContain('wiseDestinationCorrected')
  })
})
