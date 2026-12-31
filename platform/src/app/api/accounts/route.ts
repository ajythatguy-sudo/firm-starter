import { NextRequest, NextResponse } from 'next/server'
import { waitUntil } from '@vercel/functions'
import { verifyToken } from '@/lib/auth'
import { getUserById, getAccountsByUserId as getLocalAccounts, getActivationInvoiceByEvalAccount, setAccountFailedWithResetWindow, claimAccountFailureTransition } from '@/lib/db'
import * as volumetrica from '@/lib/volumetrica'
import { cache, CACHE_TTL } from '@/lib/cache'
import { rateLimit, RateLimitPresets } from '@/lib/rate-limit'
import { handleEvaluationPassed } from '@/lib/auto-activate'
import { sendEvaluationFailedEmail } from '@/lib/email'
import { isDemoAccount, buildDemoAccount } from '@/lib/demo-data'
import { getAccountActivity, type AccountActivity } from '@/lib/support-activity'
import { evaluateFundedCap } from '@/lib/funded-cap'

export const dynamic = 'force-dynamic'
const BATCH_SIZE = 5

function localOnlyAccount(local: any) {
  return {
    id: local.id,
    volumetricaAccountId: local.volumetricaAccountId,
    accountType: local.accountType,
    accountSize: local.accountSize,
    status: local.status,
    billingStyle: local.billingStyle,

    accountStyle: local.accountStyle ?? 'track',
    fundedEvalAccountId: local.fundedEvalAccountId,
    balance: local.accountSize,
    equity: local.accountSize,
    initialBalance: local.accountSize,
    resetEligibleUntil: local.resetEligibleUntil ?? null,
    failedAt: local.failedAt ?? null,
    createdAt: local.createdAt,
    splitBasisAt: local.splitBasisAt ?? null,
    provider: local.provider ?? 'volumetrica',
    externalAccountId: local.externalAccountId ?? null,

    powerups: local.powerups ?? {},
    _fallback: true,
  }
}

async function fetchAccountWithCache(local: any): Promise<any> {

  if (isDemoAccount(local.volumetricaAccountId)) {
    return buildDemoAccount(local)
  }

  if (local.provider === 'tradesea' && local.externalAccountId) {
    const cacheKey = `tradesea_account:${local.externalAccountId}`
    const cached = await cache.get<any>(cacheKey)
    if (cached) return { ...cached, _cached: true }
    try {
      const { getLatestTradeseaSnapshot } = await import('@/lib/db')
      const snap = await getLatestTradeseaSnapshot(local.externalAccountId)
      const account = {
        id: local.id,
        volumetricaAccountId: local.volumetricaAccountId,
        accountType: local.accountType,
        accountSize: local.accountSize,
        status: local.status,
        billingStyle: local.billingStyle,

        accountStyle: local.accountStyle ?? 'track',
        fundedEvalAccountId: local.fundedEvalAccountId,
        balance: snap?.balance ?? local.accountSize,
        equity: snap?.equity ?? snap?.balance ?? local.accountSize,
        initialBalance: local.accountSize,
        volHeader: '',
        resetEligibleUntil: local.resetEligibleUntil ?? null,
        failedAt: local.failedAt ?? null,
        createdAt: local.createdAt,
        splitBasisAt: local.splitBasisAt ?? null,
        provider: 'tradesea',
        externalAccountId: local.externalAccountId ?? null,

        powerups: local.powerups ?? {},
        _volStatus: snap?.rithmicStatus ?? null,
      }
      await cache.set(cacheKey, account, CACHE_TTL.ACCOUNT_DATA)
      return account
    } catch (err: any) {
      console.error(`[Accounts] Tradesea snapshot fetch error for ${local.externalAccountId}:`, err?.message || err)

    }
  }

  if (local.provider === 'wealthcharts' && local.externalAccountId) {
    const cacheKey = `wc_account:${local.externalAccountId}`
    const cached = await cache.get<any>(cacheKey)
    if (cached) return { ...cached, _cached: true }
    try {
      const { getLatestWealthchartsSnapshot } = await import('@/lib/db')
      const snap = await getLatestWealthchartsSnapshot(local.externalAccountId)
      const account = {
        id: local.id,
        volumetricaAccountId: local.volumetricaAccountId,
        accountType: local.accountType,
        accountSize: local.accountSize,
        status: local.status,
        billingStyle: local.billingStyle,
        accountStyle: local.accountStyle ?? 'track',
        fundedEvalAccountId: local.fundedEvalAccountId,
        balance: snap?.balance ?? local.accountSize,
        equity: snap?.equity ?? snap?.balance ?? local.accountSize,
        initialBalance: local.accountSize,
        volHeader: '',
        resetEligibleUntil: local.resetEligibleUntil ?? null,
        failedAt: local.failedAt ?? null,
        createdAt: local.createdAt,
        splitBasisAt: local.splitBasisAt ?? null,
        provider: 'wealthcharts',
        externalAccountId: local.externalAccountId ?? null,
        powerups: local.powerups ?? {},
        _volStatus: snap?.wcStatus ?? null,
      }
      await cache.set(cacheKey, account, CACHE_TTL.ACCOUNT_DATA)
      return account
    } catch (err: any) {
      console.error(`[Accounts] WealthCharts snapshot fetch error for ${local.externalAccountId}:`, err?.message || err)

    }
  }

  if (local.provider && local.provider !== 'volumetrica') {
    return localOnlyAccount(local)
  }

  const cacheKey = `vol_account:${local.volumetricaAccountId}`

  const cached = await cache.get<any>(cacheKey)
  if (cached) return { ...cached, _cached: true }

  try {
    const volResult = await volumetrica.getAccount(local.volumetricaAccountId)

    console.log(`[Accounts] Vol result for ${local.volumetricaAccountId}: success=${volResult.success}, hasData=${!!volResult.data}, balance=${volResult.data?.balance}, equity=${volResult.data?.equity}, initialBalance=${volResult.data?.initialBalance}`)

    if (volResult.success && volResult.data) {
      const vol = volResult.data
      const volStatus = volumetrica.getStatusLabel(vol.status)

      const LOCAL_LIFECYCLE_STATES = ['awaiting_agreement', 'awaiting_activation', 'pending_activation', 'upgraded', 'waiting_slot']

      const ADMIN_CONTROLLED_STATES = ['disabled', 'failed']

      const effectiveStatus = LOCAL_LIFECYCLE_STATES.includes(local.status)
        ? local.status
        : (ADMIN_CONTROLLED_STATES.includes(local.status) && volStatus === 'active')
          ? local.status
          : volStatus

      if (
        volStatus === 'passed' &&
        local.accountType === 'evaluation' &&
        !['upgraded', 'awaiting_activation'].includes(local.status)
      ) {
        console.log(`[Accounts] 🎯 Detected pass for eval ${local.id} (vol status=passed, local=${local.status}). Triggering auto-activate...`)

        waitUntil(
          handleEvaluationPassed(local.id)
            .then(result => {
              console.log(`[Accounts] Auto-activate result for ${local.id}:`, result)

              cache.invalidate(`vol_account:${local.volumetricaAccountId}`)
            })
            .catch((err: any) => console.error(`[Accounts] Auto-activate failed for ${local.id}:`, err)),
        )
      }

      let failHealed: any = null
      if (volStatus === 'failed' && local.status === 'active') {
        console.log(`[Accounts] ❌ Detected missed failure for ${local.id} (vol=failed, local=active). Stamping failed + reset window...`)

        failHealed = await claimAccountFailureTransition(local.id)
        const claimedTransition = !!failHealed
        if (!failHealed) {

          failHealed = await setAccountFailedWithResetWindow(local.id)
        }

        if (claimedTransition && local.accountType === 'evaluation') {
          try {
            const owner = await getUserById(local.userId)
            if (owner) {
              await sendEvaluationFailedEmail(
                owner.email,
                owner.name,
                local.volumetricaAccountId,
                vol.reason || 'Trading rule breach detected',
                {
                  accountLocalId: local.id,
                  accountSize: local.accountSize,
                  billingStyle: local.billingStyle ?? 'standard',
                  resetEligibleUntil: failHealed?.resetEligibleUntil ?? null,
                  accountStyle: local.accountStyle ?? null,
                  accountType: local.accountType ?? null,

                  splitBasisAt: local.splitBasisAt ?? null,
                  createdAt: local.createdAt ?? null,
                },
              )
            }
          } catch (err: any) {
            console.error("[Accounts] Missed-failure email error for [accounts/route.ts:205]")
          }
        }
      }

      const account = {
        id: local.id,
        volumetricaAccountId: local.volumetricaAccountId,
        accountType: local.accountType,
        accountSize: local.accountSize,
        status: effectiveStatus,

        billingStyle: local.billingStyle,

        accountStyle: local.accountStyle ?? 'track',
        fundedEvalAccountId: local.fundedEvalAccountId,
        balance: vol.balance ?? local.accountSize,
        equity: vol.equity ?? vol.balance ?? local.accountSize,
        initialBalance: vol.initialBalance ?? local.accountSize,
        volHeader: vol.header || '',

        resetEligibleUntil: failHealed?.resetEligibleUntil ?? local.resetEligibleUntil ?? null,

        failedAt: failHealed?.failedAt ?? local.failedAt ?? null,
        createdAt: local.createdAt,
        splitBasisAt: local.splitBasisAt ?? null,

        provider: local.provider ?? 'volumetrica',
        externalAccountId: local.externalAccountId ?? null,

        powerups: local.powerups ?? {},
        _volStatus: volStatus,
        _volRaw: vol._raw,
      }

      await cache.set(cacheKey, account, CACHE_TTL.ACCOUNT_DATA)

      return account
    } else {
      console.error(`[Accounts] Vol API failed for ${local.volumetricaAccountId}: ${volResult.message || 'no data'}`)
    }
  } catch (err: any) {
    console.error(`[Accounts] Vol API error for ${local.volumetricaAccountId}:`, err?.message || err)
  }

  return localOnlyAccount(local)
}

export async function GET(request: NextRequest) {
  try {
    const rateLimitResult = await rateLimit(request, RateLimitPresets.API_GENERAL)
    if (rateLimitResult) return rateLimitResult

    const token = request.cookies.get('token')?.value
    if (!token) {
      return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    }

    const payload = verifyToken(token)
    if (!payload) {
      return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    }

    const user = await getUserById(payload.userId)
    if (!user) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 })
    }

    const allLocalAccounts = await getLocalAccounts(payload.userId)

    const localAccounts = allLocalAccounts.filter(a => a.provisioningStatus !== 'pending' && a.provisioningStatus !== 'failed')
    let accounts: any[] = []

    if (localAccounts.length > 0) {

      for (let i = 0; i < localAccounts.length; i += BATCH_SIZE) {
        const batch = localAccounts.slice(i, i + BATCH_SIZE)
        const results = await Promise.all(batch.map(fetchAccountWithCache))
        accounts.push(...results)
      }
    } else {
      accounts = localAccounts.map(a => ({
        ...a,
        balance: a.accountSize,
        equity: a.accountSize,
        initialBalance: a.accountSize,
      }))
    }

    const { searchParams } = new URL(request.url)
    const debug = searchParams.get('debug') === 'true' && user.isAdmin

    if (!debug) {
      accounts = accounts.map(({ _cached, _fallback, _volStatus, _volRaw, ...rest }) => rest)
    }

    const includeHidden = searchParams.get('includeHidden') === 'true' || debug
    const HIDDEN_STATUSES = new Set(['failed', 'cancelled', 'expired', 'upgraded'])
    if (!includeHidden) {
      accounts = accounts.filter(a => !HIDDEN_STATUSES.has(String(a.status ?? '').toLowerCase()))
    }

    for (const acc of accounts) {
      if ((acc.status === 'awaiting_activation' || acc.status === 'passed') && acc.accountType === 'evaluation') {
        const invoice = await getActivationInvoiceByEvalAccount(acc.id)
        if (invoice?.token && invoice.status === 'pending') {
          acc.activationToken = invoice.token
        }
      }
    }

    const servedIds = new Set(accounts.map(a => String(a.id)))
    const servedLocal = localAccounts.filter(l => servedIds.has(String(l.id)))
    const localById = new Map(servedLocal.map(l => [String(l.id), l]))

    for (const acc of accounts) {
      acc.localStatus = localById.get(String(acc.id))?.status ?? acc.status ?? null
    }

    let activityById = new Map<string, AccountActivity>()
    try {
      const activity = await getAccountActivity(servedLocal, {
        email: user.email,
        caseFrozenAt: user.caseFrozenAt ?? null,
      })
      activityById = new Map(activity.map(a => [a.accountId, a]))
    } catch (err: any) {
      console.error('[Accounts] activity read failed:', err?.message || err)
    }
    for (const acc of accounts) {
      const a = activityById.get(String(acc.id))

      acc.activity = a
        ? {
            lastActivityAt: a.lastActivityAt,
            neverTraded: a.neverTraded,
            idleSinceAt: a.idleSinceAt,
            idleAnchor: a.idleAnchor,
            idleDays: a.idleDays,
            autoClose: {
              subject: a.autoClose.subject,
              windowDays: a.autoClose.windowDays,
              closesAfterDays: a.autoClose.closesAfterDays,
              daysRemaining: a.autoClose.daysRemaining,
              dueNow: a.autoClose.dueNow,
            },
          }
        : null
    }

    for (const acc of accounts) {
      if (acc.accountType !== 'funded') continue
      const verdict = evaluateFundedCap(allLocalAccounts, String(acc.id))
      acc.fundedCap = {
        overCap: verdict.overCap,
        cap: verdict.cap,
        rank: verdict.rank,
        cappedCount: verdict.cappedCount,
        exempt: verdict.exempt,
      }
    }

    const fundedAccountCount = accounts.filter(
      a => a.accountType === 'funded' && (a.status === 'active' || a.status === 'passed')
    ).length

    const evalAccountCount = accounts.filter(
      a => a.accountType === 'evaluation' && (a.status === 'active' || a.status === 'passed')
    ).length

    return NextResponse.json({
      accounts,
      fundedAccountCount,
      evalAccountCount,

      maxFundedAccounts: null,
      canAddMoreFunded: true,
    })
  } catch (error: any) {
    console.error('[Accounts API] Error:', error)
    return NextResponse.json({ error: 'Failed to fetch accounts' }, { status: 500 })
  }
}
