import { createClient } from '@vercel/postgres'

const WC_ACCOUNT_MUTATION_LEASE_PREFIX = 'wealthcharts-account-mutation:v1:'
const WC_USER_SEAT_MUTATION_LEASE_PREFIX = 'wealthcharts-user-seat-mutation:v1:'
const MUTATION_LEASE_WAIT_MS = 8_000

export type WealthchartsAccountMutationLeaseResult<T> =
  | { acquired: false }
  | { acquired: true; value: T }

function exactLeaseKey(prefix: string, externalId: string, label: string): string {
  const exactId = externalId.trim()
  if (!exactId) {
    throw new Error(`${label} is required for WealthCharts mutation lease`)
  }
  return `${prefix}${exactId}`
}

async function withBlockingMutationLease<T>(
  leaseKey: string,
  work: () => Promise<T>,
): Promise<T> {

  const client = createClient()
  let connected = false
  let acquired = false
  try {
    await client.connect()
    connected = true
    await client.query(`SET statement_timeout = '${MUTATION_LEASE_WAIT_MS}ms'`)
    await client.query(
      `SELECT pg_catalog.pg_advisory_lock(
                pg_catalog.hashtextextended($1::text, 0::bigint)
              )`,
      [leaseKey],
    )
    acquired = true
    await client.query('SET statement_timeout = 0')
    return await work()
  } finally {
    if (connected) {
      if (acquired) {
        try {
          await client.query(
            `SELECT pg_catalog.pg_advisory_unlock(
                      pg_catalog.hashtextextended($1::text, 0::bigint)
                    )`,
            [leaseKey],
          )
        } catch {

        }
      }
    }
    await client.end().catch(() => undefined)
  }
}

async function tryWithMutationLease<T>(
  leaseKey: string,
  work: () => Promise<T>,
): Promise<WealthchartsAccountMutationLeaseResult<T>> {
  const client = createClient()
  let connected = false
  let acquired = false
  try {
    await client.connect()
    connected = true
    const { rows } = await client.query(
      `SELECT pg_catalog.pg_try_advisory_lock(
                pg_catalog.hashtextextended($1::text, 0::bigint)
              ) AS acquired`,
      [leaseKey],
    )
    acquired = rows[0]?.acquired === true || rows[0]?.acquired === 't'
    if (!acquired) return { acquired: false }
    return { acquired: true, value: await work() }
  } finally {
    if (connected) {
      if (acquired) {
        try {
          await client.query(
            `SELECT pg_catalog.pg_advisory_unlock(
                      pg_catalog.hashtextextended($1::text, 0::bigint)
                    )`,
            [leaseKey],
          )
        } catch {

        }
      }
    }
    await client.end().catch(() => undefined)
  }
}

export function withWealthchartsAccountMutationLease<T>(
  vendorAccountId: string,
  work: () => Promise<T>,
): Promise<T> {
  return withBlockingMutationLease(
    exactLeaseKey(
      WC_ACCOUNT_MUTATION_LEASE_PREFIX,
      vendorAccountId,
      'vendorAccountId',
    ),
    work,
  )
}

export function tryWithWealthchartsAccountMutationLease<T>(
  vendorAccountId: string,
  work: () => Promise<T>,
): Promise<WealthchartsAccountMutationLeaseResult<T>> {
  return tryWithMutationLease(
    exactLeaseKey(
      WC_ACCOUNT_MUTATION_LEASE_PREFIX,
      vendorAccountId,
      'vendorAccountId',
    ),
    work,
  )
}

export function withWealthchartsUserSeatMutationLease<T>(
  vendorUserId: string,
  work: () => Promise<T>,
): Promise<T> {
  return withBlockingMutationLease(
    exactLeaseKey(
      WC_USER_SEAT_MUTATION_LEASE_PREFIX,
      vendorUserId,
      'vendorUserId',
    ),
    work,
  )
}

export function tryWithWealthchartsUserSeatMutationLease<T>(
  vendorUserId: string,
  work: () => Promise<T>,
): Promise<WealthchartsAccountMutationLeaseResult<T>> {
  return tryWithMutationLease(
    exactLeaseKey(
      WC_USER_SEAT_MUTATION_LEASE_PREFIX,
      vendorUserId,
      'vendorUserId',
    ),
    work,
  )
}

export function withWealthchartsAccountsMutationLeasesAfterUserSeatLeaseHeld<T>(
  vendorAccountIds: readonly string[],
  work: () => Promise<T>,
): Promise<T> {
  const exactIds = Array.from(new Set(
    vendorAccountIds.map((id) => id.trim()).filter(Boolean),
  )).sort()
  const acquire = (index: number): Promise<T> => {
    if (index >= exactIds.length) return work()
    return withWealthchartsAccountMutationLease(
      exactIds[index],
      () => acquire(index + 1),
    )
  }
  return acquire(0)
}
