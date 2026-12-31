export type GenericOrderProvider = 'volumetrica' | 'wealthcharts'

export function canonicalGenericOrderProvider(value: unknown): GenericOrderProvider | null {
  if (value === undefined) return 'volumetrica'
  if (typeof value !== 'string') return null

  const normalized = value.trim().toLowerCase()
  if (normalized === 'volumetrica' || normalized === 'wealthcharts') {
    return normalized
  }
  return null
}

function isTradeseaProductId(value: unknown): boolean {
  return typeof value === 'string'
    && value.trim().toLowerCase().startsWith('tradesea:')
}

export class UnsupportedGenericOrderProviderError extends Error {
  readonly code = 'generic_order_provider_not_supported' as const
  readonly operation: string

  constructor(operation: string) {
    super(`${operation} only supports Volumetrica or WealthCharts orders`)
    this.name = 'UnsupportedGenericOrderProviderError'
    this.operation = operation
  }
}

export function assertGenericOrderProvider(
  value: unknown,
  operation: string,
  productId?: unknown,
): GenericOrderProvider {

  if (isTradeseaProductId(productId)) {
    throw new UnsupportedGenericOrderProviderError(operation)
  }
  const provider = canonicalGenericOrderProvider(value)
  if (!provider) throw new UnsupportedGenericOrderProviderError(operation)
  return provider
}

export function assertVolumetricaRepairOrderProvider(
  value: unknown,
  operation: string,
  productId?: unknown,
): 'volumetrica' {
  const provider = assertGenericOrderProvider(value, operation, productId)
  if (provider !== 'volumetrica') {
    throw new UnsupportedGenericOrderProviderError(operation)
  }
  return provider
}
