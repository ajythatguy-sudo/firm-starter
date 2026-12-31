import { NextRequest } from 'next/server'
import { requireSupportAccess, supportJson } from '@/lib/support-auth'
import { logSupportAudit } from '@/lib/support-audit'
import { redactSupportFreeText } from '@/lib/support-dto'
import { verifyGrantPin } from '@/lib/grant-pin'
import { sql } from '@vercel/postgres'
import {
  ensureSchema,
  getUserByEmail,
  getUserByAffiliateCode,
  isPromoCodeTaken,
  listAffiliateCodeAliases,
  addAffiliateCodeAlias,
  removeAffiliateCodeAlias,

  setAffiliatePrimaryCode,
} from '@/lib/db'
import { rateLimit, RateLimitPresets } from '@/lib/rate-limit'

export const dynamic = 'force-dynamic'

const CODE_MIN = 3
const CODE_MAX = 20

function cleanCode(raw: unknown): string {
  return String(raw ?? '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '')
}

async function codeUsage(code: string): Promise<{ signups: number; payments: number }> {
  const upper = code.toUpperCase()
  let signups = 0
  let payments = 0
  try {
    const r = await sql.query(
      `SELECT COUNT(*)::int AS n FROM users WHERE UPPER(referred_by) = $1`,
      [upper],
    )
    signups = Number(r.rows[0]?.n ?? 0)
  } catch {   }
  try {
    const r = await sql.query(
      `SELECT COUNT(*)::int AS n FROM payments WHERE UPPER(affiliate_code) = $1`,
      [upper],
    )
    payments = Number(r.rows[0]?.n ?? 0)
  } catch {   }
  return { signups, payments }
}

export async function GET(request: NextRequest) {
  const gate = await requireSupportAccess(request)
  if ('response' in gate) return gate.response
  const { user: actor, role } = gate.actor

  const q = new URL(request.url).searchParams.get('q')?.trim() || ''
  if (!q) {
    return supportJson({ error: 'Pass ?q=CODE or ?q=affiliate@example.com' }, { status: 400 })
  }

  try {
    await ensureSchema()

    const affiliate = q.includes('@')
      ? await getUserByEmail(q.toLowerCase())
      : await getUserByAffiliateCode(q)

    if (!affiliate) {
      return supportJson({ error: `No affiliate found for "${q}"` }, { status: 404 })
    }
    if (!affiliate.affiliateCode) {
      return supportJson({ error: `${affiliate.email} is not an affiliate — no code on file.` }, { status: 404 })
    }

    const aliases = await listAffiliateCodeAliases(affiliate.id)
    const primaryUsage = await codeUsage(affiliate.affiliateCode)
    const aliasRows = []
    for (const a of aliases) {
      aliasRows.push({ ...a, usage: await codeUsage(a.code) })
    }

    const matchedAlias = !q.includes('@')
      && cleanCode(q) !== String(affiliate.affiliateCode).toUpperCase()
      ? cleanCode(q)
      : null

    await logSupportAudit({
      actorUserId: actor.id,
      actorEmail: actor.email,
      actorRole: role,
      action: 'support.affiliate_code_view',
      targetUserId: affiliate.id,
      targetEmail: affiliate.email,
      result: 'success',
      detail: `code=${affiliate.affiliateCode} aliases=${aliases.length}`,
    })

    return supportJson({
      ok: true,
      affiliate: {
        userId: affiliate.id,
        email: affiliate.email,
        name: [affiliate.name, affiliate.surname].filter(Boolean).join(' ').trim() || null,
        isAffiliate: affiliate.isAffiliate === true,
        affiliateStatus: (affiliate as any).affiliateStatus ?? null,
      },
      primaryCode: affiliate.affiliateCode,
      primaryUsage,
      aliases: aliasRows,
      matchedAlias,
      note: 'The PRIMARY code is what gets stored on every new sale and is the key commission is paid on. ALIASES resolve to the same affiliate at checkout — they exist so links already published under an old code keep attributing — but are never persisted anywhere, so they cannot orphan a commission.',
    })
  } catch (error: any) {
    console.error('[SupportAffiliateCode] lookup failed:', error?.message || error)
    return supportJson({ error: 'Affiliate code lookup failed' }, { status: 500 })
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

  const action = String(body?.action ?? '')
  const target = String(body?.target ?? '').trim()
  const code = cleanCode(body?.code)
  const reason: string | null =
    typeof body?.reason === 'string' && body.reason.trim() ? body.reason.trim().slice(0, 500) : null

  const auditAction =
    action === 'rename' ? 'support.affiliate_code_change'
    : action === 'add_alias' ? 'support.affiliate_alias_add'
    : 'support.affiliate_alias_remove'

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
      action: auditAction as any,
      targetUserId: targetUserId ?? null,
      targetEmail: targetEmail ?? null,
      result,
      detail: redactSupportFreeText(detail).slice(0, 500),
      failureReason: result === 'success' ? null : detail.slice(0, 200),
    })

  if (!['rename', 'add_alias', 'remove_alias'].includes(action)) {
    return supportJson({ error: 'action must be rename, add_alias or remove_alias' }, { status: 400 })
  }
  if (!target) {
    return supportJson({ error: 'target (the affiliate\'s email or current code) is required' }, { status: 400 })
  }
  if (!reason) {
    await audit('denied', 'missing_reason')
    return supportJson({ error: 'A reason is required — it is the only record of why this changed.' }, { status: 400 })
  }
  if (code.length < CODE_MIN || code.length > CODE_MAX) {
    return supportJson({ error: `Code must be ${CODE_MIN}-${CODE_MAX} letters/numbers.` }, { status: 400 })
  }

  const holder = await verifyGrantPin(body?.grantPin)
  if (!holder) {
    await audit('denied', 'invalid_grant_pin')
    return supportJson({ error: 'A valid grant PIN is required for this change.' }, { status: 403 })
  }

  try {
    await ensureSchema()

    const affiliate = target.includes('@')
      ? await getUserByEmail(target.toLowerCase())
      : await getUserByAffiliateCode(target)

    if (!affiliate || !affiliate.affiliateCode) {
      await audit('failure', `no_affiliate_for:${target}`)
      return supportJson({ error: `No affiliate found for "${target}"` }, { status: 404 })
    }
    const currentCode = String(affiliate.affiliateCode).toUpperCase()

    if (action === 'remove_alias') {

      const removed = await removeAffiliateCodeAlias(code, affiliate.id)
      if (!removed) {
        await audit('failure', `alias_not_found:${code}`, affiliate.id, affiliate.email)
        return supportJson({ error: `"${code}" is not an alias on this affiliate.` }, { status: 404 })
      }
      await audit('success', `removed_alias=${code} by_pin=${holder} reason=${reason}`, affiliate.id, affiliate.email)
      console.log("[support/affiliate-code] [affiliate-code/route.ts:203]")
      return supportJson({
        ok: true,
        removedAlias: code,
        warning: 'Any published link still using that code now resolves to nothing. It is also claimable by another affiliate again.',
      })
    }

    if (action === 'add_alias') {
      if (code === currentCode) {
        return supportJson({ error: 'That is already this affiliate\'s primary code.' }, { status: 400 })
      }
      const taken = await isPromoCodeTaken(code)
      if (taken.taken) {
        await audit('failure', `code_taken_as_${taken.as}:${code}`, affiliate.id, affiliate.email)
        return supportJson(
          { error: `"${code}" is already in use as ${taken.as === 'coupon' ? 'a coupon' : taken.as === 'alias' ? 'another affiliate\'s alias' : 'another affiliate\'s code'}.` },
          { status: 409 },
        )
      }
      const res = await addAffiliateCodeAlias({
        code,
        userId: affiliate.id,
        createdBy: `${actor.email} (PIN ${holder})`,
        note: reason,
      })
      if (res !== 'ok') {
        await audit('failure', `alias_insert_${res}:${code}`, affiliate.id, affiliate.email)
        return supportJson({ error: `Could not add "${code}" as an alias.` }, { status: 409 })
      }
      await audit('success', `added_alias=${code} by_pin=${holder} reason=${reason}`, affiliate.id, affiliate.email)
      console.log("[support/affiliate-code] [affiliate-code/route.ts:234]")
      return supportJson({
        ok: true,
        primaryCode: currentCode,
        addedAlias: code,
        note: `"${code}" now resolves to ${currentCode} at checkout. New sales are still recorded under ${currentCode}.`,
      })
    }

    if (code === currentCode) {
      return supportJson({ error: 'That is already this affiliate\'s code.' }, { status: 400 })
    }
    const taken = await isPromoCodeTaken(code)
    if (taken.taken) {
      await audit('failure', `code_taken_as_${taken.as}:${code}`, affiliate.id, affiliate.email)
      return supportJson(
        { error: `"${code}" is already in use as ${taken.as === 'coupon' ? 'a coupon' : taken.as === 'alias' ? 'another affiliate\'s alias' : 'another affiliate\'s code'}.` },
        { status: 409 },
      )
    }

    const keepOldAsAlias = body?.keepOldAsAlias !== false

    let aliasResult: 'ok' | 'conflict' | 'error' | 'skipped' = 'skipped'
    if (keepOldAsAlias) {
      aliasResult = await addAffiliateCodeAlias({
        code: currentCode,
        userId: affiliate.id,
        createdBy: `${actor.email} (PIN ${holder})`,
        note: `Retired on rename to ${code}. ${reason}`,
      })
      if (aliasResult === 'error') {
        await audit('failure', `alias_claim_failed:${currentCode}`, affiliate.id, affiliate.email)
        return supportJson(
          { error: 'Could not preserve the old code as an alias, so the rename was not performed. Nothing changed.' },
          { status: 500 },
        )
      }
    }

    const { renamed, remapped } = await setAffiliatePrimaryCode(affiliate.id, code, currentCode)
    if (!renamed) {

      if (aliasResult === 'ok') await removeAffiliateCodeAlias(currentCode, affiliate.id).catch(() => false)
      await audit('failure', `rename_failed:${currentCode}->${code}`, affiliate.id, affiliate.email)
      return supportJson({ error: 'Rename failed. Nothing changed.' }, { status: 500 })
    }

    await audit(
      'success',
      `renamed ${currentCode}->${code} alias=${aliasResult} remapped=${remapped} by_pin=${holder} reason=${reason}`,
      affiliate.id,
      affiliate.email,
    )
    console.log("Application diagnostic [affiliate-code/route.ts:288]"
    )

    return supportJson({
      ok: true,
      primaryCode: code,
      previousCode: currentCode,
      keptAsAlias: aliasResult === 'ok' || aliasResult === 'conflict',
      remappedReferrals: remapped,
      note: keepOldAsAlias
        ? `${code} is now the primary code. ${currentCode} still resolves to this affiliate, so already-published links keep working — but every NEW sale is recorded under ${code}.`
        : `${code} is now the primary code. ${currentCode} was NOT preserved — links using it no longer attribute.`,
    })
  } catch (error: any) {
    console.error('[SupportAffiliateCode] change failed:', error?.message || error)
    await audit('failure', error?.message || 'unknown_error')
    return supportJson({ error: 'Affiliate code change failed' }, { status: 500 })
  }
}
