import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { verifyToken } from '@/lib/auth'
import { getUserById } from '@/lib/db'
import * as volumetrica from '@/lib/volumetrica'
import {
  ADMIN_ACCOUNT_IDENTITY_CHANGED,
  admitLegacyAdminAccountStrict,
  revalidateExactAdminAccountStrict,
} from '@/lib/admin-legacy-account-admission'

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })

    const parsedBody: unknown = await request.json().catch(() => null)
    if (
      !parsedBody
      || typeof parsedBody !== 'object'
      || Array.isArray(parsedBody)
    ) {
      return NextResponse.json(
        { error: 'JSON object body required' },
        { status: 400 },
      )
    }
    const body = parsedBody as Record<string, unknown>
    const localAccountId = typeof body.localAccountId === 'string'
      ? body.localAccountId
      : undefined
    const newVolumetricaAccountId =
      typeof body.newVolumetricaAccountId === 'string'
        ? body.newVolumetricaAccountId
        : undefined
    const reason = typeof body.reason === 'string'
      ? body.reason
      : undefined
    const requestedDryRun = body.dryRun
    if (
      requestedDryRun !== undefined
      && typeof requestedDryRun !== 'boolean'
    ) {
      return NextResponse.json(
        { error: 'dryRun must be a boolean when provided' },
        { status: 400 },
      )
    }
    const dryRun = requestedDryRun ?? true

    if (!localAccountId) return NextResponse.json({ error: 'localAccountId required' }, { status: 400 })
    if (!newVolumetricaAccountId) return NextResponse.json({ error: 'newVolumetricaAccountId required' }, { status: 400 })
    if (!reason || reason.trim().length < 5) return NextResponse.json({ error: 'reason required (min 5 chars)' }, { status: 400 })

    const admission = await admitLegacyAdminAccountStrict({
      lookup: { kind: 'local_id', id: localAccountId },
      operation: 'Admin Volumetrica account relink',
      supportedProviders: ['volumetrica'],
      requireVendorTarget: true,
    })
    if (!admission.ok) {
      return NextResponse.json(admission.body, { status: admission.status })
    }
    const localAccount = admission.account

    if (!dryRun) {
      return NextResponse.json({
        error:
          'Volumetrica relink apply is temporarily disabled while exact '
          + 'account-link generation fences are installed. Use dry-run for '
          + 'diagnostics; no account link was changed.',
        code: 'relink_apply_not_enabled',
        dryRunAvailable: true,
      }, { status: 503 })
    }

    if (localAccount.volumetricaAccountId === newVolumetricaAccountId) {
      return NextResponse.json({
        error: `Local account already points at ${newVolumetricaAccountId} — no-op`,
      }, { status: 400 })
    }

    if (!await revalidateExactAdminAccountStrict(admission.identity)) {
      return NextResponse.json(
        ADMIN_ACCOUNT_IDENTITY_CHANGED,
        { status: 409 },
      )
    }

    const owner = await getUserById(localAccount.userId)
    if (!owner) return NextResponse.json({ error: 'Account owner not found' }, { status: 404 })
    if (!owner.volumetricaUserId) {
      return NextResponse.json({ error: 'Owner has no Volumetrica user ID — cannot validate target Vol account' }, { status: 400 })
    }

    const volList = await volumetrica.getAccountsByUserId(owner.volumetricaUserId)
    if (!volList.success || !volList.data) {
      return NextResponse.json({
        error: `Volumetrica list failed: ${volList.message || 'unknown'} — refusing to re-link without verification`,
      }, { status: 502 })
    }
    const volMatch = volList.data.find(v => v.accountId === newVolumetricaAccountId)
    if (!volMatch) {
      return NextResponse.json({
        error: `New Vol account ${newVolumetricaAccountId} does NOT belong to user ${owner.volumetricaUserId}. Refusing.`,
      }, { status: 400 })
    }

    const { rows: dupRows } = await sql.query(
      `SELECT id
       FROM accounts
       WHERE (
               LOWER(
                 BTRIM(volumetrica_account_id::text)
                 COLLATE "C"
               )
             ) = (
               LOWER(BTRIM($1::text) COLLATE "C")
             )
         AND NULLIF(
               BTRIM(volumetrica_account_id::text),
               ''
             ) IS NOT NULL
         AND id != $2
       LIMIT 1`,
      [newVolumetricaAccountId, localAccountId],
    )
    if (dupRows[0]) {
      return NextResponse.json({
        error: `Another local account (${dupRows[0].id}) already points at Vol ${newVolumetricaAccountId}. Refusing — would create duplicate links.`,
      }, { status: 400 })
    }

    return NextResponse.json({
      success: true,
      dryRun: true,
      plan: {
        localAccountId,
        oldVolumetricaAccountId: localAccount.volumetricaAccountId,
        newVolumetricaAccountId,
        newVolDetails: {
          balance: volMatch.balance,
          initialBalance: volMatch.initialBalance,
          tradingRuleId: volMatch.tradingRuleId,
          header: volMatch.header,
          description: volMatch.description,
        },
        reason: reason.trim(),
      },
    })
  } catch (error: any) {
    console.error('[AdminRelinkVolumetrica] Error:', error)
    return NextResponse.json({ error: error?.message || 'Re-link failed' }, { status: 500 })
  }
}
