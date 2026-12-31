import { getUserById, userOwnsMarketingAccount } from '@/lib/db'
import { freezeUserForCase } from '@/lib/case-freeze'
import { sendAccountUnderReviewEmail, sendChargebackFreezeNoticeEmail } from '@/lib/email'
import { isTestPayoutEmail } from '@/lib/test-payout'
import { sendOpsAlert } from '@/lib/ops-alert'

export type FraudLockReason =
  | 'kyc_duplicate_document'
  | 'chargeback'
  | 'shared_bank_ring'
  | 'card_ring'
  | 'manual_review'

const LOCK_BATCH_CAP = Math.max(1, Number(process.env.LOCK_BATCH_CAP || 25))

export interface LockUsersResult {

  locked: string[]

  alreadyLocked: string[]

  failed: string[]

  excluded: string[]

  skipped: string[]
}

export async function lockUsersForReview(
  userIds: string[],
  opts: { reason: string; actor: string },
): Promise<LockUsersResult> {
  const locked: string[] = []
  const alreadyLocked: string[] = []
  const failed: string[] = []
  const excluded: string[] = []

  const isSystemActor = opts.actor.startsWith('system:')

  const seen = new Set<string>()
  const uniqueIds: string[] = []
  for (const rawId of Array.isArray(userIds) ? userIds : []) {
    const userId = String(rawId ?? '').trim()
    if (!userId || seen.has(userId)) continue
    seen.add(userId)
    uniqueIds.push(userId)
  }

  let candidates = uniqueIds
  if (isSystemActor) {
    const kept: string[] = []
    for (const userId of uniqueIds) {
      try {
        const u = await getUserById(userId)
        if (u?.isAdmin || isTestPayoutEmail(u?.email) || (await userOwnsMarketingAccount(userId))) {
          excluded.push(userId)
          continue
        }
      } catch (e: any) {

        console.warn(`[fraud-lock] exclusion check failed for ${userId} (treating as lockable): ${e?.message}`)
      }
      kept.push(userId)
    }
    candidates = kept
    if (excluded.length > 0) {
      console.warn(
        `[fraud-lock] excluded ${excluded.length} protected user(s) from ${opts.actor} lock ` +
        `(reason=${opts.reason}): ${excluded.join(', ')}`,
      )
    }
  }

  if (isSystemActor && candidates.length > LOCK_BATCH_CAP) {
    console.error(
      `[fraud-lock] BATCH CAP EXCEEDED — reason=${opts.reason} actor=${opts.actor} ` +
      `candidates=${candidates.length} cap=${LOCK_BATCH_CAP}: auto-freeze SKIPPED, ` +
      `diverted to human review (Fraud Console)`,
    )

    try {
      await sendOpsAlert({
        key: `fraud-lock-cap:${opts.reason}`,
        title: 'Fraud auto-lock batch cap exceeded — diverted to human review',
        body:
          `A ${opts.actor} auto-lock (${opts.reason}) matched ${candidates.length} users, ` +
          `above LOCK_BATCH_CAP=${LOCK_BATCH_CAP}. Nobody was auto-frozen. Review the ` +
          `cluster in the Fraud Console and lock manually if warranted.`,
        context: {
          reason: opts.reason,
          actor: opts.actor,
          candidates: candidates.length,
          cap: LOCK_BATCH_CAP,
          excluded: excluded.length,
        },
      })
    } catch {   }
    return { locked, alreadyLocked, failed, excluded, skipped: candidates }
  }

  for (const userId of candidates) {
    try {

      const res = await freezeUserForCase(userId, {
        reason: opts.reason,
        actor: opts.actor,
        deferVendorPauses: true,
      })
      if (res.alreadyFrozen) {

        alreadyLocked.push(userId)
        continue
      }
      locked.push(userId)

      try {
        const user = await getUserById(userId)
        if (user?.email) {

          const sent = opts.reason === 'chargeback'
            ? await sendChargebackFreezeNoticeEmail({ to: user.email, name: user.name })
            : await sendAccountUnderReviewEmail({ to: user.email, name: user.name })
          if (!sent.success) {
            console.warn("[fraud-lock] [lib/fraud-lock.ts:124]")
          }
        } else {
          console.warn("[fraud-lock] no email on file for [lib/fraud-lock.ts:127]")
        }
      } catch (emailErr: any) {
        console.warn("[fraud-lock] under-review email threw for [lib/fraud-lock.ts:130]")
      }
    } catch (err: any) {

      console.error(`[fraud-lock] freeze failed for ${userId} (reason=${opts.reason}): ${err?.message}`)
      failed.push(userId)
    }
  }

  return { locked, alreadyLocked, failed, excluded, skipped: [] }
}
