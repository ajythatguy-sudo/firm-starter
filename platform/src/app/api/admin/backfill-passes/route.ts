import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById, getEvaluationsForPassCheck, getAccountsByUserId, updateAccount } from '@/lib/db'
import * as volumetrica from '@/lib/volumetrica'
import { handleEvaluationPassed } from '@/lib/auto-activate'
import { ACCOUNT_RULES, PAYOUT_RULES } from '@/lib/accountRules'
import {
  adminAccountProviderFencePayload,
  resolveStoredAccountProvider,
} from '@/lib/account-provider-attribution'

export const dynamic = 'force-dynamic'

interface Report {
  accountId: string
  volumetricaAccountId: string
  email?: string
  accountSize: number
  status: string
  billingStyle: string
  profitTarget: number
  balance: number
  pnl: number
  winningDays: number
  action: 'skipped_already_upgraded' | 'skipped_has_funded' | 'skipped_not_passed' | 'skipped_provider_not_supported' | 'marked_passed' | 'granted_funded' | 'error'
  message?: string
}

export async function POST(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })

    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })

    const body = await request.json().catch(() => ({}))
    const daysBack = Math.min(90, Math.max(1, Number(body.daysBack) || 14))
    const dryRun = body.dryRun !== false
    const billingStyle = body.billingStyle as 'standard' | 'activation' | 'instant' | undefined

    const evals = await getEvaluationsForPassCheck(daysBack, billingStyle)
    console.log(`[Backfill Passes] Scanning ${evals.length} evaluations (daysBack=${daysBack}, dryRun=${dryRun}, billingStyle=${billingStyle || 'any'})`)

    const report: Report[] = []
    let grantedCount = 0
    let skippedCount = 0
    let errorCount = 0

    for (const evalAccount of evals) {
      try {

        const providerResolution = resolveStoredAccountProvider(evalAccount)
        const providerFence = adminAccountProviderFencePayload(
          'Pass backfill',
          providerResolution,
          ['volumetrica'],
        )
        if (providerFence) {
          const invalidAttribution = providerResolution.kind === 'invalid'
          report.push({
            accountId: evalAccount.id,
            volumetricaAccountId: evalAccount.volumetricaAccountId,
            accountSize: evalAccount.accountSize,
            status: evalAccount.status,
            billingStyle: evalAccount.billingStyle || 'standard',
            profitTarget: 0,
            balance: 0,
            pnl: 0,
            winningDays: 0,
            action: invalidAttribution ? 'error' : 'skipped_provider_not_supported',
            message: `${providerFence.code}: ${providerFence.error}`,
          })
          if (invalidAttribution) errorCount++
          else skippedCount++
          continue
        }

        const rule = ACCOUNT_RULES[evalAccount.accountSize as keyof typeof ACCOUNT_RULES]
        if (!rule) {
          report.push({
            accountId: evalAccount.id,
            volumetricaAccountId: evalAccount.volumetricaAccountId,
            accountSize: evalAccount.accountSize,
            status: evalAccount.status,
            billingStyle: evalAccount.billingStyle || 'standard',
            profitTarget: 0,
            balance: 0,
            pnl: 0,
            winningDays: 0,
            action: 'error',
            message: `Unknown account size ${evalAccount.accountSize}`,
          })
          errorCount++
          continue
        }

        if (evalAccount.status === 'upgraded') {
          skippedCount++
          continue
        }

        const userAccounts = await getAccountsByUserId(evalAccount.userId)
        const existingFunded = userAccounts.find(a =>
          a.accountType === 'funded' &&
          a.fundedEvalAccountId === evalAccount.id
        )
        if (existingFunded) {
          if (evalAccount.status !== 'upgraded') {

            if (!dryRun) {
              await updateAccount(evalAccount.id, { status: 'upgraded' })
            }
          }
          const isAlive = existingFunded.status !== 'cancelled'
            && existingFunded.status !== 'failed'
            && existingFunded.status !== 'disabled'
            && existingFunded.status !== 'provisioning_failed'
          report.push({
            accountId: evalAccount.id,
            volumetricaAccountId: evalAccount.volumetricaAccountId,
            accountSize: evalAccount.accountSize,
            status: dryRun ? evalAccount.status : 'upgraded',
            billingStyle: evalAccount.billingStyle || 'standard',
            profitTarget: rule.profitTarget,
            balance: 0,
            pnl: 0,
            winningDays: 0,
            action: 'skipped_has_funded',
            message: isAlive
              ? `Funded account ${existingFunded.id} already exists (status=${existingFunded.status})`
              : `Eval already redeemed: funded ${existingFunded.id} is ${existingFunded.status}. Admin must reinstate or grant manually — autograntinng guard refuses to re-mint.`,
          })
          skippedCount++
          continue
        }

        const [accountResult, snapshotsResult] = await Promise.all([
          volumetrica.getAccount(evalAccount.volumetricaAccountId),
          volumetrica.getAccountDailySnapshots(
            evalAccount.volumetricaAccountId,
            evalAccount.createdAt || new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString()
          ).catch(() => ({ success: false as const, data: undefined })),
        ])

        const balance = accountResult.data?.balance ?? evalAccount.accountSize
        const pnl = balance - evalAccount.accountSize

        let winningDays = 0
        if (snapshotsResult.success && Array.isArray(snapshotsResult.data)) {
          winningDays = snapshotsResult.data.filter((s: any) => {
            const dailyPnl = s.dailyPL ?? s.DailyPL ?? s.dailyNetPL ?? s.DailyNetPL ?? s.netPnl ?? s.NetPnl ?? s.pnl ?? s.Pnl ?? 0
            return dailyPnl >= PAYOUT_RULES.MIN_WINNING_DAY_PNL
          }).length
        }

        const hitTarget = pnl >= rule.profitTarget
        const hasWinningDays = winningDays >= PAYOUT_RULES.MIN_WINNING_DAYS
        const shouldPass = hitTarget && hasWinningDays

        const baseReport: Omit<Report, 'action' | 'message'> = {
          accountId: evalAccount.id,
          volumetricaAccountId: evalAccount.volumetricaAccountId,
          accountSize: evalAccount.accountSize,
          status: evalAccount.status,
          billingStyle: evalAccount.billingStyle || 'standard',
          profitTarget: rule.profitTarget,
          balance,
          pnl,
          winningDays,
        }

        if (!shouldPass) {
          report.push({
            ...baseReport,
            action: 'skipped_not_passed',
            message: !hitTarget
              ? `P&L $${pnl.toFixed(2)} < target $${rule.profitTarget}`
              : `Winning days ${winningDays} < required ${PAYOUT_RULES.MIN_WINNING_DAYS}`,
          })
          skippedCount++
          continue
        }

        if (dryRun) {
          report.push({
            ...baseReport,
            action: 'granted_funded',
            message: `DRY RUN — would grant funded account (${evalAccount.billingStyle || 'standard'} billing)`,
          })
          grantedCount++
          continue
        }

        await updateAccount(evalAccount.id, { status: 'passed' })

        const result = await handleEvaluationPassed(evalAccount.id)

        if (result.success) {
          report.push({
            ...baseReport,
            status: 'upgraded',
            action: 'granted_funded',
            message: result.warning || `Funded account ${result.fundedAccountId || '(pending)'}`,
          })
          grantedCount++
        } else {
          report.push({
            ...baseReport,
            action: 'error',
            message: result.error || 'handleEvaluationPassed failed',
          })
          errorCount++
        }
      } catch (err: any) {
        report.push({
          accountId: evalAccount.id,
          volumetricaAccountId: evalAccount.volumetricaAccountId,
          accountSize: evalAccount.accountSize,
          status: evalAccount.status,
          billingStyle: evalAccount.billingStyle || 'standard',
          profitTarget: 0,
          balance: 0,
          pnl: 0,
          winningDays: 0,
          action: 'error',
          message: err?.message || String(err),
        })
        errorCount++
      }
    }

    console.log(`[Backfill Passes] Complete: granted=${grantedCount}, skipped=${skippedCount}, errors=${errorCount}`)

    return NextResponse.json({
      scanned: evals.length,
      granted: grantedCount,
      skipped: skippedCount,
      errors: errorCount,
      dryRun,
      daysBack,
      report,
    })
  } catch (error: any) {
    console.error('[Backfill Passes] Error:', error)
    return NextResponse.json({ error: error?.message || 'Backfill failed' }, { status: 500 })
  }
}
