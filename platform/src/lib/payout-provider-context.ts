import type { EmailProvider } from '@/lib/email'
import { resolveStoredAccountProvider } from '@/lib/account-provider-attribution'

interface PayoutProviderLike {
  accountId?: string | null
  provider?: string | null
  tradeDataSnapshot?: any
}

interface AccountProviderLike {
  provider?: string | null
  externalAccountId?: string | null
  volumetricaAccountId?: string | null
}

export type StrictPayoutProviderAttribution =
  | {
      kind: 'resolved'
      provider: EmailProvider
    }
  | {
      kind: 'invalid'
      reason:
        | 'account_missing'
        | 'snapshot_account_conflict'
        | 'snapshot_provider_invalid'
        | 'payout_provider_invalid'
        | 'account_provider_invalid'
        | 'provider_signals_conflict'
    }

function canonicalProvider(value: unknown): EmailProvider | null {
  const provider = String(value ?? '').trim().toLowerCase()
  if (provider === 'wealthcharts' || provider === 'tradesea' || provider === 'volumetrica') {
    return provider
  }
  return null
}

function presentProvider(
  value: unknown,
): { kind: 'absent' } | { kind: 'valid'; provider: EmailProvider } | { kind: 'invalid' } {
  if (value === null || value === undefined) return { kind: 'absent' }
  const provider = canonicalProvider(value)
  return provider ? { kind: 'valid', provider } : { kind: 'invalid' }
}

export function resolveStrictPayoutProviderAttribution(
  payout: PayoutProviderLike,
  account: AccountProviderLike | null | undefined,
): StrictPayoutProviderAttribution {
  if (!account) return { kind: 'invalid', reason: 'account_missing' }
  if (payoutSnapshotAccountIdentityConflicts({
    payoutAccountId: payout.accountId,
    snapshotDatabaseAccountId: payout.tradeDataSnapshot?.databaseAccountId,
  })) {
    return { kind: 'invalid', reason: 'snapshot_account_conflict' }
  }

  const snapshot = presentProvider(payout.tradeDataSnapshot?.provider)
  if (snapshot.kind === 'invalid') {
    return { kind: 'invalid', reason: 'snapshot_provider_invalid' }
  }
  const persisted = presentProvider(payout.provider)
  if (persisted.kind === 'invalid') {
    return { kind: 'invalid', reason: 'payout_provider_invalid' }
  }
  const storedAccount = resolveStoredAccountProvider(account)
  if (storedAccount.kind === 'invalid') {
    return { kind: 'invalid', reason: 'account_provider_invalid' }
  }

  const providers = [
    ...(snapshot.kind === 'valid' ? [snapshot.provider] : []),
    ...(persisted.kind === 'valid' ? [persisted.provider] : []),
    storedAccount.provider,
  ]
  if (new Set(providers).size !== 1) {
    return { kind: 'invalid', reason: 'provider_signals_conflict' }
  }
  return { kind: 'resolved', provider: providers[0] }
}

export function payoutSnapshotAccountIdentityConflicts(input: {
  payoutAccountId: unknown
  snapshotDatabaseAccountId: unknown
}): boolean {
  const payoutAccountId = String(input.payoutAccountId ?? '').trim()
  const snapshotDatabaseAccountId = String(input.snapshotDatabaseAccountId ?? '').trim()
  return snapshotDatabaseAccountId.length > 0
    && snapshotDatabaseAccountId !== payoutAccountId
}

export function resolvePayoutProviderContext(
  payout: PayoutProviderLike,
  account?: AccountProviderLike | null,
): { provider: EmailProvider; accountReference: string } {
  const snapshot = payout.tradeDataSnapshot ?? null
  const provider = canonicalProvider(snapshot?.provider)
    ?? canonicalProvider(payout.provider)
    ?? canonicalProvider(account?.provider)
    ?? 'volumetrica'

  const immutableReference = String(snapshot?.accountId ?? '').trim()
  const persistedReference = String(
    provider === 'volumetrica'
      ? account?.volumetricaAccountId ?? ''
      : account?.externalAccountId ?? '',
  ).trim()

  return {
    provider,
    accountReference: immutableReference
      || persistedReference
      || String(payout.accountId ?? '').trim(),
  }
}
