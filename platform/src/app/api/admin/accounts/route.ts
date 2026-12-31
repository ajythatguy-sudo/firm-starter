import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById, getUsersByIds, getAccountsPaginated, getAccountById, updateAccount, getBatchTradeDayStats, getLastRequestedPayoutDate, getLastPaidPayoutDate, getAccountStatistics, getCycleAnchorIso, getLatestWcBalancesBatch } from '@/lib/db'
import * as volumetrica from '@/lib/volumetrica'
import { cache, CACHE_TTL } from '@/lib/cache'
import { stampAdminReactivated } from '@/lib/admin-reactivation'
import { ACCOUNT_RULES, PAYOUT_RULES, classifyGeneration, LEGACY_MIGRATION_BONUS_ORDER_REF } from '@/lib/accountRules'
import { computeCycleDayCount } from '@/lib/payout-day-count'
import {
  adminAccountProviderFencePayload,
  resolveStoredAccountProvider,
} from '@/lib/account-provider-attribution'

export const dynamic = 'force-dynamic'

const BATCH_SIZE = 10

async function enrichAccountWithVolData(acc: any): Promise<any> {
  if (!acc.volumetricaAccountId) return acc

  const providerResolution = resolveStoredAccountProvider(acc)
  if (
    providerResolution.kind !== 'resolved'
    || providerResolution.provider !== 'volumetrica'
  ) return acc

  const cacheKey = `admin_vol:${acc.volumetricaAccountId}`
  const cached = await cache.get<any>(cacheKey)
  if (cached) {
    return { ...acc, ...cached }
  }

  try {

    const [lastRequestedDate, lastPaidDate] = await Promise.all([
      getLastRequestedPayoutDate(acc.id),
      getLastPaidPayoutDate(acc.id),
    ])
    const hasPayoutAnchor = !!acc.cycleStartedAt || !!lastRequestedDate || !!lastPaidDate
    const cycleStartIso: string | undefined = (await getCycleAnchorIso(acc)) || acc.createdAt || undefined
    const cycleStartDt: string | undefined = cycleStartIso
      ? new Date(cycleStartIso).toISOString().split('T')[0]
      : undefined

    const lifetimeStartDt = acc.createdAt || new Date(Date.now() - 180 * 24 * 60 * 60 * 1000).toISOString()
    const [volResult, snapshotsResult, localCycleStats, unifiedCycleCount] = await Promise.all([
      volumetrica.getAccount(acc.volumetricaAccountId),
      volumetrica.getAccountDailySnapshots(acc.volumetricaAccountId, lifetimeStartDt).catch(() => ({ success: false as const, data: undefined })),
      getAccountStatistics(acc.id, cycleStartIso).catch(() => null),

      computeCycleDayCount({
        accountId: acc.id,
        volAccountId: acc.volumetricaAccountId ?? null,
        cycleStartDt,
        cycleStartIso,
        winningPnlMin: PAYOUT_RULES.MIN_WINNING_DAY_PNL,
      }).catch(() => null),
    ])

    let lifetimeTradingDays = 0
    let lifetimeWinningDays = 0
    let snapCycleTradingDays: number | null = null
    let snapCycleWinningDays: number | null = null
    if (snapshotsResult.success && Array.isArray(snapshotsResult.data) && snapshotsResult.data.length > 0) {
      const lifetime = volumetrica.countTradingAndWinningDays(
        snapshotsResult.data,
        PAYOUT_RULES.MIN_WINNING_DAY_PNL,
      )
      lifetimeTradingDays = lifetime.tradingDays
      lifetimeWinningDays = lifetime.winningDays
      const cycle = volumetrica.countTradingAndWinningDays(
        snapshotsResult.data,
        PAYOUT_RULES.MIN_WINNING_DAY_PNL,
        cycleStartDt,
      )
      snapCycleTradingDays = cycle.tradingDays
      snapCycleWinningDays = cycle.winningDays
    } else if (snapshotsResult.success && Array.isArray(snapshotsResult.data)) {

      snapCycleTradingDays = 0
      snapCycleWinningDays = 0
    }

    const isReasonableDayCount = (v: any) => typeof v === 'number' && v >= 0 && v < 500
    const volLifetimeTd: number | null = isReasonableDayCount(volResult?.data?.tradingDays) ? volResult.data!.tradingDays! : null
    const volLifetimeWd: number | null = isReasonableDayCount(volResult?.data?.winningDays) ? volResult.data!.winningDays! : null

    const unifiedFound = !!unifiedCycleCount && unifiedCycleCount.source !== 'empty'
    const cycleTradingDays = unifiedFound
      ? unifiedCycleCount!.tradingDays
      : hasPayoutAnchor
        ? (snapCycleTradingDays ?? localCycleStats?.tradingDays ?? 0)
        : (snapCycleTradingDays || localCycleStats?.tradingDays || volLifetimeTd || 0)
    const cycleWinningDays = unifiedFound
      ? unifiedCycleCount!.winningDays
      : hasPayoutAnchor
        ? (snapCycleWinningDays ?? localCycleStats?.winningDays ?? 0)
        : (snapCycleWinningDays || localCycleStats?.winningDays || volLifetimeWd || 0)

    if (volResult.success && volResult.data) {
      const vol = volResult.data
      const volStatus = volumetrica.getStatusLabel(vol.status)

      const enriched = {
        balance: vol.balance ?? acc.accountSize,
        equity: vol.equity ?? vol.balance ?? acc.accountSize,
        initialBalance: vol.initialBalance ?? acc.accountSize,
        volHeader: vol.header || '',
        volStatus,
        volReason: vol.reason || '',

        volTradingDays: lifetimeTradingDays || vol.tradingDays || 0,
        volWinningDays: lifetimeWinningDays || vol.winningDays || 0,

        cycleTradingDays,
        cycleWinningDays,
        hasPayoutAnchor,
        cycleStartedAt: cycleStartDt || null,
      }

      await cache.set(cacheKey, enriched, CACHE_TTL.ACCOUNT_DATA || 30000)

      const LOCAL_LIFECYCLE_STATES = ['awaiting_agreement', 'awaiting_activation', 'pending_activation', 'upgraded', 'waiting_slot']
      const ADMIN_CONTROLLED_STATES = ['disabled', 'failed']
      const isLifecycleProtected = LOCAL_LIFECYCLE_STATES.includes(acc.status)
      const isAdminProtected = ADMIN_CONTROLLED_STATES.includes(acc.status) && volStatus === 'active'
      if (acc.status !== volStatus && !isLifecycleProtected && !isAdminProtected) {
        updateAccount(acc.id, { status: volStatus }).catch(() => {})
      }

      if (vol.header && !acc.volHeader) {
        updateAccount(acc.id, { volHeader: vol.header } as any).catch(() => {})
      }

      return { ...acc, ...enriched }
    }

    if (lifetimeTradingDays > 0 || (snapCycleTradingDays ?? 0) > 0) {
      return {
        ...acc,
        balance: acc.accountSize,
        equity: acc.accountSize,
        initialBalance: acc.accountSize,
        volTradingDays: lifetimeTradingDays,
        volWinningDays: lifetimeWinningDays,
        cycleTradingDays,
        cycleWinningDays,
        hasPayoutAnchor,
        cycleStartedAt: cycleStartDt || null,
      }
    }
  } catch (err) {

  }

  return {
    ...acc,
    balance: acc.accountSize,
    equity: acc.accountSize,
    initialBalance: acc.accountSize,
  }
}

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

    const { searchParams } = new URL(request.url)
    const page = Math.max(1, parseInt(searchParams.get('page') || '1'))
    const limit = Math.min(500, Math.max(1, parseInt(searchParams.get('limit') || '100')))
    const sortBy = searchParams.get('sortBy') || undefined
    const sortDir = (searchParams.get('sortDir') as 'asc' | 'desc') || undefined

    const { accounts: localAccounts, total } = await getAccountsPaginated({
      page,
      limit,
      search: searchParams.get('search') || undefined,
      sortBy,
      sortDir,
      status: searchParams.get('status') || undefined,
      type: searchParams.get('type') || undefined,
      billingStyle: searchParams.get('billingStyle') || undefined,
      provisioningStatus: searchParams.get('provisioningStatus') || undefined,
    })

    const uniqueUserIds = Array.from(new Set(localAccounts.map(a => a.userId)))
    const userMap = await getUsersByIds(uniqueUserIds)

    let enrichedAccounts: any[] = []
    for (let i = 0; i < localAccounts.length; i += BATCH_SIZE) {
      const batch = localAccounts.slice(i, i + BATCH_SIZE)
      const results = await Promise.all(batch.map(enrichAccountWithVolData))
      enrichedAccounts.push(...results)
    }

    try {
      const wcExtIds = enrichedAccounts
        .filter(a => a.provider === 'wealthcharts' && a.externalAccountId)
        .map(a => a.externalAccountId as string)
      if (wcExtIds.length > 0) {
        const wcBal = await getLatestWcBalancesBatch(wcExtIds)
        enrichedAccounts = enrichedAccounts.map(a => {
          if (a.provider !== 'wealthcharts' || !a.externalAccountId) return a
          const s = wcBal.get(a.externalAccountId)
          if (!s) return a
          return {
            ...a,
            balance: s.balance,
            equity: s.equity ?? s.balance,
            initialBalance: a.accountSize,
          }
        })
      }
    } catch (wcErr: any) {
      console.warn('[Admin Accounts] WC balance batch failed (list still served):', wcErr?.message)
    }

    const allAccountIds = enrichedAccounts.map(a => a.id)
    const tradeDayMap = await getBatchTradeDayStats(allAccountIds)

    const accounts = enrichedAccounts.map(acc => {
      const user = userMap.get(acc.userId)
      const tradeStats = tradeDayMap.get(acc.id)
      const providerResolution = resolveStoredAccountProvider(acc)
      const canonicalProvider = providerResolution.kind === 'resolved'
        ? providerResolution.provider
        : 'invalid'
      return {
        id: acc.id,
        volumetricaAccountId: acc.volumetricaAccountId,
        userId: acc.userId,
        userName: user ? `${user.name} ${user.surname}` : 'Unknown',
        userEmail: user?.email || 'Unknown',

        purchaseBlocked: user?.purchaseBlocked === true,
        purchaseBlockReason: user?.purchaseBlockReason ?? null,
        accountType: acc.accountType,
        accountSize: acc.accountSize,
        status: acc.volStatus || acc.status,
        balance: acc.balance ?? acc.accountSize,
        equity: acc.equity ?? acc.accountSize,
        initialBalance: acc.initialBalance ?? acc.accountSize,
        volHeader: acc.volHeader || '',
        volReason: acc.volReason || '',

        tradingDays: acc.volTradingDays || tradeStats?.tradingDays || 0,
        winningDays: acc.volWinningDays || tradeStats?.winningDays || 0,

        cycleTradingDays: acc.cycleTradingDays ?? 0,
        cycleWinningDays: acc.cycleWinningDays ?? 0,
        hasPayoutAnchor: !!acc.hasPayoutAnchor,
        cycleStartedAt: acc.cycleStartedAt ?? null,
        billingStyle: acc.billingStyle || 'standard',

        accountStyle: acc.accountStyle || 'track',

        provider: canonicalProvider,
        externalAccountId: acc.externalAccountId ?? null,
        externalUserId: acc.externalUserId ?? null,
        fundedEvalAccountId: acc.fundedEvalAccountId ?? null,
        provisioningStatus: acc.provisioningStatus || 'completed',
        tradingDaysOverride: acc.tradingDaysOverride ?? null,
        winningDaysOverride: acc.winningDaysOverride ?? null,

        splitBasisAt: acc.splitBasisAt ?? null,
        createdAt: acc.createdAt,

        generation: classifyGeneration({
          accountStyle: acc.accountStyle,
          splitBasisAt: acc.splitBasisAt ?? acc.createdAt,
          legacyMigrationBonus: acc.powerups?.profit_bonus?.orderRef === LEGACY_MIGRATION_BONUS_ORDER_REF,
        }),
      }
    })

    const payoutScore = (a: typeof accounts[0]): number => {
      const pnl = a.balance - a.initialBalance
      const rules = ACCOUNT_RULES[a.accountSize as keyof typeof ACCOUNT_RULES]
      const profitTarget = rules?.profitTarget || 2750
      return (
        Math.min(a.tradingDays / PAYOUT_RULES.MIN_TRADING_DAYS, 1) +
        Math.min(a.winningDays / PAYOUT_RULES.MIN_WINNING_DAYS, 1) +
        Math.min(Math.max(pnl, 0) / profitTarget, 1)
      )
    }

    const enrichedSortFields = ['balance', 'pnl', 'tradingDays', 'winningDays', 'payoutEligibility']
    if (sortBy && enrichedSortFields.includes(sortBy)) {
      const dir = sortDir === 'asc' ? 1 : -1
      accounts.sort((a, b) => {
        let aVal: number, bVal: number
        switch (sortBy) {
          case 'balance': aVal = a.balance; bVal = b.balance; break
          case 'pnl': aVal = a.balance - a.initialBalance; bVal = b.balance - b.initialBalance; break
          case 'tradingDays': aVal = a.tradingDays; bVal = b.tradingDays; break
          case 'winningDays': aVal = a.winningDays; bVal = b.winningDays; break
          case 'payoutEligibility': aVal = payoutScore(a); bVal = payoutScore(b); break
          default: return 0
        }
        return (aVal - bVal) * dir
      })
    }

    return NextResponse.json({
      accounts,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
        hasMore: page * limit < total,
      }
    })
  } catch (error: any) {
    console.error('[Admin Accounts API] Error:', error)
    return NextResponse.json({ error: 'Failed to fetch accounts' }, { status: 500 })
  }
}

export async function PUT(request: NextRequest) {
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

    const body = await request.json()
    const { accountId, status, accountType } = body

    if (!accountId) {
      return NextResponse.json({ error: 'Account ID required' }, { status: 400 })
    }

    const VALID_STATUSES = ['active', 'inactive', 'suspended', 'failed', 'passed', 'provisioning', 'breached', 'funded', 'upgraded']
    const VALID_ACCOUNT_TYPES = ['evaluation', 'funded']

    if (status && !VALID_STATUSES.includes(status)) {
      return NextResponse.json({ error: `Invalid status. Allowed: ${VALID_STATUSES.join(', ')}` }, { status: 400 })
    }
    if (accountType && !VALID_ACCOUNT_TYPES.includes(accountType)) {
      return NextResponse.json({ error: `Invalid account type. Allowed: ${VALID_ACCOUNT_TYPES.join(', ')}` }, { status: 400 })
    }

    const existingAccount = await getAccountById(accountId)
    if (!existingAccount) {
      return NextResponse.json({ error: 'Account not found' }, { status: 404 })
    }
    const providerFence = adminAccountProviderFencePayload(
      'Generic account update',
      resolveStoredAccountProvider(existingAccount),
      ['volumetrica', 'wealthcharts'],
    )
    if (providerFence) {
      return NextResponse.json(providerFence, { status: 409 })
    }

    const updateData: any = {}
    if (status) updateData.status = status
    if (accountType) updateData.accountType = accountType

    const account = await updateAccount(accountId, updateData)
    if (!account) return NextResponse.json({ error: 'Account not found' }, { status: 404 })

    if (status === 'active') {
      await stampAdminReactivated(accountId)
    }

    return NextResponse.json({ success: true, account })
  } catch (error: any) {
    return NextResponse.json({ error: 'Failed to update account' }, { status: 500 })
  }
}
