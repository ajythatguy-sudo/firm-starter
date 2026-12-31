export const TEST_PAYOUT_EMAILS: ReadonlySet<string> = new Set<string>((process.env.TEST_PAYOUT_EMAILS || '').split(',').map(x => x.trim().toLowerCase()).filter(Boolean))

export function isTestPayoutEmail(email: string | null | undefined): boolean {
  return !!email && TEST_PAYOUT_EMAILS.has(email.trim().toLowerCase())
}
