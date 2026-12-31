import { PUBLIC_CHECKOUT_PROVIDER_QUERY_KEYS } from '@/lib/tradesea-public-intent'

const CHECKOUT_PROVIDER_ADMISSION_QUERY_KEYS = [
  'tradesea',
  ...PUBLIC_CHECKOUT_PROVIDER_QUERY_KEYS,
] as const

type ProviderSearchParamsReader = {
  getAll(name: string): string[]
  has(name: string): boolean
}

export function checkoutProviderQueryFingerprint(
  searchParams: ProviderSearchParamsReader,
): string {
  return JSON.stringify(
    CHECKOUT_PROVIDER_ADMISSION_QUERY_KEYS
      .filter((key) => searchParams.has(key))
      .map((key) => [key, searchParams.getAll(key)]),
  )
}

export function isCheckoutProviderQuerySynchronized(
  synchronizedFingerprint: string | null,
  currentFingerprint: string,
): boolean {
  return synchronizedFingerprint === currentFingerprint
}

export function checkoutProviderQueryRequiresReset(
  synchronizedFingerprint: string | null,
  currentFingerprint: string,
): boolean {
  return !isCheckoutProviderQuerySynchronized(
    synchronizedFingerprint,
    currentFingerprint,
  )
}

export function isCheckoutProviderSubmissionCurrent(
  activeSubmission: object | null,
  submittedAttempt: object,
  currentFingerprint: string,
  admittedFingerprint: string,
): boolean {
  return activeSubmission === submittedAttempt
    && currentFingerprint === admittedFingerprint
}
