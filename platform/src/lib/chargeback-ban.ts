import {
  getAccountsByUserIdStrict,
  setUserPurchaseBlock,
  setAccountStatus,
  markWealthchartsAccountVendorDisabledLocally,
  ensureSchema,
} from '@/lib/db'
import { disableAccount } from '@/lib/volumetrica'
import { modifyWcAccount } from '@/lib/wealthcharts'
import { ACCOUNT_STATUS } from '@/lib/accountRules'
import { logClaudeEvent } from '@/lib/claude-events'
import { resolveStoredAccountProvider } from '@/lib/account-provider-attribution'

const TERMINAL_STATUSES: string[] = [
  ACCOUNT_STATUS.CANCELLED,
  ACCOUNT_STATUS.FAILED,
  ACCOUNT_STATUS.DISABLED,
  ACCOUNT_STATUS.UPGRADED,
  ACCOUNT_STATUS.PROVISIONING_FAILED,
]

export interface FrozenAccount {
  accountId: string
  provider: string
  vendorAccountId: string | null
  priorStatus: string
  vendorDisabled: boolean | null
  manualDisableRequired?: boolean
}

export interface VendorFailure {
  accountId: string
  provider: string
  vendorAccountId: string | null
  priorStatus: string
  vendorError: string
}

export interface ChargebackBanResult {
  purchaseBlocked: true
  frozen: FrozenAccount[]
  vendorFailures: VendorFailure[]
  manualDisableRequired: FrozenAccount[]
  skipped: Array<{ accountId: string; status: string }>

  volFailureCount: number
}

export async function enforceChargebackBan(
  userId: string,
  opts: { actor: string; reason?: string },
): Promise<ChargebackBanResult> {
  await ensureSchema()
  const reason = opts.reason?.trim() || 'Chargeback — automatic sitewide ban'

  await setUserPurchaseBlock(userId, { reason, blockedBy: opts.actor })

  const accounts = await getAccountsByUserIdStrict(userId)
  const frozen: FrozenAccount[] = []
  const vendorFailures: VendorFailure[] = []
  const manualDisableRequired: FrozenAccount[] = []
  const skipped: Array<{ accountId: string; status: string }> = []

  for (const account of accounts) {
    if (TERMINAL_STATUSES.includes(account.status)) {
      skipped.push({ accountId: account.id, status: account.status })
      continue
    }

    const providerResolution = resolveStoredAccountProvider(account)
    if (providerResolution.kind === 'invalid') {
      vendorFailures.push({
        accountId: account.id,
        provider: 'invalid',
        vendorAccountId: null,
        priorStatus: account.status,
        vendorError: `account provider attribution invalid (${providerResolution.reason}) — refusing vendor mutation`,
      })
      continue
    }
    const provider = providerResolution.provider

    let vendorDisabled: boolean | null = null
    let vendorError: string | undefined
    let vendorAccountId: string | null = null
    let manualNeeded = false

    if (provider === 'wealthcharts') {
      vendorAccountId = account.externalAccountId ?? null
      if (vendorAccountId) {
        try {
          const res = await modifyWcAccount(vendorAccountId, { accountStatus: 'disabled' })
          vendorDisabled = res?.success === true
          if (vendorDisabled) {

            await markWealthchartsAccountVendorDisabledLocally(vendorAccountId).catch(err => {
              console.warn(
                `[ChargebackBan] WC disable marker not recorded for ${vendorAccountId} (ban still applied):`,
                err?.message,
              )
            })
          } else {
            vendorError = res?.message || 'WC disable returned success=false'
          }
        } catch (err: any) {
          vendorDisabled = false
          vendorError = err?.message ?? 'WC disable threw'
        }
      }
    } else if (provider === 'tradesea') {

      vendorAccountId = account.externalAccountId ?? null
      const externalUserId = (account as any).externalUserId ?? null
      const ibId = process.env.RITHMIC_IB_ID || ''
      if (externalUserId && ibId) {
        try {
          const { shipAdminOp } = await import('@/lib/rithmic/admin-ops')
          const { setUserStatus } = await import('@/lib/rithmic/composer')
          const shipped = await shipAdminOp({
            releaseCapability: 'risk_containment_write',
            opType: 'chargeback_ban_disable',
            account: account as any,
            ops: [setUserStatus({ ibId, userId: externalUserId, status: 'Disabled' })],
            payload: { reason: 'Chargeback ban', userId: account.userId },
          })
          vendorDisabled = shipped.ok
          if (!shipped.ok) {
            vendorError = shipped.error || 'Rithmic set_user_status ship returned ok=false'
          }
        } catch (err: any) {
          vendorDisabled = false
          vendorError = err?.message ?? 'Rithmic set_user_status ship threw'
        }
      }
      manualNeeded = true
      console.warn(
        `[ChargebackBan] tradesea account ${account.id} (external=${vendorAccountId ?? 'none'}): set_user_status Disabled ${vendorDisabled ? 'batch shipped — VERIFY in R|Manager' : 'NOT shipped — manual vendor disable required'}.`,
      )
    } else {

      vendorAccountId = account.volumetricaAccountId ?? null
      if (vendorAccountId) {
        try {

          const res = await disableAccount(vendorAccountId, 'Chargeback ban')
          vendorDisabled = res?.success === true
          if (!vendorDisabled) vendorError = (res as any)?.error || 'Vol disable returned success=false'
        } catch (err: any) {
          vendorDisabled = false
          vendorError = err?.message ?? 'Vol disable threw'
        }
      }
    }

    if (vendorDisabled === false) {
      const err = vendorError ?? 'vendor disable failed'
      console.warn(
        `[ChargebackBan] vendor disable FAILED — account=${account.id} provider=${provider} vendorAccount=${vendorAccountId ?? 'none'} status LEFT '${account.status}' for retry: ${err}`,
      )
      vendorFailures.push({
        accountId: account.id,
        provider,
        vendorAccountId,
        priorStatus: account.status,
        vendorError: err,
      })
      continue
    }

    await setAccountStatus(account.id, ACCOUNT_STATUS.DISABLED)
    const frozenRow: FrozenAccount = {
      accountId: account.id,
      provider,
      vendorAccountId,
      priorStatus: account.status,
      vendorDisabled,
      ...(manualNeeded ? { manualDisableRequired: true } : {}),
    }
    frozen.push(frozenRow)
    if (manualNeeded) manualDisableRequired.push(frozenRow)
  }

  const volFailureCount = vendorFailures.length

  await logClaudeEvent({
    type: 'admin_action_executed',
    surface: 'chargeback_ban',
    userId,
    data: {
      actor: opts.actor,
      reason,
      frozen: frozen.map(f => ({
        accountId: f.accountId,
        provider: f.provider,
        vendorAccount: f.vendorAccountId,
        priorStatus: f.priorStatus,
        vendorDisabled: f.vendorDisabled,
        manualDisableRequired: f.manualDisableRequired === true,
      })),
      vendorFailures,
      manualDisableRequired: manualDisableRequired.map(f => ({
        accountId: f.accountId,
        provider: f.provider,
        vendorAccount: f.vendorAccountId,
      })),
      skipped,
    },
  }).catch(err => {
    console.warn('[ChargebackBan] audit log failed (ban still applied):', err?.message)
  })

  console.warn(
    `[ChargebackBan] user=${userId} by=${opts.actor} frozen=${frozen.length} skipped=${skipped.length} vendorFailures=${volFailureCount} manualDisable=${manualDisableRequired.length}`,
  )

  if (manualDisableRequired.length > 0) {
    const { sendOpsAlert } = await import('@/lib/ops-alert')
    await sendOpsAlert({
      key: `chargeback-manual-disable:${userId}`,
      title: 'Chargeback ban needs vendor verification (Tradesea)',
      body: 'A chargeback ban froze Tradesea account(s). The Rithmic set_user_status Disabled batch was shipped where possible (async SFTP) — verify the login is actually dead in R|Manager; ship manually if the batch column shows it was not sent.',
      context: {
        userId,
        accounts: manualDisableRequired.map(f => `${f.accountId}${f.vendorDisabled ? ' (batch shipped)' : ' (NOT shipped)'}`).join(', '),
      },
    })
  }

  return { purchaseBlocked: true, frozen, vendorFailures, manualDisableRequired, skipped, volFailureCount }
}
