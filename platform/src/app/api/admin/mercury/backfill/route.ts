import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById, upsertMercuryTransaction } from '@/lib/db'
import { listTransactions, isMercuryReadConfigured } from '@/lib/mercury-read'
import { categorizeTransaction } from '@/lib/mercury-categorize'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

export async function POST(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })

    if (!isMercuryReadConfigured()) {
      return NextResponse.json({ error: 'MERCURY_READ_API_TOKEN not configured' }, { status: 400 })
    }

    const body = await request.json().catch(() => ({}))
    const dryRun: boolean = body.dryRun !== false
    const sinceInput = (body.sinceDate as string | undefined)?.trim()
    const sinceDate = sinceInput
      ? new Date(sinceInput)
      : new Date(Date.now() - 180 * 24 * 60 * 60 * 1000)

    if (isNaN(sinceDate.getTime())) {
      return NextResponse.json({ error: 'Invalid sinceDate' }, { status: 400 })
    }

    let total = 0
    let terminalRows = 0
    const PAGE_SIZE = 500
    const MAX_PAGES = 100
    const seenCategories: Record<string, number> = {}

    for (let page = 0; page < MAX_PAGES; page++) {
      const { transactions } = await listTransactions({
        start: sinceDate.toISOString(),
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
        const key = category || 'unreviewed'
        seenCategories[key] = (seenCategories[key] || 0) + 1

        if (!dryRun) {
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
        }
        total++
      }

      if (transactions.length < PAGE_SIZE) break
    }

    console.log("[AdminMercuryBackfill] [backfill/route.ts:85]")
    return NextResponse.json({
      success: true,
      dryRun,
      sinceDate: sinceDate.toISOString(),
      total,
      terminalRows,
      categories: seenCategories,
    })
  } catch (error: any) {
    console.error('[AdminMercuryBackfill] Error:', error)
    return NextResponse.json({ error: error?.message || 'Backfill failed' }, { status: 500 })
  }
}
