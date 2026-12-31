import { NextRequest } from 'next/server'
import { requireSupportAccess, supportJson } from '@/lib/support-auth'
import { logSupportAudit } from '@/lib/support-audit'
import { redactSupportFreeText } from '@/lib/support-dto'
import { verifyGrantPin } from '@/lib/grant-pin'
import {
  ensureSchema,
  getUserByEmail,
  isPromoCodeTaken,
  generateAffiliateCode,

  enrollAffiliateWithCode,
  listAffiliateDirectory,
} from '@/lib/db'
import { SIGNUP_DEFAULT_COMMISSION_RATE } from '@/lib/accountRules'
import { isFreeAccountCoupon, isRestrictedDiscountCoupon, ACTIVE_PROMO } from '@/lib/promo'
import { rateLimit, RateLimitPresets } from '@/lib/rate-limit'

export const dynamic = 'force-dynamic'

const CODE_MIN = 3
const CODE_MAX = 20

const MAX_COMMISSION_RATE = 0.5

const MIN_COMMISSION_RATE = 0

function cleanCode(raw: unknown): string {
  return String(raw ?? '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '')
}

async function codeIsClaimable(code: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const existing = await isPromoCodeTaken(code)
  if (existing.taken) {
    return {
      ok: false,
      error: existing.as === 'coupon'
        ? 'That code is already a sitewide coupon. Choose another.'
        : existing.as === 'alias'
          ? 'That code is a retired alias of another affiliate and still resolves to them. Choose another.'
          : 'That affiliate code is already taken. Choose another.',
    }
  }
  if (
    isFreeAccountCoupon(code) ||
    isRestrictedDiscountCoupon(code) ||
    code === ACTIVE_PROMO.code.toUpperCase()
  ) {
    return { ok: false, error: 'That code is reserved for marketing. Choose another.' }
  }
  return { ok: true }
}

export async function GET(request: NextRequest) {
  const gate = await requireSupportAccess(request)
  if ('response' in gate) return gate.response
  const { user: actor, role } = gate.actor

  const params = new URL(request.url).searchParams
  const search = params.get('search')?.trim() || ''
  const limit = Number(params.get('limit')) || 25
  const offset = Number(params.get('offset')) || 0

  try {
    await ensureSchema()
    const { rows, total } = await listAffiliateDirectory({ search, limit, offset })

    await logSupportAudit({
      actorUserId: actor.id,
      actorEmail: actor.email,
      actorRole: role,
      action: 'support.affiliate_directory_view',
      result: 'success',
      detail: redactSupportFreeText(`search="${search}" returned=${rows.length} total=${total}`).slice(0, 500),
    })

    return supportJson({
      ok: true,
      affiliates: rows,
      total,
      limit,
      offset,
      note: 'Signups = users who registered under the code. Sales = payments stamped with it. A dash means that count could not be read — treat it as unknown, not zero, before retiring a code.',
    })
  } catch (error: any) {
    console.error('[SupportAffiliates] directory failed:', error?.message || error)
    return supportJson({ error: 'Affiliate directory failed to load' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  const gate = await requireSupportAccess(request)
  if ('response' in gate) return gate.response
  const { user: actor, role } = gate.actor

  const rl = await rateLimit(request, RateLimitPresets.AUTH_STRICT, actor.id)
  if (rl) return rl

  let body: any
  try {
    body = await request.json()
  } catch {
    return supportJson({ error: 'Invalid JSON body' }, { status: 400 })
  }

  const audit = (
    result: 'success' | 'failure' | 'denied',
    detail: string,
    targetUserId?: string | null,
    targetEmail?: string | null,
  ) =>
    logSupportAudit({
      actorUserId: actor.id,
      actorEmail: actor.email,
      actorRole: role,
      action: 'support.affiliate_enroll',
      targetUserId: targetUserId ?? null,
      targetEmail: targetEmail ?? null,
      result,
      detail: redactSupportFreeText(detail).slice(0, 500),
      failureReason: result === 'success' ? null : detail.slice(0, 200),
    })

  if (String(body?.action ?? '') !== 'enroll') {
    return supportJson({ error: "action must be 'enroll'" }, { status: 400 })
  }

  const email = String(body?.email ?? '').trim().toLowerCase()
  const requestedCode = body?.code == null || String(body.code).trim() === '' ? null : cleanCode(body.code)
  const reason: string | null =
    typeof body?.reason === 'string' && body.reason.trim() ? body.reason.trim().slice(0, 500) : null

  const rawRate = body?.commissionRate
  const commissionRate = rawRate == null || rawRate === '' ? SIGNUP_DEFAULT_COMMISSION_RATE : Number(rawRate)

  if (!email || !email.includes('@')) {
    return supportJson({ error: "The trader's account email is required." }, { status: 400 })
  }
  if (!reason) {
    await audit('denied', 'missing_reason', null, email)
    return supportJson(
      { error: 'A reason is required — it is the only record of why this affiliate was created on these terms.' },
      { status: 400 },
    )
  }
  if (requestedCode !== null && (requestedCode.length < CODE_MIN || requestedCode.length > CODE_MAX)) {
    return supportJson(
      { error: `Code must be ${CODE_MIN}-${CODE_MAX} letters/numbers, or left blank to generate one.` },
      { status: 400 },
    )
  }
  if (!Number.isFinite(commissionRate) || commissionRate > MAX_COMMISSION_RATE) {
    return supportJson({ error: 'Commission rate must be above 0% and at most 50%.' }, { status: 400 })
  }

  if (commissionRate <= MIN_COMMISSION_RATE) {
    await audit('denied', `zero_or_negative_rate rate=${commissionRate}`, null, email)
    return supportJson(
      {
        error: 'A 0% commission cannot be stored — every payout path reads it back as "no rate on file" '
          + 'and pays the 15% default instead, so the affiliate would be paid MORE, not less. '
          + 'Enter a rate above 0, or leave the field blank for the 10% standard.',
      },
      { status: 400 },
    )
  }

  const holder = await verifyGrantPin(body?.grantPin)
  if (!holder) {
    await audit('denied', 'invalid_grant_pin', null, email)
    return supportJson({ error: 'A valid grant PIN is required to create an affiliate.' }, { status: 403 })
  }

  try {
    await ensureSchema()

    const target = await getUserByEmail(email)
    if (!target) {
      await audit('failure', 'user_not_found', null, email)
      return supportJson(
        { error: `No account found for ${email}. They must register on the site first.` },
        { status: 404 },
      )
    }

    if (target.isAffiliate || target.affiliateCode) {
      await audit('failure', `already_affiliate code=${target.affiliateCode ?? 'none'}`, target.id, target.email)
      return supportJson(
        {
          error: `${target.email} is already an affiliate${target.affiliateCode ? ` (${target.affiliateCode})` : ''}. Use the code tools above to change their code.`,
        },
        { status: 409 },
      )
    }

    let code: string
    if (requestedCode) {
      const claimable = await codeIsClaimable(requestedCode)
      if (!claimable.ok) {
        await audit('failure', `code_unavailable ${requestedCode}`, target.id, target.email)
        return supportJson({ error: claimable.error }, { status: 409 })
      }
      code = requestedCode
    } else {
      let generated: string | null = null
      for (let attempt = 0; attempt < 5; attempt++) {
        const candidate = cleanCode(generateAffiliateCode(target.name))
        if (candidate.length < CODE_MIN || candidate.length > CODE_MAX) continue
        const claimable = await codeIsClaimable(candidate)
        if (claimable.ok) {
          generated = candidate
          break
        }
      }
      if (!generated) {
        await audit('failure', 'code_generation_exhausted', target.id, target.email)
        return supportJson(
          { error: 'Could not generate a free code. Type one in and try again.' },
          { status: 503 },
        )
      }
      code = generated
    }

    const result = await enrollAffiliateWithCode(target.id, code, commissionRate)
    if (!result.ok) {
      await audit('failure', `enroll_failed reason=${result.reason} code=${code}`, target.id, target.email)
      const message = result.reason === 'code_taken'
        ? 'That code was claimed by someone else a moment ago. Choose another.'
        : result.reason === 'already_affiliate'
          ? `${target.email} became an affiliate while this form was open — reload before changing anything.`
          : 'Could not create the affiliate. Nothing was changed.'
      return supportJson({ error: message }, { status: 409 })
    }

    const stored = await getUserByEmail(email)
    if (!stored?.affiliateCode || stored.affiliateCode.toUpperCase() !== code) {
      await audit('failure', `post_write_mismatch expected=${code} stored=${stored?.affiliateCode ?? 'none'}`, target.id, target.email)
      return supportJson(
        { error: 'The affiliate was created but the code could not be confirmed. Look them up before telling them anything.' },
        { status: 500 },
      )
    }

    await audit(
      'success',
      `code=${stored.affiliateCode} rate=${commissionRate} pin_holder=${holder} reason=${reason}`,
      target.id,
      target.email,
    )

    return supportJson({
      ok: true,
      affiliate: {
        userId: target.id,
        email: target.email,
        name: [target.name, target.surname].filter(Boolean).join(' ').trim() || null,
      },
      primaryCode: stored.affiliateCode,
      commissionRate,
      recordedBy: holder,
      note: `${stored.affiliateCode} is live now — it resolves at checkout immediately. Their commission is ${(commissionRate * 100).toFixed(1)}% of every sale it attributes. Changing that rate later is admin-only.`,
    })
  } catch (error: any) {
    console.error('[SupportAffiliates] enroll failed:', error?.message || error)
    await audit('failure', 'unhandled_error', null, email)
    return supportJson({ error: 'Creating the affiliate failed' }, { status: 500 })
  }
}
