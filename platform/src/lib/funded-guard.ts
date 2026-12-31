import type { Account } from '@/lib/db'

export interface AnyFundedFinding {

  found: boolean

  account?: Account

  error?: string
}

export function findAnyFundedForEval(
  evalAccountId: string,
  userAccounts: Account[],
): AnyFundedFinding {
  const account = userAccounts.find(a =>
    a.fundedEvalAccountId === evalAccountId
    && a.accountType === 'funded',
  )
  if (!account) return { found: false }
  return {
    found: true,
    account,
    error: `Eval already has a funded account (id=${account.id}, status=${account.status}). Refusing to mint a second funded. Admin reconciliation required.`,
  }
}
