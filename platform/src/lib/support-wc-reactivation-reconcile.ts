import {
  getFreshVerifiedWealthchartsStreamCursor,
  wealthchartsBlowupLatched,
} from './db'
import { completeSupportAccountActionAttestationStrict } from './support-audit'
import {
  getSupportWealthchartsPendingReactivationIntentForAccount,
  getSupportWealthchartsReactivationEvidenceDelta,
  readSupportWealthchartsReactivationAttestationStateExact,
  readSupportWealthchartsReactivationStateExact,
  reactivateSupportWealthchartsAccountExact,
  supportWcExposureAttestation,
  type SupportWealthchartsPendingReactivationIntent,
} from './support-wc-reactivation'
import { compareWealthchartsEvidenceCursors } from './wealthcharts-evidence-window'
import { wealthchartsContinuityProvesWindow } from './wealthcharts-evidence-window'
import { getWcAccount, modifyWcAccountWithLeaseHeld } from './wealthcharts'

const MAX_FUTURE_SKEW_MS = 5 * 60 * 1000
const VERIFIED_PREFIX_MAX_AGE_MS = 15 * 60 * 1000
const MIN_BUFFER_CENTS = 5_000

export type SupportWealthchartsReactivationReconcileResult =
  | { kind: 'none' }
  | { kind: 'recovered'; status: 'active' | 'awaiting_agreement'; bufferUsd: number }
  | { kind: 'contained'; reason: string }
  | { kind: 'retry'; reason: string }
  | { kind: 'manual'; reason: string }

function finiteCents(value: unknown): number | null {
  if (value == null || value === '') return null
  const cents = Math.round(Number(value) * 100)
  return Number.isSafeInteger(cents) ? cents : null
}

function normalizedStatus(value: unknown): string {
  return String(value ?? '').trim().toLowerCase().replace(/[^a-z0-9]/g, '')
}

function exactVendorStatus(
  result: Awaited<ReturnType<typeof getWcAccount>> | null,
  externalAccountId: string,
): string | null {
  if (
    !result?.success
    || String(result.data?.account_id ?? '').trim() !== externalAccountId
  ) return null
  return normalizedStatus(result.data?.status) || null
}

async function finalize(
  id: string,
  state: 'denied' | 'failed',
  outcome: string,
): Promise<boolean> {
  return completeSupportAccountActionAttestationStrict({ id, state, outcome })
    .then(() => true)
    .catch(() => false)
}

async function freshConfirmEnabledAtIntentBalance(
  candidate: SupportWealthchartsPendingReactivationIntent,
): Promise<boolean> {
  const confirmation = await getWcAccount(candidate.externalAccountId).catch(() => null)
  return exactVendorStatus(confirmation, candidate.externalAccountId) === 'enabled'
    && candidate.intent != null
    && finiteCents(confirmation?.data?.current_balance) === candidate.intent.balanceCents
}

async function containExactNonLiveVendor(
  candidate: SupportWealthchartsPendingReactivationIntent,
  reason: string,
): Promise<SupportWealthchartsReactivationReconcileResult> {

  const current = await readSupportWealthchartsReactivationStateExact({
    accountId: candidate.accountId,
    userId: candidate.userId,
    externalAccountId: candidate.externalAccountId,
    externalUserId: candidate.externalUserId,
  }).catch(() => null)
  if (!current) return { kind: 'manual', reason: `${reason}:local_unreadable` }
  if (current.kind !== 'matching') {
    return { kind: 'manual', reason: `${reason}:identity_${current.kind}` }
  }
  if (current.status === 'active' || current.status === 'awaiting_agreement') {
    return { kind: 'manual', reason: `${reason}:live_${current.status}` }
  }

  const put = await modifyWcAccountWithLeaseHeld(
    candidate.externalAccountId,
    { accountStatus: 'disabled' },
  ).catch(() => null)
  const confirmation = await getWcAccount(candidate.externalAccountId)
    .catch(() => null)
  if (exactVendorStatus(confirmation, candidate.externalAccountId) !== 'disabled') {
    return {
      kind: 'manual',
      reason: `${reason}:disable_unconfirmed:put=${put?.success === true}`,
    }
  }
  const outcome = `${reason}:contained_disabled:local_${current.status}`
  const finalized = await finalize(candidate.id, 'failed', outcome)
  return finalized
    ? { kind: 'contained', reason: outcome }
    : { kind: 'retry', reason: `${reason}:contained_claim_finalize_failed` }
}

export async function reconcileSupportWealthchartsReactivationIntentUnderLease(
  candidate: SupportWealthchartsPendingReactivationIntent,
): Promise<SupportWealthchartsReactivationReconcileResult> {
  const currentCandidate = await getSupportWealthchartsPendingReactivationIntentForAccount(
    candidate.accountId,
  ).catch(() => null)
  if (!currentCandidate) return { kind: 'none' }
  if (
    currentCandidate.id !== candidate.id
    || currentCandidate.intentToken !== candidate.intentToken
  ) return { kind: 'retry', reason: 'pending_intent_changed' }

  const [local, vendor] = await Promise.all([
    readSupportWealthchartsReactivationStateExact({
      accountId: candidate.accountId,
      userId: candidate.userId,
      externalAccountId: candidate.externalAccountId,
      externalUserId: candidate.externalUserId,
    }).catch(() => null),
    getWcAccount(candidate.externalAccountId).catch(() => null),
  ])
  const vendorStatus = exactVendorStatus(vendor, candidate.externalAccountId)
  if (!local || !vendorStatus) {
    return { kind: 'retry', reason: 'local_or_vendor_state_unreadable' }
  }
  if (local.kind !== 'matching') {

    return { kind: 'manual', reason: `identity_${local.kind}` }
  }

  if (local.status === 'active' || local.status === 'awaiting_agreement') {
    if (
      vendorStatus !== 'enabled'
      || !await freshConfirmEnabledAtIntentBalance(candidate)
    ) {
      return { kind: 'manual', reason: 'live_local_vendor_mismatch' }
    }
    const finalized = await finalize(
      candidate.id,
      'denied',
      `converged_concurrent_winner:${local.status}`,
    )
    if (!finalized) return { kind: 'retry', reason: 'concurrent_claim_finalize_failed' }
    const intent = candidate.intent
    const bufferUsd = intent
      ? (Math.min(intent.balanceCents, intent.equityCents) - intent.liquidationFloorCents) / 100
      : 0
    return { kind: 'recovered', status: local.status, bufferUsd }
  }

  if (local.status !== 'disabled') {
    if (vendorStatus !== 'enabled') {
      const finalized = await finalize(
        candidate.id,
        'denied',
        `local_${local.status}:vendor_${vendorStatus}`,
      )
      return finalized
        ? { kind: 'contained', reason: `local_${local.status}` }
        : { kind: 'retry', reason: 'terminal_claim_finalize_failed' }
    }
    return containExactNonLiveVendor(
      candidate,
      `local_${local.status}:vendor_enabled`,
    )
  }

  if (vendorStatus === 'disabled') {
    const finalized = await finalize(candidate.id, 'denied', 'vendor_enable_not_applied')
    return finalized
      ? { kind: 'contained', reason: 'vendor_enable_not_applied' }
      : { kind: 'retry', reason: 'disabled_claim_finalize_failed' }
  }
  if (vendorStatus !== 'enabled') {
    return { kind: 'retry', reason: `unsupported_vendor_status:${vendorStatus}` }
  }

  const intent = candidate.intent
  const phraseMatches = candidate.attestationText
    === supportWcExposureAttestation(candidate.externalAccountId)
  if (!intent || !phraseMatches || !candidate.evidenceCursor) {
    return { kind: 'manual', reason: 'invalid_durable_intent_vendor_enabled' }
  }

  const [verifiedPrefix, blowupLatched] = await Promise.all([
    getFreshVerifiedWealthchartsStreamCursor().catch(() => null),
    wealthchartsBlowupLatched(candidate.externalAccountId).catch(() => null),
  ])
  if (!verifiedPrefix || blowupLatched == null) {
    return { kind: 'retry', reason: 'provider_evidence_unreadable' }
  }
  const prefixCursor = String(verifiedPrefix.cursor ?? '').trim()
  let verifiedPrefixForCas = verifiedPrefix
  let finalBlowupLatched: boolean | null = blowupLatched
  let finalVendorBalanceCents = finiteCents(vendor?.data?.current_balance)
  let finalVendorStatus: string | null = vendorStatus
  const bufferCents = Math.min(intent.balanceCents, intent.equityCents)
    - intent.liquidationFloorCents
  const prefixOrder = compareWealthchartsEvidenceCursors(
    prefixCursor,
    candidate.evidenceCursor,
  )
  let targetDeltaClean = prefixOrder === 0
  if (prefixOrder === 1) {
    const continuity = wealthchartsContinuityProvesWindow(
      null,
      candidate.evidenceCursor,
      prefixCursor,
      {
        watermark: verifiedPrefix.continuousSinceCursor
          ?? verifiedPrefix.retainedFirstCursor,
        prefix: prefixCursor,
      },
    )
    if (continuity.proven) {
      const delta = await getSupportWealthchartsReactivationEvidenceDelta({
        externalAccountId: candidate.externalAccountId,
        startExclusiveCursor: candidate.evidenceCursor,
        endInclusiveCursor: prefixCursor,
      }).catch(() => null)
      targetDeltaClean = delta != null
        && delta.snapshotCount === 0
        && delta.fillCount === 0
        && delta.quarantineGapCount === 0
      if (targetDeltaClean) {

        const [stabilizedPrefix, stabilizedLatch, stabilizedVendor] = await Promise.all([
          getFreshVerifiedWealthchartsStreamCursor().catch(() => null),
          wealthchartsBlowupLatched(candidate.externalAccountId).catch(() => null),
          getWcAccount(candidate.externalAccountId).catch(() => null),
        ])
        const stabilizedVendorStatus = exactVendorStatus(
          stabilizedVendor,
          candidate.externalAccountId,
        )
        const stabilizedVendorBalanceCents = finiteCents(
          stabilizedVendor?.data?.current_balance,
        )
        if (String(stabilizedPrefix?.cursor ?? '').trim() !== prefixCursor) {
          targetDeltaClean = false
        } else {
          verifiedPrefixForCas = stabilizedPrefix!
          finalBlowupLatched = stabilizedLatch
          finalVendorStatus = stabilizedVendorStatus
          finalVendorBalanceCents = stabilizedVendorBalanceCents
        }
      }
    }
  }
  const prefixVerifiedAt = Date.parse(String(verifiedPrefixForCas.verifiedAt ?? ''))
  const prefixCursorMs = Number(prefixCursor.split('-', 1)[0])
  const evidenceStillExact =
    targetDeltaClean
    && Number.isFinite(prefixVerifiedAt)
    && Date.now() - prefixVerifiedAt <= VERIFIED_PREFIX_MAX_AGE_MS
    && prefixVerifiedAt <= Date.now() + MAX_FUTURE_SKEW_MS
    && Number.isFinite(prefixCursorMs)
    && prefixCursorMs <= Date.now() + MAX_FUTURE_SKEW_MS
    && finalBlowupLatched === false
    && finalVendorStatus === 'enabled'
    && finalVendorBalanceCents === intent.balanceCents
    && bufferCents >= MIN_BUFFER_CENTS
  if (!evidenceStillExact) {
    return containExactNonLiveVendor(
      candidate,
      'post_put_evidence_changed_vendor_enabled',
    )
  }

  let casError = false
  const localWon = await reactivateSupportWealthchartsAccountExact({
    accountId: candidate.accountId,
    userId: candidate.userId,
    externalAccountId: candidate.externalAccountId,
    externalUserId: candidate.externalUserId,
    accountType: intent.accountType,
    reactivationStatus: intent.reactivationStatus,
    actorUserId: candidate.actorUserId,
    actorEmail: candidate.actorEmail,
    attestationId: candidate.id,
    evidenceCursor: candidate.evidenceCursor,
    attestationText: candidate.attestationText,
    intentToken: candidate.intentToken,
  }).catch(() => {
    casError = true
    return false
  })
  if (localWon) {
    return {
      kind: 'recovered',
      status: intent.reactivationStatus,
      bufferUsd: bufferCents / 100,
    }
  }

  const [after, authorityState] = await Promise.all([
    readSupportWealthchartsReactivationStateExact({
      accountId: candidate.accountId,
      userId: candidate.userId,
      externalAccountId: candidate.externalAccountId,
      externalUserId: candidate.externalUserId,
    }).catch(() => null),
    readSupportWealthchartsReactivationAttestationStateExact({
      id: candidate.id,
      actorUserId: candidate.actorUserId,
      actorEmail: candidate.actorEmail,
      userId: candidate.userId,
      accountId: candidate.accountId,
      externalAccountId: candidate.externalAccountId,
      externalUserId: candidate.externalUserId,
      evidenceCursor: candidate.evidenceCursor,
      attestationText: candidate.attestationText,
    }).catch(() => null),
  ])
  if (
    after?.kind === 'matching'
    && (after.status === 'active' || after.status === 'awaiting_agreement')
    && (authorityState === 'applied' || authorityState === 'claimed')
  ) {
    if (!await freshConfirmEnabledAtIntentBalance(candidate)) {
      return { kind: 'manual', reason: 'post_cas_live_vendor_unconfirmed' }
    }
    if (authorityState === 'claimed') {
      const finalized = await finalize(
        candidate.id,
        'denied',
        `converged_concurrent_winner:${after.status}`,
      )
      if (!finalized) return { kind: 'retry', reason: 'post_cas_claim_finalize_failed' }
    }
    return {
      kind: 'recovered',
      status: after.status,
      bufferUsd: bufferCents / 100,
    }
  }
  if (after?.kind === 'matching') {
    return containExactNonLiveVendor(
      candidate,
      `post_cas_${after.status}${casError ? ':cas_error' : ''}`,
    )
  }
  return { kind: 'manual', reason: 'post_cas_identity_unreadable_or_changed' }
}
