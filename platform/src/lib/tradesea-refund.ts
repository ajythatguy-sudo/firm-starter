import { sql } from '@vercel/postgres'
import { refundTransaction } from './authnet'
import { getAccountById, updateAccount } from './db'
import { shipAdminOp } from './rithmic/admin-ops'
import { modifyAccountStatus } from './rithmic/composer'
import { resolveStoredAccountProvider } from './account-provider-attribution'

export interface TradeseaRefundResult {
  ok: boolean
  refundTransId?: string
  reason?: string
  accountFlippedToCancelled: boolean
  userDisabledOnRithmic: boolean
}

export async function refundTradeseaPurchase(opts: {
  accountId: string

  amountUsd?: number

  windowHours?: number

  reason: string
}): Promise<TradeseaRefundResult> {
  const account = await getAccountById(opts.accountId)
  if (!account) return { ok: false, reason: 'Account not found', accountFlippedToCancelled: false, userDisabledOnRithmic: false }
  const providerResolution = resolveStoredAccountProvider(account)
  if (providerResolution.kind === 'invalid') {
    return {
      ok: false,
      reason: `Account provider attribution is invalid (${providerResolution.reason})`,
      accountFlippedToCancelled: false,
      userDisabledOnRithmic: false,
    }
  }
  if (providerResolution.provider !== 'tradesea') {
    return { ok: false, reason: 'Not a Tradesea account — use the Vol refund path', accountFlippedToCancelled: false, userDisabledOnRithmic: false }
  }
  const tradeseaAccount = { ...account, provider: 'tradesea' as const }
  if (!account.externalAccountId) {
    return { ok: false, reason: 'Account has no external_account_id (never grant-completed)', accountFlippedToCancelled: false, userDisabledOnRithmic: false }
  }

  const { rows: refRows } = await sql.query(
    `SELECT refunded_at FROM accounts WHERE id = $1`,
    [opts.accountId],
  )
  if (refRows[0]?.refunded_at) {
    return {
      ok: false,
      reason: `Account already refunded at ${new Date(refRows[0].refunded_at).toISOString()} — refusing to double-refund.`,
      accountFlippedToCancelled: account.status === 'cancelled',
      userDisabledOnRithmic: false,
    }
  }

  const orderId = (account as any).stripePaymentId
  if (!orderId) {
    return { ok: false, reason: 'Account has no stripe_payment_id — cannot locate Authnet trans', accountFlippedToCancelled: false, userDisabledOnRithmic: false }
  }
  const { rows } = await sql.query(
    `SELECT authnet_trans_id, amount_usd, created_at FROM instasettle_orders WHERE id = $1 LIMIT 1`,
    [orderId],
  )
  if (rows.length === 0) {
    return { ok: false, reason: `instasettle_orders row missing for ${orderId}`, accountFlippedToCancelled: false, userDisabledOnRithmic: false }
  }
  const transId = rows[0].authnet_trans_id
  if (!transId) {
    return { ok: false, reason: 'Order has no Authnet trans_id (crypto purchase? un-charged card?)', accountFlippedToCancelled: false, userDisabledOnRithmic: false }
  }

  if (opts.windowHours && opts.windowHours > 0) {
    const createdAt = rows[0].created_at ? new Date(rows[0].created_at).getTime() : 0
    const ageHours = (Date.now() - createdAt) / (60 * 60 * 1000)
    if (ageHours > opts.windowHours) {
      return {
        ok: false,
        reason: `Refund window exceeded (charge is ${ageHours.toFixed(1)}h old, max ${opts.windowHours}h)`,
        accountFlippedToCancelled: false,
        userDisabledOnRithmic: false,
      }
    }
  }

  const fullAmount = Number(rows[0].amount_usd) || 0
  const refundAmount = opts.amountUsd != null ? opts.amountUsd : fullAmount
  if (refundAmount <= 0) {
    return { ok: false, reason: 'Refund amount must be > 0', accountFlippedToCancelled: false, userDisabledOnRithmic: false }
  }
  if (refundAmount > fullAmount) {
    return { ok: false, reason: `Refund amount $${refundAmount} exceeds original charge $${fullAmount}`, accountFlippedToCancelled: false, userDisabledOnRithmic: false }
  }

  let refundTransId: string
  try {
    const result = await refundTransaction({
      parentTransId: transId,
      amount: refundAmount,
      description: `Tradesea refund: ${opts.reason.slice(0, 100)}`,
    })
    refundTransId = result.transId
  } catch (err: any) {
    return {
      ok: false,
      reason: `Authnet refund failed: ${err?.message || err}`,
      accountFlippedToCancelled: false,
      userDisabledOnRithmic: false,
    }
  }

  try {
    await sql.query(
      `UPDATE accounts
          SET refunded_amount = COALESCE(refunded_amount, 0) + $2,
              refunded_at     = COALESCE(refunded_at, NOW())
        WHERE id = $1`,
      [opts.accountId, refundAmount],
    )
  } catch (stampErr: any) {
    console.error(`[tradesea-refund] CRITICAL: refunded_at stamp failed account=${opts.accountId} refundTransId=${refundTransId}: ${stampErr?.message} — idempotency now weaker, watch for double-refund.`)
  }

  let accountFlipped = false
  let flipError: string | undefined
  try {
    const updated = await updateAccount(opts.accountId, { status: 'cancelled' } as any)
    accountFlipped = Boolean(updated)
    if (!updated) {
      flipError = 'account update returned no row'
      console.error(`[tradesea-refund] flip-to-cancelled returned no row account=${opts.accountId} refundTransId=${refundTransId} — MANUAL RECONCILIATION REQUIRED`)
    }
  } catch (err: any) {
    flipError = err?.message || String(err)
    console.error(`[tradesea-refund] flip-to-cancelled failed account=${opts.accountId} refundTransId=${refundTransId}: ${flipError} — MANUAL RECONCILIATION REQUIRED`)
  }

  let userDisabled = false
  try {
    const ibId = process.env.RITHMIC_IB_ID || ''
    if (ibId) {
      const shipped = await shipAdminOp({
        releaseCapability: 'risk_containment_write',
        opType: 'tradesea_refund_disable',
        account: tradeseaAccount as any,
        ops: [
          modifyAccountStatus(ibId, account.externalAccountId, 'Inactive'),
        ],
        payload: { reason: opts.reason, refundTransId, scope: 'account' },
      })
      userDisabled = shipped.ok
      if (!shipped.ok) {
        console.error(`[tradesea-refund] modify_account ship failed account=${account.externalAccountId}: ${shipped.error || 'unknown'}`)
      }
    }
  } catch (err: any) {
    console.error(`[tradesea-refund] modify_account failed account=${account.externalAccountId}: ${err?.message}`)
  }

  console.log(`[tradesea-refund] ${accountFlipped ? 'OK' : 'PARTIAL'} account=${opts.accountId} refundTransId=${refundTransId} amount=$${refundAmount} cancelled=${accountFlipped} userDisabled=${userDisabled}`)
  return {

    ok: accountFlipped,
    refundTransId,
    reason: accountFlipped ? undefined : `Authnet refund ${refundTransId} succeeded but local account flip-to-cancelled failed: ${flipError || 'unknown error'}. Manual reconciliation required.`,
    accountFlippedToCancelled: accountFlipped,
    userDisabledOnRithmic: userDisabled,
  }
}
