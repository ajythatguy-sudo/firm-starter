import { isDemoAccount } from '@/lib/demo-data'
import { getOpenPositionsState } from '@/lib/volumetrica'
import { getLatestTradeseaSnapshot, getLatestWealthchartsSnapshot } from '@/lib/db'
import type { Account } from '@/lib/db'
import { resolveStoredAccountProvider } from '@/lib/account-provider-attribution'

export interface OpenPositionsGateResult {

  blocked: boolean

  count?: number

  reason?: 'open' | 'unreadable'

  message?: string
}

const OPEN_MSG = 'Close your open positions before adding a power-up.'
const UNREADABLE_MSG =
  "We couldn't confirm your account has no open positions right now. Please try again in a moment."

export async function checkPowerupOpenPositions(
  account: Account,
): Promise<OpenPositionsGateResult> {
  const providerResolution = resolveStoredAccountProvider(account)
  if (providerResolution.kind === 'invalid') {
    return { blocked: true, reason: 'unreadable', message: UNREADABLE_MSG }
  }
  const provider = providerResolution.provider

  if (isDemoAccount(account.volumetricaAccountId)) {
    return { blocked: false, count: 0 }
  }

  if (provider === 'tradesea') {

    const externalId = account.externalAccountId
    if (!externalId) {

      return { blocked: true, reason: 'unreadable', message: UNREADABLE_MSG }
    }
    const snap = await getLatestTradeseaSnapshot(externalId).catch(() => null)
    if (!snap || snap.openPositionCount == null) {
      return { blocked: true, reason: 'unreadable', message: UNREADABLE_MSG }
    }
    if (snap.openPositionCount > 0) {
      return { blocked: true, count: snap.openPositionCount, reason: 'open', message: OPEN_MSG }
    }
    return { blocked: false, count: 0 }
  }

  if (provider === 'wealthcharts') {

    const externalId = account.externalAccountId
    if (!externalId) {
      return { blocked: true, reason: 'unreadable', message: UNREADABLE_MSG }
    }
    const snap = await getLatestWealthchartsSnapshot(externalId).catch(() => null)
    if (!snap || snap.openPositionCount == null) {
      return { blocked: true, reason: 'unreadable', message: UNREADABLE_MSG }
    }
    if (snap.openPositionCount > 0) {
      return { blocked: true, count: snap.openPositionCount, reason: 'open', message: OPEN_MSG }
    }
    return { blocked: false, count: 0 }
  }

  const volId = account.volumetricaAccountId
  if (!volId) {
    return { blocked: true, reason: 'unreadable', message: UNREADABLE_MSG }
  }
  const state = await getOpenPositionsState(volId)
  if (!state.checked) {

    return { blocked: true, reason: 'unreadable', message: UNREADABLE_MSG }
  }
  if (state.open) {
    return { blocked: true, count: state.count, reason: 'open', message: OPEN_MSG }
  }
  return { blocked: false, count: 0 }
}
