import crypto from 'crypto'

export const PAYOUT_TOS_VERSION = '1.0'

export interface PayoutTosFacts {

  grossAmount: number

  sizeLabel: string

  accountRef: string

  methodLabel: string

  traderSharePct: number

  netEstimate: number

  processingMaxDays: number
}

const fmtUsd = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`

export function renderPayoutTosText(facts: PayoutTosFacts): string {
  const sharePctLabel = Math.round(facts.traderSharePct * 100)
  return [
    `PAYOUT REQUEST ACKNOWLEDGMENT`,
    `Version ${PAYOUT_TOS_VERSION} - Pilot Technologies, LLC (d/b/a Pilot Firm)`,
    ``,
    `You are requesting a payout on Account ${facts.accountRef} (${facts.sizeLabel}). Before we process it, please read and accept the following. This acknowledgment is in addition to, and does not replace, your Funded Account Agreement and our Terms of Service, which continue to apply.`,
    ``,
    `This request`,
    `- Gross requested: ${fmtUsd(facts.grossAmount)}.`,
    `- Your split: ${sharePctLabel}% to you. Estimated net to you: ${fmtUsd(facts.netEstimate)} (the Company retains the remainder).`,
    `- Method: ${facts.methodLabel}.`,
    ``,
    `By signing, you acknowledge and agree that:`,
    `1. Finality. Once a payout is approved and sent, the transfer is final and cannot be reversed by you. If you provide incorrect destination details, the Company cannot recover funds sent to the wrong account.`,
    `2. Rule compliance. All trading behind this request complied with the Trading Rules, your Funded Account Agreement, and the prohibited-conduct terms (including no gambling or grossly excessive risk, no doubling strategies to exploit the drawdown model, no hedging or coordinated trading across accounts, and no account sharing or bots).`,
    `3. Accurate, own-name destination. The payout method and destination you provided belong to you, the verified account holder, and are unique to your account. For international (Wise) payouts, the email on your Wise account matches the email on your Pilot account.`,
    `4. Eligibility and review. This payout is subject to identity (KYC), AML screening, and a compliance review, and may be denied or held if a rule or condition is not met. Any denial will state the specific rule or condition relied on.`,
    `5. Recovery. If the Company later determines in good faith that this Reward was obtained through a violation, a chargeback or payment dispute, or inaccurate or undisclosed information, it may withhold, offset, or reclaim it as set out in your Funded Account Agreement.`,
    `6. Taxes. Any tax reporting or liability arising from this payout is your responsibility. A valid tax form (W-9 or W-8) must be on file before funds are released.`,
    `7. Timing. Approved payouts are processed within up to ${facts.processingMaxDays} business days after approval and all checks complete; many are faster.`,
    ``,
    `By typing your full legal name and submitting, you adopt that name as your electronic signature, you certify that you are the verified account holder and that the statements above are true, and you consent to this acknowledgment, together with your IP address and device, being recorded as the binding record for this payout request. This acknowledgment is legally binding.`,
  ].join('\n')
}

export function payoutTosSha256(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex')
}
