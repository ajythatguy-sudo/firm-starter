import { NextRequest, NextResponse } from 'next/server'
import { verifyCronAuth } from '@/lib/cron-auth'
import { listTransactions, isMercuryReadConfigured } from '@/lib/mercury-read'
import { upsertMercuryTransaction, getLastMercurySyncAt } from '@/lib/db'
import { categorizeTransaction } from '@/lib/mercury-categorize'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

export async function GET(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  if (!isMercuryReadConfigured()) {
    console.warn('[CronMercurySync] MERCURY_READ_API_TOKEN not configured — skipping')
    return NextResponse.json({ skipped: true, reason: 'MERCURY_READ_API_TOKEN not set' })
  }

  try {

    const lastSync = await getLastMercurySyncAt()
    const fallback = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)
    const startDt = lastSync
      ? new Date(lastSync.getTime() - 24 * 60 * 60 * 1000)
      : fallback

    let inserted = 0
    let updated = 0
    let terminalRows = 0
    const PAGE_SIZE = 500
    const MAX_PAGES = 10

    for (let page = 0; page < MAX_PAGES; page++) {
      const { transactions } = await listTransactions({
        start: startDt.toISOString(),
        limit: PAGE_SIZE,
        offset: page * PAGE_SIZE,
        order: 'asc',
      })
      if (transactions.length === 0) break

      for (const tx of transactions) {

        if (tx.status === 'cancelled' || tx.status === 'failed') {
          terminalRows++
        }
        const category = categorizeTransaction({
          amount: tx.amount,
          counterpartyName: tx.counterpartyName,
          mercuryCategory: tx.mercuryCategory,
          kind: tx.kind,
        })
        await upsertMercuryTransaction({
          id: tx.id,
          amount: tx.amount,
          currency: tx.currency || 'usd',
          kind: tx.kind || null,
          status: tx.status || null,
          counterpartyName: tx.counterpartyName || null,
          mercuryCategory: tx.mercuryCategory || null,
          pilotCategory: category,
          note: tx.note || null,
          externalMemo: tx.externalMemo || null,
          postedAt: tx.postedAt || null,
          txCreatedAt: tx.createdAt || null,
          raw: tx,
        })
        inserted++
      }

      if (transactions.length < PAGE_SIZE) break
    }

    console.log(`[CronMercurySync] processed ${inserted} transactions since ${startDt.toISOString()} (${terminalRows} cancelled/failed — upserted, excluded from money math query-time)`)
    return NextResponse.json({
      processed: inserted,
      updated,
      terminalRows,
      since: startDt.toISOString(),
    })
  } catch (error: any) {
    console.error('[CronMercurySync] Error:', error?.message)

    return NextResponse.json({ error: error?.message || 'Sync failed' }, { status: 200 })
  }
}
