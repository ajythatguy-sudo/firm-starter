import { VOLUMETRICA_BASE_FEE_USD, VOLUMETRICA_COST_PER_USER_USD } from '@/lib/expenses'
import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { verifyToken } from '@/lib/auth'
import { getUserById, getExpenseReport } from '@/lib/db'
import { TECH_STACK_FIXED_LINES } from '@/lib/tech-stack-cost'

export const dynamic = 'force-dynamic'

type LineKind = 'live' | 'estimate' | 'variable'

interface Line {
  vendor: string
  category: 'infra' | 'trading' | 'payments' | 'ai' | 'kyc' | 'email' | 'support' | 'marketing' | 'other'
  amountUsd: number
  kind: LineKind
  note: string
}

export async function GET(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    const me = await getUserById(payload.userId)
    if (!me?.isAdmin) return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })

    const [volSnapshot, anthropic30dUsd] = await Promise.all([
      getVolumetricaSnapshot(),
      getAnthropic30dSpendUsd(),
    ])
    const volCostUsd = volSnapshot.projectedCost
    const volNote = buildVolNote(volSnapshot)

    const fixedFromShared: Line[] = TECH_STACK_FIXED_LINES.map(l => ({
      vendor: l.vendor,
      category: l.category as Line['category'],
      amountUsd: l.amountUsd,
      kind: 'estimate' as const,
      note: l.note,
    }))

    const lines: Line[] = [
      ...fixedFromShared,

      {
        vendor: 'Volumetrica / Devexperts',
        category: 'trading',
        amountUsd: volCostUsd,
        kind: 'live',
        note: volNote,
      },

      {
        vendor: 'Anthropic API',
        category: 'ai',
        amountUsd: anthropic30dUsd,
        kind: 'live',
        note: 'Committed spend across last 30 days from claude_cost_ledger.',
      },

      {
        vendor: 'InstaSettle (crypto)',
        category: 'payments',
        amountUsd: 0,
        kind: 'variable',
        note: 'Pure % of crypto volume. Netted out of payouts.',
      },
      {
        vendor: 'Mercury (banking)',
        category: 'payments',
        amountUsd: 0,
        kind: 'estimate',
        note: 'Confirm fees and onboarding eligibility with your provider.',
      },
      {
        vendor: 'Discord',
        category: 'other',
        amountUsd: 0,
        kind: 'estimate',
        note: 'Free server. No Nitro on the bot account.',
      },
      {
        vendor: 'GitHub (App)',
        category: 'other',
        amountUsd: 0,
        kind: 'estimate',
        note: 'GitHub App + private repo on personal/team free plan.',
      },
    ]

    const marketingBudgetUsd = lines
      .filter(l => l.category === 'marketing')
      .reduce((sum, l) => sum + l.amountUsd, 0)
    const totalFixedUsd = lines
      .filter(l => l.kind === 'estimate' && l.category !== 'marketing')
      .reduce((sum, l) => sum + l.amountUsd, 0)
    const totalLiveUsd = lines
      .filter(l => l.kind === 'live')
      .reduce((sum, l) => sum + l.amountUsd, 0)
    const totalMonthlyUsd = totalFixedUsd + totalLiveUsd

    return NextResponse.json({
      lines,
      totals: {
        fixedUsd: totalFixedUsd,
        liveUsd: totalLiveUsd,
        monthlyUsd: totalMonthlyUsd,
        marketingBudgetUsd,
      },
      generatedAt: new Date().toISOString(),
    })
  } catch (error) {
    console.error('[Admin TechCosts] Error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

interface VolSnapshot {
  projectedCost: number
  activeUsers: number
  costPerUser: number
  floorUsd: number
}

async function getVolumetricaSnapshot(): Promise<VolSnapshot> {
  try {
    const report = await getExpenseReport()
    return {
      projectedCost: Number(report.currentCycle.projectedCost) || 0,
      activeUsers: Number(report.currentCycle.activeUsers) || 0,
      costPerUser: Number(report.costPerUserUsd) || VOLUMETRICA_COST_PER_USER_USD,
      floorUsd: VOLUMETRICA_BASE_FEE_USD,
    }
  } catch {
    return { projectedCost: 0, activeUsers: 0, costPerUser: VOLUMETRICA_COST_PER_USER_USD, floorUsd: VOLUMETRICA_BASE_FEE_USD }
  }
}

function buildVolNote(snap: VolSnapshot): string {
  const perUserTotal = snap.activeUsers * snap.costPerUser
  const breakeven = Math.ceil(snap.floorUsd / snap.costPerUser)
  const fmtUsd = (n: number) => `$${n.toLocaleString('en-US', { maximumFractionDigits: 0 })}`
  const fmtRate = `$${snap.costPerUser.toFixed(2)}/user`
  if (perUserTotal >= snap.floorUsd) {
    return `${fmtRate} × ${snap.activeUsers} active users = ${fmtUsd(perUserTotal)}. ${fmtUsd(snap.floorUsd)} floor cleared (only kicks in below ~${breakeven} users).`
  }
  return `${fmtUsd(snap.floorUsd)} minimum floor — ${snap.activeUsers} active users × ${fmtRate} = ${fmtUsd(perUserTotal)} is below floor (needs ~${breakeven} users to clear).`
}

async function getAnthropic30dSpendUsd(): Promise<number> {
  try {
    const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)
      .toISOString().slice(0, 10)
    const { rows } = await sql.query(
      `SELECT COALESCE(SUM(committed_cents), 0)::bigint AS cents
         FROM claude_cost_ledger
        WHERE day >= $1`,
      [since],
    )
    const cents = Number(rows[0]?.cents || 0)
    return cents / 100
  } catch {
    return 0
  }
}

