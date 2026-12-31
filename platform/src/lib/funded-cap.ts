import type { Account } from '@/lib/db'
import { ACCOUNT_STATUS, MAX_PAYABLE_FUNDED_ACCOUNTS } from '@/lib/accountRules'

export interface FundedCapVerdict {

  overCap: boolean

  cap: number

  cappedCount: number

  rank: number | null

  exempt: boolean

  allowedAccountIds: string[]
}

function isCapCountedFunded(a: Account): boolean {
  return a.accountType === 'funded'
    && (a.status === ACCOUNT_STATUS.ACTIVE || a.status === ACCOUNT_STATUS.PASSED)
}

function byAgeThenId(a: Account, b: Account): number {
  const ta = a.createdAt ? new Date(a.createdAt).getTime() : 0
  const tb = b.createdAt ? new Date(b.createdAt).getTime() : 0
  if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) return ta - tb

  if (a.id < b.id) return -1
  if (a.id > b.id) return 1
  return 0
}

export function evaluateFundedCap(
  userAccounts: Account[],
  targetAccountId: string,
): FundedCapVerdict {
  const cap = MAX_PAYABLE_FUNDED_ACCOUNTS

  const capped = userAccounts
    .filter(a => isCapCountedFunded(a) && !a.capExempt)
    .sort(byAgeThenId)

  const allowed = capped.slice(0, cap)
  const allowedAccountIds = allowed.map(a => a.id)

  const target = userAccounts.find(a => a.id === targetAccountId)

  if (target && target.accountType === 'funded' && target.capExempt) {
    return {
      overCap: false,
      cap,
      cappedCount: capped.length,
      rank: null,
      exempt: true,
      allowedAccountIds,
    }
  }

  const rankIdx = capped.findIndex(a => a.id === targetAccountId)

  const overCap = rankIdx >= cap

  return {
    overCap,
    cap,
    cappedCount: capped.length,
    rank: rankIdx >= 0 ? rankIdx + 1 : null,
    exempt: false,
    allowedAccountIds,
  }
}

export function fundedCapRejectionReason(verdict: FundedCapVerdict): string {
  return (
    `This account is over your funded-account payout limit. Pilot allows payouts ` +
    `from up to ${verdict.cap} active funded accounts at a time per trader, and this ` +
    `account is your ${ordinal(verdict.rank ?? verdict.cap + 1)} active funded account. ` +
    `Payouts are available from your ${verdict.cap} oldest active funded accounts; this ` +
    `account becomes eligible if one of those is closed or fails. Contact support if you ` +
    `believe this is an error.`
  )
}

function ordinal(n: number): string {
  const s = ['th', 'st', 'nd', 'rd']
  const v = n % 100
  return `${n}${s[(v - 20) % 10] || s[v] || s[0]}`
}
