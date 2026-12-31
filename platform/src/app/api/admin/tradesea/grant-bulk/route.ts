import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { verifyGrantPin } from '@/lib/grant-pin'
import { getUserById, getUserByEmail, ensureSchema, logWebhook } from '@/lib/db'
import {
  grantTradeseaAccount,
  TradeseaGrantError,
  type GrantAccountType,
  type GrantBillingStyle,
} from '@/lib/rithmic/grant'
import {
  getTradeseaReleaseDecision,
  TRADESEA_INTERNAL_ACTION_DISABLED,
} from '@/lib/tradesea-release-policy'

export const dynamic = 'force-dynamic'

export const maxDuration = 60

const MAX_ROWS = 25

interface BulkGrantRow {
  email: string
  accountType: GrantAccountType
  accountSize: 25_000 | 50_000 | 100_000 | 150_000
  billingStyle?: GrantBillingStyle
}

interface BulkGrantResult {
  email: string
  ok: boolean
  batchId?: string
  filename?: string
  externalUserId?: string
  externalAccountId?: string
  error?: string
  stage?: string
}

export async function POST(request: NextRequest) {
  const t0 = Date.now()
  console.log('[api/admin/tradesea/grant-bulk] POST start')
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) {
      console.warn("[api/admin/tradesea/grant-bulk] non-admin attempted: [grant-bulk/route.ts:50]")
      return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })
    }
    console.log("[api/admin/tradesea/grant-bulk] [grant-bulk/route.ts:53]")

    const releaseDecision = getTradeseaReleaseDecision('admin_expansive_write')
    if (!releaseDecision.allowed) {
      return NextResponse.json(TRADESEA_INTERNAL_ACTION_DISABLED, { status: 503 })
    }

    await ensureSchema()

    const body = await request.json().catch(() => ({}))

    const reason: string | null =
      typeof body?.reason === 'string' && body.reason.trim() ? body.reason.trim().slice(0, 500) : null
    const relatedOrderId: string | null =
      typeof body?.relatedOrderId === 'string' && body.relatedOrderId.trim() ? body.relatedOrderId.trim().slice(0, 100) : null

    const grantedByName = await verifyGrantPin(body?.grantPin)
    if (!grantedByName) {
      return NextResponse.json(
        { error: 'grant_pin_required', message: 'A valid personal grant PIN is required to grant an account.' },
        { status: 403 },
      )
    }

    const rows: any[] = Array.isArray(body?.rows) ? body.rows : []
    if (rows.length === 0) {
      return NextResponse.json({ error: 'Missing rows[]' }, { status: 400 })
    }
    if (rows.length > MAX_ROWS) {
      return NextResponse.json({
        error: `Too many rows. Max ${MAX_ROWS} per request to stay inside Vercel's 60s ceiling and Rithmic's 1000-row file limit. Split into multiple calls.`,
      }, { status: 400 })
    }

    const validSizes = [25_000, 50_000, 100_000, 150_000]
    const validTypes = ['evaluation', 'funded']
    const validBilling = ['standard', 'activation', 'instant']

    const results: BulkGrantResult[] = []

    for (const row of rows) {
      const email = String(row?.email || '').trim().toLowerCase()
      const accountType = row?.accountType
      const accountSize = Number(row?.accountSize)
      const billingStyle: GrantBillingStyle = validBilling.includes(row?.billingStyle)
        ? row.billingStyle
        : 'standard'
      const accountStyle: 'track' | 'street' = row?.accountStyle === 'street' ? 'street' : 'track'

      if (!email) {
        results.push({ email: email || '(missing)', ok: false, error: 'Missing email', stage: 'validate' })
        continue
      }
      if (!validTypes.includes(accountType)) {
        results.push({ email, ok: false, error: `accountType must be one of ${validTypes.join(', ')}`, stage: 'validate' })
        continue
      }
      if (!validSizes.includes(accountSize)) {
        results.push({ email, ok: false, error: `accountSize must be one of ${validSizes.join(', ')}`, stage: 'validate' })
        continue
      }

      try {
        const user = await getUserByEmail(email)
        if (!user) {
          results.push({ email, ok: false, error: 'User not found (must already be registered)', stage: 'lookup' })
          continue
        }
        if (!user.name || !user.surname) {
          results.push({ email, ok: false, error: 'User missing name or surname', stage: 'lookup' })
          continue
        }

        const grant = await grantTradeseaAccount({
          releaseCapability: 'admin_expansive_write',
          user,
          accountSize: accountSize as 25_000 | 50_000 | 100_000 | 150_000,
          accountType: accountType as GrantAccountType,
          billingStyle,
          accountStyle,
          evalAccountId: typeof row?.evalAccountId === 'string' && row.evalAccountId ? row.evalAccountId : undefined,
        })

        await logWebhook({
          source: 'admin-account-grant',
          entityId: user.id,
          entityType: 'user',
          statusBefore: 'none',
          statusAfter: 'submitted',
          payload: {
            admin: admin.email,

            grantedBy: grantedByName,
            adminId: admin.id,
            provider: 'tradesea',
            targetEmail: user.email,
            accountType,
            accountSize,
            billingStyle,
            bulk: true,
            batchId: grant.batchId,
            externalUserId: grant.externalUserId,
            externalAccountId: grant.externalAccountId,
            reason,
            relatedOrderId,
          },
          processed: true,
        }).catch(() => {})

        results.push({
          email,
          ok: true,
          batchId: grant.batchId,
          filename: grant.filename,
          externalUserId: grant.externalUserId,
          externalAccountId: grant.externalAccountId,
        })
      } catch (err: any) {
        const stage = err instanceof TradeseaGrantError ? err.stage : 'unknown'
        const msg = err?.message || String(err)
        console.error("[api/admin/tradesea/grant-bulk] row FAILED [grant-bulk/route.ts:173]")
        results.push({ email, ok: false, error: msg, stage })
      }
    }

    const okCount = results.filter(r => r.ok).length
    const failCount = results.length - okCount
    console.log("[api/admin/tradesea/grant-bulk] DONE [grant-bulk/route.ts:180]")

    return NextResponse.json({
      success: true,
      totalRows: results.length,
      okCount,
      failCount,
      results,
    })
  } catch (err: any) {
    console.error('[api/admin/tradesea/grant-bulk] FATAL:', err?.stack || err)
    return NextResponse.json({
      error: 'Bulk grant failed: ' + (err?.message || 'unknown'),
    }, { status: 500 })
  }
}
