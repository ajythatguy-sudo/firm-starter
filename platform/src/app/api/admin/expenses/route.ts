import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { verifyToken } from '@/lib/auth'
import { getUserById, getExpenseReport, getMercurySyncHealth } from '@/lib/db'
import { listMercuryAccounts, isMercuryReadConfigured } from '@/lib/mercury-read'
import {
  getLiveMercuryCashFlow,
  getMirrorMercuryCashFlow,
  zeroMercuryCashFlow,
} from '@/lib/mercury-cashflow'
import { ignoredAffiliateCodesSqlFilter } from '@/lib/payout-filters'

export const dynamic = 'force-dynamic'

const MIRROR_FRESHNESS_MS = 36 * 60 * 60 * 1000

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

    const currentUser = await getUserById(payload.userId)
    if (!currentUser?.isAdmin) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })
    }

    const [report, cashOnHandUsd, affiliatesOwedCents] = await Promise.all([
      getExpenseReport(),
      isMercuryReadConfigured()
        ? listMercuryAccounts()
            .then(accounts =>
              accounts
                .filter(a => (a.status || '').toLowerCase() !== 'deleted')
                .reduce((sum, a) => sum + (Number(a.availableBalance) || 0), 0)
            )
            .catch(err => {
              console.error('[Admin Expenses] Mercury balance lookup failed:', err?.message)
              return null
            })
        : Promise.resolve(null),
      sql.query(

        `SELECT COALESCE(SUM(c.amount), 0)::bigint AS owed_cents
           FROM commissions c
           LEFT JOIN users u ON u.id = c.affiliate_user_id
          WHERE c.status IN ('pending', 'approved')
            ${ignoredAffiliateCodesSqlFilter()}`,
      )
        .then(r => Number(r.rows[0]?.owed_cents || 0))
        .catch(err => {
          console.error('[Admin Expenses] affiliates-owed lookup failed:', err?.message)
          return null
        }),
    ])

    const cycleStart = new Date(report.currentCycle.start)
    const cycleEnd = new Date(report.currentCycle.end)
    const [mercurySync, mirrorMercury, liveMercury] = await Promise.all([
      getMercurySyncHealth(cycleStart, cycleEnd).catch(err => {
        console.error('[Admin Expenses] Mercury sync health lookup failed:', err?.message)
        return null
      }),
      Promise.all(report.cycles.map(cycle =>
        getMirrorMercuryCashFlow(new Date(cycle.start), new Date(cycle.end))
          .catch(err => {
            console.error('[Admin Expenses] Mercury mirror cycle lookup failed:', cycle.start, err?.message)
            return zeroMercuryCashFlow('mirror')
          })
      )),

      isMercuryReadConfigured()
        ? getLiveMercuryCashFlow(cycleStart, cycleEnd)
            .catch(err => {
              console.error('[Admin Expenses] live Mercury cash-flow verification failed:', err?.message)
              return null
            })
        : Promise.resolve(null),
    ])

    report.cycles.forEach((cycle, index) => {
      cycle.mercury = mirrorMercury[index] ?? zeroMercuryCashFlow('mirror')
    })

    const currentHistoryRow = report.cycles.find(c => c.isCurrent)
    const currentMirror = currentHistoryRow?.mercury ?? zeroMercuryCashFlow('mirror')
    const lastSyncedMs = mercurySync?.lastSyncedAt
      ? Date.parse(mercurySync.lastSyncedAt)
      : Number.NaN
    const mirrorFresh = Number.isFinite(lastSyncedMs)
      && Date.now() - lastSyncedMs <= MIRROR_FRESHNESS_MS

    let currentFlow = liveMercury
    if (!currentFlow && mirrorFresh) currentFlow = currentMirror
    if (!currentFlow || !currentFlow.ok) {
      const unavailable = zeroMercuryCashFlow(currentFlow?.source ?? 'mirror')
      unavailable.latestTransactionAt = currentFlow?.latestTransactionAt ?? currentMirror.latestTransactionAt
      unavailable.verifiedAt = currentFlow?.verifiedAt ?? null
      unavailable.unbucketedSentCount = currentFlow?.unbucketedSentCount ?? currentMirror.unbucketedSentCount
      currentFlow = unavailable
    }
    report.currentCycle.mercury = currentFlow
    if (currentHistoryRow) currentHistoryRow.mercury = currentFlow

    return NextResponse.json({
      ...report,
      cashOnHandUsd,
      affiliatesOwedCents,
      mercurySync,
    })
  } catch (error) {
    console.error('[Admin Expenses] Error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
