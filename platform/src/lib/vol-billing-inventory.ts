import { resolveStoredAccountProvider } from '@/lib/account-provider-attribution'

export type StrictVolOrderProvider =
  | 'volumetrica'
  | 'foreign'
  | 'invalid'

export function isCanonicalVolBillingOwnerId(value: unknown): value is string {
  return (
    typeof value === 'string'
    && value.length > 0
    && value === value.trim()
    && !value.toLowerCase().startsWith('pending')
    && !/^(tradesea|wealthcharts)\s*:/i.test(value)
  )
}

export function resolveStrictVolOrderProvider(
  provider: unknown,
  productId: unknown,
): StrictVolOrderProvider {
  const product = typeof productId === 'string'
    ? productId.trim().toLowerCase()
    : ''

  if (product.startsWith('tradesea:')) return 'foreign'
  if (provider === null || provider === undefined) return 'volumetrica'
  if (typeof provider !== 'string') return 'invalid'
  const normalized = provider.trim().toLowerCase()
  if (normalized === 'volumetrica') return 'volumetrica'
  if (normalized === 'tradesea' || normalized === 'wealthcharts') {
    return 'foreign'
  }
  return 'invalid'
}

export function selectStrictVolBillingRows<
  T extends Record<string, unknown>,
>(rows: readonly T[]): T[] {
  const selected: T[] = []
  for (const row of rows) {
    const resolution = resolveStoredAccountProvider({
      provider: row.provider,
      volumetricaAccountId: row.volumetrica_account_id,
      externalAccountId: row.external_account_id,
    })
    if (resolution.kind === 'invalid') {
      throw new Error(
        `ambiguous billing inventory on account ${String(row.id)}: `
        + resolution.reason,
      )
    }
    if (resolution.provider !== 'volumetrica') continue

    const vendorId = row.volumetrica_account_id
    const externalUserId = row.external_user_id
    const duplicateCount = Number(row.reconcile_vendor_owner_count)
    if (
      typeof vendorId !== 'string'
      || !vendorId
      || vendorId !== vendorId.trim()
      || vendorId.toLowerCase().startsWith('pending')
      || /^(tradesea|wealthcharts)\s*:/i.test(vendorId)
      || (
        typeof externalUserId === 'string'
        && externalUserId.trim().length > 0
      )
      || duplicateCount !== 1
    ) {
      throw new Error(
        `unsafe or non-unique Volumetrica billing inventory on account `
        + `${String(row.id)}`,
      )
    }
    selected.push(row)
  }
  return selected
}
