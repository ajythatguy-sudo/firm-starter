import 'server-only'

import {
  getAccountByIdStrict,
  listAccountsByVolumetricaIdsStrict,
  type Account,
} from '@/lib/db'
import {
  adminAccountProviderFencePayload,
  resolveStoredAccountProvider,
  type StoredAccountProvider,
} from '@/lib/account-provider-attribution'

export interface FrozenAdminAccountIdentity {
  accountId: string
  expectedUserId: string
  expectedProvider: string | null
  expectedVolumetricaAccountId: string | null
  expectedExternalAccountId: string | null
  expectedExternalUserId: string | null
}

type AdminAccountLookup =
  | { kind: 'local_id'; id: string }
  | { kind: 'volumetrica_id'; id: string }

interface LegacyAdminAccountAdmissionInput {
  lookup: AdminAccountLookup
  operation: string
  supportedProviders: readonly StoredAccountProvider[]

  requireVendorTarget?: boolean
}

type LegacyAdminAccountAdmissionFailure = {
  ok: false
  status: 404 | 409
  body: {
    error: string
    code?: string
    provider?: StoredAccountProvider
  }
}

type LegacyAdminAccountAdmissionSuccess = {
  ok: true
  account: Account
  identity: FrozenAdminAccountIdentity
  provider: StoredAccountProvider
  vendorAccountId: string | null
}

export type LegacyAdminAccountAdmissionOutcome =
  | LegacyAdminAccountAdmissionFailure
  | LegacyAdminAccountAdmissionSuccess

function nullable(value: string | null | undefined): string | null {
  return value ?? null
}

export function freezeAdminAccountIdentity(
  account: Account,
): FrozenAdminAccountIdentity {
  return {
    accountId: account.id,
    expectedUserId: account.userId,
    expectedProvider: nullable(account.provider),
    expectedVolumetricaAccountId:
      nullable(account.volumetricaAccountId),
    expectedExternalAccountId: nullable(account.externalAccountId),
    expectedExternalUserId: nullable(account.externalUserId),
  }
}

function identityMatches(
  account: Account,
  identity: FrozenAdminAccountIdentity,
): boolean {
  return (
    account.id === identity.accountId
    && account.userId === identity.expectedUserId
    && nullable(account.provider) === identity.expectedProvider
    && nullable(account.volumetricaAccountId)
      === identity.expectedVolumetricaAccountId
    && nullable(account.externalAccountId)
      === identity.expectedExternalAccountId
    && nullable(account.externalUserId)
      === identity.expectedExternalUserId
  )
}

function invalidAttribution(
  operation: string,
): LegacyAdminAccountAdmissionFailure {
  return {
    ok: false,
    status: 409,
    body: {
      error:
        `${operation} refused because the account provider attribution is invalid`,
      code: 'account_provider_attribution_invalid',
    },
  }
}

function canonicalVendorTarget(
  account: Account,
  provider: StoredAccountProvider,
): string | null {
  const rawTarget = provider === 'volumetrica'
    ? account.volumetricaAccountId
    : account.externalAccountId
  if (typeof rawTarget !== 'string') return null

  const target = rawTarget.trim()
  if (
    !target
    || target !== rawTarget
    || /^pending(?:$|[:_-])/i.test(target)
  ) {
    return null
  }
  if (
    provider === 'volumetrica'
    && /^(?:wealthcharts|tradesea)\s*:/i.test(target)
  ) {
    return null
  }
  return target
}

async function lookupAccountStrict(
  lookup: AdminAccountLookup,
  operation: string,
): Promise<
  | { ok: true; account: Account }
  | LegacyAdminAccountAdmissionFailure
> {
  const id = lookup.id.trim()
  if (!id) {
    return {
      ok: false,
      status: 404,
      body: { error: `Account not found for ${operation}` },
    }
  }

  if (lookup.kind === 'local_id') {
    const account = await getAccountByIdStrict(id)
    if (!account) {
      return {
        ok: false,
        status: 404,
        body: { error: `Account ${id} not found` },
      }
    }
    return { ok: true, account }
  }

  const accounts = await listAccountsByVolumetricaIdsStrict([id])
  if (accounts.length === 0) {
    return {
      ok: false,
      status: 404,
      body: { error: `Account ${id} not found` },
    }
  }
  if (accounts.length !== 1) {
    return invalidAttribution(operation)
  }
  return { ok: true, account: accounts[0] }
}

export async function admitLegacyAdminAccountStrict(
  input: LegacyAdminAccountAdmissionInput,
): Promise<LegacyAdminAccountAdmissionOutcome> {
  const lookup = await lookupAccountStrict(input.lookup, input.operation)
  if (!lookup.ok) return lookup

  const resolution = resolveStoredAccountProvider(lookup.account)
  const permanentlySupportedProviders = input.supportedProviders.filter(
    provider => provider !== 'tradesea',
  )
  const fence = adminAccountProviderFencePayload(
    input.operation,
    resolution,
    permanentlySupportedProviders,
  )
  if (fence) {
    return { ok: false, status: 409, body: fence }
  }
  if (resolution.kind !== 'resolved') {
    return invalidAttribution(input.operation)
  }

  const vendorAccountId = canonicalVendorTarget(
    lookup.account,
    resolution.provider,
  )
  if (input.requireVendorTarget && !vendorAccountId) {
    return invalidAttribution(input.operation)
  }

  return {
    ok: true,
    account: lookup.account,
    identity: freezeAdminAccountIdentity(lookup.account),
    provider: resolution.provider,
    vendorAccountId,
  }
}

export async function revalidateExactAdminAccountStrict(
  identity: FrozenAdminAccountIdentity,
): Promise<Account | null> {
  const current = await getAccountByIdStrict(identity.accountId)
  if (!current || !identityMatches(current, identity)) return null
  return current
}

export const ADMIN_ACCOUNT_IDENTITY_CHANGED = {
  error: 'Account identity changed after provider admission; refresh and retry',
  code: 'account_provider_attribution_changed',
} as const
