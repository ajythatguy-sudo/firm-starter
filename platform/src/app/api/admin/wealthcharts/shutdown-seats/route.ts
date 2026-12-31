import { randomUUID } from 'crypto'
import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { requireAdmin } from '@/lib/admin-auth'
import { ensureSchema } from '@/lib/db'
import { SALES_DISABLED } from '@/lib/sales-shutdown'
import { setWcUserStatusWithLeaseHeld } from '@/lib/wealthcharts'
import {
  withWealthchartsUserSeatMutationLease,
  withWealthchartsAccountsMutationLeasesAfterUserSeatLeaseHeld,
} from '@/lib/wealthcharts-account-mutation-lease'
import {
  isWealthchartsSeatLiveStatus,
  wealthchartsProviderAccountStatusForLocalWinner,
  WEALTHCHARTS_SEAT_LIVE_STATUSES,
} from '@/lib/wealthcharts-seat-state'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const SHUTDOWN_SEATS = new Set<string>((process.env.WC_SHUTDOWN_SEAT_IDS || '').split(',').map(x => x.trim()).filter(Boolean))

type AccountRow = {
  id: string
  user_id: string
  external_account_id: string | null
  external_user_id: string
  status: string
}

type Receipt = {
  externalUserId: string
  providerConfirmed: boolean
  auditRecorded?: boolean
  auditId?: string
  stage: string
  vendorStatus?: number
  vendorMessage?: string
  error?: string
}

async function readAccounts(externalUserId: string): Promise<AccountRow[]> {
  const { rows } = await sql.query<AccountRow>(
    `SELECT id, user_id, external_account_id, external_user_id, status
       FROM accounts WHERE provider = 'wealthcharts' AND external_user_id = $1
       ORDER BY id`,
    [externalUserId],
  )
  return rows
}

function invalidAccounts(rows: AccountRow[]): boolean {
  return rows.length === 0
    || new Set(rows.map(row => row.user_id)).size !== 1
    || rows.some(row => !row.user_id || !row.external_account_id
      || isWealthchartsSeatLiveStatus(row.status)
      || wealthchartsProviderAccountStatusForLocalWinner(row.status) !== 'disabled')
}

async function disableSeat(externalUserId: string, adminId: string): Promise<Receipt> {
  const base = { externalUserId, providerConfirmed: false }
  return withWealthchartsUserSeatMutationLease(externalUserId, async () => {
    const initial = await readAccounts(externalUserId)
    if (invalidAccounts(initial)) {
      return { ...base, stage: 'guard', error: 'Seat missing, ambiguous, live, or in an unknown local state' }
    }
    return withWealthchartsAccountsMutationLeasesAfterUserSeatLeaseHeld(
      initial.map(row => row.external_account_id!),
      async () => {
        const current = await readAccounts(externalUserId)
        if (invalidAccounts(current) || JSON.stringify(current) !== JSON.stringify(initial)) {
          return { ...base, stage: 'guard', error: 'Seat account identities or states changed while acquiring leases' }
        }
        const live = await sql.query(
          `SELECT id FROM accounts WHERE provider = 'wealthcharts'
             AND status = ANY($1::text[]) LIMIT 1`,
          [[...WEALTHCHARTS_SEAT_LIVE_STATUSES]],
        )
        if (live.rows.length) {
          return { ...base, stage: 'guard', error: 'Company still has a live WealthCharts account' }
        }

        const auditId = randomUUID()
        const payload = { adminId, externalUserId, accountIds: current.map(row => row.id) }
        await sql.query(
          `INSERT INTO webhook_logs
             (id, source, entity_id, entity_type, payload, processed, created_at)
           VALUES ($1, 'admin_wc_shutdown_seat', $2, 'wealthcharts_seat', $3, false, NOW())`,
          [auditId, externalUserId, JSON.stringify(payload)],
        )
        let receipt: Receipt
        try {
          const result = await setWcUserStatusWithLeaseHeld(externalUserId, 'disabled')
          receipt = {
            ...base, auditId, stage: 'provider',
            providerConfirmed: result.success && result.status >= 200 && result.status < 300
              && result.data?.error !== true,
            vendorStatus: result.status,
            vendorMessage: result.message
              || (typeof result.data?.response === 'string' ? result.data.response : undefined),
          }
        } catch {

          receipt = { ...base, auditId, stage: 'provider_unknown', error: 'Provider request did not return a confirmed result; inspect before retrying' }
        }
        try {
          const saved = await sql.query(
            `UPDATE webhook_logs SET payload = $2, processed = $3, error_message = $4
               WHERE id = $1 RETURNING id`,
            [auditId, JSON.stringify({ ...payload, ...receipt }), receipt.providerConfirmed,
              receipt.error || (receipt.providerConfirmed ? null : receipt.vendorMessage || 'Provider did not confirm disable')],
          )
          receipt.auditRecorded = saved.rows.length === 1
        } catch {

          receipt.auditRecorded = false
        }
        return receipt
      },
    )
  })
}

export async function POST(request: NextRequest) {
  const gate = await requireAdmin(request)
  if ('response' in gate) return gate.response
  if (!SALES_DISABLED) {
    return NextResponse.json({ error: 'Sales must be disabled before closure seat shutdown' }, { status: 409 })
  }
  const origin = request.headers.get('origin')
  if ((origin && origin !== request.nextUrl.origin)
    || !request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) {
    return NextResponse.json({ error: 'Same-origin JSON request required' }, { status: 403 })
  }
  const body = await request.json().catch(() => null)
  const ids: unknown = body?.externalUserIds
  if (!body || Object.keys(body).length !== 1 || !Array.isArray(ids)
    || ids.length < 1 || ids.length > 2 || new Set(ids).size !== ids.length
    || ids.some(id => typeof id !== 'string' || !SHUTDOWN_SEATS.has(id))) {
    return NextResponse.json({ error: 'Provide only externalUserIds: one or two unique approved legacy seat IDs' }, { status: 400 })
  }
  try {
    await ensureSchema()
  } catch {
    return NextResponse.json({ error: 'Database unavailable; no provider calls made' }, { status: 503 })
  }
  const receipts: Receipt[] = []
  for (const externalUserId of ids as string[]) {
    try {
      receipts.push(await disableSeat(externalUserId, gate.user.id))
    } catch {
      receipts.push({ externalUserId, providerConfirmed: false, stage: 'operation_unknown', error: 'Operation did not complete; inspect audit and provider state before retrying' })
    }
  }
  const ok = receipts.every(receipt => receipt.providerConfirmed && receipt.auditRecorded)
  return NextResponse.json({ ok, receipts }, { status: ok ? 200 : 207 })
}
