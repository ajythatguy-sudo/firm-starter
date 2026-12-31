import {
  clearWealthchartsBlowupLatch,
  consumeWealthchartsResetEligibilityAndReactivateExact,
  finalizeWealthchartsPaidResetIntentExact,
  getAccountByIdStrict,
  markWealthchartsPaidResetProviderConfirmedExact,
  type WealthchartsPaidResetIntent,
} from '@/lib/db'
import {
  applyWcAccountChangesWithLeaseHeld,
  getWcAccount,
  modifyWcAccountWithLeaseHeld,
  wcAccountRiskFields,
  wcEquityRunSetWithLeaseHeld,
} from '@/lib/wealthcharts'

type ReconcileResult =
  | { kind: 'completed' | 'contained' }
  | { kind: 'needs_review'; reason: string }

  | { kind: 'retry'; reason: string }

function exactVendorState(
  read: Awaited<ReturnType<typeof getWcAccount>> | null,
  intent: WealthchartsPaidResetIntent,
) {

  if (
    !read
    || !read.success
    || String(read.data?.account_id ?? '').trim() !== intent.externalAccountId
  ) return null
  const balance = Number(read.data?.current_balance)
  return {
    status: String(read.data?.status ?? '').trim().toLowerCase(),
    balance: Number.isFinite(balance) ? balance : null,
  }
}

async function readVendor(
  intent: WealthchartsPaidResetIntent,
): Promise<Awaited<ReturnType<typeof getWcAccount>> | null> {
  const read = await getWcAccount(intent.externalAccountId).catch((error: any) => {
    console.error(
      `[wc-paid-reset] vendor read THREW for intent=${intent.id} account=${intent.externalAccountId}:`,
      error?.message || error,
    )
    return null
  })
  if (!read) return null
  if (read.success) return read
  console.error(
    `[wc-paid-reset] vendor read INDETERMINATE (http=${read.status}) for intent=${intent.id} account=${intent.externalAccountId}: ${read.message || 'no message'} — treating as no evidence, will retry`,
  )
  return null
}

function vendorWriteIsIndeterminate(
  result: Awaited<ReturnType<typeof modifyWcAccountWithLeaseHeld>> | null,
): boolean {
  if (!result) return true
  const code = Number(result.status)
  if (!Number.isFinite(code) || code === 0) return true
  if (code === 429) return true
  return code >= 500
}

export async function reconcileWealthchartsPaidResetIntentWithLeaseHeld(
  intent: WealthchartsPaidResetIntent,
): Promise<ReconcileResult> {
  const local = await getAccountByIdStrict(intent.accountId)
  const exactIdentity = local
    && local.userId === intent.userId
    && local.provider === 'wealthcharts'
    && local.externalAccountId === intent.externalAccountId
    && local.volumetricaAccountId === `wealthcharts:${intent.externalAccountId}`
    && local.externalUserId === intent.externalUserId

  if (!exactIdentity) {
    await finalizeWealthchartsPaidResetIntentExact(
      intent,
      'needs_review',
      'local identity missing or drifted; provider was not mutated',
    )
    return { kind: 'needs_review', reason: 'local_identity_drift' }
  }

  const isExactFailedAuthority = (
    candidate: Awaited<ReturnType<typeof getAccountByIdStrict>>,
  ) => candidate
    && candidate.id === intent.accountId
    && candidate.userId === intent.userId
    && candidate.provider === 'wealthcharts'
    && candidate.externalAccountId === intent.externalAccountId
    && candidate.volumetricaAccountId === `wealthcharts:${intent.externalAccountId}`
    && candidate.externalUserId === intent.externalUserId
    && candidate.status === 'failed'
    && Number(candidate.resetCount ?? 0) === intent.resetCountBefore

  const containExactFailed = async (reason: string): Promise<ReconcileResult> => {

    const authority = await getAccountByIdStrict(intent.accountId)
    if (!isExactFailedAuthority(authority)) {
      await finalizeWealthchartsPaidResetIntentExact(intent, 'needs_review', reason)
      return { kind: 'needs_review', reason: 'containment_authority_lost' }
    }

    const applied = await applyWcAccountChangesWithLeaseHeld(
      intent.externalAccountId,
      { accountStatus: 'disabled' },
      'paid-reset-contain',
    ).catch(() => null)

    const contained = applied?.ok === true
    await finalizeWealthchartsPaidResetIntentExact(
      intent,
      contained ? 'contained' : 'needs_review',
      contained ? reason : `${reason}; exact provider disable was not confirmed`,
    )
    return contained
      ? { kind: 'contained' }
      : { kind: 'needs_review', reason: 'disable_unconfirmed' }
  }

  if (
    ['active', 'awaiting_agreement'].includes(local.status)
    && Number(local.resetCount ?? 0) === intent.resetCountBefore + 1
  ) {
    const read = await readVendor(intent)
    if (!read) {
      return { kind: 'retry', reason: 'vendor_unreadable' }
    }
    const vendor = exactVendorState(read, intent)

    if (vendor && vendor.balance === intent.targetBalance) {
      await finalizeWealthchartsPaidResetIntentExact(intent, 'completed')
      return { kind: 'completed' }
    }
    await finalizeWealthchartsPaidResetIntentExact(
      intent,
      'needs_review',
      'local reset completed but exact vendor postcondition is absent',
    )
    return { kind: 'needs_review', reason: 'live_local_vendor_mismatch' }
  }

  if (
    local.status === 'failed'
    && Number(local.resetCount ?? 0) === intent.resetCountBefore
  ) {

    if (intent.state === 'pending_provider') {
      const risk = wcAccountRiskFields(
        local.accountSize,
        local.accountStyle === 'street' ? 'street' : 'track',
        local.accountType as 'evaluation' | 'funded',
        { billingStyle: local.billingStyle, createdAt: local.createdAt },
      )
      const riskPut = await modifyWcAccountWithLeaseHeld(
        intent.externalAccountId,
        risk,
      ).catch((error: any) => {
        console.error(
          `[wc-paid-reset] risk PUT THREW for intent=${intent.id} account=${intent.externalAccountId}:`,
          error?.message || error,
        )
        return null
      })
      if (riskPut?.success !== true) {

        if (vendorWriteIsIndeterminate(riskPut)) {
          console.error(
            `[wc-paid-reset] risk PUT INDETERMINATE (http=${riskPut?.status ?? 'threw'}) for intent=${intent.id} account=${intent.externalAccountId}: ${riskPut?.message || 'no message'} — leaving the intent pending, will retry`,
          )
          return { kind: 'retry', reason: 'vendor_write_unreadable' }
        }
        return containExactFailed(
          `recovery risk reset was not positively accepted (http=${riskPut?.status}: ${riskPut?.message || 'no message'})`,
        )
      }
      const equitySet = await wcEquityRunSetWithLeaseHeld(
        intent.externalAccountId,
        intent.targetBalance,
      ).catch((error: any) => {
        console.error(
          `[wc-paid-reset] equity set THREW for intent=${intent.id} account=${intent.externalAccountId}:`,
          error?.message || error,
        )
        return null
      })
      if (equitySet?.success !== true && vendorWriteIsIndeterminate(equitySet)) {

        console.error(
          `[wc-paid-reset] equity set INDETERMINATE (http=${equitySet?.status ?? 'threw'}) for intent=${intent.id} account=${intent.externalAccountId}: ${equitySet?.message || 'no message'} — leaving the intent pending, will retry`,
        )
        return { kind: 'retry', reason: 'vendor_write_unreadable' }
      }

    }

    const read = await readVendor(intent)
    if (!read) {

      return { kind: 'retry', reason: 'vendor_unreadable' }
    }
    const vendor = exactVendorState(read, intent)

    if (vendor && vendor.balance === intent.targetBalance) {
      if (!await markWealthchartsPaidResetProviderConfirmedExact(intent)) {
        return containExactFailed('durable provider-confirmation CAS lost')
      }

      try {
        await clearWealthchartsBlowupLatch(intent.externalAccountId, {
          resetBalance: intent.targetBalance,
        })
      } catch (error: any) {
        return containExactFailed(
          `blowup-latch clearance failed: ${error?.message || 'unknown'}`,
        )
      }
      const completed = await consumeWealthchartsResetEligibilityAndReactivateExact({
        accountId: intent.accountId,
        userId: intent.userId,
        externalAccountId: intent.externalAccountId,
        externalUserId: intent.externalUserId,
        expectedResetCount: intent.resetCountBefore,
      })
      if (completed) {
        await finalizeWealthchartsPaidResetIntentExact(intent, 'completed')
        return { kind: 'completed' }
      }

      const winner = await getAccountByIdStrict(intent.accountId)
      const exactWinner = winner
        && winner.userId === intent.userId
        && winner.provider === 'wealthcharts'
        && winner.externalAccountId === intent.externalAccountId
        && winner.volumetricaAccountId === `wealthcharts:${intent.externalAccountId}`
        && winner.externalUserId === intent.externalUserId
      if (
        exactWinner
        && ['active', 'awaiting_agreement'].includes(winner.status)
        && Number(winner.resetCount ?? 0) === intent.resetCountBefore + 1
      ) {
        const winnerRead = await readVendor(intent)
        if (!winnerRead) {
          return { kind: 'retry', reason: 'vendor_unreadable' }
        }
        const exactVendor = exactVendorState(winnerRead, intent)

        if (exactVendor && exactVendor.balance === intent.targetBalance) {
          await finalizeWealthchartsPaidResetIntentExact(intent, 'completed')
          return { kind: 'completed' }
        }
        await finalizeWealthchartsPaidResetIntentExact(
          intent,
          'needs_review',
          'local reset winner is live but exact vendor postcondition is absent',
        )
        return { kind: 'needs_review', reason: 'live_local_vendor_mismatch' }
      }
      return containExactFailed('exact local reset CAS lost after provider confirmation')
    }
    return containExactFailed('exact provider reset postcondition is absent')
  }

  await finalizeWealthchartsPaidResetIntentExact(
    intent,
    'needs_review',
    `unexpected local reset winner status=${local.status} count=${local.resetCount ?? 0}`,
  )
  return { kind: 'needs_review', reason: 'unexpected_local_winner' }
}
