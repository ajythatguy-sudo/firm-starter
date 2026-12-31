import {
  getWcAccount,
  modifyWcAccountWithLeaseHeld,
  recordWcReadVocabulary,
  wcAccountIdentity,
} from '@/lib/wealthcharts'
import { withWealthchartsAccountMutationLease } from '@/lib/wealthcharts-account-mutation-lease'

export interface WealthchartsEvaluationRetirementResult {
  ok: boolean
  alreadyRetired: boolean
  status: number
  message: string
}

export async function retireWealthchartsEvaluation(
  externalAccountId: string,
): Promise<WealthchartsEvaluationRetirementResult> {
  const vendorAccountId = externalAccountId.trim()
  if (!vendorAccountId) {
    return {
      ok: false,
      alreadyRetired: false,
      status: 0,
      message: 'WealthCharts evaluation has no external account ID',
    }
  }

  try {
    return await withWealthchartsAccountMutationLease(
      vendorAccountId,
      () => retireWealthchartsEvaluationWithLeaseHeld(vendorAccountId),
    )
  } catch (error: any) {
    return {
      ok: false,
      alreadyRetired: false,
      status: Number.isFinite(error?.status) ? Number(error.status) : 0,
      message: error?.message || 'WealthCharts disable failed',
    }
  }
}

export async function retireWealthchartsEvaluationWithLeaseHeld(
  externalAccountId: string,
): Promise<WealthchartsEvaluationRetirementResult> {
  const vendorAccountId = externalAccountId.trim()
  if (!vendorAccountId) {
    return {
      ok: false,
      alreadyRetired: false,
      status: 0,
      message: 'WealthCharts evaluation has no external account ID',
    }
  }
  try {
    const current = await getWcAccount(vendorAccountId)
    if (!current.success) {
      return {
        ok: false,
        alreadyRetired: false,
        status: current.status,
        message: current.message || `WealthCharts account read failed (${current.status})`,
      }
    }
    if (String(current.data?.account_id ?? '').trim() !== vendorAccountId) {
      return {
        ok: false,
        alreadyRetired: false,
        status: current.status,
        message: 'WealthCharts account read returned a mismatched identity',
      }
    }

    const result = await modifyWcAccountWithLeaseHeld(vendorAccountId, {
      accountStatus: 'disabled',
    })

    if (result.success) {
      const confirmation = await getWcAccount(vendorAccountId).catch(() => null)
      recordWcReadVocabulary(
        'eval-retirement',
        vendorAccountId,
        'disabled',
        confirmation
          ? wcAccountIdentity(confirmation, vendorAccountId)
          : { matched: false, token: null },
      )
      return {
        ok: true,
        alreadyRetired: false,
        status: result.status,
        message: result.message || 'WealthCharts evaluation disabled',
      }
    }

    return {
      ok: false,
      alreadyRetired: false,
      status: result.status,
      message: result.message || `WealthCharts disable failed (${result.status})`,
    }
  } catch (error: any) {
    return {
      ok: false,
      alreadyRetired: false,
      status: Number.isFinite(error?.status) ? Number(error.status) : 0,
      message: error?.message || 'WealthCharts disable failed',
    }
  }
}
