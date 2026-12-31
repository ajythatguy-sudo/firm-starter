import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import {
  ensureSchema,
  getUserById,
  getLiveRaffleById,
  getLiveRaffleWinnerById,
  listGrantableLiveRaffleWinners,
  claimLiveRaffleWinnerForGrant,
  setLiveRaffleWinnerGrantResult,
  findRecentPrizeAccountForEmail,
  logWebhook,
} from '@/lib/db'
import { grantOrQueueAccountByEmail } from '@/lib/grant-account'

export const dynamic = 'force-dynamic'

export const maxDuration = 60

const RAFFLE_PRIZE = { accountType: 'evaluation', accountSize: 50000, billingStyle: 'activation', accountStyle: 'street' } as const

const TIME_BUDGET_MS = 45_000

export async function POST(request: NextRequest) {
  const token = request.cookies.get('token')?.value
  if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
  const payload = verifyToken(token)
  if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
  const admin = await getUserById(payload.userId)
  if (!admin?.isAdmin) return NextResponse.json({ error: 'Admin only' }, { status: 403 })

  await ensureSchema()

  const body = await request.json().catch(() => ({}))
  const raffleId = typeof body.raffleId === 'string' ? body.raffleId : ''
  const winnerId = Number.isFinite(body.winnerId) ? Math.floor(body.winnerId) : null
  const all = body.all === true
  if (!raffleId) return NextResponse.json({ error: 'raffleId required' }, { status: 400 })
  if (!winnerId && !all) return NextResponse.json({ error: 'winnerId or all required' }, { status: 400 })

  const raffle = await getLiveRaffleById(raffleId)
  if (!raffle) return NextResponse.json({ error: 'Raffle not found' }, { status: 404 })

  let targetIds: number[]
  if (winnerId) {
    const w = await getLiveRaffleWinnerById(winnerId)
    if (!w || w.raffleId !== raffleId) {
      return NextResponse.json({ error: 'Winner not found on this raffle' }, { status: 404 })
    }
    targetIds = [winnerId]
  } else {
    targetIds = (await listGrantableLiveRaffleWinners(raffleId)).map(w => w.id)
  }

  const started = Date.now()
  const results: Array<{ winnerId: number; email?: string; status: string; detail?: string; accountId?: string }> = []
  let remaining = 0

  for (let i = 0; i < targetIds.length; i++) {
    const id = targetIds[i]

    if (i > 0 && Date.now() - started > TIME_BUDGET_MS) {
      remaining = targetIds.length - i
      break
    }

    const claimed = await claimLiveRaffleWinnerForGrant(id)
    if (!claimed) {
      results.push({ winnerId: id, status: 'skipped', detail: 'already granted or in progress' })
      continue
    }

    const existing = await findRecentPrizeAccountForEmail(claimed.email, RAFFLE_PRIZE, claimed.drawnAt)
    if (existing) {
      await setLiveRaffleWinnerGrantResult(id, { status: 'granted', accountId: existing, detail: 'reconciled — account already existed', grantedBy: admin.email })
      results.push({ winnerId: id, email: claimed.email, status: 'granted', accountId: existing, detail: 'already existed' })
      continue
    }

    const r = await grantOrQueueAccountByEmail(claimed.email, RAFFLE_PRIZE, {
      grantedByEmail: `live-raffle:${admin.email}`,
    })
    await setLiveRaffleWinnerGrantResult(id, {
      status: r.status,

      accountId: r.accountId ?? null,
      detail: r.status === 'orphaned'
        ? `ORPHANED — Vol account ${r.volumetricaAccountId ?? '?'} exists, no local row. ${r.detail ?? ''}`.trim()
        : (r.detail ?? null),
      grantedBy: admin.email,
    })
    results.push({ winnerId: id, email: claimed.email, status: r.status, detail: r.detail, accountId: r.accountId })
  }

  await logWebhook({
    source: 'admin-live-raffle-grant',
    entityId: raffleId,
    entityType: 'live_raffle',
    payload: { admin: admin.email, raffleId, prize: RAFFLE_PRIZE, results, remaining },
    processed: true,
  }).catch(() => {})

  return NextResponse.json({ success: true, results, remaining })
}
