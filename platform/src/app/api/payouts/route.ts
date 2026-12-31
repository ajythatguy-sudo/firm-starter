import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getPayoutRequestsByUserId, createPayoutRequest, createPayoutRequestIdentity, getAccountsByUserIdStrict, getUserById, beginPayoutVolResetAttempt, commitPayoutVolResetFired, setAccountDayOverrides, setAccountCycleStartedAt, getVerifiedCycleAnchorIso, getLatestTradeseaSnapshot, ensureSchema, assertWcPayoutRiskResetV2SchemaReady, allocateWcPayoutRiskResetV2Boundary, getPayoutProviderProofContractActivatedAt, userHasChargebackOrFraudFlag, recordPayoutEvent, PAYOUT_IN_FLIGHT_STATUSES, TRADESEA_FILL_WINDOW_LIMIT, WC_FILL_WINDOW_LIMIT } from '@/lib/db'
import { computeCycleDayCount } from '@/lib/payout-day-count'
import { PAYOUT_EVIDENCE_SCHEMA_VERSION } from '@/lib/payout-evaluator-revision'
import { sendPayoutRequestedEmail, sendAdminPayoutNotification } from '@/lib/email'
import * as volumetrica from '@/lib/volumetrica'
import { rateLimit, RateLimitPresets } from '@/lib/rate-limit'
import { PAYOUT_RULES, PROFIT_REQUEST_RULE, accountTraderSharePct, LEGACY_MIGRATION_BONUS_ORDER_REF } from '@/lib/accountRules'
import { evaluateFundedCap, fundedCapRejectionReason } from '@/lib/funded-cap'
import { agreementNeedsResign, signatureMatchesHolder } from '@/lib/accountAgreement'
import { PAYOUT_TOS_VERSION, renderPayoutTosText, payoutTosSha256, type PayoutTosFacts } from '@/lib/payoutTos'
import { isIdenfyVerified } from '@/lib/kyc'
import { evalAndProposeIfClaimable } from '@/lib/payout-ai-pipeline'
import { compareRedisStreamIds, resolveDeepchartsHistoryWindow, summarizeProviderCyclePnl, summarizeProviderFillDays } from '@/lib/payout-provider-evidence'
import { scanWealthchartsProviderTradeIntervals } from '@/lib/wealthcharts-trade-history-scanner'
import { waitUntil } from '@vercel/functions'
import {
  getTradeseaReleaseDecision,
  PAYOUT_PROVIDER_UNVERIFIED,
  TRADESEA_PAYOUT_DISABLED,
} from '@/lib/tradesea-release-policy'
import { resolveStoredAccountProvider } from '@/lib/account-provider-attribution'
import { toTraderPayoutDto } from '@/lib/payout-trader-dto'
import {
  captureDeepchartsSiblingRequestEvidence,
  deepchartsSiblingCaptureDrifted,
  resolveFrozenWcSiblingBoundary,
  type DeepchartsSiblingRequestEvidence,
} from '@/lib/cross-account-positions'
import {
  buildRequestPayoutCapBasis,
  toPayoutCapBasisProof,
} from '@/lib/payout-cap-proof'
import { classifyPayoutFraud } from '@/lib/payout-fraud-disposition'
import { buildPayoutPaymentTerms, payoutTraderNetUsd } from '@/lib/payout-dispatch-terms'
import { wealthchartsCursorAtEndOfInstant } from '@/lib/wealthcharts-evidence-window'
import {
  checkWisePayoutEmailOwnership,
  WISE_EMAIL_MISMATCH_GATE,
  WISE_EMAIL_OWNERSHIP_UNVERIFIABLE_GATE,
} from '@/lib/payout-wise-email-ownership'
import {
  ABA_ROUTING_CHECKSUM_ERROR,
  ABA_ROUTING_SHAPE_ERROR,
  ACH_ACCOUNT_NUMBER_CONFIRM_ERROR,
  ACH_ACCOUNT_NUMBER_ERROR,
  isValidAbaRoutingNumber,
  isValidAchAccountNumber,
} from '@/lib/aba-routing'
import { WISE_SUPPORTED_CURRENCIES } from '@/lib/wise-supported-currencies'

export const dynamic = 'force-dynamic'

export const maxDuration = 300

const VALID_ACCOUNT_TYPES = ['personalChecking', 'personalSavings', 'businessChecking', 'businessSavings']

type FrozenWcRequestBoundarySnapshot = {
  requestBoundaryCreatedAt: string
  endCursor: string
  retainedFirstCursorAtProof: string | null
  continuousSinceCursorAtProof: string | null
  ingestPrefixVerified: true
  verifiedAt: string
}

function validateDomesticBankFields(details: any): { valid: boolean; error?: string } {
  const name = String(details?.accountHolderName ?? '').trim()
  if (!name) return { valid: false, error: 'Account holder name is required' }
  if (name.length > 140) return { valid: false, error: 'Name is too long (max 140 chars)' }

  if (looksLikeIban(name) || looksLikeBareAccountNumber(name)) {
    return { valid: false, error: 'Name field looks like an account number. Enter the full legal name on the bank account.' }
  }

  const routingNumber = String(details?.routingNumber ?? '').trim()
  if (!/^\d{9}$/.test(routingNumber)) return { valid: false, error: ABA_ROUTING_SHAPE_ERROR }

  if (!isValidAbaRoutingNumber(routingNumber)) {
    return { valid: false, error: ABA_ROUTING_CHECKSUM_ERROR }
  }

  const accountNumber = String(details?.accountNumber ?? '').trim()
  if (!accountNumber) return { valid: false, error: 'Account number is required' }
  if (!isValidAchAccountNumber(accountNumber)) {
    return { valid: false, error: ACH_ACCOUNT_NUMBER_ERROR }
  }

  const confirm = String(details?.accountNumberConfirm ?? '').trim()
  if (!confirm) {
    return {
      valid: false,
      error: 'Please confirm your account number. If you do not see a second account-number field, refresh this page and try again.',
    }
  }
  if (confirm !== accountNumber) {
    return { valid: false, error: ACH_ACCOUNT_NUMBER_CONFIRM_ERROR }
  }

  if (!details?.address?.address1?.trim()) return { valid: false, error: 'Street address is required' }
  if (!details?.address?.city?.trim()) return { valid: false, error: 'City is required' }
  if (!details?.address?.state?.trim()) return { valid: false, error: 'State is required' }
  if (!details?.address?.postalCode?.trim()) return { valid: false, error: 'ZIP code is required' }
  return { valid: true }
}

function validateAchDetails(details: any): { valid: boolean; error?: string } {
  const shared = validateDomesticBankFields(details)
  if (!shared.valid) return shared
  if (!VALID_ACCOUNT_TYPES.includes(details?.accountType)) return { valid: false, error: 'Invalid account type' }
  return { valid: true }
}

function buildAchPaymentDetails(details: any): Record<string, unknown> {
  return {
    type: 'ach',
    accountHolderName: String(details.accountHolderName).trim(),
    routingNumber: String(details.routingNumber).trim(),
    accountNumber: String(details.accountNumber).trim(),
    accountType: String(details.accountType),
    address: {
      address1: String(details.address.address1).trim(),
      city: String(details.address.city).trim(),
      state: String(details.address.state).trim(),
      postalCode: String(details.address.postalCode).trim(),
    },
  }
}

function validateWireDetails(details: any): { valid: boolean; error?: string } {

  return validateDomesticBankFields(details)
}

function looksLikeIban(s: string): boolean {
  return /^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/i.test(s.replace(/\s+/g, ''))
}
function looksLikeBareAccountNumber(s: string): boolean {

  return /^\d{6,}$/.test(s.replace(/\s+/g, ''))
}

function validateWiseDetails(details: any): { valid: boolean; error?: string } {
  const name = String(details.accountHolderName ?? '').trim()
  const email = String(details.email ?? '').trim()
  const country = String(details.country ?? '').trim()
  const currency = String(details.currency ?? '').trim().toUpperCase()
  const reference = String(details.reference ?? '').trim()
  const emailConfirmed = details.emailConfirmed === true

  if (!name) return { valid: false, error: 'Full legal name is required' }
  if (name.length > 140) return { valid: false, error: 'Name is too long (max 140 chars)' }
  if (looksLikeIban(name) || looksLikeBareAccountNumber(name)) {
    return { valid: false, error: 'Name field looks like an account number. Enter your full legal name as it appears on your Wise account.' }
  }

  if (!email) return { valid: false, error: 'Wise login email is required' }
  if (email.length > 254) return { valid: false, error: 'Email is too long' }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { valid: false, error: 'Wise email format looks invalid (expected something like you@example.com)' }
  }
  if (looksLikeIban(email) || looksLikeBareAccountNumber(email)) {
    return { valid: false, error: 'The email field looks like an IBAN or account number. Enter the email you use to sign in to Wise.' }
  }

  if (!country) return { valid: false, error: 'Country is required for Wise transfers' }
  if (country.length > 80) return { valid: false, error: 'Country name is too long' }

  if (!currency) return { valid: false, error: 'Receive currency is required for Wise transfers' }
  if (!WISE_SUPPORTED_CURRENCIES.has(currency)) {
    return { valid: false, error: `Unsupported Wise currency "${currency}". Pick one from the dropdown.` }
  }

  if (reference.length > 80) return { valid: false, error: 'Memo is too long (max 80 chars)' }
  if (reference && (looksLikeIban(reference) || looksLikeBareAccountNumber(reference))) {
    return { valid: false, error: 'Memo looks like an account number. Use this field for a short note only.' }
  }

  if (!emailConfirmed) {
    return { valid: false, error: 'You must confirm the Wise login email checkbox before submitting.' }
  }

  return { valid: true }
}

function sanitize(str: string | undefined, maxLength = 500): string {
  if (!str) return ''
  return str.trim().slice(0, maxLength)
}

type PayoutSubmissionHistoryRow = {
  id: string
  accountId: string
  status: string
  createdAt: string
  tradeDataSnapshot: any
}

async function getPayoutSubmissionHistoryStrict(userId: string): Promise<PayoutSubmissionHistoryRow[]> {
  const { sql } = await import('@vercel/postgres')
  const { rows } = await sql.query(
    `SELECT id, account_id, status, created_at, trade_data_snapshot
       FROM payout_requests
      WHERE user_id = $1
      ORDER BY created_at DESC`,
    [userId],
  )
  return rows.map((row: any) => {
    const createdAt = typeof row.created_at === 'string'
      ? row.created_at
      : row.created_at?.toISOString?.()
    if (!createdAt || !Number.isFinite(Date.parse(createdAt))) {
      throw new Error(`Payout ${String(row.id ?? '')} has an invalid created_at`)
    }
    let tradeDataSnapshot = row.trade_data_snapshot ?? null
    if (typeof tradeDataSnapshot === 'string') {
      tradeDataSnapshot = JSON.parse(tradeDataSnapshot)
    }
    return {
      id: String(row.id ?? ''),
      accountId: String(row.account_id ?? ''),
      status: String(row.status ?? ''),
      createdAt,
      tradeDataSnapshot,
    }
  })
}

const VALID_PAYMENT_METHODS = ['ach', 'wise']

export async function GET(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) {
      return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    }

    const payload = verifyToken(token)
    if (!payload) {
      return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    }

    const payouts = await getPayoutRequestsByUserId(payload.userId)
    return NextResponse.json({
      payouts: payouts.map(payout => {
        const dto = toTraderPayoutDto(payout as unknown as Record<string, any>)

        return String((payout as any).status ?? '').trim().toLowerCase() === 'cancelled'
          ? { ...dto, status: 'cancelled' }
          : dto
      }),
    })
  } catch (error: any) {
    return NextResponse.json({ error: 'Failed to fetch payouts' }, { status: 500 })
  }
}

const TRADER_CANCELLABLE_PAYOUT_STATUSES = ['pending', 'pending_review'] as const

type PayoutCancelRow = {
  id: string
  account_id: string | null
  status: string | null
  provider: string | null
  account_provider: string | null
  ai_eval_status: string | null
  vol_reset_state: string | null
  vol_reset_locked_at: string | Date | null
  vol_reset_attempt_at: string | Date | null
  vol_reset_at: string | Date | null
  vol_reset_fired: boolean | null
  wc_risk_reset_status: string | null
  wc_equity_reset_status: string | null
  tradesea_cycle_reset_status: string | null
}

function payoutCancelProvider(row: PayoutCancelRow): string {
  return String(row.provider || row.account_provider || 'volumetrica').trim().toLowerCase()
}

function payoutCancelProviderBlocker(row: PayoutCancelRow): string | null {
  const provider = payoutCancelProvider(row)
  const inFlightMessage =
    'A trading-platform update for this request is still in flight. '
    + 'Try again in a few minutes — if it keeps failing, contact support@example.com.'
  const ambiguousMessage =
    'This request needs a person to close it out — a trading-platform update on it did not confirm. '
    + 'Contact support@example.com and we will cancel it for you.'

  if (provider === 'volumetrica') {
    const lockedAt = row.vol_reset_locked_at ? new Date(row.vol_reset_locked_at).getTime() : null
    const claimLive = lockedAt != null
      && Number.isFinite(lockedAt)
      && Date.now() - lockedAt < 10 * 60 * 1000
      && row.vol_reset_fired !== true
    if (claimLive) return inFlightMessage

    const volState = String(row.vol_reset_state ?? '').trim().toLowerCase()
    if (volState === 'applied_unrecorded' || volState === 'unknown_outcome' || volState === 'legacy_attempt_unknown') {
      return ambiguousMessage
    }
    return null
  }

  if (provider === 'wealthcharts') {
    const risk = String(row.wc_risk_reset_status ?? '').trim().toLowerCase()
    const equity = String(row.wc_equity_reset_status ?? '').trim().toLowerCase()
    if (risk === 'v2_sending' || equity === 'v2_sending') return inFlightMessage
    if (risk === 'v2_needs_review' || equity === 'v2_needs_review') return ambiguousMessage
    return null
  }

  if (provider === 'tradesea') {
    const ts = String(row.tradesea_cycle_reset_status ?? '').trim().toLowerCase()
    if (ts === 'sending') return inFlightMessage
    if (ts === 'needs_review') return ambiguousMessage
    return null
  }

  return ambiguousMessage
}

function payoutCancelCycleRestorable(
  row: PayoutCancelRow,
  tradeseaResetClaimed: boolean,
): { restorable: boolean; reason: string } {
  const provider = payoutCancelProvider(row)

  if (provider === 'volumetrica') {
    const touched = row.vol_reset_attempt_at != null
      || row.vol_reset_at != null
      || row.vol_reset_fired === true
      || String(row.vol_reset_state ?? '').trim() !== ''
    return touched
      ? { restorable: false, reason: 'a Volumetrica reset was already attempted for this request' }
      : { restorable: true, reason: 'no Volumetrica reset was ever attempted for this request' }
  }

  if (provider === 'wealthcharts') {
    const pendingMarker = (value: string | null): boolean => {
      const v = String(value ?? '').trim().toLowerCase()
      return v !== '' && v !== 'v2_not_applicable'
    }
    return pendingMarker(row.wc_risk_reset_status) || pendingMarker(row.wc_equity_reset_status)
      ? { restorable: false, reason: 'the WealthCharts request-boundary reset is armed and still owned by its sweep' }
      : { restorable: true, reason: 'no WealthCharts request-boundary reset was armed for this request' }
  }

  if (provider === 'tradesea') {
    return tradeseaResetClaimed
      ? { restorable: false, reason: 'the TradeSea request-boundary reset was already claimed' }
      : { restorable: true, reason: 'the TradeSea request-boundary reset was never claimed' }
  }

  return { restorable: false, reason: `unrecognised provider '${provider}'` }
}

const CANCEL_CYCLE_RESTORED_MESSAGE =
  'Cancelled. Your payout details are unlocked and this cycle was put back the way it was — '
  + 'your trading days, winning days and cycle profit are the ones you had before you requested. '
  + 'Submit a new request with the corrected details whenever you are ready.'
const CANCEL_CYCLE_RESET_STANDS_MESSAGE =
  'Cancelled. Your payout details are unlocked, but your trading account had already been reset '
  + 'for this request and cancelling does not undo that — this cycle’s trading days, '
  + 'winning days and profit start again from here. If that leaves you unable to re-request, '
  + 'email support@example.com and we will sort it out.'
const CANCEL_CYCLE_INDETERMINATE_MESSAGE =
  'Cancelled. Your payout details are unlocked. We could not confirm whether this cycle’s '
  + 'trading days, winning days and profit were put back — check the counts on this page before '
  + 'you re-request, and email support@example.com if they do not look right.'

type CancelCycleOutcome = 'restored' | 'reset_stands' | 'indeterminate'

export async function PATCH(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) {
      return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    }
    const payload = verifyToken(token)
    if (!payload) {
      return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    }

    const rateLimitResult = await rateLimit(request, RateLimitPresets.AUTH_STRICT, payload.userId)
    if (rateLimitResult) return rateLimitResult

    let body: any
    try {
      body = await request.json()
    } catch {
      return NextResponse.json({ error: 'Invalid request body' }, { status: 400 })
    }
    const action = sanitize(body?.action, 20).toLowerCase()
    if (action !== 'cancel') {
      return NextResponse.json({ error: 'Unsupported action' }, { status: 400 })
    }
    const payoutId = sanitize(body?.payoutId, 100)
    if (!payoutId) {
      return NextResponse.json({ error: 'payoutId is required' }, { status: 400 })
    }

    await ensureSchema()
    const { sql } = await import('@vercel/postgres')

    let row: PayoutCancelRow | undefined
    try {
      const { rows } = await sql.query<PayoutCancelRow>(
        `SELECT pr.id,
                pr.account_id,
                pr.status,
                pr.provider,
                LOWER(COALESCE(a.provider, '')) AS account_provider,
                pr.ai_eval_status,
                pr.vol_reset_state,
                pr.vol_reset_locked_at,
                pr.vol_reset_attempt_at,
                pr.vol_reset_at,
                pr.vol_reset_fired,
                pr.wc_risk_reset_status,
                pr.wc_equity_reset_status,
                pr.tradesea_cycle_reset_status
           FROM payout_requests AS pr
           LEFT JOIN accounts AS a ON a.id = pr.account_id
          WHERE pr.id = $1
            AND pr.user_id = $2`,
        [payoutId, payload.userId],
      )
      row = rows[0]
    } catch (err: any) {
      console.error(`[Payouts][PATCH] cancel state read failed payout=${payoutId}:`, err?.message)
      return NextResponse.json(
        { error: 'Unable to read this payout right now. Please try again shortly.' },
        { status: 503 },
      )
    }
    if (!row) {
      return NextResponse.json({ error: 'Payout request not found' }, { status: 404 })
    }

    const status = String(row.status ?? '').trim().toLowerCase()
    if (status === 'cancelled') {

      return NextResponse.json({ success: true, status: 'cancelled', alreadyCancelled: true })
    }
    if (!TRADER_CANCELLABLE_PAYOUT_STATUSES.includes(status as (typeof TRADER_CANCELLABLE_PAYOUT_STATUSES)[number])) {
      return NextResponse.json({
        error: status === 'approved'
          ? 'This payout is already approved and queued for payment, so it can no longer be cancelled here. Contact support@example.com right away if the bank details are wrong.'
          : 'This payout can no longer be cancelled. Contact support@example.com if the bank details on it are wrong.',
      }, { status: 409 })
    }
    if (String(row.ai_eval_status ?? '').trim().toLowerCase() === 'running') {
      return NextResponse.json({
        error: 'Automated checks are running on this request right now. Try again in a minute.',
      }, { status: 409 })
    }

    const providerBlocker = payoutCancelProviderBlocker(row)
    if (providerBlocker) {
      console.warn(
        `[Payouts][PATCH] cancel refused payout=${payoutId} provider=${row.provider ?? row.account_provider ?? 'unknown'} — provider write in flight or ambiguous`,
      )
      return NextResponse.json({ error: providerBlocker }, { status: 409 })
    }

    let cancelled = false
    try {
      const note = `\n[cancelled by trader at ${new Date().toISOString()} — payout details correction; no denial recorded]`
      const result = await sql.query(
        `UPDATE payout_requests
            SET status = 'cancelled',
                admin_notes = COALESCE(admin_notes, '') || $3,
                updated_at = NOW()
          WHERE id = $1
            AND user_id = $2
            AND status IN ('pending', 'pending_review')
            AND ai_eval_status IS DISTINCT FROM 'running'
          RETURNING id`,
        [payoutId, payload.userId, note],
      )
      cancelled = (result.rowCount ?? result.rows.length) > 0
    } catch (err: any) {
      console.error(`[Payouts][PATCH] cancel write failed payout=${payoutId}:`, err?.message)
      return NextResponse.json(
        { error: 'Unable to cancel this payout right now. Please try again shortly.' },
        { status: 503 },
      )
    }

    if (!cancelled) {
      return NextResponse.json({
        error: 'This payout just moved out of the cancellable stage. Refresh the page to see its current status.',
      }, { status: 409 })
    }

    console.log("[Payouts][PATCH] cancelled [payouts/route.ts:498]")

    let cycleRestored = false

    let cycleOutcome: CancelCycleOutcome = 'indeterminate'
    let restoreDetail = 'not attempted'
    try {
      const { rows: markers } = await sql.query<{ event_type: string; payload: any }>(
        `SELECT event_type, payload
           FROM payout_events
          WHERE payout_request_id = $1
            AND dedupe_key = ANY($2::text[])`,
        [payoutId, [`${payoutId}:cycle-state-before-request`, `${payoutId}:tradesea-request-cycle-reset`]],
      )
      const parsePayload = (raw: any): any => {
        if (raw == null) return null
        if (typeof raw === 'string') { try { return JSON.parse(raw) } catch { return null } }
        return raw
      }
      const tradeseaResetClaimed = markers.some(
        m => String(m.event_type) === 'tradesea_request_cycle_reset_claimed',
      )
      const snapshot = parsePayload(
        markers.find(m => String(m.event_type) === 'cycle_state_before_request')?.payload,
      )
      const provider = payoutCancelProvider(row)
      const verdict = payoutCancelCycleRestorable(row, tradeseaResetClaimed)
      restoreDetail = verdict.reason

      if (!verdict.restorable) {

        cycleOutcome = provider === 'volumetrica' || provider === 'wealthcharts' || provider === 'tradesea'
          ? 'reset_stands'
          : 'indeterminate'
      } else if (!snapshot) {
        restoreDetail = 'no pre-request cycle snapshot was recorded'
      } else {

        const preAnchorRaw = snapshot.cycleStartedAt ?? snapshot.resolvedCycleAnchorIso ?? null
        const movedTo = snapshot.movedAnchorTo ?? null
        const preAnchorMs = Date.parse(String(preAnchorRaw ?? ''))
        const movedToMs = Date.parse(String(movedTo ?? ''))
        const asOverride = (value: any): number | null => {
          if (value == null) return null
          const n = Number(value)
          return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : null
        }
        if (!Number.isFinite(preAnchorMs) || !Number.isFinite(movedToMs)) {
          restoreDetail = 'the pre-request cycle snapshot is unreadable'
        } else if (!row.account_id) {
          restoreDetail = 'the payout row has no account to restore'
        } else {

          const restored = await sql.query(
            `UPDATE accounts
                SET cycle_started_at = $2::timestamptz,
                    trading_days_override = $3,
                    winning_days_override = $4,
                    updated_at = NOW()
              WHERE id = $1
                AND cycle_started_at = $5::timestamptz
              RETURNING id`,
            [
              row.account_id,
              new Date(preAnchorMs).toISOString(),
              asOverride(snapshot.tradingDaysOverride),
              asOverride(snapshot.winningDaysOverride),
              new Date(movedToMs).toISOString(),
            ],
          )
          cycleRestored = (restored.rowCount ?? restored.rows.length) > 0
          if (cycleRestored) {
            cycleOutcome = 'restored'
          } else {
            restoreDetail = 'the cycle anchor had already moved on and was left alone'
          }
        }
      }
    } catch (err: any) {

      cycleRestored = false
      cycleOutcome = 'indeterminate'
      restoreDetail = 'the cycle restore could not be read or written'
      console.error(`[Payouts][PATCH] cycle restore failed payout=${payoutId}:`, err?.message)
    }
    console.log(
      `[Payouts][PATCH] cancel cycle restore payout=${payoutId} outcome=${cycleOutcome} — ${restoreDetail}`,
    )

    const cycleMessage = cycleOutcome === 'restored'
      ? CANCEL_CYCLE_RESTORED_MESSAGE
      : cycleOutcome === 'reset_stands'
        ? CANCEL_CYCLE_RESET_STANDS_MESSAGE
        : CANCEL_CYCLE_INDETERMINATE_MESSAGE

    waitUntil(recordPayoutEvent({
      payoutRequestId: payoutId,
      eventType: 'cancelled_by_trader',
      stage: 'requested',
      fromStatus: status,
      toStatus: 'cancelled',
      actor: payload.userId,
      actorKind: 'trader',
      visibility: 'trader',
      message: cycleMessage,
      payload: { cancelledFrom: status, cycleRestored, cycleOutcome, restoreDetail },
      dedupeKey: `${payoutId}:cancelled-by-trader`,
    }).catch(err => {
      console.error(`[Payouts][PATCH] cancel timeline write failed payout=${payoutId}:`, err?.message)
    }))

    return NextResponse.json({
      success: true,
      status: 'cancelled',
      cycleRestored,
      cycleOutcome,
      message: cycleMessage,
    })
  } catch (error: any) {
    console.error('[Payouts][PATCH FAIL]', { code: error?.code, message: error?.message })
    return NextResponse.json({ error: 'Failed to cancel payout request' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  let reqRef = ''
  let lastUserId = ''
  try {
    const token = request.cookies.get('token')?.value
    if (!token) {
      return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    }

    const payload = verifyToken(token)
    if (!payload) {
      return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    }

    reqRef = `pr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
    lastUserId = payload.userId
    console.log("[Payouts][POST] start [payouts/route.ts:638]")

    await ensureSchema()
    let proofContractActivatedAt: string
    try {
      proofContractActivatedAt =
        await getPayoutProviderProofContractActivatedAt()
    } catch (err: any) {
      console.error(
        `[Payouts][POST] ref=${reqRef} provider proof-contract activation unavailable:`,
        err?.message,
      )
      return NextResponse.json({
        error:
          'Payout verification is temporarily unavailable. Please try again shortly.',
      }, { status: 503 })
    }

    const rateLimitResult = await rateLimit(request, RateLimitPresets.AUTH_STRICT, payload.userId)
    if (rateLimitResult) return rateLimitResult

    const emailVerifiedUser = await getUserById(payload.userId)
    if (!emailVerifiedUser?.emailVerified) {
      return NextResponse.json({ error: 'Please verify your email before requesting a payout' }, { status: 403 })
    }

    const user = await getUserById(payload.userId)
    if (!user) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 })
    }

    if (!isIdenfyVerified(user)) {
      return NextResponse.json({
        error: user.kycStatus === 'approved'
          ? 'Your identity was verified manually before we moved to iDenfy. Please complete iDenfy verification on the Verification page before requesting a payout.'
          : 'Identity verification (KYC) must be approved before requesting a payout',
        gate: 'idenfy_required',
      }, { status: 403 })
    }

    if (agreementNeedsResign(user.agreementAckVersion ?? null, user.agreementAckAt ?? null)) {
      return NextResponse.json(
        { error: 'Please accept our updated Terms of Service before requesting a payout.', gate: 'agreement_update_required' },
        { status: 403 },
      )
    }

    try {
      const fraud = await userHasChargebackOrFraudFlag(payload.userId)
      if (fraud.flagged) {
        const disposition = classifyPayoutFraud({
          accountSignals: fraud.signals,
        })
        if (disposition.disposition === 'deny') {
          console.warn("[Payouts][POST] denied at submit [payouts/route.ts:692]")
          return NextResponse.json(
            { error: 'Payout requests are not available on this account. Please contact support@example.com.' },
            { status: 403 },
          )
        }
        console.warn("[Payouts][POST] non-conclusive account signal retained as audit context [payouts/route.ts:698]"
        )
      }
    } catch (fraudErr: any) {
      console.warn("[Payouts][POST] fraud lookup failed [payouts/route.ts:703]")
      return NextResponse.json(
        { error: 'Unable to verify account standing right now. Please try again in a few minutes.' },
        { status: 503 },
      )
    }

    if (user.caseFrozenAt) {
      console.warn("[Payouts][POST] denied at submit [payouts/route.ts:711]")
      return NextResponse.json(
        { error: 'Payout requests are not available on this account. Please contact support@example.com.' },
        { status: 403 },
      )
    }

    const body = await request.json()

    const accountId = sanitize(body.accountId, 100)
    const paymentMethod = sanitize(body.paymentMethod, 20)?.toLowerCase()

    const amountRaw = Number(body.amount)
    if (!Number.isFinite(amountRaw) || amountRaw <= 0 || !Number.isInteger(amountRaw)) {
      return NextResponse.json({ error: 'Payout amount must be a positive whole-dollar integer' }, { status: 400 })
    }
    const amount = amountRaw
    let tradingDays = 0
    let winningDays = 0

    let paymentDetails: string
    if (paymentMethod === 'ach') {
      const details = body.paymentDetails
      if (!details || typeof details !== 'object') {
        return NextResponse.json({ error: 'Structured payment details required for ACH' }, { status: 400 })
      }
      const validation = validateAchDetails(details)
      if (!validation.valid) {
        return NextResponse.json({ error: validation.error }, { status: 400 })
      }
      paymentDetails = JSON.stringify(buildAchPaymentDetails(details))
    } else if (paymentMethod === 'wire') {

      return NextResponse.json(
        { error: 'Domestic wire is temporarily unavailable — please choose ACH (bank transfer) for domestic payouts.' },
        { status: 400 },
      )
    } else if (paymentMethod === 'international_wire') {

      return NextResponse.json(
        { error: 'International wire is no longer available — please choose Wise for international payouts.' },
        { status: 400 },
      )
    } else {

      const details = body.paymentDetails
      if (!details || typeof details !== 'object') {
        return NextResponse.json({ error: 'Structured payment details required for Wise' }, { status: 400 })
      }
      const validation = validateWiseDetails(details)
      if (!validation.valid) {
        return NextResponse.json({ error: validation.error }, { status: 400 })
      }

      const wiseEmailOwnership = checkWisePayoutEmailOwnership({
        paymentMethod,
        paymentDetails: details,
        ownerEmail: user.email,
        ownerEmailVerified: user.emailVerified,
      })
      if (!wiseEmailOwnership.ok) {
        if (wiseEmailOwnership.reason === 'wise_email_mismatch') {
          return NextResponse.json({
            error: 'Your Wise login email must match your Pilot account email.',
            gate: WISE_EMAIL_MISMATCH_GATE,
          }, { status: 400 })
        }
        return NextResponse.json({
          error: 'Unable to verify ownership of the Wise payout email. Please try again shortly.',
          gate: WISE_EMAIL_OWNERSHIP_UNVERIFIABLE_GATE,
        }, { status: 503 })
      }

      paymentDetails = JSON.stringify({
        type: 'wise',
        accountHolderName: String(details.accountHolderName).trim(),
        email: String(details.email).trim().toLowerCase(),
        country: String(details.country).trim(),
        currency: String(details.currency).trim().toUpperCase(),
        reference: details.reference ? String(details.reference).trim() : undefined,
        emailConfirmed: true,
      })
    }

    if (!accountId || !amount || !paymentMethod || !paymentDetails) {
      return NextResponse.json({ error: 'Missing required fields' }, { status: 400 })
    }

    if (!VALID_PAYMENT_METHODS.includes(paymentMethod)) {
      return NextResponse.json({ error: 'Invalid payment method' }, { status: 400 })
    }

    if (amount > PAYOUT_RULES.MAX_PAYOUT) {
      return NextResponse.json({ error: `Maximum payout is $${PAYOUT_RULES.MAX_PAYOUT.toLocaleString()} per cycle` }, { status: 400 })
    }
    if (amount < PAYOUT_RULES.MIN_PAYOUT) {
      return NextResponse.json({ error: `Minimum payout is $${PAYOUT_RULES.MIN_PAYOUT.toLocaleString()} per cycle` }, { status: 400 })
    }

    let accounts: Awaited<ReturnType<typeof getAccountsByUserIdStrict>>
    try {
      accounts = await getAccountsByUserIdStrict(payload.userId)
    } catch (err: any) {
      console.error('[Payout submit] account-universe lookup failed:', err?.message || err)
      return NextResponse.json({
        error: 'Unable to verify your payout accounts. Please try again later.',
      }, { status: 503 })
    }

    const account = accounts.find(a => a.id === accountId || a.volumetricaAccountId === accountId || a.externalAccountId === accountId)
    if (!account) {
      return NextResponse.json({ error: 'Account not found' }, { status: 404 })
    }

    let siblingAccountsAtSubmission = accounts
      .filter(candidate => candidate.id !== account.id)
      .map(candidate => {
        const provider = resolveStoredAccountProvider(candidate)
        return {
          accountId: String(candidate.id || '').trim(),
          provider: provider.kind === 'resolved'
            ? provider.provider
            : String(candidate.provider ?? '').trim().toLowerCase() || null,
          volumetricaAccountId:
            String(candidate.volumetricaAccountId ?? '').trim() || null,
          externalAccountId:
            String(candidate.externalAccountId ?? '').trim() || null,
          status: String(candidate.status ?? '').trim() || null,
          createdAt: candidate.createdAt ?? null,
          updatedAt: candidate.updatedAt ?? null,
          cycleStartedAt: candidate.cycleStartedAt ?? null,
        }
      })
      .filter(candidate => candidate.accountId.length > 0)
      .sort((left, right) => left.accountId.localeCompare(right.accountId))
    let siblingAccountIdsAtSubmission =
      siblingAccountsAtSubmission.map(candidate => candidate.accountId)
    let deepchartsSiblingRequestEvidence:
      DeepchartsSiblingRequestEvidence[] = []
    let wealthchartsSiblingEvidenceBoundary:
      FrozenWcRequestBoundarySnapshot | null = null

    const accountProviderResolution = resolveStoredAccountProvider(account)
    if (accountProviderResolution.kind === 'invalid') {
      console.error(
        `[Payouts][POST] provider attribution invalid account=${account.id} reason=${accountProviderResolution.reason}`,
      )
      return NextResponse.json(PAYOUT_PROVIDER_UNVERIFIED, { status: 409 })
    }
    const accountProvider = accountProviderResolution.provider

    if (accountProvider === 'tradesea') {
      const decision = getTradeseaReleaseDecision('payout_request')
      if (!decision.allowed) {
        console.log(`[Payouts][POST] TradeSea request blocked ref=${reqRef} reason=${decision.reason} ceiling=${decision.ceiling}`)
        return NextResponse.json(TRADESEA_PAYOUT_DISABLED, { status: 503 })
      }
    }

    if (account.isMarketing) {
      console.warn("[Payouts][POST] [payouts/route.ts:871]")
      return NextResponse.json(
        { error: 'Pre-pay gate: internal marketing/owner account (is_marketing) — not payable.' },
        { status: 403 },
      )
    }

    if (account.accountType !== 'funded') {
      return NextResponse.json({ error: 'Only funded accounts can request payouts' }, { status: 400 })
    }

    if (account.status !== 'active') {
      return NextResponse.json({ error: 'Account must be active to request payouts' }, { status: 400 })
    }

    const capVerdict = evaluateFundedCap(accounts, account.id)
    if (capVerdict.overCap) {
      console.log(
        `[Payouts][POST] ref=${reqRef} REJECT over-cap account=${account.id} ` +
        `rank=${capVerdict.rank}/${capVerdict.cap} cappedCount=${capVerdict.cappedCount}`,
      )
      return NextResponse.json({
        error: fundedCapRejectionReason(capVerdict),
        overCap: true,
        cap: capVerdict.cap,
        rank: capVerdict.rank,
      }, { status: 400 })
    }

    let existingPayouts: PayoutSubmissionHistoryRow[]
    try {
      existingPayouts = await getPayoutSubmissionHistoryStrict(payload.userId)
    } catch (err: any) {
      console.error('[Payout submit] payout-history lookup failed:', err?.message || err)
      return NextResponse.json({
        error: 'Unable to verify your payout history. Please try again later.',
      }, { status: 503 })
    }
    const inFlightPayout = existingPayouts.find(p =>
      p.accountId === account.id &&

      PAYOUT_IN_FLIGHT_STATUSES.includes(
        p.status as (typeof PAYOUT_IN_FLIGHT_STATUSES)[number],
      )
    )
    if (inFlightPayout) {
      const requestedAtMs = Date.parse(inFlightPayout.createdAt)
      const phase = inFlightPayout.status === 'approved'
        ? 'awaiting_payment'
        : inFlightPayout.status === 'processing'
          ? 'payment_processing'
          : 'adjudication'
      return NextResponse.json({
        error: 'You already have a payout request being processed for this account. Please wait for it to complete.',
        code: 'payout_in_flight',
        blockingPayout: {
          id: inFlightPayout.id,
          status: inFlightPayout.status,
          phase,
          requestedAt: inFlightPayout.createdAt,
          ageSeconds: Number.isFinite(requestedAtMs)
            ? Math.max(0, Math.floor((Date.now() - requestedAtMs) / 1000))
            : null,
        },
      }, { status: 400 })
    }

    let tradeDataSnapshot: any = null
    const isTradeseaAccount = accountProvider === 'tradesea'
    const isWealthchartsAccount = accountProvider === 'wealthcharts'
    let wcRiskResetV2Enabled = false
    let wcRiskResetV2RequestBoundary: string | null = null
    if (isWealthchartsAccount) {
      try {
        const { loadBotConfig } = await import('@/lib/claude-config')
        wcRiskResetV2Enabled = loadBotConfig().botPolicy.wc_payout_risk_reset_v2_enabled === true
      } catch {   }
      if (!wcRiskResetV2Enabled) {
        return NextResponse.json({
          error: 'WealthCharts payout requests are temporarily unavailable while the reset safety upgrade is activated. Please try again later.',
          code: 'wealthcharts_risk_reset_v2_not_enabled',
        }, { status: 503 })
      }
      try {

        await assertWcPayoutRiskResetV2SchemaReady()
        wcRiskResetV2RequestBoundary = (
          await allocateWcPayoutRiskResetV2Boundary()
        ).boundaryCreatedAt
      } catch (err: any) {
        console.error(
          '[Payout submit] WC v2 execution fence unavailable:',
          err?.message || err,
        )
        return NextResponse.json({
          error: 'WealthCharts payout requests are temporarily unavailable. Please try again later.',
          code: 'wealthcharts_risk_reset_v2_fence_unavailable',
        }, { status: 503 })
      }
    }

    const isProviderManaged = isTradeseaAccount || isWealthchartsAccount
    const payoutCapBasisResolution = buildRequestPayoutCapBasis({

      capturedAt: wcRiskResetV2RequestBoundary ?? new Date().toISOString(),
      accountId: account.id,
      requestAmountUsd: amount,
      accountSize: account.accountSize,
      accountStyle: account.accountStyle,
      splitBasisAt: account.splitBasisAt ?? account.createdAt,
      legacyMigrationBonus:
        account.powerups?.profit_bonus?.orderRef
          === LEGACY_MIGRATION_BONUS_ORDER_REF,
    })
    const payoutCapBasis = toPayoutCapBasisProof(payoutCapBasisResolution)
    if (!payoutCapBasisResolution.exact || !payoutCapBasis) {
      console.error(
        `[Payouts][POST] ref=${reqRef} payout-cap basis unavailable ` +
        `account=${account.id} reason=${
          payoutCapBasisResolution.exact
            ? 'proof_serialization_failed'
            : payoutCapBasisResolution.reason
        }`,
      )
      return NextResponse.json({
        error:
          'Unable to verify the account-size payout limit. Please try again later.',
      }, { status: 503 })
    }

    const payoutRuleContext = {
      accountSize: payoutCapBasis.accountSize,
      initialBalance: (account as any).initialBalance ?? account.accountSize,
      accountStyle: payoutCapBasis.accountStyle,
      accountType: account.accountType ?? null,
      billingStyle: account.billingStyle ?? null,
      accountCreatedAt: account.createdAt ?? null,
      splitBasisAt: payoutCapBasis.splitBasisAt,
      streetRulesEffectiveAt: account.streetRulesEffectiveAt ?? account.createdAt ?? null,
      fundedEvalAccountId: account.fundedEvalAccountId ?? null,
      failedAt: account.failedAt ?? null,
      powerups: account.powerups ?? {},
      isMarketing: Boolean((account as any).isMarketing),
    }

    const splitBasis = payoutCapBasis.splitBasisAt

    const halfProfitRule = true

    const generation = payoutCapBasis.generation

    const acctMaxPayout = payoutCapBasis.accountCapGrossUsd
    if (amount > acctMaxPayout) {
      return NextResponse.json({ error: `Maximum payout is $${acctMaxPayout.toLocaleString()} per cycle` }, { status: 400 })
    }

    let pnlVerified = false
    let providerCycleAnchor: string | null = null
    let wealthchartsEvidenceStartCursor: string | null = null
    let wealthchartsStartBoundaryVerified = false
    let wealthchartsEvidenceEndCursor: string | null = null
    let wealthchartsPositionSnapshotCursor: string | null = null
    let wealthchartsLatestFillCursorAtFreeze: string | null = null
    let wealthchartsLatestStreamCursorAtFreeze: string | null = null
    let wealthchartsIngestPrefixVerifiedAt: string | null = null
    let wealthchartsRetainedFirstCursorAtFreeze: string | null = null
    let wealthchartsIngestPrefixVerified = false
    let wealthchartsSnapshotOpenPositionCountAtFreeze: number | null = null

    if (!isProviderManaged) {
      try {
        const now = new Date()
        const endDt = now.toISOString()

        providerCycleAnchor = await getVerifiedCycleAnchorIso(account)
        if (!providerCycleAnchor) {
          throw new Error('DeepCharts cycle anchor is unavailable')
        }
        const historyWindow = resolveDeepchartsHistoryWindow({
          cycleAnchorIso: providerCycleAnchor,
          requestTimeIso: endDt,
        })
        const historyStartVerified = historyWindow.boundaryVerified
        const historyStartIso = historyWindow.startIso
        const historyStartDt = historyStartIso ?? endDt

        const [volumetricaData, tradesResult, dailySnapshotsResult, executionsResult] = await Promise.all([
          volumetrica.getAccount(account.volumetricaAccountId),
          volumetrica.getHistoricalTrades(account.volumetricaAccountId, historyStartDt, endDt).catch(() => ({ success: false, data: [] })),
          volumetrica.getAccountDailySnapshots(account.volumetricaAccountId).catch(() => ({ success: false, data: [] })),

          volumetrica.getAccountExecutionsInWindow(
            account.volumetricaAccountId, historyStartDt, endDt,
            { deadlineAtMs: Date.now() + 45_000 },
          ).catch((err: any) => (
            { fills: [], complete: false as const, reason: `capture_error:${err?.message ?? 'unknown'}` }
          )),
        ])

        tradeDataSnapshot = {
          provider: 'volumetrica',
          ruleContext: payoutRuleContext,
          account: volumetricaData.success ? volumetricaData.data : null,
          accountFetchSucceeded: volumetricaData.success === true && !!volumetricaData.data,
          trades: tradesResult.success ? tradesResult.data : [],
          dailySnapshots: dailySnapshotsResult.success ? dailySnapshotsResult.data : [],
          tradesFetchSucceeded: tradesResult.success === true,
          dailySnapshotsFetchSucceeded: dailySnapshotsResult.success === true,
          tradesTruncated: tradesResult.success !== true || !historyStartVerified,

          executions: executionsResult.fills,
          executionsComplete: executionsResult.complete === true && historyStartVerified,
          executionsReason: executionsResult.complete === true
            ? (historyStartVerified ? null : 'history_start_unverified')
            : (executionsResult.reason ?? 'incomplete'),
          tradeHistoryStartIso: historyStartIso,
          tradeHistoryStartBoundaryVerified: historyStartVerified,
          cycleStartIso: historyStartIso,
          capturedAt: new Date().toISOString(),
          accountId: account.volumetricaAccountId,
          databaseAccountId: account.id,
          clientReported: { amount },
        }

        if (
          !historyStartVerified
          || tradesResult.success !== true
          || !Array.isArray(tradesResult.data)
          || tradesResult.data.length === 0
          || dailySnapshotsResult.success !== true
          || !Array.isArray(dailySnapshotsResult.data)
          || dailySnapshotsResult.data.length === 0
          || executionsResult.complete !== true
          || !Array.isArray(executionsResult.fills)
          || executionsResult.fills.length === 0
        ) {
          console.warn(
            `[Payout submit] account=${account.id} DeepCharts proof capture incomplete ` +
            `historyStart=${historyStartVerified} trades=${tradesResult.success === true ? tradesResult.data?.length ?? 0 : 'failed'} ` +
            `snapshots=${dailySnapshotsResult.success === true ? dailySnapshotsResult.data?.length ?? 0 : 'failed'} ` +
            `executions=${executionsResult.complete === true ? executionsResult.fills.length : executionsResult.reason ?? 'failed'}`,
          )
          return NextResponse.json({
            error: 'Unable to capture the complete payout-cycle trading evidence. Please try again later.',
          }, { status: 503 })
        }
      } catch (err) {
        console.error('Failed to capture trade data snapshot:', err)
      }
    } else {

      tradeDataSnapshot = {
        provider: accountProvider,
        ruleContext: payoutRuleContext,
        accountId: account.externalAccountId || null,
        databaseAccountId: account.id,
        accountCreatedAt: account.createdAt ?? null,
        capturedAt: new Date().toISOString(),
        clientReported: { amount },
      }
    }

    if (isProviderManaged) {

      try {
        providerCycleAnchor = await getVerifiedCycleAnchorIso(account)
      } catch (err: any) {
        console.error('[Payout submit] provider cycle-anchor verification failed:', err?.message || err)
        return NextResponse.json({
          error: 'Unable to verify the payout-cycle start. Please try again later.',
        }, { status: 503 })
      }
      const providerCycleAnchorMs = Date.parse(String(providerCycleAnchor ?? ''))
      if (!Number.isFinite(providerCycleAnchorMs) || providerCycleAnchorMs > Date.now()) {
        return NextResponse.json({
          error: 'Unable to verify the payout-cycle start. Please try again later.',
        }, { status: 503 })
      }
      if (!account.externalAccountId) {
        return NextResponse.json({
          error: 'Unable to verify the provider account for this payout. Please try again later.',
        }, { status: 503 })
      }

      let posSnap: Awaited<ReturnType<typeof getLatestTradeseaSnapshot>> | null
      if (isWealthchartsAccount) {
        const {
          getFreshVerifiedWealthchartsStreamCursor,
          getLatestWealthchartsStreamCursor,
          getLatestWealthchartsFillCursor,
          getWealthchartsAccountIngestLowerBound,
          getWealthchartsSnapshotAtOrBeforeCursor,
          getWcRiskResetStatusForPayout,
          getWealthchartsAccountEvidenceCheckpoint,
        } = await import('@/lib/db')
        const priorPayout = existingPayouts
          .filter(existing => existing.accountId === account.id)
          .sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt))[0] ?? null

        let priorPayoutRiskResetConfirmed = false
        let priorPayoutRiskResetPolicySatisfied = !priorPayout
        let priorPayoutRiskResetPolicyStatus:
          | 'first_cycle_not_required'
          | 'provider_confirmed'
          | 'not_applicable_unobservable'
          | 'legacy_ledger_confirmed'
          | 'legacy_transport_accepted'
          | 'unverified' = priorPayout ? 'unverified' : 'first_cycle_not_required'
        let priorPayoutRiskResetPolicyVersion: 1 | 2 = wcRiskResetV2Enabled ? 2 : 1
        if (priorPayout) {
          let priorResetStatus: Awaited<ReturnType<typeof getWcRiskResetStatusForPayout>> = null
          try {
            priorResetStatus = await getWcRiskResetStatusForPayout(priorPayout.id)
          } catch (err: any) {
            console.error('[Payout submit] prior WealthCharts risk-reset lookup failed:', err?.message || err)
            return NextResponse.json({
              error: 'Unable to verify the prior payout-cycle risk reset. Please try again later.',
            }, { status: 503 })
          }
          priorPayoutRiskResetConfirmed = priorResetStatus === 'confirmed'
            || priorResetStatus === 'legacy_ledger_confirmed'
          const legacyLedgerConfirmed = priorResetStatus === 'legacy_ledger_confirmed'
          const notApplicable = priorResetStatus === 'not_applicable_unobservable'
          const legacyTransportAccepted = priorResetStatus === 'legacy_transport_accepted'
          priorPayoutRiskResetPolicySatisfied = priorPayoutRiskResetConfirmed || notApplicable || legacyTransportAccepted
          priorPayoutRiskResetPolicyVersion = priorResetStatus === 'confirmed' || notApplicable ? 2 : 1
          priorPayoutRiskResetPolicyStatus = priorResetStatus === 'confirmed'
            ? 'provider_confirmed'
            : legacyLedgerConfirmed
              ? 'legacy_ledger_confirmed'
            : notApplicable
              ? 'not_applicable_unobservable'
              : legacyTransportAccepted
                ? 'legacy_transport_accepted'
              : 'unverified'
          if (!priorPayoutRiskResetPolicySatisfied) {
            return NextResponse.json({
              error: 'The prior payout-cycle risk policy is still pending provider evidence or manual review. Please try again after it completes.',
            }, { status: 503 })
          }
        }
        const priorEvidenceWindow = priorPayout?.tradeDataSnapshot?.wealthchartsEvidenceWindow
        let accountIngestLowerBound: Awaited<ReturnType<typeof getWealthchartsAccountIngestLowerBound>> = null
        if (!priorPayout) {
          try {
            accountIngestLowerBound = await getWealthchartsAccountIngestLowerBound(account.externalAccountId || '')
          } catch (err: any) {
            console.error('[Payout submit] WealthCharts account-added boundary lookup failed:', err?.message || err)
            return NextResponse.json({
              error: 'Unable to verify the WealthCharts payout-cycle start. Please try again later.',
            }, { status: 503 })
          }
        }
        wealthchartsEvidenceStartCursor = priorPayout
          ? String(
              priorEvidenceWindow?.endInclusive
              ?? priorPayout.tradeDataSnapshot?.wealthchartsEvidenceEndCursor
              ?? '',
            ).trim() || null
          : String(accountIngestLowerBound?.cursor ?? '').trim() || null

        wealthchartsStartBoundaryVerified = !!wealthchartsEvidenceStartCursor
        const wealthchartsStartProofExact = priorPayout
          ? priorEvidenceWindow?.ingestPrefixVerified === true
          : accountIngestLowerBound?.source === 'provider_account_added_event'

        const verifiedPrefixDeadline = Date.now() + 12_000
        let verifiedPrefix: Awaited<
          ReturnType<typeof getFreshVerifiedWealthchartsStreamCursor>
        > = null
        let verifiedPrefixLookupError: unknown = null
        do {
          try {
            verifiedPrefix = await getFreshVerifiedWealthchartsStreamCursor()
            verifiedPrefixLookupError = null
          } catch (err) {
            verifiedPrefix = null
            verifiedPrefixLookupError = err
          }
          if (verifiedPrefix?.cursor) break
          if (Date.now() >= verifiedPrefixDeadline) break
          await new Promise<void>(resolve =>
            setTimeout(resolve, 750),
          )
        } while (true)
        wealthchartsEvidenceEndCursor = verifiedPrefix?.cursor ?? null
        wealthchartsIngestPrefixVerifiedAt = verifiedPrefix?.verifiedAt ?? null
        if (!verifiedPrefix || !wealthchartsEvidenceEndCursor) {
          if (verifiedPrefixLookupError) {
            console.error(
              '[Payout submit] WealthCharts ingest-prefix lookup failed:',
              (verifiedPrefixLookupError as any)?.message
                || verifiedPrefixLookupError,
            )
          }
          return NextResponse.json({
            error: 'Unable to verify the complete WealthCharts feed. Please try again after the provider feed finishes syncing.',
          }, { status: 503 })
        }
        wealthchartsRetainedFirstCursorAtFreeze = verifiedPrefix.retainedFirstCursor
        const requiredContinuityStartCursor = wealthchartsEvidenceStartCursor

        const liveContinuityFloorCursor = verifiedPrefix.continuousSinceCursor
          ?? wealthchartsRetainedFirstCursorAtFreeze

        const accountCheckpointAtFreeze = await getWealthchartsAccountEvidenceCheckpoint(
          account.externalAccountId || '',
        ).catch(() => null)
        let continuityFloorCursor = liveContinuityFloorCursor
        if (accountCheckpointAtFreeze && liveContinuityFloorCursor) {
          const overlap = compareRedisStreamIds(
            liveContinuityFloorCursor,
            accountCheckpointAtFreeze.verifiedThroughCursor,
          )
          const fromExtendsBack = compareRedisStreamIds(
            accountCheckpointAtFreeze.verifiedFromCursor,
            liveContinuityFloorCursor,
          )
          if (overlap != null && overlap <= 0 && fromExtendsBack != null && fromExtendsBack < 0) {
            continuityFloorCursor = accountCheckpointAtFreeze.verifiedFromCursor
          }
        }
        const retainedStartOrder = compareRedisStreamIds(
          continuityFloorCursor,
          requiredContinuityStartCursor,
        )
        wealthchartsIngestPrefixVerified = retainedStartOrder != null
          && retainedStartOrder <= 0

        const frozenCursorOrder = compareRedisStreamIds(
          wealthchartsEvidenceStartCursor,
          wealthchartsEvidenceEndCursor,
        )

        if (
          !wealthchartsStartBoundaryVerified
          || frozenCursorOrder == null
          || frozenCursorOrder > 0
        ) {
          console.error(
            `[Payout submit] ref=${reqRef} WealthCharts cycle window unusable `
            + `account=${account.id} start=${wealthchartsEvidenceStartCursor ?? 'null'} `
            + `end=${wealthchartsEvidenceEndCursor ?? 'null'} order=${frozenCursorOrder}`,
          )
          return NextResponse.json({
            error: 'Unable to verify the complete WealthCharts payout-cycle boundary. Please try again after the provider feed finishes syncing.',
          }, { status: 503 })
        }
        let wcSnapshot: Awaited<ReturnType<typeof getWealthchartsSnapshotAtOrBeforeCursor>> = null
        try {
          wealthchartsLatestFillCursorAtFreeze = await getLatestWealthchartsFillCursor(
            account.externalAccountId || '',
            wealthchartsEvidenceEndCursor,
          )
          wealthchartsLatestStreamCursorAtFreeze = await getLatestWealthchartsStreamCursor(
            account.externalAccountId || '',
            wealthchartsEvidenceEndCursor,
          )
          wcSnapshot = await getWealthchartsSnapshotAtOrBeforeCursor(
            account.externalAccountId || '',
            wealthchartsEvidenceEndCursor,
          )
        } catch (err: any) {
          console.error('[Payout submit] WealthCharts request-boundary snapshot failed:', err?.message || err)
          return NextResponse.json({
            error: 'Unable to verify the WealthCharts request boundary. Please try again later.',
          }, { status: 503 })
        }
        posSnap = wcSnapshot as any
        wealthchartsSnapshotOpenPositionCountAtFreeze = wcSnapshot?.openPositionCount == null
          ? null
          : Number(wcSnapshot.openPositionCount)
        wealthchartsPositionSnapshotCursor = wcSnapshot?.redisMessageId ?? null

        tradeDataSnapshot = {
          ...tradeDataSnapshot,
          capturedAt: new Date().toISOString(),
          wealthchartsEvidenceWindow: {
            startExclusive: wealthchartsEvidenceStartCursor,
            endInclusive: wealthchartsEvidenceEndCursor,
            startVerified: wealthchartsStartBoundaryVerified,

            startProofExact: wealthchartsStartProofExact,
            startProof: accountIngestLowerBound,
            ingestPrefixVerified: wealthchartsIngestPrefixVerified,
            ingestPrefixVerifiedAt: wealthchartsIngestPrefixVerifiedAt,
            retainedFirstCursorAtFreeze: wealthchartsRetainedFirstCursorAtFreeze,

            continuityFloorCursorAtFreeze: continuityFloorCursor,

            checkpointAtFreeze: accountCheckpointAtFreeze,
            riskResetPolicyVersion: priorPayoutRiskResetPolicyVersion,
            riskResetPolicyStatus: priorPayoutRiskResetPolicyStatus,
            riskResetPolicySatisfied: priorPayoutRiskResetPolicySatisfied
              && wealthchartsStartBoundaryVerified,

            riskResetVerified: (!priorPayout || priorPayoutRiskResetConfirmed)
              && wealthchartsStartBoundaryVerified,
            requestSnapshotCursor: wealthchartsPositionSnapshotCursor,
            requestAccountObservedCursor: wealthchartsLatestStreamCursorAtFreeze,
          },
        }
      } else {
        posSnap = await getLatestTradeseaSnapshot(account.externalAccountId || '')
      }
      if (!isWealthchartsAccount) {
        if (posSnap?.openPositionCount == null) {
          return NextResponse.json({
            error: 'Unable to verify that all positions are closed. Please try again after the provider feed updates.',
          }, { status: 503 })
        }
        const openPositions = Number(posSnap.openPositionCount)
        if (openPositions > 0) {
          console.log(`[Payout submit] account=${account.id} provider=${accountProvider} REJECT open_positions=${openPositions}`)
          return NextResponse.json({
            error: `Cannot request a payout with ${openPositions} open position${openPositions === 1 ? '' : 's'}. Close all positions and try again.`,
          }, { status: 400 })
        }
      }

    } else try {

      const cycleStartIso = providerCycleAnchor
        || (await getVerifiedCycleAnchorIso(account))
        || undefined
      providerCycleAnchor = cycleStartIso ?? null
      const startDt = cycleStartIso
        ? new Date(cycleStartIso).toISOString().split('T')[0]
        : undefined

      const accountResult = await volumetrica.getAccount(account.volumetricaAccountId)
        .catch(() => ({ success: false as const, data: undefined as any }))

      if (!accountResult.success || !accountResult.data) {
        return NextResponse.json({
          error: 'Unable to verify trading activity. Please try again later.'
        }, { status: 503 })
      }

      tradeDataSnapshot = {
        ...tradeDataSnapshot,
        account: accountResult.data,
        accountFetchSucceeded: true,
        accountVerifiedAt: new Date().toISOString(),
      }

      const dayCount = await computeCycleDayCount({
        accountId: account.id,
        volAccountId: account.volumetricaAccountId,
        cycleStartDt: startDt,
        cycleStartIso,
        winningPnlMin: PAYOUT_RULES.MIN_WINNING_DAY_PNL,
      })

      if (
        accountResult.data.positionsFieldPresent !== true
        || !Array.isArray(accountResult.data.positions)
      ) {
        return NextResponse.json({
          error: 'Unable to verify all positions are closed. Please try again later.'
        }, { status: 503 })
      }

      tradeDataSnapshot = {
        ...tradeDataSnapshot,
        cycleTradingDays: dayCount.tradingDays,
        cycleWinningDays: dayCount.winningDays,
        dayCountSource: dayCount.source,
        dayCountTradeCount: dayCount.tradeCount,
        dayCountVerified: dayCount.source !== 'empty' && dayCount.tradeCount > 0,
      }

      if (dayCount.source === 'empty' || dayCount.tradeCount <= 0) {
        return NextResponse.json({
          error: 'Unable to verify payout-cycle trading days. Please try again later.',
        }, { status: 503 })
      }

      const serverTradingDays = dayCount.tradingDays
      const serverWinningDays = dayCount.winningDays

      console.log(
        `[Payout submit] account=${account.volumetricaAccountId} ` +
        `dayCount source=${dayCount.source} trades=${dayCount.tradeCount} ` +
        `TD=${dayCount.tradingDays} WD=${dayCount.winningDays} ` +
        `(diag volTD=${(accountResult?.data as any)?.tradingDays ?? 'n/a'} volWD=${(accountResult?.data as any)?.winningDays ?? 'n/a'}) ` +
        `overrideTD=${account.tradingDaysOverride ?? '(none)'} overrideWD=${account.winningDaysOverride ?? '(none)'} ` +
        `cycleStart=${startDt || '(none)'} ` +
        `final TD=${serverTradingDays} WD=${serverWinningDays}`
      )

      if (serverTradingDays < PAYOUT_RULES.MIN_TRADING_DAYS) {
        return NextResponse.json({
          error: `Minimum ${PAYOUT_RULES.MIN_TRADING_DAYS} trading days required. You currently have ${serverTradingDays}.`,
        }, { status: 400 })
      }
      if (serverWinningDays < PAYOUT_RULES.MIN_WINNING_DAYS) {
        return NextResponse.json({
          error: `Minimum ${PAYOUT_RULES.MIN_WINNING_DAYS} winning days (each ≥ $${PAYOUT_RULES.MIN_WINNING_DAY_PNL}) required. You currently have ${serverWinningDays}.`,
        }, { status: 400 })
      }

      const rawPositions = Array.isArray((accountResult?.data as any)?.positions)
        ? (accountResult.data as any).positions
        : []
      const positionQuantityMalformed = rawPositions.some((p: any) => {
        const rawQuantity = p?.quantity ?? p?.Quantity
        return rawQuantity == null
          || (typeof rawQuantity === 'string' && rawQuantity.trim() === '')
          || !Number.isFinite(Number(rawQuantity))
      })
      if (positionQuantityMalformed) {
        return NextResponse.json({
          error: 'Unable to verify all positions are closed. Please try again later.',
        }, { status: 503 })
      }
      const positionsAtSubmit = rawPositions.filter((p: any) => {
        const q = Number(p?.quantity ?? p?.Quantity ?? 0)
        return Number.isFinite(q) && q !== 0
      })
      if (positionsAtSubmit.length > 0) {
        console.log(`[Payout submit] account=${account.volumetricaAccountId} REJECT open_positions=${positionsAtSubmit.length} (raw=${rawPositions.length})`)
        return NextResponse.json({
          error: `Cannot request a payout with ${positionsAtSubmit.length} open position${positionsAtSubmit.length === 1 ? '' : 's'}. Close all positions and try again.`,
        }, { status: 400 })
      }

      tradingDays = serverTradingDays
      winningDays = serverWinningDays
    } catch (err) {
      console.error('Failed to verify trading days from Volumetrica:', err)
      return NextResponse.json({
        error: 'Unable to verify trading activity. Please try again later.'
      }, { status: 503 })
    }

    if (isProviderManaged) {

      if (!account.externalAccountId || !providerCycleAnchor) {
        return NextResponse.json({
          error: 'Unable to verify this payout cycle. Please try again later.'
        }, { status: 503 })
      }
      const evidenceEndIso = new Date(tradeDataSnapshot?.capturedAt ?? Date.now()).toISOString()
      const { getTradeseaFillsInWindow, getWealthchartsFillsInWindow } = await import('@/lib/db')
      const effectiveWealthchartsStartCursor = isWealthchartsAccount
        && wealthchartsStartBoundaryVerified
        ? wealthchartsEvidenceStartCursor
        : null
      const wealthchartsFillReadStartIso = isWealthchartsAccount && effectiveWealthchartsStartCursor
        ? '1970-01-01T00:00:00.000Z'
        : providerCycleAnchor
      let providerLedgerFills: any[]
      try {
        providerLedgerFills = isWealthchartsAccount
          ? await getWealthchartsFillsInWindow(
              account.externalAccountId,
              wealthchartsFillReadStartIso,
              evidenceEndIso,
              {
                startExclusiveCursor: effectiveWealthchartsStartCursor,
                endInclusiveCursor: wealthchartsEvidenceEndCursor,
              },
            )
          : await getTradeseaFillsInWindow(account.externalAccountId, providerCycleAnchor, evidenceEndIso)
      } catch (err: any) {
        console.error('[Payout submit] provider fill-ledger read failed:', err?.message || err)
        return NextResponse.json({
          error: 'Unable to verify the complete payout-cycle trade history. Please try again later.',
        }, { status: 503 })
      }

      const providerLedgerReaderLimit = isWealthchartsAccount
        ? WC_FILL_WINDOW_LIMIT
        : TRADESEA_FILL_WINDOW_LIMIT
      const providerLedgerTruncated = providerLedgerFills.length >= providerLedgerReaderLimit
      const providerCycleEvidenceVerified = !providerLedgerTruncated
        && (!isWealthchartsAccount || wealthchartsStartBoundaryVerified)
      if (providerLedgerTruncated) {
        return NextResponse.json({
          error: 'Unable to verify the complete payout-cycle trade history. Please try again later.'
        }, { status: 503 })
      }
      if (!providerCycleEvidenceVerified) {
        return NextResponse.json({
          error: 'Unable to verify the complete payout-cycle boundary. Please try again later.',
        }, { status: 503 })
      }

      const cycleStartMs = Date.parse(providerCycleAnchor)
      const cycleFills = isWealthchartsAccount
        ? providerLedgerFills.filter(fill => Date.parse(fill.fillTime) >= cycleStartMs)
        : providerLedgerFills

      if (isWealthchartsAccount) {
        const positionScan = scanWealthchartsProviderTradeIntervals(account.id, providerLedgerFills)
        const snapshotOpenPositionCount = wealthchartsSnapshotOpenPositionCountAtFreeze
        if (snapshotOpenPositionCount != null
          && Number.isFinite(snapshotOpenPositionCount)
          && snapshotOpenPositionCount > 0) {
          console.log(`[Payout submit] account=${account.id} provider=wealthcharts REJECT open_positions=${snapshotOpenPositionCount}`)
          return NextResponse.json({
            error: `Cannot request a payout with ${snapshotOpenPositionCount} open position${snapshotOpenPositionCount === 1 ? '' : 's'}. Close all positions and try again.`,
          }, { status: 400 })
        }

        const exactPositionLedger = wealthchartsStartBoundaryVerified
          && !!wealthchartsEvidenceEndCursor
          && !providerLedgerTruncated
          && positionScan.complete
        const exactOpenPositionCount = exactPositionLedger
          ? positionScan.openPositions.length
          : null
        if (!exactPositionLedger || exactOpenPositionCount == null) {
          return NextResponse.json({
            error: 'Unable to verify that all WealthCharts positions are closed. Please try again after the provider feed finishes syncing.',
          }, { status: 503 })
        }
        if (exactOpenPositionCount > 0) {
          console.log(`[Payout submit] account=${account.id} provider=wealthcharts REJECT exact_uuid_open_positions=${exactOpenPositionCount}`)
          return NextResponse.json({
            error: `Cannot request a payout with ${exactOpenPositionCount} open position${exactOpenPositionCount === 1 ? '' : 's'}. Close all positions and try again.`,
          }, { status: 400 })
        }
        const exactFlatLedger = exactPositionLedger && exactOpenPositionCount === 0
        tradeDataSnapshot = {
          ...tradeDataSnapshot,
          wealthchartsOpenPositionEvidence: {
            source: exactFlatLedger
              ? 'verified_provider_trade_uuid_ledger'
              : 'unverified_provider_trade_uuid_ledger',
            ledgerFillCount: providerLedgerFills.length,
            openPositionCount: exactOpenPositionCount,
            snapshotOpenPositionCount,
            exactOpenProviderTradeGroups: exactPositionLedger
              ? positionScan.openPositions.length
              : null,
            completeProviderTradeGroups: positionScan.completeGroupCount,
            incompleteProviderTradeGroups: positionScan.incompleteGroupCount,
            orderQuantityConflictCount: positionScan.orderQuantityConflicts.length,
            issues: positionScan.issues.slice(0, 25),
          },
        }
      }
      const cyclePnl = summarizeProviderCyclePnl(cycleFills)
      if (!cyclePnl.complete || cyclePnl.totalNetPnlCents == null) {
        return NextResponse.json({
          error: 'Unable to verify the complete payout-cycle profit. Please try again later.'
        }, { status: 503 })
      }
      const frozenDayCount = summarizeProviderFillDays(
        cycleFills,
        PAYOUT_RULES.MIN_WINNING_DAY_PNL,
      )
      if (!frozenDayCount.complete) {
        return NextResponse.json({
          error: 'Unable to verify payout-cycle trading days from the frozen provider evidence. Please try again later.',
        }, { status: 503 })
      }
      if (
        frozenDayCount.tradingDays < PAYOUT_RULES.MIN_TRADING_DAYS
        || frozenDayCount.winningDays < PAYOUT_RULES.MIN_WINNING_DAYS
      ) {
        return NextResponse.json({
          error: `Payout ineligible in the frozen evidence window. You have ${frozenDayCount.tradingDays}/${PAYOUT_RULES.MIN_TRADING_DAYS} trading days and ${frozenDayCount.winningDays}/${PAYOUT_RULES.MIN_WINNING_DAYS} winning days.`,
          tradingDays: frozenDayCount.tradingDays,
          winningDays: frozenDayCount.winningDays,
          minTradingDays: PAYOUT_RULES.MIN_TRADING_DAYS,
          minWinningDays: PAYOUT_RULES.MIN_WINNING_DAYS,
        }, { status: 400 })
      }
      tradingDays = frozenDayCount.tradingDays
      winningDays = frozenDayCount.winningDays
      const tsPnlCents = cyclePnl.totalNetPnlCents
      if (tsPnlCents != null) {
        const tsAllowedCents = halfProfitRule
          ? Math.floor(tsPnlCents * PROFIT_REQUEST_RULE.PCT)
          : tsPnlCents
        if (amount * 100 > tsAllowedCents) {
          const tsAllowed = Math.max(0, tsAllowedCents) / 100
          return NextResponse.json({
            error: halfProfitRule
              ? `Payout amount ($${amount}) exceeds 50% of your accumulated profit ($${tsAllowed.toFixed(2)})`
              : `Payout amount ($${amount}) exceeds actual P&L ($${(tsPnlCents / 100).toFixed(2)})`
          }, { status: 400 })
        }
      }
      pnlVerified = cyclePnl.complete && tsPnlCents != null
      tradeDataSnapshot = {
        ...tradeDataSnapshot,
        cycleStartIso: providerCycleAnchor,
        cycleEndAt: evidenceEndIso,
        cycleFillCount: cyclePnl.fillCount,
        cycleNetPnlCents: tsPnlCents,
        cycleEvidenceComplete: providerCycleEvidenceVerified && cyclePnl.complete,
        cycleFillWindowTruncated: providerLedgerTruncated,
        cycleTradingDays: frozenDayCount.tradingDays,
        cycleWinningDays: frozenDayCount.winningDays,
        profitBasis: 'request_bounded_cycle_fills',
      }
    } else {

      if (!tradeDataSnapshot?.account) {
        return NextResponse.json({
          error: 'Unable to verify trade data. Please try again later.'
        }, { status: 503 })
      }
      const volBalance = tradeDataSnapshot.account.balance ?? (tradeDataSnapshot.account as any).Balance
      const initialBalance = (account as any).initialBalance ?? account.accountSize

      const numericVolBalance = Number(volBalance)
      const numericInitialBalance = Number(initialBalance)
      if (Number.isFinite(numericVolBalance) && Number.isFinite(numericInitialBalance)) {
        const actualPnlCents = Math.floor((numericVolBalance - numericInitialBalance) * 100)
        const allowedPnlCents = halfProfitRule
          ? Math.floor(actualPnlCents * PROFIT_REQUEST_RULE.PCT)
          : actualPnlCents
        const amountCents = amount * 100
        if (amountCents > allowedPnlCents) {
          const allowedPnl = Math.max(0, allowedPnlCents) / 100
          return NextResponse.json({
            error: halfProfitRule
              ? `Payout amount ($${amount}) exceeds 50% of your accumulated profit ($${allowedPnl.toFixed(2)})`
              : `Payout amount ($${amount}) exceeds actual P&L ($${(actualPnlCents / 100).toFixed(2)})`
          }, { status: 400 })
        }
        pnlVerified = true
      } else {
        return NextResponse.json({
          error: 'Unable to verify account balance. Please try again later.'
        }, { status: 503 })
      }
    }

    const holderName = `${user.name || ''} ${(user as any).surname || ''}`.trim() || (user.name || '')
    const tosSignature = sanitize(body.tosAckSignature, 140)
    if (!tosSignature) {
      return NextResponse.json(
        { error: 'Please sign the payout agreement to continue.', gate: 'payout_tos_required' },
        { status: 400 },
      )
    }
    if (!signatureMatchesHolder(tosSignature, holderName)) {
      return NextResponse.json(
        { error: `Signature must match your name on file${holderName ? ` (${holderName})` : ''}.`, gate: 'payout_tos_signature_mismatch' },
        { status: 422 },
      )
    }
    const tosTraderShare = accountTraderSharePct(splitBasis)
    const methodLabelMap: Record<string, string> = { ach: 'Bank transfer (ACH)', wire: 'Domestic wire', wise: 'Wise (international)' }
    const tosFacts: PayoutTosFacts = {
      grossAmount: amount,
      sizeLabel: `$${Number(account.accountSize).toLocaleString('en-US')}`,
      accountRef: `${account.accountStyle ? `${account.accountStyle} ` : ''}${Math.round(Number(account.accountSize) / 1000)}K`,
      methodLabel: methodLabelMap[paymentMethod] ?? paymentMethod,
      traderSharePct: tosTraderShare,

      netEstimate: payoutTraderNetUsd(amount, tosTraderShare) ?? 0,
      processingMaxDays: PAYOUT_RULES.PAYOUT_PROCESSING_MAX_BUSINESS_DAYS,
    }
    const tosText = renderPayoutTosText(tosFacts)
    const tosSha = payoutTosSha256(tosText)
    const tosIp = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || request.headers.get('x-real-ip') || null
    const tosUa = request.headers.get('user-agent')?.slice(0, 500) || null

    const payoutStatus = 'pending'

    if (pnlVerified !== true) {
      return NextResponse.json({
        error: 'Unable to verify the payout amount against cycle profit. Please try again later.',
      }, { status: 503 })
    }
    if (!isProviderManaged && (
      tradeDataSnapshot?.tradeHistoryStartBoundaryVerified !== true
      || tradeDataSnapshot?.tradesFetchSucceeded !== true
      || !Array.isArray(tradeDataSnapshot?.trades)
      || tradeDataSnapshot.trades.length === 0
      || tradeDataSnapshot?.dailySnapshotsFetchSucceeded !== true
      || !Array.isArray(tradeDataSnapshot?.dailySnapshots)
      || tradeDataSnapshot.dailySnapshots.length === 0
      || tradeDataSnapshot?.executionsComplete !== true
      || !Array.isArray(tradeDataSnapshot?.executions)
      || tradeDataSnapshot.executions.length === 0
      || tradeDataSnapshot?.dayCountVerified !== true
    )) {
      return NextResponse.json({
        error: 'Unable to verify the complete payout-cycle trading evidence. Please try again later.',
      }, { status: 503 })
    }
    if (isWealthchartsAccount) {
      const wcWindow = tradeDataSnapshot?.wealthchartsEvidenceWindow
      const wcFlatness = tradeDataSnapshot?.wealthchartsOpenPositionEvidence

      if (
        wcWindow?.startVerified !== true
        || wcWindow?.riskResetPolicySatisfied !== true
        || !wcWindow?.startExclusive
        || !wcWindow?.endInclusive
        || wcFlatness?.source !== 'verified_provider_trade_uuid_ledger'
        || wcFlatness?.openPositionCount !== 0
      ) {
        return NextResponse.json({
          error: 'Unable to verify the complete WealthCharts payout evidence and prior-cycle risk policy. Please try again after provider evidence finishes syncing or support review completes.',
        }, { status: 503 })
      }
    }

    if (!providerCycleAnchor) {
      return NextResponse.json({
        error: 'Unable to verify the payout-cycle boundary. Please try again later.',
      }, { status: 503 })
    }
    const deepchartsSiblingCapture =
      await captureDeepchartsSiblingRequestEvidence({
        evaluatedAccountId: account.id,
        windowStartIso: providerCycleAnchor,
        accounts: siblingAccountsAtSubmission,
      })
    if (deepchartsSiblingCapture.failures.length > 0) {
      console.warn(
        '[Payout submit] DeepCharts sibling proof capture incomplete',
        deepchartsSiblingCapture.failures,
      )
      return NextResponse.json({
        error: 'Unable to capture the complete sibling-account trading evidence. Please try again later.',
      }, { status: 503 })
    }
    deepchartsSiblingRequestEvidence = deepchartsSiblingCapture.proofs
    if (
      JSON.stringify(deepchartsSiblingRequestEvidence).length > 1_500_000
    ) {
      return NextResponse.json({
        error: 'Sibling-account trading evidence is too large to verify automatically. Please try again later.',
      }, { status: 503 })
    }

    const payoutRequestIdentity = createPayoutRequestIdentity()
    const payoutRequestBoundaryCreatedAt =
      wcRiskResetV2RequestBoundary == null
        ? payoutRequestIdentity.createdAt
        : wcRiskResetV2RequestBoundary

    if (isWealthchartsAccount && wealthchartsEvidenceEndCursor) {
      const {
        getFreshVerifiedWealthchartsStreamCursor,
        getLatestWealthchartsStreamCursor,
        getLatestWealthchartsFillCursor,
      } = await import('@/lib/db')

      const finalPrefixDeadline = Date.now() + 12_000
      let finalVerifiedPrefix: Awaited<
        ReturnType<typeof getFreshVerifiedWealthchartsStreamCursor>
      > = null
      let finalPrefixLookupError: unknown = null
      do {
        try {
          finalVerifiedPrefix = await getFreshVerifiedWealthchartsStreamCursor()
          finalPrefixLookupError = null
        } catch (err) {
          finalVerifiedPrefix = null
          finalPrefixLookupError = err
        }
        if (finalVerifiedPrefix?.cursor) break
        if (Date.now() >= finalPrefixDeadline) break
        await new Promise<void>(resolve =>
          setTimeout(resolve, 750),
        )
      } while (true)
      if (!finalVerifiedPrefix) {
        if (finalPrefixLookupError) {
          console.error(
            '[Payout submit] final WealthCharts ingest-prefix lookup failed:',
            (finalPrefixLookupError as any)?.message || finalPrefixLookupError,
          )
        }
        return NextResponse.json({
          error: 'Unable to verify the complete WealthCharts feed. Please try again after the provider feed finishes syncing.',
        }, { status: 503 })
      }
      let finalFillCursor: string | null = null
      let finalAccountStreamCursor: string | null = null
      try {
        finalFillCursor = await getLatestWealthchartsFillCursor(
          account.externalAccountId || '',
          finalVerifiedPrefix.cursor,
        )
        finalAccountStreamCursor = await getLatestWealthchartsStreamCursor(
          account.externalAccountId || '',
          finalVerifiedPrefix.cursor,
        )
      } catch (err: any) {
        console.error('[Payout submit] final WealthCharts activity check failed:', err?.message || err)
        return NextResponse.json({
          error: 'Unable to verify the final WealthCharts request boundary. Please try again later.',
        }, { status: 503 })
      }
      if (
        compareRedisStreamIds(finalFillCursor, wealthchartsLatestFillCursorAtFreeze) !== 0
        || compareRedisStreamIds(finalAccountStreamCursor, wealthchartsLatestStreamCursorAtFreeze) !== 0
      ) {
        return NextResponse.json({
          error: 'WealthCharts activity changed while your payout was being verified. Please submit again after the feed settles.',
        }, { status: 409 })
      }
    }

    if (!isProviderManaged) {
      let finalVolAccount: Awaited<ReturnType<typeof volumetrica.getAccount>>
      try {
        finalVolAccount = await volumetrica.getAccount(account.volumetricaAccountId)
      } catch (err: any) {
        console.error('[Payout submit] final DeepCharts account check failed:', err?.message || err)
        return NextResponse.json({
          error: 'Unable to verify the final account state. Please try again later.',
        }, { status: 503 })
      }
      if (
        finalVolAccount.success !== true
        || !finalVolAccount.data
        || finalVolAccount.data.positionsFieldPresent !== true
        || !Array.isArray(finalVolAccount.data.positions)
      ) {
        return NextResponse.json({
          error: 'Unable to verify all positions are closed. Please try again later.',
        }, { status: 503 })
      }
      const finalPositionQuantities = finalVolAccount.data.positions.map((position: any) => {
        const rawQuantity = position?.quantity ?? position?.Quantity
        if (
          rawQuantity == null
          || (typeof rawQuantity === 'string' && rawQuantity.trim() === '')
        ) return null
        const quantity = Number(rawQuantity)
        return Number.isFinite(quantity) ? quantity : null
      })
      if (finalPositionQuantities.some(quantity => quantity == null)) {
        return NextResponse.json({
          error: 'Unable to verify all positions are closed. Please try again later.',
        }, { status: 503 })
      }
      const finalOpenPositionCount = finalPositionQuantities
        .filter((quantity): quantity is number => quantity != null && quantity !== 0)
        .length
      if (finalOpenPositionCount > 0) {
        return NextResponse.json({
          error: `Cannot request a payout with ${finalOpenPositionCount} open position${finalOpenPositionCount === 1 ? '' : 's'}. Close all positions and try again.`,
        }, { status: 400 })
      }
      const frozenBalance = Number(
        tradeDataSnapshot?.account?.balance
        ?? tradeDataSnapshot?.account?.Balance,
      )
      const finalBalance = Number(
        finalVolAccount.data.balance
        ?? (finalVolAccount.data as any).Balance,
      )
      if (!Number.isFinite(frozenBalance) || !Number.isFinite(finalBalance)) {
        return NextResponse.json({
          error: 'Unable to verify the final account balance. Please try again later.',
        }, { status: 503 })
      }
      if (Math.round(frozenBalance * 100) !== Math.round(finalBalance * 100)) {
        return NextResponse.json({
          error: 'Trading activity changed while your payout was being verified. Please submit again.',
        }, { status: 409 })
      }
      tradeDataSnapshot = {
        ...tradeDataSnapshot,
        account: finalVolAccount.data,
        requestTimePositionProof: {
          source: 'deepcharts_account_positions',
          verifiedAt: new Date().toISOString(),
          openPositionCount: 0,
        },
      }
    }

    let finalAccountUniverse: Awaited<ReturnType<typeof getAccountsByUserIdStrict>>
    try {
      finalAccountUniverse = await getAccountsByUserIdStrict(payload.userId)
    } catch (err: any) {
      console.error('[Payout submit] final account-universe lookup failed:', err?.message || err)
      return NextResponse.json({
        error: 'Unable to verify the complete account set for this payout. Please try again later.',
      }, { status: 503 })
    }
    if (!finalAccountUniverse.some(candidate => candidate.id === account.id)) {
      return NextResponse.json({
        error: 'Unable to verify the complete account set for this payout. Please try again later.',
      }, { status: 503 })
    }
    const finalSiblingAccounts = finalAccountUniverse
      .filter(candidate => candidate.id !== account.id)
      .map(candidate => {
        const provider = resolveStoredAccountProvider(candidate)
        return {
          accountId: String(candidate.id || '').trim(),
          provider: provider.kind === 'resolved'
            ? provider.provider
            : String(candidate.provider ?? '').trim().toLowerCase() || null,
          volumetricaAccountId:
            String(candidate.volumetricaAccountId ?? '').trim() || null,
          externalAccountId:
            String(candidate.externalAccountId ?? '').trim() || null,
          status: String(candidate.status ?? '').trim() || null,
          createdAt: candidate.createdAt ?? null,
          updatedAt: candidate.updatedAt ?? null,
          cycleStartedAt: candidate.cycleStartedAt ?? null,
        }
      })
      .filter(candidate => candidate.accountId.length > 0)
      .sort((left, right) => left.accountId.localeCompare(right.accountId))

    const initialIdentity = siblingAccountsAtSubmission.map(candidate =>
      JSON.stringify([
        candidate.accountId,
        candidate.provider,
        candidate.volumetricaAccountId,
        candidate.externalAccountId,
        candidate.createdAt,
      ]))
    const finalIdentity = finalSiblingAccounts.map(candidate =>
      JSON.stringify([
        candidate.accountId,
        candidate.provider,
        candidate.volumetricaAccountId,
        candidate.externalAccountId,
        candidate.createdAt,
      ]))
    if (JSON.stringify(initialIdentity) !== JSON.stringify(finalIdentity)) {
      return NextResponse.json({
        error: 'Your linked account set changed while the payout was being verified. Please submit again.',
      }, { status: 409 })
    }

    if (
      isWealthchartsAccount
      || finalSiblingAccounts.some(sibling =>
        sibling.provider === 'wealthcharts')
    ) {
      const {
        getFreshVerifiedWealthchartsStreamCursor,
        getLatestWealthchartsStreamCursor,
        getWealthchartsUnresolvedQuarantineGapCount,
      } = await import('@/lib/db')

      const prefixDeadline = Date.now() + 12_000
      let prefix: Awaited<
        ReturnType<typeof getFreshVerifiedWealthchartsStreamCursor>
      > = null
      let frozenBoundary:
        FrozenWcRequestBoundarySnapshot | null = null
      let prefixLookupError: unknown = null
      do {
        try {
          prefix = await getFreshVerifiedWealthchartsStreamCursor()
          prefixLookupError = null
        } catch (err) {
          prefix = null
          prefixLookupError = err
        }
        if (prefix?.cursor && prefix.verifiedAt) {
          const candidate = {
            requestBoundaryCreatedAt:
              payoutRequestBoundaryCreatedAt,
            endCursor: prefix.cursor,
            retainedFirstCursorAtProof:
              prefix.retainedFirstCursor ?? null,
            continuousSinceCursorAtProof:
              prefix.continuousSinceCursor ?? null,
            ingestPrefixVerified: true as const,
            verifiedAt: prefix.verifiedAt,
          }
          if (resolveFrozenWcSiblingBoundary(
            candidate,
            payoutRequestBoundaryCreatedAt,
          )) {
            frozenBoundary = candidate
            break
          }
        }
        if (Date.now() >= prefixDeadline) break
        await new Promise<void>(resolve =>
          setTimeout(resolve, 750),
        )
      } while (true)

      if (!frozenBoundary) {
        if (prefixLookupError) {
          console.error(
            '[Payout submit] final WC request-prefix lookup failed:',
            (prefixLookupError as any)?.message || prefixLookupError,
          )
        }
        return NextResponse.json({
          error: 'Unable to freeze the WealthCharts sibling-account boundary. Please try again after the provider feed finishes syncing.',
        }, { status: 503 })
      }

      const requestCutoff = wealthchartsCursorAtEndOfInstant(
        payoutRequestBoundaryCreatedAt,
      )
      if (!requestCutoff) {
        return NextResponse.json({
          error: 'Unable to bind the WealthCharts evidence to this payout. Please try again.',
        }, { status: 503 })
      }
      const wcAccountsAtBoundary = [
        ...(isWealthchartsAccount
          ? [{
              accountId: account.id,
              externalAccountId:
                String(account.externalAccountId ?? '').trim()
                || null,
              evaluated: true,
            }]
          : []),
        ...finalSiblingAccounts
          .filter(sibling =>
            sibling.provider === 'wealthcharts')
          .map(sibling => ({
            accountId: sibling.accountId,
            externalAccountId: sibling.externalAccountId,
            evaluated: false,
          })),
      ]
      for (const wcAccount of wcAccountsAtBoundary) {
        if (!wcAccount.externalAccountId) continue
        let latestAccountCursor: string | null
        let postBoundaryQuarantineGaps = 0
        try {
          latestAccountCursor =
            await getLatestWealthchartsStreamCursor(
              wcAccount.externalAccountId,
              frozenBoundary.endCursor,
            )
          const prefixPastBoundary = compareRedisStreamIds(
            frozenBoundary.endCursor,
            requestCutoff,
          )
          if (prefixPastBoundary != null && prefixPastBoundary > 0) {
            postBoundaryQuarantineGaps =
              await getWealthchartsUnresolvedQuarantineGapCount(
                wcAccount.externalAccountId,
                requestCutoff,
                frozenBoundary.endCursor,
              )
          }
        } catch (err: any) {
          console.error(
            '[Payout submit] final WC account-boundary read failed:',
            err?.message || err,
          )
          return NextResponse.json({
            error: 'Unable to verify the exact WealthCharts request boundary. Please try again later.',
          }, { status: 503 })
        }
        const activityAfterBoundary = latestAccountCursor == null
          ? false
          : compareRedisStreamIds(
              latestAccountCursor,
              requestCutoff,
            ) === 1
        const evaluatedAccountDrift =
          wcAccount.evaluated
          && !(
            latestAccountCursor == null
            && wealthchartsLatestStreamCursorAtFreeze == null
          )
          && compareRedisStreamIds(
              latestAccountCursor,
              wealthchartsLatestStreamCursorAtFreeze,
            ) !== 0
        if (
          activityAfterBoundary
          || evaluatedAccountDrift
          || postBoundaryQuarantineGaps > 0
        ) {
          return NextResponse.json({
            error: 'WealthCharts account activity changed while your payout was being verified. Please submit again after the feed settles.',
          }, { status: 409 })
        }
      }
      wealthchartsSiblingEvidenceBoundary = frozenBoundary
    }

    const finalDeepchartsSiblingCapture =
      await captureDeepchartsSiblingRequestEvidence({
        evaluatedAccountId: account.id,
        windowStartIso: providerCycleAnchor,
        requestBoundaryIso: payoutRequestBoundaryCreatedAt,
        accounts: finalSiblingAccounts,
      })
    if (finalDeepchartsSiblingCapture.failures.length > 0) {
      console.warn(
        '[Payout submit] final DeepCharts sibling proof failed',
        finalDeepchartsSiblingCapture.failures,
      )
      return NextResponse.json({
        error: 'Sibling-account trading activity changed while the payout was being verified. Please submit again.',
      }, { status: 409 })
    }
    if (deepchartsSiblingCaptureDrifted(
      deepchartsSiblingRequestEvidence,
      finalDeepchartsSiblingCapture.proofs,
    )) {
      return NextResponse.json({
        error: 'Sibling-account trading activity changed while the payout was being verified. Please submit again.',
      }, { status: 409 })
    }
    deepchartsSiblingRequestEvidence =
      finalDeepchartsSiblingCapture.proofs

    const deepchartsProofByAccountId = new Map(
      deepchartsSiblingRequestEvidence.map(proof => [
        proof.binding.siblingAccountId,
        proof,
      ]),
    )
    const terminalSiblingStatuses = new Set([
      'failed', 'cancelled', 'disabled', 'upgraded', 'provisioning_failed',
    ])
    const cycleStartMs = Date.parse(providerCycleAnchor)
    for (const sibling of finalSiblingAccounts) {
      const siblingUpdatedAtMs = Date.parse(String(sibling.updatedAt ?? ''))
      const inertBeforeWindow =
        terminalSiblingStatuses.has(
          String(sibling.status ?? '').trim().toLowerCase(),
        )
        && Number.isFinite(siblingUpdatedAtMs)
        && siblingUpdatedAtMs < cycleStartMs
      const isDeepchartsSibling =
        sibling.provider === 'volumetrica'
        && !!sibling.volumetricaAccountId
        && !sibling.volumetricaAccountId.startsWith('wealthcharts:')
        && !sibling.volumetricaAccountId.startsWith('tradesea:')
      if (
        isDeepchartsSibling
        && !inertBeforeWindow
        && !deepchartsProofByAccountId.has(sibling.accountId)
      ) {
        return NextResponse.json({
          error: 'Unable to bind the sibling-account evidence to this payout. Please submit again.',
        }, { status: 409 })
      }
    }
    siblingAccountsAtSubmission = finalSiblingAccounts.map(sibling => ({
      ...sibling,
      deepchartsRequestEvidence:
        deepchartsProofByAccountId.get(sibling.accountId) ?? null,
    }))
    siblingAccountIdsAtSubmission =
      siblingAccountsAtSubmission.map(candidate => candidate.accountId)

    const frozenTradeDataSnapshot = {
      ...tradeDataSnapshot,
      payoutCapBasis,
      pnlVerified,
      evidenceContractVersion: PAYOUT_EVIDENCE_SCHEMA_VERSION,
      proofContractActivatedAt,
      siblingAccountUniverse: {
        capturedAt: payoutRequestBoundaryCreatedAt,
        source: 'user_account_enumeration',
        evaluatedAccountId: account.id,
        siblingAccountIds: siblingAccountIdsAtSubmission,
        siblingAccounts: siblingAccountsAtSubmission,
        wealthchartsEvidenceBoundary:
          wealthchartsSiblingEvidenceBoundary,
      },

      submitDayCounts: { tradingDays, winningDays },
    }
    const immutablePaymentTerms = buildPayoutPaymentTerms({
      payoutId: payoutRequestIdentity.id,
      accountId: account.id,
      requestCreatedAt: payoutRequestBoundaryCreatedAt,
      grossAmountUsd: amount,
      paymentMethod,
      paymentDetails,
      tradeDataSnapshot: frozenTradeDataSnapshot,
      payoutTosVersion: PAYOUT_TOS_VERSION,
      payoutTosSha256: tosSha,
      payoutTosSnapshot: {
        version: PAYOUT_TOS_VERSION,
        facts: tosFacts,
        holder: holderName,
      },
    })
    if (!immutablePaymentTerms.ok) {
      console.error(
        `[Payouts][POST] ref=${reqRef} immutable payment terms refused: ` +
        immutablePaymentTerms.reason,
      )
      return NextResponse.json({
        error:
          'Unable to freeze the exact payout payment terms. Please try again later.',
      }, { status: 503 })
    }

    const payout = await createPayoutRequest({
      id: payoutRequestIdentity.id,
      createdAt: payoutRequestBoundaryCreatedAt,
      userId: payload.userId,
      accountId: account.id,
      provider: accountProvider,
      amount,
      paymentMethod,
      paymentDetails,
      tradingDays,
      winningDays,
      status: payoutStatus,
      tradeDataSnapshot: {
        ...frozenTradeDataSnapshot,
        payoutPaymentTerms: immutablePaymentTerms.terms,
      },
      tosAck: {
        version: PAYOUT_TOS_VERSION,
        signature: tosSignature,
        sha256: tosSha,
        ip: tosIp,
        ua: tosUa,

        snapshot: { version: PAYOUT_TOS_VERSION, facts: tosFacts, holder: holderName },
      },
    })

    void recordPayoutEvent({
      payoutRequestId: payout.id,
      eventType: 'submitted',
      stage: 'requested',
      toStatus: 'pending',
      actor: payload.userId,
      actorKind: 'trader',
      visibility: 'trader',
      message: `Payout requested — $${amount.toLocaleString()} via ${tosFacts.methodLabel}.`,
      payload: { amount, method: paymentMethod, accountId: account.id },
      dedupeKey: `${payout.id}:requested`,
    })

    await recordPayoutEvent({
      payoutRequestId: payout.id,
      eventType: 'cycle_state_before_request',
      stage: 'requested',
      actor: 'system',
      actorKind: 'system',
      visibility: 'internal',
      message: 'Pre-request cycle anchor and day overrides captured for a possible trader cancel.',
      payload: {
        accountId: account.id,
        cycleStartedAt: account.cycleStartedAt ?? null,
        resolvedCycleAnchorIso: providerCycleAnchor ?? null,
        tradingDaysOverride: account.tradingDaysOverride ?? null,
        winningDaysOverride: account.winningDaysOverride ?? null,
        movedAnchorTo: payout.createdAt,
      },
      dedupeKey: `${payout.id}:cycle-state-before-request`,
    }).catch(err => {
      console.error(`[Payouts] Failed to snapshot pre-request cycle state for ${payout.id}:`, err?.message)
    })

    await setAccountDayOverrides(account.id, null, null).catch(err => {
      console.error(`[Payouts] Failed to clear day overrides for account ${account.id}:`, err?.message)
    })

    await setAccountCycleStartedAt(account.id, payout.createdAt).catch(err => {
      console.error(`[Payouts] Failed to set cycle anchor for account ${account.id}:`, err?.message)
    })

    if (!isProviderManaged && account.volumetricaAccountId) {
      let autoResetEnabled = false
      try {
        const { loadBotConfig } = await import('@/lib/claude-config')
        autoResetEnabled = (loadBotConfig().botPolicy as any).auto_vol_reset_enabled === true
      } catch { autoResetEnabled = false }
      if (!autoResetEnabled) {
        console.log(`[Payouts] auto_vol_reset_enabled=false — payout ${payout.id} left for the fenced cron sweep`)
      } else {
        const { fireFencedVolReset } = await import('@/lib/payout-vol-reset')
        const fenced = await fireFencedVolReset({
          payoutId: payout.id,
          volAccountId: account.volumetricaAccountId,
          claim: beginPayoutVolResetAttempt,
          reset: (id) => volumetrica.resetTradingAccount(id),
          commit: commitPayoutVolResetFired,
        })
        switch (fenced.outcome) {
          case 'reset_confirmed':
            console.log(`[Payouts] Reset confirmed for account ${account.volumetricaAccountId} (payout ${payout.id})`)
            break
          case 'not_claimed':
            console.warn(`[Payouts] Reset NOT fired for payout ${payout.id}: claim=${fenced.detail} — cron owns this row`)
            break
          case 'vendor_refused':
            console.error(`[Payouts] Reset refused by Vol for payout ${payout.id}: ${fenced.detail} — sweep will retry after the claim expires`)
            break
          case 'applied_unrecorded':
            console.error(`[Payouts] ⚠️ Reset APPLIED for payout ${payout.id} but the durable write FAILED — manual reconciliation required, DO NOT RESET`)
            break
          case 'unknown_outcome':
            console.error(`[Payouts] ⚠️ Reset outcome UNKNOWN for payout ${payout.id} (${fenced.detail}) — row stays attempted-unconfirmed; cron will refuse and escalate`)
            break
        }
      }
    }

    if (isProviderManaged && account.volumetricaAccountId?.startsWith('wealthcharts:')) {
      try {
        const { initializeWealthchartsRequestRiskReset, ensureWealthchartsPaidRiskReset } =
          await import('@/lib/wealthcharts-payout-risk-reset')
        await initializeWealthchartsRequestRiskReset(payout.id)

        waitUntil(ensureWealthchartsPaidRiskReset(payout.id).catch((err: any) =>
          console.error(`[Payouts] WC request-boundary risk reset deferred to sweep for ${payout.id}:`, err?.message)))
      } catch (err: any) {
        console.error(`[Payouts] WC risk-reset init failed for ${payout.id} (paid-flip initializers remain):`, err?.message)
      }
    }

    if (isTradeseaAccount && account.externalAccountId) {
      waitUntil((async () => {
        const externalAccountId = String(account.externalAccountId)
        const claim = await recordPayoutEvent({
          payoutRequestId: payout.id,
          eventType: 'tradesea_request_cycle_reset_claimed',
          stage: 'requested',
          actor: 'system',
          actorKind: 'system',
          visibility: 'internal',
          message: 'TradeSea request-boundary cycle reset claimed.',
          payload: {
            provider: 'tradesea',
            externalAccountId,
            resetBalance: account.accountSize,
          },
          dedupeKey: `${payout.id}:tradesea-request-cycle-reset`,
        })
        if (!claim.inserted) {
          console.warn(
            `[Payouts] TradeSea request-boundary reset NOT claimed for ${payout.id} — `
            + 'already claimed or the claim write failed; no vendor row shipped',
          )
          return
        }
        try {
          const ibId = process.env.RITHMIC_IB_ID || ''
          if (!ibId) throw new Error('RITHMIC_IB_ID is not configured')
          const size = Number(account.accountSize)
          if (!Number.isFinite(size) || size <= 0) {
            throw new Error(`Unusable TradeSea account size: ${String(account.accountSize)}`)
          }
          const { getAccountById } = await import('@/lib/db')
          const vendorAccount = await getAccountById(account.id)
          if (!vendorAccount
            || String(vendorAccount.provider ?? '').toLowerCase() !== 'tradesea'
            || vendorAccount.externalAccountId !== externalAccountId) {
            throw new Error('TradeSea account mapping changed or is unavailable')
          }
          const { setPeakAccountBalance, equityRun } = await import('@/lib/rithmic/composer')
          const { shipAdminOp } = await import('@/lib/rithmic/admin-ops')
          const shipped = await shipAdminOp({
            releaseCapability: 'vendor_reconciliation',
            account: vendorAccount,
            opType: 'reset_cycle_anchor',
            ops: [
              setPeakAccountBalance(ibId, externalAccountId, size),
              equityRun({ operation: 'set', ibId, accountId: externalAccountId, amount: size }),
            ],
            payload: {
              payoutId: payout.id,
              resetBalance: size,
              reason: 'cycle anchor reset on payout requested',
            },
          })
          if (!shipped.ok) {

            console.error(
              `[Payouts] ⚠️ TradeSea request-boundary reset NOT confirmed for ${payout.id} `
              + `(outcome=${shipped.outcome} batch=${shipped.batchId ?? 'none'}): ${shipped.error ?? 'unknown'}`,
            )
          } else {
            console.log(
              `[Payouts] TradeSea request-boundary reset submitted for ${payout.id} `
              + `account=${externalAccountId} balance=${size} batch=${shipped.batchId}`,
            )

            try {
              const { sql } = await import('@vercel/postgres')
              await sql.query(
                `UPDATE payout_requests
                    SET tradesea_cycle_reset_balance = $2,
                        updated_at = NOW()
                  WHERE id = $1
                    AND tradesea_cycle_reset_balance IS NULL
                    AND status <> 'paid'`,
                [payout.id, size],
              )
            } catch (basisErr: any) {
              console.error(
                `[Payouts] ⚠️ TradeSea request-boundary cycle BASIS write FAILED for ${payout.id} — `
                + `the vendor is at ${size} but the cycle tile will read the pre-reset snapshot: `
                + `${basisErr?.message ?? basisErr}`,
              )
            }
          }
          await recordPayoutEvent({
            payoutRequestId: payout.id,
            eventType: 'tradesea_request_cycle_reset_result',
            stage: 'requested',
            actor: 'system',
            actorKind: 'system',
            visibility: 'internal',
            message: shipped.ok
              ? 'TradeSea request-boundary cycle reset submitted.'
              : `TradeSea request-boundary cycle reset NOT confirmed (${shipped.outcome}).`,
            payload: {
              provider: 'tradesea',
              ok: shipped.ok,
              outcome: shipped.outcome ?? null,
              batchId: shipped.batchId ?? null,
              error: shipped.error ?? null,
            },
            dedupeKey: `${payout.id}:tradesea-request-cycle-reset:result`,
          })
        } catch (err: any) {
          console.error(
            `[Payouts] ⚠️ TradeSea request-boundary reset FAILED for ${payout.id} — `
            + `the vendor still holds the pre-payout peak/balance: ${err?.message ?? err}`,
          )
          await recordPayoutEvent({
            payoutRequestId: payout.id,
            eventType: 'tradesea_request_cycle_reset_result',
            stage: 'requested',
            actor: 'system',
            actorKind: 'system',
            visibility: 'internal',
            message: 'TradeSea request-boundary cycle reset failed before submission.',
            payload: { provider: 'tradesea', ok: false, error: String(err?.message ?? err).slice(0, 500) },
            dedupeKey: `${payout.id}:tradesea-request-cycle-reset:result`,
          }).catch(() => {})
        }
      })())
    }

    waitUntil(
      Promise.all([
        sendPayoutRequestedEmail(
          user.email,
          user.name,
          immutablePaymentTerms.terms,
          payout.id,
        ),
        sendAdminPayoutNotification(user.name, user.email, amount, payout.id)
      ]).catch(err => {
        console.error("Failed to send payout notification emails [payouts/route.ts:2524]")
      }),
    )

    const evalOrigin = process.env.NEXT_PUBLIC_APP_URL || `${request.nextUrl.protocol}//${request.nextUrl.host}`

    waitUntil(
      evalAndProposeIfClaimable(payout.id, evalOrigin).catch(err => {
        console.error(`[Payouts][POST] inline AI eval kickoff failed for ${payout.id}:`, err?.message)
      }),
    )

    return NextResponse.json({
      success: true,
      payout: toTraderPayoutDto(
        payout as unknown as Record<string, any>,
      ),
    })
  } catch (error: any) {
    if (error?.gate === WISE_EMAIL_MISMATCH_GATE) {
      return NextResponse.json({
        error: 'Your Wise login email must match your Pilot account email.',
        gate: WISE_EMAIL_MISMATCH_GATE,
      }, { status: 400 })
    }
    if (error?.gate === WISE_EMAIL_OWNERSHIP_UNVERIFIABLE_GATE) {
      return NextResponse.json({
        error: 'Unable to verify ownership of the Wise payout email. Please try again shortly.',
        gate: WISE_EMAIL_OWNERSHIP_UNVERIFIABLE_GATE,
      }, { status: 503 })
    }

    if (error.message?.includes('pending payout request already exists')) {
      return NextResponse.json({
        error: 'You already have a pending payout request for this account. Please wait for it to be processed.'
      }, { status: 400 })
    }
    console.error('[Payouts][POST FAIL]', {
      ref: reqRef,
      userId: lastUserId,
      code: error?.code,
      message: error?.message,
      detail: error?.detail,
      stack: error?.stack,
    })
    return NextResponse.json({ error: 'Failed to create payout request', ref: reqRef }, { status: 500 })
  }
}
