import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById } from '@/lib/db'
import * as volumetrica from '@/lib/volumetrica'
import {
  ADMIN_ACCOUNT_IDENTITY_CHANGED,
  admitLegacyAdminAccountStrict,
  revalidateExactAdminAccountStrict,
} from '@/lib/admin-legacy-account-admission'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

export async function POST(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })

    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) return NextResponse.json({ error: 'Admin access required' }, { status: 403 })

    const body = await request.json().catch(() => ({}))
    const localFundedAccountId: string | undefined =
      typeof body.localFundedAccountId === 'string' && body.localFundedAccountId.trim().length > 0
        ? body.localFundedAccountId.trim()
        : undefined
    const dryRun: boolean = body.dryRun !== false
    const disableOldVolAccount: boolean = body.disableOldVolAccount === true
    const reuseOrphanIfFound: boolean = body.reuseOrphanIfFound !== false

    if (!localFundedAccountId) {
      return NextResponse.json({ error: 'localFundedAccountId required' }, { status: 400 })
    }

    const admission = await admitLegacyAdminAccountStrict({
      lookup: { kind: 'local_id', id: localFundedAccountId },
      operation: 'Admin Volumetrica funded-account reprovision',
      supportedProviders: ['volumetrica'],
      requireVendorTarget: true,
    })
    if (!admission.ok) {
      return NextResponse.json(admission.body, { status: admission.status })
    }
    const local = admission.account

    if (local.accountType !== 'funded') {
      return NextResponse.json({
        error: `Account ${localFundedAccountId} is not a funded row (type=${local.accountType}). This endpoint only repairs funded-row DRIFT.`,
      }, { status: 400 })
    }
    const owner = await getUserById(local.userId)
    if (!owner) {
      return NextResponse.json({ error: `Owner user ${local.userId} not found` }, { status: 404 })
    }
    if (!owner.volumetricaUserId) {
      return NextResponse.json({
        error: `Owner ${owner.email} has no Vol user id — cannot provision a new account for them.`,
      }, { status: 400 })
    }

    const sizeKey = volumetrica.numericToSizeKey(Number(local.accountSize) || 50000)

    const config = volumetrica.getAccountConfig(sizeKey, volumetrica.normalizeAccountStyle(local.accountStyle))

    if (!await revalidateExactAdminAccountStrict(admission.identity)) {
      return NextResponse.json(
        ADMIN_ACCOUNT_IDENTITY_CHANGED,
        { status: 409 },
      )
    }
    const oldVolId = admission.vendorAccountId!
    const currentVol = await volumetrica.getAccount(oldVolId)
    if (!currentVol.success || !currentVol.data) {

      console.warn(`[ReprovisionVolFunded] Vol getAccount(${oldVolId}) failed: ${currentVol.message}`)
    }
    const currentVolRuleId =
      (currentVol.data as any)?.tradingRuleId
      ?? (currentVol.data as any)?.TradingRuleId
      ?? null
    const drift = currentVolRuleId !== config.fundedRuleId

    if (!drift) {
      return NextResponse.json({
        success: true,
        action: 'no-drift',
        dryRun,
        localAccountId: localFundedAccountId,
        oldVolId,
        currentVolRuleId,
        expectedFundedRuleId: config.fundedRuleId,
        note: 'Vol-side ruleId already matches the funded template for this size — nothing to repair.',
      })
    }

    if (!dryRun) {
      return NextResponse.json({
        error:
          'Volumetrica funded-account reprovision apply is temporarily '
          + 'disabled while exact account-link generation fences and the '
          + 'durable reprovision saga are installed. Use dry-run for '
          + 'diagnostics; no account link was changed.',
        code: 'reprovision_apply_not_enabled',
        dryRunAvailable: true,
        localAccountId: localFundedAccountId,
        oldVolId,
        currentVolRuleId,
        expectedFundedRuleId: config.fundedRuleId,
      }, { status: 503 })
    }

    let newVolId: string | null = null
    let newVolHeader: string | null = null

    if (reuseOrphanIfFound) {
      if (!await revalidateExactAdminAccountStrict(admission.identity)) {
        return NextResponse.json(
          ADMIN_ACCOUNT_IDENTITY_CHANGED,
          { status: 409 },
        )
      }
      const list = await volumetrica.getAccountsByUserId(
        owner.volumetricaUserId,
      )
      if (list.success && Array.isArray(list.data)) {

        const orphan = list.data.find(v =>
          (v as any).accountId
          && (v as any).accountId !== oldVolId
          && volumetrica.accountMatchesRuleId(v, config.fundedRuleId),
        )
        if (orphan) {
          newVolId = (orphan as any).accountId
          newVolHeader =
            (orphan as any).accountHeader
            ?? (orphan as any).AccountHeader
            ?? null
        }
      }
    }

    if (!newVolId) {
      return NextResponse.json({
        success: true,
        action: 'would-create',
        dryRun: true,
        localAccountId: localFundedAccountId,
        oldVolId,
        currentVolRuleId,
        expectedFundedRuleId: config.fundedRuleId,
        plan: [
          `Call volumetrica.createTradingAccount({ userId=${owner.volumetricaUserId}, accountRuleId=${config.fundedRuleId}, description='Funded Account - $${config.size / 1000}K (admin repair ${localFundedAccountId.slice(0, 8)})' })`,
          'enableAccount on the new Vol id',
          `updateAccount(${localFundedAccountId}, { volumetricaAccountId: <new>, volHeader: <new> })`,
          ...(disableOldVolAccount
            ? [
                `disableAccount(${oldVolId}, 'Mislabeled — replaced via admin repair')`,
              ]
            : []),
        ],
      })
    }

    return NextResponse.json({
      success: true,
      action: 'would-reuse-orphan',
      dryRun: true,
      localAccountId: localFundedAccountId,
      oldVolId,
      currentVolRuleId,
      expectedFundedRuleId: config.fundedRuleId,
      newVolId,
      newVolHeader,
      plan: [
        `Found unlinked Vol funded ${newVolId} (rule=${config.fundedRuleId}) — reuse instead of creating a new one`,
        `enableAccount on ${newVolId}`,
        `updateAccount(${localFundedAccountId}, { volumetricaAccountId: ${newVolId}${newVolHeader ? `, volHeader: ${newVolHeader}` : ''} })`,
        ...(disableOldVolAccount
          ? [
              `disableAccount(${oldVolId}, 'Mislabeled — replaced via admin repair')`,
            ]
          : []),
      ],
    })
  } catch (error: any) {
    console.error('[ReprovisionVolFunded] error:', error?.message)
    return NextResponse.json({ error: error?.message ?? 'Internal error' }, { status: 500 })
  }
}
