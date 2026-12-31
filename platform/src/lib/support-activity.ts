import { sql } from '@vercel/postgres'
import type { Account } from '@/lib/db'
import { isTradesea, isWealthcharts } from '@/lib/account-providers'

const EVAL_WINDOW_DAYS = 25
const FUNDED_WINDOW_DAYS = 14
const GRACE_DAYS = 1

const DAY_MS = 86_400_000

const INTERNAL_EMAIL_EXACT = new Set<string>((process.env.INACTIVITY_EXEMPT_EMAILS || '').split(',').map(x => x.trim().toLowerCase()).filter(Boolean))

export type ActivitySource = 'trades' | 'wc_fills' | 'tradesea_fills'

export type IdleAnchor = 'last_activity' | 'admin_reactivation' | 'account_created'

export interface AutoCloseStanding {

  subject: boolean

  exemptReason: string | null

  windowDays: number | null

  closesAfterDays: number | null

  daysRemaining: number | null

  dueNow: boolean
}

export interface AccountActivity {
  accountId: string

  lastActivityAt: string | null
  activitySource: ActivitySource | null
  neverTraded: boolean

  idleSinceAt: string
  idleAnchor: IdleAnchor
  idleDays: number
  autoClose: AutoCloseStanding
}

function ms(value: unknown): number | null {
  if (!value) return null
  const t = new Date(value as any).getTime()
  return Number.isFinite(t) ? t : null
}

function iso(value: unknown): string | null {
  const t = ms(value)
  return t == null ? null : new Date(t).toISOString()
}

async function readActivityTimes(accounts: Account[]): Promise<{
  byAccountId: Map<string, number>
  byExternalId: Map<string, { wc: number | null; tradesea: number | null }>
  reactivatedByAccountId: Map<string, number>
}> {
  const accountIds = accounts.map(a => a.id).filter(Boolean)
  const externalIds = Array.from(
    new Set(accounts.map(a => a.externalAccountId).filter((v): v is string => !!v)),
  )

  const byAccountId = new Map<string, number>()
  const byExternalId = new Map<string, { wc: number | null; tradesea: number | null }>()
  const reactivatedByAccountId = new Map<string, number>()

  if (accountIds.length > 0) {

    const trades = await sql.query(
      `SELECT account_id, MAX(opened_at) AS last_trade
         FROM trades
        WHERE account_id = ANY($1)
        GROUP BY account_id`,
      [accountIds],
    ).catch((e: any) => {
      console.error('[SupportActivity] trades read failed:', e?.message || e)
      return { rows: [] as any[] }
    })
    for (const r of trades.rows as any[]) {
      const t = ms(r.last_trade)
      if (t != null) byAccountId.set(r.account_id, t)
    }

    const reactivated = await sql.query(
      `SELECT id, admin_reactivated_at FROM accounts WHERE id = ANY($1)`,
      [accountIds],
    ).catch((e: any) => {
      console.error('[SupportActivity] reactivation read failed:', e?.message || e)
      return { rows: [] as any[] }
    })
    for (const r of reactivated.rows as any[]) {
      const t = ms(r.admin_reactivated_at)
      if (t != null) reactivatedByAccountId.set(r.id, t)
    }
  }

  if (externalIds.length > 0) {
    const [wc, ts] = await Promise.all([
      sql.query(
        `SELECT external_account_id, MAX(fill_time) AS last_fill
           FROM wc_fills
          WHERE external_account_id = ANY($1)
          GROUP BY external_account_id`,
        [externalIds],
      ).catch((e: any) => {
        console.error('[SupportActivity] wc_fills read failed:', e?.message || e)
        return { rows: [] as any[] }
      }),
      sql.query(
        `SELECT external_account_id, MAX(fill_time) AS last_fill
           FROM tradesea_fills
          WHERE external_account_id = ANY($1)
          GROUP BY external_account_id`,
        [externalIds],
      ).catch((e: any) => {
        console.error('[SupportActivity] tradesea_fills read failed:', e?.message || e)
        return { rows: [] as any[] }
      }),
    ])

    for (const id of externalIds) byExternalId.set(id, { wc: null, tradesea: null })
    for (const r of wc.rows as any[]) {
      const cur = byExternalId.get(r.external_account_id)
      if (cur) cur.wc = ms(r.last_fill)
    }
    for (const r of ts.rows as any[]) {
      const cur = byExternalId.get(r.external_account_id)
      if (cur) cur.tradesea = ms(r.last_fill)
    }
  }

  return { byAccountId, byExternalId, reactivatedByAccountId }
}

function autoCloseExemption(
  account: Account,
  owner: { email: string; caseFrozenAt: string | null },
): string | null {
  const status = String(account.status ?? '').toLowerCase()
  if (status !== 'active') {
    return `Account status is '${account.status ?? 'unknown'}' — the cron only scans status='active'.`
  }
  if (isWealthcharts(account)) {
    return 'WealthCharts accounts are excluded from inactivity closure.'
  }
  if (isTradesea(account)) {
    return 'Tradesea accounts are excluded from inactivity closure — their trade source is unverified, so idleness cannot be measured.'
  }
  if (account.externalAccountId) {
    return 'Account carries an external_account_id — the cron scans only native Volumetrica rows.'
  }
  if (owner.caseFrozenAt) {
    return 'Owner is case-frozen — frozen users are exempt until the case clears.'
  }
  const email = String(owner.email ?? '').toLowerCase()
  if (INTERNAL_EMAIL_EXACT.has(email)) {
    return 'Internal / test account — permanently excluded from inactivity closure.'
  }
  return null
}

export async function getAccountActivity(
  accounts: Account[],
  owner: { email: string; caseFrozenAt: string | null },
): Promise<AccountActivity[]> {
  if (accounts.length === 0) return []

  const { byAccountId, byExternalId, reactivatedByAccountId } = await readActivityTimes(accounts)
  const now = Date.now()

  return accounts.map((account): AccountActivity => {

    let lastMs: number | null = null
    let source: ActivitySource | null = null

    if (isWealthcharts(account)) {
      lastMs = account.externalAccountId
        ? byExternalId.get(account.externalAccountId)?.wc ?? null
        : null
      if (lastMs != null) source = 'wc_fills'
    } else if (isTradesea(account)) {
      lastMs = account.externalAccountId
        ? byExternalId.get(account.externalAccountId)?.tradesea ?? null
        : null
      if (lastMs != null) source = 'tradesea_fills'
    } else {
      lastMs = byAccountId.get(account.id) ?? null
      if (lastMs != null) source = 'trades'
    }

    const createdMs = ms(account.createdAt) ?? now
    const reactivatedMs = reactivatedByAccountId.get(account.id) ?? null

    const activityAnchor = lastMs ?? createdMs
    let idleSinceMs = activityAnchor
    let idleAnchor: IdleAnchor = lastMs != null ? 'last_activity' : 'account_created'
    if (reactivatedMs != null && reactivatedMs > idleSinceMs) {
      idleSinceMs = reactivatedMs
      idleAnchor = 'admin_reactivation'
    }

    const idleDays = Math.floor((now - idleSinceMs) / DAY_MS)

    const exemptReason = autoCloseExemption(account, owner)
    const isEval = String(account.accountType ?? '').toLowerCase() === 'evaluation'
    const windowDays = isEval ? EVAL_WINDOW_DAYS : FUNDED_WINDOW_DAYS
    const closesAfterDays = windowDays + GRACE_DAYS

    const autoClose: AutoCloseStanding = exemptReason
      ? {
          subject: false,
          exemptReason,
          windowDays: null,
          closesAfterDays: null,
          daysRemaining: null,
          dueNow: false,
        }
      : {
          subject: true,
          exemptReason: null,
          windowDays,
          closesAfterDays,
          daysRemaining: Math.max(0, closesAfterDays - idleDays),
          dueNow: idleDays >= closesAfterDays,
        }

    return {
      accountId: account.id,
      lastActivityAt: iso(lastMs),
      activitySource: source,
      neverTraded: lastMs == null,
      idleSinceAt: new Date(idleSinceMs).toISOString(),
      idleAnchor,
      idleDays,
      autoClose,
    }
  })
}
