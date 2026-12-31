'use client'

import { BRAND } from '@/config/brand'

import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import dynamic from 'next/dynamic'
import { MonthlyCycleHeader as MonthlyCycleHeaderBase } from '@/components/admin/MonthlyCycleHeader'
import { SettlementHealthCard } from '@/components/admin/SettlementHealthCard'
import { BillsPanel } from '@/components/admin/BillsPanel'
import { CashFlowCard } from '@/components/admin/CashFlowCard'
import TradeseaKpiStrip from '@/components/admin/TradeseaKpiStrip'
import { accountTraderSharePct, accountMaxPayoutGross, ACCOUNT_SIZES, maeDenyPct as resolveMaeDenyPct } from '@/lib/accountRules'
import { ACTIVE_PROMO } from '@/lib/promo'
import {
  classifyStyleBrand,
  brandRulesForSize,
  STYLE_BRAND_LABEL,
  STYLE_BRAND_TAGLINE,
  STYLE_BRAND_BADGE_CLASS,
  GENERATION_LABEL,
  GENERATION_TAGLINE,
  GENERATION_BADGE_CLASS,
  drawdownBreach,
  dailyLossLimitLabel,
  consistencyLabel,
  maeLabel,
  classifyGeneration,
  type StyleBrand,
  type BreachLabel,
} from '@/components/admin/accountStyleDisplay'
import { describeMissingEvidenceToken } from '@/lib/payout-provider-eval-policy'
import { AccountTierBadge, UserTierChip, ProviderBadge } from '@/components/admin/AccountTierBadge'
import type { AdminOverviewKpis } from '@/lib/admin-overview-kpis'
import { resolveStoredAccountProvider } from '@/lib/account-provider-attribution'
import { runAdminAccountCancelFlow } from '@/lib/admin-account-cancel-flow'

const ChartFallback = () => (
  <div className="h-72 rounded-xl bg-zinc-800/30 border border-zinc-700/40 animate-pulse" />
)
const AdminCharts = React.memo(
  dynamic(() => import('@/components/admin/Charts').then(m => m.AdminCharts), { ssr: false, loading: ChartFallback })
)
const CardsChargedPanel = React.memo(
  dynamic(() => import('@/components/admin/CardsChargedPanel').then(m => m.CardsChargedPanel), { ssr: false, loading: ChartFallback })
)
const MonthlyCycleHeader = React.memo(MonthlyCycleHeaderBase)

type PayoutTimelineEvent = {
  id: string
  payoutRequestId: string
  eventType: string
  stage: string | null
  fromStatus: string | null
  toStatus: string | null
  actor: string
  actorKind: 'system' | 'bot' | 'admin' | 'trader'
  visibility: 'trader' | 'internal'
  message: string | null
  payload: any
  createdAt: string
}

const TabFallback = () => <div className="p-8 text-sm text-zinc-500">Loading…</div>
const TraderInvestigation = dynamic(() => import('@/components/admin/TraderInvestigation').then(m => m.TraderInvestigation), { ssr: false, loading: TabFallback })
const DiscordAutomationsTab = dynamic(() => import('@/components/admin/DiscordAutomationsTab').then(m => m.DiscordAutomationsTab), { ssr: false, loading: TabFallback })
const ChatModerationTab = dynamic(() => import('@/components/admin/ChatModerationTab').then(m => m.ChatModerationTab), { ssr: false, loading: TabFallback })
const MercuryPanel = dynamic(() => import('@/components/admin/MercuryPanel').then(m => m.MercuryPanel), { ssr: false, loading: TabFallback })
const TradeseaTestTab = dynamic(() => import('@/components/admin/TradeseaTestTab'), { ssr: false, loading: TabFallback })
const TradeseaAdminPanel = dynamic(() => import('@/components/admin/TradeseaAdminPanel'), { ssr: false, loading: TabFallback })
const PilotTVSignupsTab = dynamic(() => import('@/components/admin/PilotTVSignupsTab'), { ssr: false, loading: TabFallback })
const WaitlistTab = dynamic(() => import('@/components/admin/WaitlistTab'), { ssr: false, loading: TabFallback })
const PurchaseBlocksTab = dynamic(() => import('@/components/admin/PurchaseBlocksTab'), { ssr: false, loading: TabFallback })
const RefundsTab = dynamic(() => import('@/components/admin/RefundsTab'), { ssr: false, loading: TabFallback })
const ChargebacksTab = dynamic(() => import('@/components/admin/ChargebacksTab'), { ssr: false, loading: TabFallback })
const FraudConsoleTab = dynamic(() => import('@/components/admin/FraudConsoleTab').then(m => m.FraudConsoleTab), { ssr: false, loading: TabFallback })
const ProcessorStatementsTab = dynamic(() => import('@/components/admin/ProcessorStatementsTab'), { ssr: false, loading: TabFallback })
const ResetRevenueTab = dynamic(() => import('@/components/admin/ResetRevenueTab'), { ssr: false, loading: TabFallback })
const AffiliateRequestsTab = dynamic(() => import('@/components/admin/AffiliateRequestsTab'), { ssr: false, loading: TabFallback })
const AffiliateAutoPayoutsTab = dynamic(() => import('@/components/admin/AffiliateAutoPayoutsTab'), { ssr: false, loading: TabFallback })
const PayoutProximityTab = dynamic(() => import('@/components/admin/PayoutProximityTab'), { ssr: false, loading: TabFallback })
const PowerupsTab = dynamic(() => import('@/components/admin/PowerupsTab'), { ssr: false, loading: TabFallback })
const VolBalanceTestTab = dynamic(() => import('@/components/admin/VolBalanceTestTab'), { ssr: false, loading: TabFallback })
const SupportAccessTab = dynamic(() => import('@/components/admin/SupportAccessTab'), { ssr: false, loading: TabFallback })

interface User {
  id: string
  email: string
  name: string
  surname: string
  phone?: string
  country?: string
  subscriptionStatus?: string
  volumetricaUserId?: string
  volumetricaPassword?: string
  accountCount?: number
  isProfessional?: boolean | null
  emailVerified?: boolean
  kycStatus?: string
  isAffiliate?: boolean
  affiliateCode?: string

  accountTierSummary?: 'new' | 'legacy' | 'mixed' | null
  createdAt: string
}

interface Account {
  id: string
  userId: string
  volumetricaAccountId: string
  accountType: string
  accountSize: number
  status: string
  balance: number
  equity: number
  initialBalance: number
  volHeader?: string
  volReason?: string
  billingStyle?: string

  accountStyle?: string

  generation?: 1 | 2 | 3

  provider?: string | null
  externalAccountId?: string | null
  externalUserId?: string | null
  fundedEvalAccountId?: string | null

  tradingDays?: number
  winningDays?: number

  cycleTradingDays?: number
  cycleWinningDays?: number
  hasPayoutAnchor?: boolean
  cycleStartedAt?: string | null
  tradingDaysOverride?: number | null
  winningDaysOverride?: number | null
  provisioningStatus?: string

  splitBasisAt?: string | null
  createdAt: string
  userName?: string
  userEmail?: string

  purchaseBlocked?: boolean
  purchaseBlockReason?: string | null
}

interface PayoutRequest {
  id: string
  userId: string
  accountId: string
  amount: number
  status: string
  approvalMode?: 'external_manual' | 'automatic_release' | 'legacy'
  paymentReceiptExpectedAmountCents?: number | null
  paymentMethod: string
  paymentDetails: string
  tradingDays?: number
  winningDays?: number
  adminNotes?: string

  reviewReason?: 'fraud' | 'data_unverifiable' | 'tradesea' | 'wealthcharts' | 'integrity' | null
  userName?: string
  userEmail?: string
  volHeader?: string | null

  accountExternalId?: string | null
  accountSize?: number | null
  accountType?: string | null

  accountStyle?: string | null
  billingStyle?: string | null

  accountSplitBasisAt?: string | null

  accountLegacyMigrationBonus?: boolean
  accountCreatedAt?: string | null

  accountProvider?: string | null

  accountGiveawayStatus?: 'confirmed' | 'possible' | null

  accountIsMarketing?: boolean
  mercuryRecipientId?: string | null
  mercuryTransactionId?: string | null
  mercuryStatus?: string | null
  mercuryRequestId?: string | null
  mercurySendStatus?: 'proposing' | 'proposing_v2' | 'executing' | 'pendingApproval' | 'approved' | 'rejected' | 'cancelled' | 'failed' | null
  mercurySendFailureReason?: string | null
  mercurySendProposedAt?: string | null
  mercurySendTerminalAt?: string | null

  wiseRecipientId?: string | null
  wiseQuoteId?: string | null
  wiseTransferId?: string | null
  wiseSendStatus?: 'proposing' | 'proposing_v2' | 'executing' | 'incoming_payment_waiting' | 'incoming_payment_initiated' | 'processing' | 'funds_converted' | 'bounced_back' | 'unknown' | 'outgoing_payment_sent' | 'cancelled' | 'funds_refunded' | 'charged_back' | 'failed' | null
  wiseSendFailureReason?: string | null
  wiseSendProposedAt?: string | null
  wiseSendTerminalAt?: string | null
  wiseEmailMatchesAccount?: boolean
  wiseEmailMismatch?: boolean
  wiseEmailOwnedByOtherUser?: boolean

  aiEvalDecision?: string | null
  aiEvalMessage?: string | null
  aiEvalReasoning?: string | null

  identityOverlap?: {
    sharedBank: Array<{ userId: string; email: string }>
    sharedName: Array<{ userId: string; email: string }>
    sharedAddress: Array<{ userId: string; email: string }>
    severity: 'severe' | 'warn' | 'info' | null
  } | null

  dxSelfCertification?: string | null

  professionalTraderHistory?: string | null

  userAddress?: string | null
  userCity?: string | null
  userState?: string | null
  userPostalCode?: string | null
  userCountry?: string | null
  userPhone?: string | null

  purchaseBlocked?: boolean
  purchaseBlockReason?: string | null
  createdAt: string
}

interface KycSubmission {
  id: string
  email: string
  name: string
  surname: string
  phone?: string
  country?: string
  address?: string
  city?: string
  state?: string
  postalCode?: string
  dateOfBirth?: string
  kycStatus: string

  kycProvider?: string | null
  kycProviderId?: string
  kycSubmittedAt?: string
  kycApprovedAt?: string
  kycRejectedReason?: string
  kycDocumentType?: string
  kycDocumentUrl?: string
  createdAt: string
}

type TabType = 'overview' | 'users' | 'accounts' | 'orders' | 'payouts' | 'payout-proximity' | 'kyc' | 'investigate' | 'affiliates' | 'aff-analytics' | 'aff-payouts' | 'aff-auto-payouts' | 'aff-requests' | 'giveaway' | 'tools' | 'mercury' | 'account-styles' | 'day-overrides' | 'test-emails' | 'ai-pipeline' | 'business-health' | 'discord-automations' | 'chat-moderation' | 'tradesea' | 'tradesea-test' | 'pilottv' | 'waitlist' | 'blocks' | 'fraud' | 'refunds' | 'chargebacks' | 'statements' | 'reset-revenue' | 'powerups' | 'vol-balance-test' | 'support-access'

function StatCard({ label, value, color, sub }: { label: string; value: string | number; color?: string; sub?: string }) {
  const colorClass = color === 'green' ? 'text-emerald-400' : color === 'red' ? 'text-red-400' : color === 'amber' ? 'text-amber-400' : color === 'blue' ? 'text-blue-400' : color === 'brand' ? 'text-red-500' : 'text-white'
  return (
    <div className="bg-zinc-800/50 border border-zinc-700/50 rounded-xl p-5">
      <div className="text-xs font-medium text-zinc-400 uppercase tracking-wider mb-1">{label}</div>
      <div className={`text-2xl font-bold ${colorClass}`}>{value}</div>
      {sub && <div className="text-xs text-zinc-400 mt-1">{sub}</div>}
    </div>
  )
}

function formatKpiUsd(value: number, cents = false): string {
  return value.toLocaleString('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: cents ? 2 : 0,
    maximumFractionDigits: cents ? 2 : 0,
  })
}

function formatCompactKpiUsd(value: number): string {
  return value.toLocaleString('en-US', {
    style: 'currency',
    currency: 'USD',
    notation: 'compact',
    maximumFractionDigits: 1,
  })
}

function PayoutStatisticsSection({ payouts }: { payouts: PayoutRequest[] }) {
  const stats = useMemo(() => {
    const now = Date.now()
    const monthAgoMs = now - 30 * 24 * 60 * 60 * 1000
    const fmtUsd = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`

    let pendingCount = 0, pendingTotal = 0
    let approvedCount = 0, approvedTotal = 0
    let paidLifetimeCount = 0, paidLifetimeTotal = 0
    let paid30dCount = 0, paid30dTotal = 0
    let rejectedLifetimeCount = 0, rejectedLifetimeTotal = 0
    let rejected30dCount = 0, rejected30dTotal = 0
    let largestPaid = 0
    let largestPaidUser: string | null = null

    for (const p of payouts) {
      const amount = Number(p.amount) || 0
      const createdMs = p.createdAt ? new Date(p.createdAt).getTime() : 0
      const recent = createdMs >= monthAgoMs
      switch (p.status) {
        case 'pending':
        case 'pending_review':
        case 'awaiting_kyc':
          pendingCount++
          pendingTotal += amount
          break
        case 'approved':
          approvedCount++
          approvedTotal += amount
          break
        case 'paid':
          paidLifetimeCount++
          paidLifetimeTotal += amount
          if (recent) { paid30dCount++; paid30dTotal += amount }
          if (amount > largestPaid) { largestPaid = amount; largestPaidUser = p.userEmail || p.userName || null }
          break
        case 'rejected':
          rejectedLifetimeCount++
          rejectedLifetimeTotal += amount
          if (recent) { rejected30dCount++; rejected30dTotal += amount }
          break
      }
    }

    const avgPaid = paidLifetimeCount > 0 ? paidLifetimeTotal / paidLifetimeCount : 0
    return {
      pendingCount, pendingTotal,
      approvedCount, approvedTotal,
      paidLifetimeCount, paidLifetimeTotal,
      paid30dCount, paid30dTotal,
      rejectedLifetimeCount, rejectedLifetimeTotal,
      rejected30dCount, rejected30dTotal,
      avgPaid,
      largestPaid, largestPaidUser,
      fmt: fmtUsd,
    }
  }, [payouts])

  return (
    <div className="space-y-4">
      <div className="flex items-baseline justify-between">
        <h3 className="text-sm font-semibold text-zinc-200 uppercase tracking-wider">Payout Statistics</h3>
        <span className="text-[10px] text-zinc-500">Per cycle: trader = per-account share of amount (90% new / 80% legacy) · firm-retained = remainder</span>
      </div>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCard
          label="Pending"
          value={stats.pendingCount}
          color="amber"
          sub={`${stats.fmt(stats.pendingTotal)} gross requested`}
        />
        {

 }
        <StatCard
          label="Approved / awaiting payment"
          value={stats.approvedCount}
          color="blue"
          sub={`${stats.fmt(stats.approvedTotal * 0.8)} to traders · ${stats.fmt(stats.approvedTotal * 0.2)} firm-retained (legacy-rate est.)`}
        />
        <StatCard
          label="Paid (last 30 days)"
          value={stats.paid30dCount}
          color="green"
          sub={`${stats.fmt(stats.paid30dTotal * 0.8)} to traders · ${stats.fmt(stats.paid30dTotal * 0.2)} firm-retained`}
        />
        <StatCard
          label="Rejected (last 30 days)"
          value={stats.rejected30dCount}
          color="red"
          sub={`${stats.fmt(stats.rejected30dTotal)} gross denied`}
        />
      </div>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCard
          label="Lifetime paid"
          value={stats.paidLifetimeCount}
          color="green"
          sub={`${stats.fmt(stats.paidLifetimeTotal * 0.8)} to traders gross-share`}
        />
        <StatCard
          label="Lifetime firm-retained"
          value={stats.fmt(stats.paidLifetimeTotal * 0.2)}
          color="brand"
          sub="20% of lifetime paid (bookkeeping income)"
        />
        <StatCard
          label="Avg payout (gross)"
          value={stats.paidLifetimeCount > 0 ? stats.fmt(stats.avgPaid) : '—'}
          sub={stats.paidLifetimeCount > 0 ? `Trader take ≈ ${stats.fmt(stats.avgPaid * 0.8)}` : 'No paid payouts yet'}
        />
        <StatCard
          label="Largest single payout"
          value={stats.largestPaid > 0 ? stats.fmt(stats.largestPaid) : '—'}
          sub={stats.largestPaidUser || (stats.largestPaid > 0 ? 'unknown trader' : '—')}
        />
      </div>
    </div>
  )
}

function Badge({ status, children }: { status: 'success' | 'error' | 'warning' | 'info' | 'neutral'; children: React.ReactNode }) {
  const cls = {
    success: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30 shadow-emerald-500/5',
    error: 'bg-red-500/15 text-red-300 border-red-500/30 shadow-red-500/5',
    warning: 'bg-amber-500/15 text-amber-300 border-amber-500/30 shadow-amber-500/5',
    info: 'bg-sky-500/15 text-sky-300 border-sky-500/30 shadow-sky-500/5',
    neutral: 'bg-zinc-800 text-zinc-400 border-zinc-700/60',
  }[status]
  return <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-semibold tracking-wide border shadow-sm ${cls}`}>{children}</span>
}

function ComplianceWarningsPanel({
  userId,
  showToast,
}: {
  userId: string
  showToast: (kind: 'success' | 'error', msg: string) => void
}) {
  const [warnings, setWarnings] = React.useState<Array<{
    id: number
    warningType: string
    detail: string | null
    issuedAt: string
    payoutRequestId: string
  }>>([])
  const [loading, setLoading] = React.useState(true)
  const [resolving, setResolving] = React.useState<number | null>(null)

  const fetchWarnings = React.useCallback(async () => {
    setLoading(true)
    try {
      const res = await fetch(`/api/admin/users/${encodeURIComponent(userId)}/warnings`)
      if (res.ok) {
        const data = await res.json()
        setWarnings(data.warnings ?? [])
      }
    } catch (err: any) {
      console.error('[warnings panel] fetch failed:', err?.message)
    } finally {
      setLoading(false)
    }
  }, [userId])

  React.useEffect(() => { fetchWarnings() }, [fetchWarnings])

  const resolveWarning = async (id: number, typeLabel: string) => {
    const reason = window.prompt(
      `Resolving a ${typeLabel} warning means the trader gets a fresh slate — the next instance of this pattern will be a NEW first-offense warning (auto-approve) instead of an auto-deny. Reason for clearing?`,
      '',
    )
    if (reason === null) return
    const trimmed = reason.trim()
    if (!trimmed) {
      showToast('error', 'A reason is required for the audit trail.')
      return
    }
    setResolving(id)
    try {
      const res = await fetch(
        `/api/admin/users/${encodeURIComponent(userId)}/warnings/${id}/resolve`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ reason: trimmed }),
        },
      )
      const body = await res.json().catch(() => ({}))
      if (res.ok) {
        showToast('success', 'Warning cleared.')
        await fetchWarnings()
      } else {
        showToast('error', body.error || `Resolve failed (HTTP ${res.status})`)
      }
    } catch (err: any) {
      showToast('error', err?.message ?? 'Resolve failed')
    } finally {
      setResolving(null)
    }
  }

  if (loading) return null
  if (warnings.length === 0) return null

  return (
    <div className="mb-4 p-3 rounded-lg bg-amber-500/10 border border-amber-500/30">
      <div className="flex items-center gap-2 mb-2">
        <span className="text-base">⚠️</span>
        <span className="text-sm font-semibold text-amber-300">
          {warnings.length} active compliance warning{warnings.length === 1 ? '' : 's'} on this trader
        </span>
        <span className="text-[10px] text-amber-200/70 font-mono">
          (next instance of same pattern = auto-deny)
        </span>
      </div>
      <ul className="space-y-2">
        {warnings.map(w => {
          const typeLabel = w.warningType.replace(/_/g, ' ')
          return (
            <li key={w.id} className="flex items-start gap-3 text-xs text-zinc-300 bg-zinc-900/40 rounded p-2">
              <div className="flex-1">
                <div className="font-mono uppercase text-amber-300">{typeLabel}</div>
                <div className="text-zinc-400 text-[10px] mt-0.5">
                  Issued {new Date(w.issuedAt).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' })}
                  {' · '}
                  payout <span className="font-mono">{w.payoutRequestId.slice(0, 16)}…</span>
                </div>
                {w.detail && (
                  <div className="mt-1 text-zinc-300 whitespace-pre-wrap break-words">{w.detail}</div>
                )}
              </div>
              <button
                onClick={() => resolveWarning(w.id, typeLabel)}
                disabled={resolving === w.id}
                className="shrink-0 px-3 py-1.5 rounded-lg text-[11px] font-semibold border bg-zinc-800/80 text-zinc-300 hover:bg-zinc-700 hover:text-zinc-100 border-zinc-700/60 disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {resolving === w.id ? 'Resolving…' : 'Resolve'}
              </button>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

function ActionBtn({ onClick, disabled, variant = 'default', children }: {
  onClick: () => void; disabled?: boolean; variant?: 'success' | 'danger' | 'warning' | 'info' | 'default'; children: React.ReactNode
}) {
  const cls = {
    success: 'bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25 hover:text-emerald-200 border-emerald-500/30',
    danger: 'bg-red-500/15 text-red-300 hover:bg-red-500/25 hover:text-red-200 border-red-500/30',
    warning: 'bg-amber-500/15 text-amber-300 hover:bg-amber-500/25 hover:text-amber-200 border-amber-500/30',
    info: 'bg-sky-500/15 text-sky-300 hover:bg-sky-500/25 hover:text-sky-200 border-sky-500/30',
    default: 'bg-zinc-800/80 text-zinc-300 hover:bg-zinc-700 hover:text-zinc-100 border-zinc-700/60',
  }[variant]
  return (
    <button onClick={onClick} disabled={disabled} className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-all duration-150 disabled:opacity-40 disabled:cursor-not-allowed active:scale-[0.97] ${cls}`}>
      {children}
    </button>
  )
}

function Pagination({ page, totalPages, total, perPage, onPageChange }: {
  page: number; totalPages: number; total: number; perPage: number; onPageChange: (p: number) => void
}) {
  if (totalPages <= 1) return null
  const start = (page - 1) * perPage + 1
  const end = Math.min(page * perPage, total)
  return (
    <div className="flex justify-between items-center mt-4 pt-4 border-t border-zinc-700/50">
      <span className="text-xs text-zinc-500">{start}–{end} of {total}</span>
      <div className="flex gap-1">
        <button onClick={() => onPageChange(Math.max(1, page - 1))} disabled={page === 1} className="px-2.5 py-1 rounded text-xs bg-zinc-800 hover:bg-zinc-700 disabled:opacity-30 text-zinc-400 transition-colors">Prev</button>
        <span className="px-2.5 py-1 text-xs text-zinc-500">{page}/{totalPages}</span>
        <button onClick={() => onPageChange(Math.min(totalPages, page + 1))} disabled={page >= totalPages} className="px-2.5 py-1 rounded text-xs bg-zinc-800 hover:bg-zinc-700 disabled:opacity-30 text-zinc-400 transition-colors">Next</button>
      </div>
    </div>
  )
}

function statusBadge(status: string) {
  const map: Record<string, 'success' | 'error' | 'warning' | 'info' | 'neutral'> = {
    active: 'success', passed: 'info', upgraded: 'success', funded: 'success',
    failed: 'error', disabled: 'error', disputed: 'error', error: 'error',
    pending: 'warning', pending_review: 'warning', awaiting_kyc: 'warning',
    approved: 'info', paid: 'success', rejected: 'error',
    cancelled: 'neutral', inactive: 'neutral', provisioning: 'warning',
    past_due: 'warning',
  }
  return <Badge status={map[status] || 'neutral'}>{status.replace(/_/g, ' ')}</Badge>
}

function kycProviderChip(provider?: string | null) {
  const raw = String(provider ?? '').trim().toLowerCase()
  const spec = raw === 'idenfy'
    ? { label: 'iDenfy', tone: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30', title: 'Verified by iDenfy — qualifies for payout release.' }
    : raw === 'manual'
      ? { label: 'manual', tone: 'bg-amber-500/15 text-amber-300 border-amber-500/30', title: 'Legacy MANUAL admin decision — does NOT qualify for payout release; the trader must complete iDenfy verification.' }
      : raw
        ? { label: raw, tone: 'bg-zinc-500/15 text-zinc-300 border-zinc-500/30', title: `KYC provider: ${raw}` }
        : { label: 'unknown', tone: 'bg-zinc-500/15 text-zinc-400 border-zinc-500/30', title: 'KYC provider not recorded or not readable — confirm on the user row before answering a payout question.' }
  return (
    <span
      className={`inline-flex items-center px-2 py-0.5 rounded-md border text-[10px] font-semibold uppercase tracking-wider ${spec.tone}`}
      title={spec.title}
    >
      {spec.label}
    </span>
  )
}

const REVIEW_REASON_LABELS: Record<string, string> = {
  fraud: 'Fraud',
  data_unverifiable: 'Data unverifiable',
  tradesea: 'Tradesea',
  wealthcharts: 'WealthCharts',
  integrity: 'Integrity',
}

function reviewReasonBadge(reviewReason?: string | null) {
  if (!reviewReason) return null
  const label = REVIEW_REASON_LABELS[reviewReason] || reviewReason.replace(/_/g, ' ')

  const tone = reviewReason === 'fraud'
    ? 'bg-red-500/15 text-red-300 border-red-500/30'
    : 'bg-amber-500/15 text-amber-300 border-amber-500/30'
  return (
    <span
      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[10px] font-semibold uppercase tracking-wider ${tone}`}
      title={`Routed to manual review - reason: ${label}`}
    >
      <svg className="w-3 h-3" fill="none" viewBox="0 0 24 24" strokeWidth={2.2} stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126zM12 15.75h.007v.008H12v-.008z" /></svg>
      Review: {label}
    </span>
  )
}

function SectionTitle({ children }: { children: React.ReactNode }) {
  return (
    <h2 className="flex items-center gap-2.5 text-[13px] font-semibold uppercase tracking-[0.14em] text-zinc-300 mb-4">
      <span className="w-1 h-4 rounded-full bg-gradient-to-b from-red-500 to-red-700" />
      {children}
    </h2>
  )
}

function SortHeader({ label, field, sort, onSort, align }: {
  label: string; field: string; align?: 'right'
  sort: { field: string; dir: 'asc' | 'desc' }
  onSort: (field: string) => void
}) {
  const active = sort.field === field
  return (
    <th
      onClick={() => onSort(field)}
      className={`py-3 px-4 text-xs font-medium uppercase tracking-wider text-zinc-500 cursor-pointer select-none hover:text-zinc-300 transition-colors ${align === 'right' ? 'text-right' : 'text-left'}`}
    >
      {label}
      {active && <span className="ml-1 text-red-400">{sort.dir === 'asc' ? '▲' : '▼'}</span>}
    </th>
  )
}

function MultiFilter({ label, options, selected, onChange }: {
  label: string
  options: { value: string; label: string }[]
  selected: string[]
  onChange: (vals: string[]) => void
}) {
  const toggle = (val: string) => {
    onChange(selected.includes(val) ? selected.filter(v => v !== val) : [...selected, val])
  }
  return (
    <div className="flex items-center gap-1">
      <span className="text-[10px] text-zinc-600 mr-0.5">{label}:</span>
      {options.map(o => {
        const active = selected.includes(o.value)
        return (
          <button key={o.value} onClick={() => toggle(o.value)}
            className={`px-2.5 py-0.5 text-[10px] font-semibold rounded-full border transition-all ${active ? 'bg-gradient-to-br from-red-500/25 to-red-600/15 border-red-500/50 text-red-300 shadow-sm shadow-red-500/10' : 'bg-zinc-800/60 border-zinc-700/60 text-zinc-400 hover:border-zinc-600 hover:text-zinc-300'}`}
          >{o.label}</button>
        )
      })}
    </div>
  )
}

function InfoRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex justify-between items-center py-2.5 border-b border-zinc-800 last:border-0 hover:bg-zinc-900/40 -mx-1 px-1 rounded transition-colors">
      <span className="text-[11px] text-zinc-500 uppercase tracking-[0.1em] font-medium">{label}</span>
      <span className="text-sm text-zinc-100 font-medium">{value || '—'}</span>
    </div>
  )
}

function StyleRulesReference() {
  const brands: { brand: StyleBrand; sub: string }[] = [
    { brand: 'gas', sub: 'Track style · Standard + Activation billing' },
    { brand: 'electric', sub: 'Street style' },
    { brand: 'diesel', sub: 'Instant funded · Electric rules' },
  ]
  return (
    <div className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl p-5 space-y-4">
      <div>
        <h3 className="text-sm font-semibold text-zinc-200">{BRAND.name} account styles</h3>
        <p className="text-xs text-zinc-500 mt-1">
          Display names map to persisted enums: <span className="text-zinc-300">Gas = track</span>,{' '}
          <span className="text-zinc-300">Electric = street</span>,{' '}
          <span className="text-zinc-300">Diesel = instant-funded (street funded rules)</span>. Each style keeps
          its own drawdown from the eval onward.
        </p>
      </div>
      <div className="rounded-lg border border-violet-500/30 bg-violet-500/5 p-3 text-[11px] text-violet-200">
        <strong>Eval drawdown by style (2026-07-05):</strong> Gas &amp; Electric evaluations share the same
        targets and contract limits — NO daily loss limit, NO consistency rule on either. The drawdown
        differs: Gas evals trail intraday; Electric evals use the end-of-day trailing drawdown (floor moves up only at session close) — the same
        style each account keeps once funded. The 30% consistency still applies only to FUNDED
        Electric/Diesel payouts. Neither style has a daily loss limit.
      </div>
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
        {brands.map(({ brand, sub }) => (
          <div key={brand} className="rounded-lg border border-zinc-700/50 bg-zinc-900/40 p-3">
            <div className="flex items-center gap-2 mb-1">
              <span className={`inline-flex items-center text-[10px] font-semibold uppercase tracking-wider rounded-full px-2 py-0.5 border ${STYLE_BRAND_BADGE_CLASS[brand]}`}>{STYLE_BRAND_LABEL[brand]}</span>
            </div>
            <div className="text-[10px] text-zinc-500 mb-2">{sub}</div>
            <div className="text-[11px] text-zinc-400 mb-2">{STYLE_BRAND_TAGLINE[brand]}</div>
            <div className="overflow-x-auto">
              <table className="w-full text-[11px]">
                <thead>
                  <tr className="text-left text-zinc-500 border-b border-zinc-700/50">
                    <th className="py-1 pr-2">Size</th>
                    <th className="py-1 pr-2 text-right">Target</th>
                    <th className="py-1 pr-2 text-right">Max DD</th>
                    <th className="py-1 pr-2 text-right">Consist.</th>
                    <th className="py-1 pr-2 text-right">Contracts</th>
                  </tr>
                </thead>
                <tbody>
                  {ACCOUNT_SIZES.map(size => {
                    const r = brandRulesForSize(brand, size)
                    return (
                      <tr key={size} className="border-b border-zinc-800/40 last:border-0">
                        <td className="py-1 pr-2 text-zinc-300">${(size / 1000).toFixed(0)}K</td>
                        <td className="py-1 pr-2 text-right text-emerald-400">${r.profitTarget.toLocaleString()}</td>
                        <td className="py-1 pr-2 text-right text-red-400">${r.maxDrawdown.toLocaleString()}</td>
                        <td className="py-1 pr-2 text-right text-zinc-300">{r.fundedConsistencyPct != null ? `${r.fundedConsistencyPct}%` : '—'}</td>
                        <td className="py-1 pr-2 text-right text-zinc-300">{r.fundedContracts}/{r.fundedContracts * 10}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
            <div className="text-[10px] text-zinc-500 mt-2">
              MAE deny: <span className="text-zinc-300">{brand === 'gas' ? '30%' : '50%'} of max drawdown</span>
              {' · '}DD type: <span className="text-zinc-300">{brand === 'diesel' ? 'trailing' : brandRulesForSize(brand, 50000).drawdownType === 'eod' ? 'end-of-day' : 'trailing'}</span>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

function AccountStylesTab({
  apiAction,
}: {
  apiAction: (url: string, method: string, body?: any, successMsg?: string) => Promise<any>
}) {
  const [rules, setRules] = useState<any[]>([])
  const [inUseRuleIds, setInUseRuleIds] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [expandedRuleId, setExpandedRuleId] = useState<string | null>(null)
  const [showCreate, setShowCreate] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [form, setForm] = useState({
    description: '',
    startingBalance: '',
    currency: 'USD',
    profitTargetMoney: '',
    maxDrawdownMoney: '',
    maxIntradayDrawdownMoney: '',
    maxContracts: '',
  })

  const fetchRules = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await fetch('/api/admin/trading-rules', { cache: 'no-store' })
      const data = await res.json()
      if (!res.ok || data.success === false) {
        setError(data.error || data.message || 'Failed to load rules')
        setRules([])
        setInUseRuleIds([])
      } else {
        setRules(Array.isArray(data.data) ? data.data : [])
        setInUseRuleIds(Array.isArray(data.inUseRuleIds) ? data.inUseRuleIds : [])
      }
    } catch (err: any) {
      setError(err?.message || 'Network error')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { fetchRules() }, [fetchRules])

  const inUseSet = new Set(inUseRuleIds)

  const fmtMoney = (n: any) => {
    const v = typeof n === 'number' ? n : Number(n)
    if (!Number.isFinite(v) || v === 0) return '—'
    return `$${v.toLocaleString()}`
  }

  const ruleId = (r: any) => r?.tradingRuleId || r?.ruleId || r?.id || ''

  const onSubmit = async () => {
    if (!form.description.trim() || !form.startingBalance || !form.profitTargetMoney || !form.maxDrawdownMoney) {
      return
    }
    setSubmitting(true)
    const payload: Record<string, any> = {
      action: 'create',
      description: form.description.trim(),
      startingBalance: Number(form.startingBalance),
      currency: form.currency,
      profitTargetMoney: Number(form.profitTargetMoney),
      maxDrawdownMoney: Number(form.maxDrawdownMoney),
    }
    if (form.maxIntradayDrawdownMoney) payload.maxIntradayDrawdownMoney = Number(form.maxIntradayDrawdownMoney)
    if (form.maxContracts) payload.maxContracts = Number(form.maxContracts)

    const data = await apiAction('/api/admin/trading-rules', 'POST', payload, `Rule "${payload.description}" created`)
    setSubmitting(false)
    if (data && data.success !== false) {
      setForm({ description: '', startingBalance: '', currency: 'USD', profitTargetMoney: '', maxDrawdownMoney: '', maxIntradayDrawdownMoney: '', maxContracts: '' })
      setShowCreate(false)
      fetchRules()
    }
  }

  return (
    <div className="space-y-6">
      <SectionTitle>Account Styles</SectionTitle>

      {

 }
      <StyleRulesReference />

      <div className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl p-5">
        <div className="flex items-center justify-between mb-4">
          <p className="text-xs text-zinc-500">
            Trading rules pulled live from Volumetrica. Rules tagged <Badge status="success">In use</Badge> are
            the ones our codebase routes new accounts to (50K / 100K / 150K eval &amp; funded). Click a row to
            inspect every field returned by the provider. <span className="text-zinc-400">Note: <code className="text-zinc-300">maxDrawdownMoney</code> is the trailing drawdown size — the floor trails the account's highest live equity (open positions included, per the 2026-07-08 equity-trailing switch) and never resets back down.</span>
          </p>
          <button
            onClick={() => fetchRules()}
            className="px-2.5 py-1 rounded-md text-xs font-medium border bg-zinc-700/50 text-zinc-300 hover:bg-zinc-700 border-zinc-600/50 transition-colors"
          >Refresh</button>
        </div>

        {loading && <div className="text-sm text-zinc-500 py-6 text-center">Loading rules…</div>}
        {error && !loading && <div className="text-sm text-red-400 py-4">Error: {error}</div>}

        {!loading && !error && (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-zinc-500 uppercase tracking-wider border-b border-zinc-700/50">
                  <th className="py-2 pr-4">Description</th>
                  <th className="py-2 pr-4 text-right">Starting Balance</th>
                  <th className="py-2 pr-4 text-right">Profit Target</th>
                  <th className="py-2 pr-4 text-right">Trailing DD</th>
                  <th className="py-2 pr-4 text-right">Intraday DD</th>
                  <th className="py-2 pr-4 text-right">Max Contracts</th>
                  <th className="py-2 pr-4">Currency</th>
                  <th className="py-2 pr-4">Rule ID</th>
                  <th className="py-2 pr-4"></th>
                </tr>
              </thead>
              <tbody>
                {rules.length === 0 && (
                  <tr><td colSpan={9} className="py-6 text-center text-zinc-500 text-sm">No rules returned by Volumetrica.</td></tr>
                )}
                {rules.map((r: any) => {
                  const id = ruleId(r)
                  const expanded = expandedRuleId === id
                  const inUse = inUseSet.has(id)
                  return (
                    <React.Fragment key={id || Math.random()}>
                      <tr
                        onClick={() => setExpandedRuleId(expanded ? null : id)}
                        className="border-t border-zinc-700/30 hover:bg-zinc-800/40 cursor-pointer align-top"
                      >
                        <td className="py-3 pr-4">
                          <div className="flex items-center gap-2">
                            <span className="text-zinc-200">{r.description || <span className="text-zinc-600">(no description)</span>}</span>
                            {inUse && <Badge status="success">In use</Badge>}
                          </div>
                        </td>
                        <td className="py-3 pr-4 text-right text-zinc-300 tabular-nums">{fmtMoney(r.startingBalance)}</td>
                        <td className="py-3 pr-4 text-right text-emerald-400 tabular-nums">{fmtMoney(r.profitTargetMoney)}</td>
                        <td className="py-3 pr-4 text-right text-red-400 tabular-nums">{fmtMoney(r.maxDrawdownMoney)}</td>
                        <td className="py-3 pr-4 text-right text-zinc-400 tabular-nums">{fmtMoney(r.maxIntradayDrawdownMoney)}</td>
                        <td className="py-3 pr-4 text-right text-zinc-300 tabular-nums">{r.maxContracts ?? '—'}</td>
                        <td className="py-3 pr-4 text-zinc-400 text-xs">{r.currency ?? '—'}</td>
                        <td className="py-3 pr-4 font-mono text-[10px] text-zinc-500">{id ? `${id.slice(0, 8)}…` : '—'}</td>
                        <td className="py-3 pr-4 text-zinc-500 text-xs">{expanded ? '▲' : '▼'}</td>
                      </tr>
                      {expanded && (
                        <tr className="bg-zinc-900/40">
                          <td colSpan={9} className="px-4 pb-4">
                            <div className="text-[10px] uppercase tracking-wider text-zinc-500 mb-2">Full rule (raw)</div>
                            <pre className="bg-zinc-900 border border-zinc-700 rounded p-3 text-xs text-zinc-300 overflow-x-auto max-h-[400px]">{JSON.stringify(r, null, 2)}</pre>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl p-5">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-medium text-zinc-300">Create new account style</h3>
          <button
            onClick={() => setShowCreate(s => !s)}
            className="px-2.5 py-1 rounded-md text-xs font-medium border bg-zinc-700/50 text-zinc-300 hover:bg-zinc-700 border-zinc-600/50 transition-colors"
          >{showCreate ? 'Cancel' : 'New rule'}</button>
        </div>

        {showCreate && (
          <div className="mt-5 grid grid-cols-1 md:grid-cols-2 gap-4">
            <Field label="Description *" >
              <input
                type="text"
                value={form.description}
                onChange={e => setForm(f => ({ ...f, description: e.target.value }))}
                placeholder="e.g. $25K Evaluation"
                className="w-full px-3 py-2 bg-zinc-900 border border-zinc-700 rounded-lg text-sm text-white placeholder-zinc-600 focus:outline-none focus:border-red-500"
              />
            </Field>
            <Field label="Currency">
              <select
                value={form.currency}
                onChange={e => setForm(f => ({ ...f, currency: e.target.value }))}
                className="w-full px-3 py-2 bg-zinc-900 border border-zinc-700 rounded-lg text-sm text-white focus:outline-none focus:border-red-500"
              >
                <option value="USD">USD</option>
                <option value="EUR">EUR</option>
              </select>
            </Field>
            <Field label="Starting Balance ($) *">
              <input
                type="number"
                value={form.startingBalance}
                onChange={e => setForm(f => ({ ...f, startingBalance: e.target.value }))}
                placeholder="50000"
                className="w-full px-3 py-2 bg-zinc-900 border border-zinc-700 rounded-lg text-sm text-white placeholder-zinc-600 focus:outline-none focus:border-red-500"
              />
            </Field>
            <Field label="Profit Target ($) *">
              <input
                type="number"
                value={form.profitTargetMoney}
                onChange={e => setForm(f => ({ ...f, profitTargetMoney: e.target.value }))}
                placeholder="2750"
                className="w-full px-3 py-2 bg-zinc-900 border border-zinc-700 rounded-lg text-sm text-white placeholder-zinc-600 focus:outline-none focus:border-red-500"
              />
            </Field>
            <Field label="Trailing Drawdown ($) *">
              <input
                type="number"
                value={form.maxDrawdownMoney}
                onChange={e => setForm(f => ({ ...f, maxDrawdownMoney: e.target.value }))}
                placeholder="2000"
                className="w-full px-3 py-2 bg-zinc-900 border border-zinc-700 rounded-lg text-sm text-white placeholder-zinc-600 focus:outline-none focus:border-red-500"
              />
            </Field>
            <Field label="Max Intraday Drawdown ($)">
              <input
                type="number"
                value={form.maxIntradayDrawdownMoney}
                onChange={e => setForm(f => ({ ...f, maxIntradayDrawdownMoney: e.target.value }))}
                placeholder="(optional)"
                className="w-full px-3 py-2 bg-zinc-900 border border-zinc-700 rounded-lg text-sm text-white placeholder-zinc-600 focus:outline-none focus:border-red-500"
              />
            </Field>
            <Field label="Max Contracts">
              <input
                type="number"
                value={form.maxContracts}
                onChange={e => setForm(f => ({ ...f, maxContracts: e.target.value }))}
                placeholder="5"
                className="w-full px-3 py-2 bg-zinc-900 border border-zinc-700 rounded-lg text-sm text-white placeholder-zinc-600 focus:outline-none focus:border-red-500"
              />
            </Field>

            <div className="md:col-span-2 flex items-center justify-end gap-2 pt-2">
              <button
                onClick={() => { setShowCreate(false); setForm({ description: '', startingBalance: '', currency: 'USD', profitTargetMoney: '', maxDrawdownMoney: '', maxIntradayDrawdownMoney: '', maxContracts: '' }) }}
                disabled={submitting}
                className="px-3 py-1.5 rounded-md text-xs font-medium border bg-zinc-700/50 text-zinc-300 hover:bg-zinc-700 border-zinc-600/50 transition-colors disabled:opacity-40"
              >Cancel</button>
              <button
                onClick={onSubmit}
                disabled={submitting || !form.description.trim() || !form.startingBalance || !form.profitTargetMoney || !form.maxDrawdownMoney}
                className="px-3 py-1.5 rounded-md text-xs font-medium bg-red-600 hover:bg-red-700 text-white transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
              >{submitting ? 'Creating…' : 'Create rule'}</button>
            </div>

            <p className="md:col-span-2 text-[10px] text-zinc-500 leading-relaxed">
              Volumetrica validates the rule server-side before creation; if any field is rejected the toast will
              surface the provider's error message. This form exposes the most-used fields — additional
              parameters (margin, weekly drawdown, daily loss limits, etc.) can still be edited directly in
              Volumetrica's admin until we expand this form.
            </p>
          </div>
        )}
      </div>
    </div>
  )
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="block text-xs font-medium text-zinc-400 mb-1.5">{label}</span>
      {children}
    </label>
  )
}

function DayOverridesTab({
  accounts,
  apiAction,
}: {
  accounts: Account[]
  apiAction: (url: string, method: string, body?: any, successMsg?: string) => Promise<any>
}) {
  const [query, setQuery] = useState('')
  const [pendingTd, setPendingTd] = useState<Record<string, string>>({})
  const [pendingWd, setPendingWd] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState<string | null>(null)

  const q = query.trim().toLowerCase()
  const matches = q
    ? accounts.filter(a =>
        a.id.toLowerCase().includes(q) ||
        (a.volumetricaAccountId || '').toLowerCase().includes(q) ||
        (a.volHeader || '').toLowerCase().includes(q) ||
        (a.userEmail || '').toLowerCase().includes(q) ||
        (a.userName || '').toLowerCase().includes(q),
      )
    : accounts.slice(0, 25)

  const save = async (a: Account, clear: boolean) => {
    const td = clear ? null : (pendingTd[a.id] === '' ? null : Number(pendingTd[a.id] ?? a.tradingDaysOverride ?? ''))
    const wd = clear ? null : (pendingWd[a.id] === '' ? null : Number(pendingWd[a.id] ?? a.winningDaysOverride ?? ''))
    setBusy(a.id)
    await apiAction('/api/admin/accounts/days-override', 'POST',
      { accountId: a.id, tradingDays: td, winningDays: wd },
      clear ? 'Overrides cleared' : 'Overrides saved')
    setBusy(null)
    if (clear) {
      setPendingTd(p => ({ ...p, [a.id]: '' }))
      setPendingWd(p => ({ ...p, [a.id]: '' }))
    }
  }

  return (
    <div className="space-y-6">
      <SectionTitle>Trading / Winning Day Overrides</SectionTitle>
      <div className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl p-5">
        <p className="text-xs text-zinc-500 mb-4">
          Pin the trading-day or winning-day count for an account. Eligibility and dashboard stats will both
          show the override instead of the computed value. Leave a field blank and press <em>Save</em> to clear
          just that field — or press <em>Clear</em> to wipe both. Use this to debug eligibility mismatches or
          to correct accounts whose Volumetrica response is incomplete.
        </p>
        <input
          type="text"
          placeholder="Search by account ID, Volumetrica ID, RED header, user email, or name…"
          value={query}
          onChange={e => setQuery(e.target.value)}
          className="w-full px-3 py-2 bg-zinc-900 border border-zinc-700 rounded-lg text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-red-500 mb-4"
        />
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-zinc-500 uppercase tracking-wider">
                <th className="py-2 pr-4">Account</th>
                <th className="py-2 pr-4">User</th>
                <th className="py-2 pr-4">Current Override</th>
                <th className="py-2 pr-4 w-32">Trading days</th>
                <th className="py-2 pr-4 w-32">Winning days</th>
                <th className="sticky right-0 z-20 bg-zinc-900 shadow-[-8px_0_8px_-8px_rgba(0,0,0,0.5)] py-2 pr-4 px-3">Actions</th>
              </tr>
            </thead>
            <tbody>
              {matches.length === 0 && (
                <tr>
                  <td colSpan={6} className="py-6 text-center text-zinc-500 text-sm">
                    {q ? 'No matching accounts.' : 'Loading accounts…'}
                  </td>
                </tr>
              )}
              {matches.map(a => {
                const tdVal = pendingTd[a.id] ?? (a.tradingDaysOverride == null ? '' : String(a.tradingDaysOverride))
                const wdVal = pendingWd[a.id] ?? (a.winningDaysOverride == null ? '' : String(a.winningDaysOverride))
                const hasOverride = a.tradingDaysOverride != null || a.winningDaysOverride != null
                return (
                  <tr key={a.id} className="border-t border-zinc-700/30 align-top">
                    <td className="py-3 pr-4">
                      <div className="text-red-400 font-bold text-xs">{a.volHeader || '—'}</div>
                      <div className="text-[10px] font-mono text-zinc-500 mt-0.5">{a.volumetricaAccountId}</div>
                      <div className="text-[10px] text-zinc-600 mt-0.5">{a.accountType} · ${(a.accountSize/1000).toFixed(0)}K · {a.status}</div>
                    </td>
                    <td className="py-3 pr-4">
                      <div className="text-zinc-300 text-xs">{a.userName || '—'}</div>
                      <div className="text-[10px] text-zinc-500">{a.userEmail || '—'}</div>
                    </td>
                    <td className="py-3 pr-4 text-xs">
                      {hasOverride ? (
                        <Badge status="warning">
                          T:{a.tradingDaysOverride ?? '—'} / W:{a.winningDaysOverride ?? '—'}
                        </Badge>
                      ) : (
                        <span className="text-zinc-600">none</span>
                      )}
                    </td>
                    <td className="py-3 pr-4">
                      <input
                        type="number"
                        min="0"
                        max="999"
                        value={tdVal}
                        onChange={e => setPendingTd(p => ({ ...p, [a.id]: e.target.value }))}
                        placeholder="—"
                        className="w-20 px-2 py-1 bg-zinc-900 border border-zinc-700 rounded text-xs text-white focus:outline-none focus:border-red-500"
                      />
                    </td>
                    <td className="py-3 pr-4">
                      <input
                        type="number"
                        min="0"
                        max="999"
                        value={wdVal}
                        onChange={e => setPendingWd(p => ({ ...p, [a.id]: e.target.value }))}
                        placeholder="—"
                        className="w-20 px-2 py-1 bg-zinc-900 border border-zinc-700 rounded text-xs text-white focus:outline-none focus:border-red-500"
                      />
                    </td>
                    <td className="sticky right-0 z-10 bg-zinc-900 shadow-[-8px_0_8px_-8px_rgba(0,0,0,0.5)] py-3 pr-4 px-3">
                      <div className="flex gap-1.5">
                        <ActionBtn variant="success" onClick={() => save(a, false)} disabled={busy === a.id}>
                          {busy === a.id ? '…' : 'Save'}
                        </ActionBtn>
                        {hasOverride && (
                          <ActionBtn variant="danger" onClick={() => save(a, true)} disabled={busy === a.id}>
                            Clear
                          </ActionBtn>
                        )}
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}

interface GrowthForecastRange { low: number; base: number; high: number }
interface GrowthForecastHorizon {
  revenueUsd: GrowthForecastRange
  totalUsers: GrowthForecastRange
  fundedTraders: GrowthForecastRange
  realProfitUsd: GrowthForecastRange
}
interface GrowthForecastCashPosition {
  inflows30dUsd: number
  outflows30dUsd: {
    volumetricaUsd: number
    payoutsUsd: number
    adSpendUsd: number
    otherUsd: number
    totalUsd: number
  }
  firmRetainedFromPayoutsUsd: number
  net30dDeltaUsd: number
  openLiabilitiesUsd: {
    pendingPayoutsUpperBoundUsd: number
    affiliatesOwedUsd: number
    totalUsd: number
  }
  currentCashOnHandUsd: number
  expectedEndOf30dCashUsd: number
  workingCapitalHealth: 'healthy' | 'tight' | 'negative'
  narrative: string
}

interface GrowthForecast {
  horizons: { '3_months': GrowthForecastHorizon; '6_months': GrowthForecastHorizon; '12_months': GrowthForecastHorizon }
  monthly_run_rate: { newUsersPerMonth: number; revenueUsdPerMonth: number; fundedTradersAddedPerMonth: number }
  cash_position?: GrowthForecastCashPosition
  key_assumptions: string[]
  top_growth_drivers: string[]
  top_risks: string[]
  data_quality_flags?: string[]
  confidence: 'low' | 'medium' | 'high'
  summary: string
}

function fmtUsd(n: number | undefined | null): string {
  if (n == null || !Number.isFinite(n)) return '—'
  if (Math.abs(n) >= 1_000_000) return `$${(n / 1_000_000).toFixed(1)}M`
  if (Math.abs(n) >= 1_000) return `$${(n / 1_000).toFixed(0)}K`
  return `$${Math.round(n).toLocaleString()}`
}
function fmtCount(n: number | undefined | null): string {
  if (n == null || !Number.isFinite(n)) return '—'
  return Math.round(n).toLocaleString()
}

interface AffAnalyticsRow {
  id: string
  email: string
  name: string
  affiliateCode: string | null
  commissionRate: number
  discountRate: number | null
  joinedAt: string
  clicks24h: number
  clicks7d: number
  clicks30d: number
  clicks90d: number
  clicksTotal: number
  firstClickAt: string | null
  lastClickAt: string | null
  daysSinceLastClick: number | null
  timeseries90d: Array<{ date: string; clicks: number }>
  topUtmSource: { value: string; count: number } | null
  topLandingPath: { value: string; count: number } | null
  signups: number
  signupsViaUtm: number
  paidCustomers: number
  repeatCustomers: number
  sales: number
  refundedSales: number
  refundRate: number
  revenueCents: number
  refundedRevenueCents: number
  aovCents: number
  rpcCents: number
  epcCents: number
  clickToSignupPct: number
  signupToSalePct: number
  clickToSalePct: number
  repeatPurchaseRatePct: number
  commissionEarnedCents: number
  commissionPendingCents: number
  commissionPaidCents: number
  activeLast7d: boolean
}

interface AffAnalyticsResponse {
  summary: {
    totalAffiliates: number
    activeLast7d: number
    totalClicks24h: number
    totalClicks7d: number
    totalClicks30d: number
    totalClicksAllTime: number
    totalRevenueCents: number
    totalRevenue30dCents: number
    totalCommissionPaidCents: number
    totalCommissionPendingCents: number
    totalSales: number
    totalSales30d: number
    meanEpcCents: number
    timeseries90d: Array<{ date: string; clicks: number }>
  }
  affiliates: AffAnalyticsRow[]
}

type SortKey =
  | 'name' | 'email' | 'affiliateCode' | 'joinedAt'
  | 'clicks24h' | 'clicks7d' | 'clicks30d' | 'clicks90d' | 'clicksTotal'
  | 'daysSinceLastClick' | 'signups' | 'paidCustomers' | 'sales' | 'refundRate'
  | 'revenueCents' | 'aovCents' | 'rpcCents' | 'epcCents'
  | 'clickToSignupPct' | 'signupToSalePct' | 'clickToSalePct' | 'repeatPurchaseRatePct'
  | 'commissionEarnedCents' | 'commissionPendingCents' | 'commissionPaidCents'

function Sparkline({ series, color = '#10b981', width = 110, height = 26 }: {
  series: Array<{ date: string; clicks: number }>
  color?: string
  width?: number
  height?: number
}) {
  if (!series || series.length === 0) {
    return <svg width={width} height={height} className="text-zinc-700" />
  }
  const values = series.map(p => p.clicks)
  const max = Math.max(1, ...values)
  const stepX = width / Math.max(1, series.length - 1)
  const points = values.map((v, i) => {
    const x = i * stepX
    const y = height - (v / max) * (height - 2) - 1
    return `${x.toFixed(1)},${y.toFixed(1)}`
  }).join(' ')
  const last = values[values.length - 1]
  const lastX = (values.length - 1) * stepX
  const lastY = height - (last / max) * (height - 2) - 1
  return (
    <svg width={width} height={height} className="overflow-visible">
      <polyline fill="none" stroke={color} strokeWidth="1.25" points={points} />
      <circle cx={lastX} cy={lastY} r={1.6} fill={color} />
    </svg>
  )
}

function MiniKpi({ label, value, sub, accent }: { label: string; value: string; sub?: string; accent?: 'green' | 'red' | 'blue' | 'amber' }) {
  const accentClass = accent === 'green' ? 'text-emerald-400'
    : accent === 'red' ? 'text-red-400'
    : accent === 'amber' ? 'text-amber-400'
    : accent === 'blue' ? 'text-blue-400'
    : 'text-white'
  return (
    <div className="bg-zinc-800/40 border border-zinc-700/50 rounded-lg p-3 min-w-0">
      <div className="text-[10px] font-medium text-zinc-500 uppercase tracking-wider mb-0.5 truncate">{label}</div>
      <div className={`text-lg font-bold ${accentClass} truncate`}>{value}</div>
      {sub && <div className="text-[10px] text-zinc-500 mt-0.5 truncate">{sub}</div>}
    </div>
  )
}

function fmtCents(cents: number, opts?: { dp?: number; compact?: boolean }): string {
  const dp = opts?.dp ?? 2
  const usd = cents / 100
  if (opts?.compact) {
    if (Math.abs(usd) >= 1_000_000) return `$${(usd / 1_000_000).toFixed(2)}M`
    if (Math.abs(usd) >= 1_000) return `$${(usd / 1_000).toFixed(1)}K`
  }
  return `$${usd.toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp })}`
}

function AffAnalyticsPanel() {
  const [data, setData] = useState<AffAnalyticsResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [sortKey, setSortKey] = useState<SortKey>('clicksTotal')
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc')

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await fetch('/api/admin/affiliate-analytics')
      if (!res.ok) {
        const j = await res.json().catch(() => ({}))
        throw new Error(j.error || `HTTP ${res.status}`)
      }
      const j: AffAnalyticsResponse = await res.json()
      setData(j)
    } catch (e: any) {
      setError(e?.message || 'Failed to load')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { load() }, [load])

  const toggleSort = useCallback((k: SortKey) => {
    setSortKey(prev => {
      if (prev === k) {
        setSortDir(d => d === 'asc' ? 'desc' : 'asc')
        return prev
      }
      setSortDir('desc')
      return k
    })
  }, [])

  const filteredSorted = useMemo(() => {
    if (!data) return [] as AffAnalyticsRow[]
    const q = search.trim().toLowerCase()
    let rows = data.affiliates
    if (q) {
      rows = rows.filter(r =>
        (r.email || '').toLowerCase().includes(q)
        || (r.name || '').toLowerCase().includes(q)
        || (r.affiliateCode || '').toLowerCase().includes(q)
        || (r.topUtmSource?.value || '').toLowerCase().includes(q)
      )
    }
    const dir = sortDir === 'asc' ? 1 : -1
    const sorted = [...rows].sort((a, b) => {
      const av = (a as any)[sortKey]
      const bv = (b as any)[sortKey]
      if (av == null && bv == null) return 0
      if (av == null) return 1
      if (bv == null) return -1
      if (typeof av === 'string' && typeof bv === 'string') {
        return av.localeCompare(bv) * dir
      }
      return (Number(av) - Number(bv)) * dir
    })
    return sorted
  }, [data, search, sortKey, sortDir])

  const SortTH = ({ k, children, align }: { k: SortKey; children: React.ReactNode; align?: 'right' | 'left' }) => (
    <th
      onClick={() => toggleSort(k)}
      className={`px-2 py-2 text-[10px] font-semibold text-zinc-400 uppercase tracking-wider cursor-pointer select-none hover:text-white whitespace-nowrap ${align === 'right' ? 'text-right' : 'text-left'}`}
    >
      <span className="inline-flex items-center gap-1">
        {children}
        {sortKey === k && (
          <span className="text-zinc-500">{sortDir === 'asc' ? '▲' : '▼'}</span>
        )}
      </span>
    </th>
  )

  const topAffByEpc = useMemo(() => {
    if (!data) return null
    return [...data.affiliates]
      .filter(a => a.clicksTotal >= 20)
      .sort((a, b) => b.epcCents - a.epcCents)[0] || null
  }, [data])

  if (loading) {
    return <div className="text-zinc-400 text-sm p-6">Loading affiliate analytics…</div>
  }
  if (error) {
    return (
      <div className="bg-red-950/30 border border-red-900/50 rounded-xl p-4 text-red-300 text-sm">
        Failed to load analytics: {error}
        <button onClick={load} className="ml-3 px-2 py-1 bg-red-900/40 rounded hover:bg-red-900/60">Retry</button>
      </div>
    )
  }
  if (!data) return null

  const s = data.summary
  return (
    <div className="space-y-4">
      { }
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
        <MiniKpi label="Active (7d)" value={fmtCount(s.activeLast7d)} sub={`of ${fmtCount(s.totalAffiliates)} affiliates`} accent="green" />
        <MiniKpi label="Clicks · 24h" value={fmtCount(s.totalClicks24h)} sub={`${fmtCount(s.totalClicks7d)} · 7d`} accent="blue" />
        <MiniKpi label="Clicks · 30d" value={fmtCount(s.totalClicks30d)} sub={`${fmtCount(s.totalClicksAllTime)} all-time`} accent="blue" />
        <MiniKpi label="Revenue · 30d" value={fmtCents(s.totalRevenue30dCents, { dp: 0, compact: true })} sub={`${fmtCount(s.totalSales30d)} sales`} accent="green" />
        <MiniKpi label="Commission · paid" value={fmtCents(s.totalCommissionPaidCents, { dp: 0, compact: true })} sub={`${fmtCents(s.totalCommissionPendingCents, { dp: 0, compact: true })} pending`} accent="amber" />
        <MiniKpi label="Mean EPC" value={fmtCents(s.meanEpcCents, { dp: 4 })} sub={topAffByEpc ? `top: ${topAffByEpc.affiliateCode}` : ''} accent="amber" />
      </div>

      { }
      <div className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl p-3 flex items-center gap-3">
        <div className="text-[10px] uppercase tracking-wider text-zinc-500">Site-wide clicks · 90d</div>
        <div className="flex-1"><Sparkline series={s.timeseries90d} width={600} height={32} color="#60a5fa" /></div>
        <div className="text-xs text-zinc-400 tabular-nums">{fmtCount(s.timeseries90d.reduce((acc, p) => acc + p.clicks, 0))} total</div>
      </div>

      { }
      <div className="flex items-center gap-2 flex-wrap">
        <input
          type="search"
          value={search}
          onChange={e => setSearch(e.target.value)}
          placeholder="Search email, name, code, source…"
          className="flex-1 min-w-[240px] bg-zinc-800/50 border border-zinc-700/50 rounded-lg px-3 py-1.5 text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-zinc-500"
        />
        <div className="text-xs text-zinc-500">{fmtCount(filteredSorted.length)} of {fmtCount(data.affiliates.length)}</div>
        <button onClick={load} className="px-3 py-1.5 bg-zinc-800 border border-zinc-700 rounded-lg text-xs text-zinc-300 hover:bg-zinc-700">Refresh</button>
        <a
          href="/api/admin/affiliate-analytics?format=csv"
          className="px-3 py-1.5 bg-zinc-800 border border-zinc-700 rounded-lg text-xs text-zinc-300 hover:bg-zinc-700 no-underline"
        >
          Export CSV
        </a>
      </div>

      { }
      <div className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl overflow-x-auto">
        <table className="w-full text-xs tabular-nums">
          <thead className="bg-zinc-900/60 sticky top-0">
            <tr>
              <th className="px-2 py-2 text-left text-[10px] font-semibold text-zinc-400 uppercase tracking-wider whitespace-nowrap">●</th>
              <SortTH k="name">Affiliate</SortTH>
              <SortTH k="affiliateCode">Code</SortTH>
              <th className="px-2 py-2 text-left text-[10px] font-semibold text-zinc-400 uppercase tracking-wider whitespace-nowrap">90d</th>
              <SortTH k="clicks24h" align="right">24h</SortTH>
              <SortTH k="clicks7d" align="right">7d</SortTH>
              <SortTH k="clicks30d" align="right">30d</SortTH>
              <SortTH k="clicksTotal" align="right">All</SortTH>
              <SortTH k="signups" align="right">Signups</SortTH>
              <SortTH k="paidCustomers" align="right">Paid</SortTH>
              <SortTH k="sales" align="right">Sales</SortTH>
              <SortTH k="clickToSignupPct" align="right">C→S %</SortTH>
              <SortTH k="signupToSalePct" align="right">S→$ %</SortTH>
              <SortTH k="clickToSalePct" align="right">C→$ %</SortTH>
              <SortTH k="repeatPurchaseRatePct" align="right">Repeat %</SortTH>
              <SortTH k="revenueCents" align="right">Revenue</SortTH>
              <SortTH k="aovCents" align="right">AOV</SortTH>
              <SortTH k="rpcCents" align="right">RPC</SortTH>
              <SortTH k="epcCents" align="right">EPC</SortTH>
              <SortTH k="refundRate" align="right">Refund %</SortTH>
              <SortTH k="commissionEarnedCents" align="right">Earned</SortTH>
              <SortTH k="commissionPendingCents" align="right">Pending</SortTH>
              <SortTH k="commissionPaidCents" align="right">Paid</SortTH>
              <th className="px-2 py-2 text-left text-[10px] font-semibold text-zinc-400 uppercase tracking-wider whitespace-nowrap">Top src</th>
              <th className="px-2 py-2 text-left text-[10px] font-semibold text-zinc-400 uppercase tracking-wider whitespace-nowrap">Top path</th>
              <SortTH k="daysSinceLastClick" align="right">Last click</SortTH>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-800/60">
            {filteredSorted.length === 0 && (
              <tr><td colSpan={26} className="px-3 py-6 text-center text-zinc-500">No affiliates match the current filter.</td></tr>
            )}
            {filteredSorted.map(r => {
              const ttl = r.clicksTotal
              const lastClick = r.daysSinceLastClick
              return (
                <tr key={r.id} className="hover:bg-zinc-800/40">
                  <td className="px-2 py-1.5">
                    <span
                      title={r.activeLast7d ? 'Clicked in last 7d' : 'Inactive'}
                      className={`inline-block w-1.5 h-1.5 rounded-full ${r.activeLast7d ? 'bg-emerald-400' : 'bg-zinc-700'}`}
                    />
                  </td>
                  <td className="px-2 py-1.5">
                    <div className="text-white text-xs">{r.name || '—'}</div>
                    <div className="text-zinc-500 text-[10px]">{r.email}</div>
                  </td>
                  <td className="px-2 py-1.5 font-mono text-zinc-200">{r.affiliateCode || '—'}</td>
                  <td className="px-2 py-1.5">
                    <Sparkline series={r.timeseries90d} color={r.activeLast7d ? '#10b981' : '#52525b'} />
                  </td>
                  <td className="px-2 py-1.5 text-right text-zinc-200">{fmtCount(r.clicks24h)}</td>
                  <td className="px-2 py-1.5 text-right text-zinc-200">{fmtCount(r.clicks7d)}</td>
                  <td className="px-2 py-1.5 text-right text-zinc-200">{fmtCount(r.clicks30d)}</td>
                  <td className="px-2 py-1.5 text-right text-white font-semibold">{fmtCount(ttl)}</td>
                  <td className="px-2 py-1.5 text-right text-zinc-200">{fmtCount(r.signups)}</td>
                  <td className="px-2 py-1.5 text-right text-zinc-200">{fmtCount(r.paidCustomers)}</td>
                  <td className="px-2 py-1.5 text-right text-zinc-200">{fmtCount(r.sales)}</td>
                  <td className="px-2 py-1.5 text-right text-zinc-300">{r.clickToSignupPct.toFixed(2)}%</td>
                  <td className="px-2 py-1.5 text-right text-zinc-300">{r.signupToSalePct.toFixed(2)}%</td>
                  <td className={`px-2 py-1.5 text-right font-semibold ${r.clickToSalePct >= 1 ? 'text-emerald-400' : 'text-zinc-300'}`}>{r.clickToSalePct.toFixed(3)}%</td>
                  <td className="px-2 py-1.5 text-right text-zinc-300">{r.repeatPurchaseRatePct.toFixed(1)}%</td>
                  <td className="px-2 py-1.5 text-right text-zinc-200">{fmtCents(r.revenueCents, { dp: 0, compact: true })}</td>
                  <td className="px-2 py-1.5 text-right text-zinc-400">{r.sales > 0 ? fmtCents(r.aovCents, { dp: 0 }) : '—'}</td>
                  <td className="px-2 py-1.5 text-right text-zinc-300">{ttl > 0 ? fmtCents(r.rpcCents, { dp: 4 }) : '—'}</td>
                  <td className={`px-2 py-1.5 text-right font-semibold ${r.epcCents > 0 ? 'text-amber-300' : 'text-zinc-500'}`}>{ttl > 0 ? fmtCents(r.epcCents, { dp: 4 }) : '—'}</td>
                  <td className={`px-2 py-1.5 text-right ${r.refundRate >= 5 ? 'text-red-400' : 'text-zinc-400'}`}>{r.refundRate.toFixed(1)}%</td>
                  <td className="px-2 py-1.5 text-right text-zinc-200">{fmtCents(r.commissionEarnedCents, { dp: 2 })}</td>
                  <td className="px-2 py-1.5 text-right text-amber-300">{fmtCents(r.commissionPendingCents, { dp: 2 })}</td>
                  <td className="px-2 py-1.5 text-right text-emerald-400">{fmtCents(r.commissionPaidCents, { dp: 2 })}</td>
                  <td className="px-2 py-1.5 text-zinc-400 truncate max-w-[120px]" title={r.topUtmSource ? `${r.topUtmSource.value} · ${r.topUtmSource.count}` : ''}>
                    {r.topUtmSource ? r.topUtmSource.value : '—'}
                  </td>
                  <td className="px-2 py-1.5 text-zinc-400 truncate max-w-[140px]" title={r.topLandingPath ? `${r.topLandingPath.value} · ${r.topLandingPath.count}` : ''}>
                    {r.topLandingPath ? r.topLandingPath.value : '—'}
                  </td>
                  <td className="px-2 py-1.5 text-right text-zinc-400">
                    {lastClick == null ? '—' : lastClick === 0 ? 'today' : `${lastClick}d`}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      <p className="text-[10px] text-zinc-600 leading-relaxed">
        Clicks come from <code>page_visits</code> joined on <code>utm_campaign</code> — raw page hits (no IP/session
        dedupe, no bot filter). Funnel attribution uses <code>users.referred_by</code> (email-level, not click-level).
        EPC = commission earned ÷ clicks · all-time. RPC = revenue ÷ clicks · all-time. Repeat % = referred users with ≥2 succeeded payments.
      </p>
    </div>
  )
}

interface FunnelStepData {
  eventType: string
  uniqueSessions: number
  dropOffFromPrevious: number
  dropOffPctFromPrevious: number
  dropOffFromStart: number
  dropOffPctFromStart: number
}

const FUNNEL_STEP_LABELS: Record<string, string> = {
  page_loaded: 'Landed on checkout',
  size_selected: 'Picked account size',
  payment_method_selected: 'Picked payment method',
  card_form_focused: 'Focused card form',
  card_submitted: 'Submitted card',
  card_succeeded: 'Card payment succeeded',
}

function CheckoutFunnelPanel() {
  const [data, setData] = useState<{ windowDays: number; steps: FunnelStepData[]; cryptoCompleted: number; cardFailed: number; promoApplied?: number; monotonicViolations?: number } | null>(null)
  const [loading, setLoading] = useState(false)
  const [days, setDays] = useState(30)

  const [expanded, setExpanded] = useState(false)

  useEffect(() => {
    if (!expanded) return
    let cancelled = false
    setLoading(true)
    fetch(`/api/admin/checkout-funnel?days=${days}`)
      .then(r => r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`)))
      .then(d => { if (!cancelled) setData(d) })
      .catch(() => { if (!cancelled) setData(null) })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [days, expanded])

  const start = data?.steps?.[0]?.uniqueSessions || 0

  return (
    <div className="bg-zinc-800/50 border border-zinc-700/50 rounded-xl overflow-hidden">
      <button
        type="button"
        onClick={() => setExpanded(v => !v)}
        className="w-full flex items-center justify-between px-5 py-4 border-b border-zinc-700/50 gap-3 flex-wrap text-left hover:bg-zinc-800/30 transition-colors"
        aria-expanded={expanded}
      >
        <div className="flex items-center gap-3 min-w-0">
          <span className={`text-zinc-500 text-xs transition-transform inline-block ${expanded ? 'rotate-90' : ''}`}>▶</span>
          <div>
            <h3 className="text-sm font-semibold text-zinc-200 uppercase tracking-wider">Checkout Funnel</h3>
            <p className="text-xs text-zinc-500 mt-0.5">Unique sessions reaching each step over the last {data?.windowDays || days} days · where buyers drop off</p>
          </div>
        </div>
        {expanded && (
          <select
            value={days}
            onClick={e => e.stopPropagation()}
            onChange={e => setDays(parseInt(e.target.value, 10))}
            className="bg-zinc-900 border border-zinc-700 text-zinc-200 text-xs rounded-md px-2 py-1"
          >
            <option value={7}>Last 7 days</option>
            <option value={30}>Last 30 days</option>
            <option value={90}>Last 90 days</option>
          </select>
        )}
      </button>

      {!expanded ? null : loading ? (
        <div className="px-5 py-8 text-center text-sm text-zinc-500">Loading funnel…</div>
      ) : !data || data.steps.length === 0 || start === 0 ? (
        <div className="px-5 py-8 text-center text-sm text-zinc-500">
          No funnel events yet. Events will appear as buyers walk through the checkout page.
        </div>
      ) : (
        <div className="p-5">
          {(data.monotonicViolations ?? 0) > 0 && (
            <div className="mb-3 p-3 rounded-lg bg-amber-900/20 border border-amber-700/40 text-xs text-amber-300">
              ⚠ {data.monotonicViolations} session-step{data.monotonicViolations === 1 ? '' : 's'} skipped an earlier funnel event (browser back-button, network hiccup, or events lost). Drop-off math still works but treat absolute counts with care.
            </div>
          )}
          <div className="space-y-2">
            {data.steps.map(step => {
              const pctOfStart = start > 0 ? (step.uniqueSessions / start) * 100 : 0
              return (
                <div key={step.eventType} className="bg-zinc-900/50 rounded-lg p-3">
                  <div className="flex items-center justify-between mb-1.5">
                    <div className="text-sm font-medium text-zinc-200">{FUNNEL_STEP_LABELS[step.eventType] || step.eventType}</div>
                    <div className="text-sm tabular-nums text-zinc-300">
                      <span className="font-semibold text-white">{step.uniqueSessions.toLocaleString()}</span>
                      <span className="text-zinc-500"> · {pctOfStart.toFixed(1)}% of start</span>
                    </div>
                  </div>
                  <div className="h-2 rounded bg-zinc-800 overflow-hidden">
                    <div
                      className="h-full bg-emerald-500/70"
                      style={{ width: `${Math.max(0, Math.min(100, pctOfStart))}%` }}
                    />
                  </div>
                  {step.dropOffFromPrevious > 0 && (
                    <div className="mt-1.5 text-[11px] text-amber-400">
                      ↓ {step.dropOffFromPrevious.toLocaleString()} dropped off from previous step ({step.dropOffPctFromPrevious}%)
                    </div>
                  )}
                </div>
              )
            })}
          </div>

          <div className="mt-4 grid grid-cols-3 gap-3">
            <div className="bg-zinc-900/50 rounded-lg p-3">
              <div className="text-[10px] uppercase tracking-wider text-zinc-500">Card Failures</div>
              <div className="text-lg font-semibold text-red-400 tabular-nums">{data.cardFailed.toLocaleString()}</div>
            </div>
            <div className="bg-zinc-900/50 rounded-lg p-3">
              <div className="text-[10px] uppercase tracking-wider text-zinc-500">Crypto Completed</div>
              <div className="text-lg font-semibold text-amber-400 tabular-nums">{data.cryptoCompleted.toLocaleString()}</div>
            </div>
            <div className="bg-zinc-900/50 rounded-lg p-3">
              <div className="text-[10px] uppercase tracking-wider text-zinc-500">Promo Adoption</div>
              <div className="text-lg font-semibold text-blue-300 tabular-nums">{(data.promoApplied ?? 0).toLocaleString()}</div>
              <div className="text-[10px] text-zinc-500">optional; not a funnel gate</div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

function GrowthForecastPanel({
  result, loading, error, onRun,
}: {
  result: { forecast: GrowthForecast; generatedAt: string; model: string; tokens?: { input: number; output: number } } | null
  loading: boolean
  error: string | null
  onRun: () => void
}) {
  const forecast = result?.forecast
  const confidenceColor =
    forecast?.confidence === 'high' ? 'text-green-400'
    : forecast?.confidence === 'medium' ? 'text-amber-400'
    : 'text-zinc-400'

  return (
    <div className="bg-zinc-800/50 border border-zinc-700/50 rounded-xl overflow-hidden">
      <div className="flex items-center justify-between px-5 py-4 border-b border-zinc-700/50 gap-3 flex-wrap">
        <div>
          <h3 className="text-sm font-semibold text-zinc-200 uppercase tracking-wider">Growth Forecast (Opus 4.7)</h3>
          <p className="text-xs text-zinc-500 mt-0.5">
            On-demand projection of revenue, users, funded traders, and real profit at 3 / 6 / 12 months.
            {result?.generatedAt && (
              <> · Generated {new Date(result.generatedAt).toLocaleString()}</>
            )}
          </p>
        </div>
        <button
          onClick={onRun}
          disabled={loading}
          className="px-4 py-2 text-xs font-medium rounded-md bg-red-600 hover:bg-red-700 text-white transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {loading ? 'Forecasting…' : result ? 'Re-run Forecast' : 'Run Forecast'}
        </button>
      </div>

      {error && (
        <div className="px-5 py-4 text-sm text-red-300 bg-red-900/20 border-b border-red-800/40">
          {error}
        </div>
      )}

      {!forecast && !loading && !error && (
        <div className="px-5 py-8 text-center text-sm text-zinc-500">
          Click <span className="text-zinc-300">Run Forecast</span> to ask Opus 4.7 for a projection based on the current dashboard KPIs.
        </div>
      )}

      {loading && (
        <div className="px-5 py-8 text-center text-sm text-zinc-400">
          Opus 4.7 is analyzing current KPIs… (this typically takes 10–25s)
        </div>
      )}

      {forecast && (
        <div className="p-5 space-y-5">
          { }
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <div className="bg-zinc-900/60 rounded-lg p-3">
              <div className="text-[10px] uppercase tracking-wider text-zinc-500">New Users / Month</div>
              <div className="text-lg font-semibold text-white mt-0.5">{fmtCount(forecast.monthly_run_rate?.newUsersPerMonth)}</div>
            </div>
            <div className="bg-zinc-900/60 rounded-lg p-3">
              <div className="text-[10px] uppercase tracking-wider text-zinc-500">Revenue / Month</div>
              <div className="text-lg font-semibold text-green-400 mt-0.5">{fmtUsd(forecast.monthly_run_rate?.revenueUsdPerMonth)}</div>
            </div>
            <div className="bg-zinc-900/60 rounded-lg p-3">
              <div className="text-[10px] uppercase tracking-wider text-zinc-500">Funded Traders Added / Month</div>
              <div className="text-lg font-semibold text-amber-400 mt-0.5">{fmtCount(forecast.monthly_run_rate?.fundedTradersAddedPerMonth)}</div>
            </div>
            <div className="bg-zinc-900/60 rounded-lg p-3">
              <div className="text-[10px] uppercase tracking-wider text-zinc-500">Confidence</div>
              <div className={`text-lg font-semibold uppercase mt-0.5 ${confidenceColor}`}>{forecast.confidence || '—'}</div>
            </div>
          </div>

          { }
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-[10px] uppercase tracking-wider text-zinc-500 border-b border-zinc-700/50">
                  <th className="py-2 pr-3">Horizon</th>
                  <th className="py-2 pr-3">Revenue (low · base · high)</th>
                  <th className="py-2 pr-3">Total Users</th>
                  <th className="py-2 pr-3">Funded Traders</th>
                  <th className="py-2">Real Profit</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800">
                {(['3_months', '6_months', '12_months'] as const).map(key => {
                  const h = forecast.horizons?.[key]
                  if (!h) return null
                  const label = key.replace('_', ' ')
                  return (
                    <tr key={key} className="text-zinc-200">
                      <td className="py-2 pr-3 font-medium capitalize">{label}</td>
                      <td className="py-2 pr-3 text-green-300">
                        {fmtUsd(h.revenueUsd?.low)} · <span className="font-semibold">{fmtUsd(h.revenueUsd?.base)}</span> · {fmtUsd(h.revenueUsd?.high)}
                      </td>
                      <td className="py-2 pr-3">
                        {fmtCount(h.totalUsers?.low)} · <span className="font-semibold">{fmtCount(h.totalUsers?.base)}</span> · {fmtCount(h.totalUsers?.high)}
                      </td>
                      <td className="py-2 pr-3 text-amber-300">
                        {fmtCount(h.fundedTraders?.low)} · <span className="font-semibold">{fmtCount(h.fundedTraders?.base)}</span> · {fmtCount(h.fundedTraders?.high)}
                      </td>
                      <td className="py-2 text-blue-300">
                        {fmtUsd(h.realProfitUsd?.low)} · <span className="font-semibold">{fmtUsd(h.realProfitUsd?.base)}</span> · {fmtUsd(h.realProfitUsd?.high)}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>

          {

 }
          {forecast.cash_position && (() => {
            const cp = forecast.cash_position
            const healthColor =
              cp.workingCapitalHealth === 'healthy' ? 'text-emerald-400'
              : cp.workingCapitalHealth === 'tight' ? 'text-amber-400'
              : 'text-red-400'
            const healthBadge =
              cp.workingCapitalHealth === 'healthy' ? 'bg-emerald-900/30 border-emerald-700/60'
              : cp.workingCapitalHealth === 'tight' ? 'bg-amber-900/30 border-amber-700/60'
              : 'bg-red-900/30 border-red-700/60'
            const netPositive = cp.net30dDeltaUsd >= 0
            return (
              <div className="bg-zinc-900/60 rounded-lg p-4 space-y-4 border border-zinc-700/40">
                <div className="flex items-baseline justify-between gap-3 flex-wrap">
                  <div className="text-[10px] uppercase tracking-wider text-zinc-400">
                    Cash Position (last 30 days)
                  </div>
                  <div className={`text-[11px] px-2 py-0.5 rounded border ${healthBadge}`}>
                    <span className={`font-semibold uppercase ${healthColor}`}>{cp.workingCapitalHealth}</span>
                  </div>
                </div>

                { }
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                  <div className="bg-zinc-800/50 rounded-md p-3">
                    <div className="text-[10px] uppercase text-zinc-500">Cash on hand</div>
                    <div className="text-lg font-semibold text-white mt-0.5 tabular-nums">{fmtUsd(cp.currentCashOnHandUsd)}</div>
                  </div>
                  <div className="bg-zinc-800/50 rounded-md p-3">
                    <div className="text-[10px] uppercase text-zinc-500">Net 30d Δ</div>
                    <div className={`text-lg font-semibold mt-0.5 tabular-nums ${netPositive ? 'text-emerald-400' : 'text-red-400'}`}>
                      {netPositive ? '+' : '−'}{fmtUsd(Math.abs(cp.net30dDeltaUsd))}
                    </div>
                  </div>
                  <div className="bg-zinc-800/50 rounded-md p-3">
                    <div className="text-[10px] uppercase text-zinc-500">Open Liabilities</div>
                    <div className="text-lg font-semibold text-amber-300 mt-0.5 tabular-nums">{fmtUsd(cp.openLiabilitiesUsd?.totalUsd)}</div>
                  </div>
                  <div className="bg-zinc-800/50 rounded-md p-3">
                    <div className="text-[10px] uppercase text-zinc-500">Expected end-of-30d</div>
                    <div className={`text-lg font-semibold mt-0.5 tabular-nums ${cp.expectedEndOf30dCashUsd >= 0 ? 'text-white' : 'text-red-400'}`}>
                      {fmtUsd(cp.expectedEndOf30dCashUsd)}
                    </div>
                  </div>
                </div>

                { }
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div className="bg-zinc-800/30 rounded-md p-3">
                    <div className="text-[10px] uppercase text-emerald-400 mb-1.5">Inflows</div>
                    <div className="flex justify-between text-xs text-zinc-200">
                      <span>Revenue (30d)</span>
                      <span className="font-semibold tabular-nums text-emerald-300">{fmtUsd(cp.inflows30dUsd)}</span>
                    </div>
                    <div className="flex justify-between text-xs text-zinc-300 mt-1 pt-1 border-t border-zinc-700/30">
                      <span className="text-zinc-500">+ firm-retained on payouts</span>
                      <span className="tabular-nums">{fmtUsd(cp.firmRetainedFromPayoutsUsd)}</span>
                    </div>
                  </div>
                  <div className="bg-zinc-800/30 rounded-md p-3">
                    <div className="text-[10px] uppercase text-red-400 mb-1.5">Outflows</div>
                    <div className="space-y-1 text-xs text-zinc-200">
                      <div className="flex justify-between"><span>Volumetrica</span><span className="tabular-nums">{fmtUsd(cp.outflows30dUsd?.volumetricaUsd)}</span></div>
                      <div className="flex justify-between"><span>Payouts (gross)</span><span className="tabular-nums">{fmtUsd(cp.outflows30dUsd?.payoutsUsd)}</span></div>
                      <div className="flex justify-between"><span>Ads</span><span className="tabular-nums">{fmtUsd(cp.outflows30dUsd?.adSpendUsd)}</span></div>
                      <div className="flex justify-between"><span>Other Mercury</span><span className="tabular-nums">{fmtUsd(cp.outflows30dUsd?.otherUsd)}</span></div>
                      <div className="flex justify-between pt-1 border-t border-zinc-700/30 font-semibold">
                        <span>Total</span>
                        <span className="tabular-nums text-red-300">{fmtUsd(cp.outflows30dUsd?.totalUsd)}</span>
                      </div>
                    </div>
                  </div>
                </div>

                { }
                <div className="bg-zinc-800/30 rounded-md p-3">
                  <div className="text-[10px] uppercase text-amber-400 mb-1.5">Open Liabilities (owed but unpaid)</div>
                  <div className="space-y-1 text-xs text-zinc-200">
                    <div className="flex justify-between"><span>Pending payouts (upper bound)</span><span className="tabular-nums">{fmtUsd(cp.openLiabilitiesUsd?.pendingPayoutsUpperBoundUsd)}</span></div>
                    <div className="flex justify-between"><span>Affiliates owed</span><span className="tabular-nums">{fmtUsd(cp.openLiabilitiesUsd?.affiliatesOwedUsd)}</span></div>
                  </div>
                </div>

                {cp.narrative && (
                  <div className="text-xs text-zinc-400 leading-relaxed border-l-2 border-zinc-700 pl-3">
                    {cp.narrative}
                  </div>
                )}
              </div>
            )
          })()}

          { }
          {forecast.summary && (
            <div className="bg-zinc-900/60 rounded-lg p-4 text-sm text-zinc-200 leading-relaxed">
              {forecast.summary}
            </div>
          )}

          {forecast.data_quality_flags && forecast.data_quality_flags.length > 0 && (
            <div className="bg-amber-950/30 border border-amber-700/40 rounded-lg p-3">
              <div className="text-[10px] uppercase tracking-wider text-amber-400 mb-2">Data Quality Flags</div>
              <ul className="text-xs text-amber-100 space-y-1 list-disc list-inside">
                {forecast.data_quality_flags.map((f, i) => <li key={i}>{f}</li>)}
              </ul>
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div className="bg-zinc-900/60 rounded-lg p-3">
              <div className="text-[10px] uppercase tracking-wider text-green-400 mb-2">Top Growth Drivers</div>
              <ul className="text-xs text-zinc-300 space-y-1 list-disc list-inside">
                {(forecast.top_growth_drivers || []).map((d, i) => <li key={i}>{d}</li>)}
              </ul>
            </div>
            <div className="bg-zinc-900/60 rounded-lg p-3">
              <div className="text-[10px] uppercase tracking-wider text-red-400 mb-2">Top Risks</div>
              <ul className="text-xs text-zinc-300 space-y-1 list-disc list-inside">
                {(forecast.top_risks || []).map((r, i) => <li key={i}>{r}</li>)}
              </ul>
            </div>
            <div className="bg-zinc-900/60 rounded-lg p-3">
              <div className="text-[10px] uppercase tracking-wider text-zinc-400 mb-2">Key Assumptions</div>
              <ul className="text-xs text-zinc-300 space-y-1 list-disc list-inside">
                {(forecast.key_assumptions || []).map((a, i) => <li key={i}>{a}</li>)}
              </ul>
            </div>
          </div>

          {result?.tokens && (
            <div className="text-[10px] text-zinc-600 text-right">
              {result.model} · {result.tokens.input.toLocaleString()} in / {result.tokens.output.toLocaleString()} out tokens
            </div>
          )}
        </div>
      )}
    </div>
  )
}

export default function AdminPage() {
  const router = useRouter()

  const [users, setUsers] = useState<User[]>([])
  const [accounts, setAccounts] = useState<Account[]>([])
  const [payouts, setPayouts] = useState<PayoutRequest[]>([])
  const [paidWiseReconciliation, setPaidWiseReconciliation] = useState<any>(null)
  const [paidWiseReconciliationLoading, setPaidWiseReconciliationLoading] = useState(false)
  const [paidWiseReconciliationError, setPaidWiseReconciliationError] = useState<string | null>(null)
  const [kycSubmissions, setKycSubmissions] = useState<KycSubmission[]>([])
  const [kycCounts, setKycCounts] = useState({ pending: 0, inReview: 0, approved: 0, rejected: 0 })
  const [affiliates, setAffiliates] = useState<any[]>([])
  const [commissions, setCommissions] = useState<any[]>([])
  const [affiliatePayouts, setAffiliatePayouts] = useState<any[]>([])
  const [coupons, setCoupons] = useState<any[]>([])
  const [affiliateStats, setAffiliateStats] = useState({ totalAffiliates: 0, totalOwed: 0, pendingCommissions: 0, paidCommissions: 0, totalSales: 0, totalRevenue: 0 })
  const [bulkDiscountPercent, setBulkDiscountPercent] = useState<string>('')
  const [revenueStats, setRevenueStats] = useState({ total: 0, stripeTotal: 0, whopTotal: 0, instasettleTotal: 0, authnetTotal: 0, paymentCount: 0, stripeCount: 0, whopCount: 0, instasettleCount: 0, authnetCount: 0 })
  const [visitStats, setVisitStats] = useState({ total: 0, today: 0, thisWeek: 0, thisMonth: 0, checkoutTotal: 0, checkoutToday: 0, checkoutThisWeek: 0, checkoutThisMonth: 0, pageLoadsTotal: 0, pageLoadsToday: 0, pageLoadsThisWeek: 0, pageLoadsThisMonth: 0, checkoutLoadsTotal: 0 })

  const [overviewStats, setOverviewStats] = useState({
    users: { active: 0, total: 0 },
    accounts: { passed: 0, failed: 0, funded: 0, evaluations: 0, passRate: 0, totalFundingUsd: 0, fundedTraderCount: 0 },

    orders: { paidOrders: 0, distinctBuyers: 0, paidOrdersThisMonth: 0, revenueThisMonthUsd: 0, totalRevenueUsd: 0 },
    payouts: {
      pending: 0, paid: 0, totalPaidUsd: 0, uniqueRecipients: 0, avgPaidUsd: 0,
      conductEvaluatedTotal: 0,
      avgMaePct: 0, maeSampleN: 0,
      avgHardDoublings: 0, doublingsSampleN: 0,
      avgScheduledEvents: 0, scheduledSampleN: 0,
      avgOverTradingMaxDayTrades: 0, overTradingSampleN: 0,
      avgProfitConcentrationTop1Pct: 0, profitConcentrationSampleN: 0,
      avgBotLikeInstantWins: 0, botLikeSampleN: 0,
    },
  })

  const [overviewKpis, setOverviewKpis] = useState<AdminOverviewKpis | null>(null)
  const [overviewKpiError, setOverviewKpiError] = useState<string | null>(null)
  const [overviewRefreshKey, setOverviewRefreshKey] = useState(0)
  const [checkoutVisits, setCheckoutVisits] = useState<Array<{ email: string; name: string | null; accountSize: string | null; billingStyle: string | null; paymentMethod: string | null; lastVisitedAt: string; visitCount: number; purchased: boolean; ordersCount: number; totalSpentUsd: number; firstPurchaseAt: string | null }>>([])
  const [failedProvisioning, setFailedProvisioning] = useState<any[]>([])
  const [webhookLogs, setWebhookLogs] = useState<any[]>([])
  const [webhookSummary, setWebhookSummary] = useState<any>(null)
  const [webhookFilter, setWebhookFilter] = useState<string | null>(null)
  const [webhookLoading, setWebhookLoading] = useState(false)

  const [loading, setLoading] = useState(true)
  const [updating, setUpdating] = useState<string | null>(null)

  const [mobileNavOpen, setMobileNavOpen] = useState(false)

  const [forecastResult, setForecastResult] = useState<any | null>(null)
  const [forecastLoading, setForecastLoading] = useState(false)
  const [forecastError, setForecastError] = useState<string | null>(null)

  const [volBillDueDay, setVolBillDueDay] = useState<string>('')
  const [volBillAmountUsd, setVolBillAmountUsd] = useState<string>('')
  const [volBillLoading, setVolBillLoading] = useState(false)
  const [volBillUpdatedAt, setVolBillUpdatedAt] = useState<string | null>(null)
  const fetchVolBillSettings = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/settings/vol-bill')
      if (!res.ok) return
      const data = await res.json()
      setVolBillDueDay(data?.dueDay != null ? String(data.dueDay) : '')
      setVolBillAmountUsd(data?.amountUsd != null ? String(data.amountUsd) : '')
      setVolBillUpdatedAt(data?.updatedAt ?? null)
    } catch (err) {
      console.error('[Admin] fetchVolBillSettings:', err)
    }
  }, [])
  const saveVolBillSettings = useCallback(async () => {
    setVolBillLoading(true)
    try {
      const payload: { dueDay?: number | null; amountUsd?: number | null } = {}
      if (volBillDueDay.trim() !== '') {
        const n = parseInt(volBillDueDay, 10)
        if (Number.isInteger(n) && n >= 1 && n <= 28) {
          payload.dueDay = n
        } else {
          showToast('error', 'Due day must be 1–28')
          setVolBillLoading(false)
          return
        }
      }
      if (volBillAmountUsd.trim() === '') {
        payload.amountUsd = null
      } else {
        const a = parseFloat(volBillAmountUsd)
        if (Number.isFinite(a) && a >= 0) {
          payload.amountUsd = a
        } else {
          showToast('error', 'Amount must be a non-negative number')
          setVolBillLoading(false)
          return
        }
      }
      const res = await fetch('/api/admin/settings/vol-bill', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Save failed')
      setVolBillUpdatedAt(data?.updatedAt ?? null)
      showToast('success', 'Vol invoice settings saved')
    } catch (err: any) {
      showToast('error', err?.message || 'Save failed')
    } finally {
      setVolBillLoading(false)
    }

  }, [volBillDueDay, volBillAmountUsd])
  const runGrowthForecast = useCallback(async () => {
    setForecastLoading(true)
    setForecastError(null)
    try {
      const res = await fetch('/api/admin/forecast-growth', { method: 'POST' })
      const data = await res.json()
      if (!res.ok) throw new Error(data?.error || `Forecast failed (HTTP ${res.status})`)
      setForecastResult(data)
    } catch (err: any) {
      setForecastError(err?.message || 'Forecast failed')
    } finally {
      setForecastLoading(false)
    }
  }, [])

  const [giveawayList, setGiveawayList] = useState<any[]>([])
  const [giveawayMonitor, setGiveawayMonitor] = useState<{ giveaway: any; stats: any; participants: any[]; recent?: any[] } | null>(null)
  const [giveawayLoading, setGiveawayLoading] = useState(false)
  const [createGiveawayForm, setCreateGiveawayForm] = useState({ slug: '', title: '', description: '', prizeLabel: '', heroImageUrl: '', videoUrl: '', requiredPromoCode: '', endsAt: '' })
  const [creatingGiveaway, setCreatingGiveaway] = useState(false)

  const fetchGiveawayList = useCallback(async () => {
    setGiveawayLoading(true)
    try {
      const res = await fetch('/api/admin/giveaway')
      const data = await res.json()
      setGiveawayList(data.giveaways || [])

      const active = (data.giveaways || []).find((g: any) => g.status === 'active') || data.giveaways?.[0]
      if (active) {
        const monRes = await fetch(`/api/admin/giveaway/${active.id}/entries`)
        const monData = await monRes.json()
        if (monRes.ok) setGiveawayMonitor(monData)
      }
    } catch (err: any) {
      console.error('[Admin Giveaway] fetch failed:', err)
    } finally {
      setGiveawayLoading(false)
    }
  }, [])
  const [expandedPayout, setExpandedPayout] = useState<string | null>(null)

  const [payoutFilter, setPayoutFilter] = useState<'all' | 'pending' | 'pending_review' | 'awaiting_kyc' | 'approved' | 'paid' | 'rejected'>('all')

  const [payoutSort, setPayoutSort] = useState<'recent' | 'oldest' | 'amount-high' | 'amount-low'>('recent')

  const [payoutSearch, setPayoutSearch] = useState('')

  const visiblePayouts = useMemo(() => {
    const q = payoutSearch.trim().toLowerCase()
    const filtered = payouts.filter(p => {
      if (payoutFilter !== 'all' && p.status !== payoutFilter) return false
      if (!q) return true

      return [p.userName, p.userEmail, p.volHeader, p.accountExternalId, p.accountId, p.status, p.paymentMethod, p.id, String(p.amount)]
        .some(v => v != null && String(v).toLowerCase().includes(q))
    })
    const ts = (p: any) => (p.createdAt ? new Date(p.createdAt).getTime() : 0)
    return [...filtered].sort((a, b) => {
      switch (payoutSort) {
        case 'oldest': return ts(a) - ts(b)
        case 'amount-high': return Number(b.amount) - Number(a.amount)
        case 'amount-low': return Number(a.amount) - Number(b.amount)
        case 'recent':
        default: return ts(b) - ts(a)
      }
    })
  }, [payouts, payoutFilter, payoutSearch, payoutSort])

  const payoutStatusCounts = useMemo(() => {
    const c: Record<string, number> = {}
    for (const p of payouts) c[p.status] = (c[p.status] || 0) + 1
    return c
  }, [payouts])

  const affiliatesById = useMemo(() => {
    const m = new Map<string, any>()
    for (const a of affiliates) m.set(a.id, a)
    return m
  }, [affiliates])

  const [evalRunning, setEvalRunning] = useState<string | null>(null)
  const [evalReport, setEvalReport] = useState<{ payoutId: string; report: any; meta: any } | null>(null)

  const [evalMsgDraft, setEvalMsgDraft] = useState('')
  const [evalMsgOriginal, setEvalMsgOriginal] = useState('')
  const [evalMsgSaving, setEvalMsgSaving] = useState(false)
  const [evalApplying, setEvalApplying] = useState(false)

  const [adjState, setAdjState] = useState<{ payoutId: string; historicalAccepted: any[] } | null>(null)
  const loadAdjudications = async (payoutId: string) => {
    try {
      const res = await fetch(`/api/admin/payouts/coverage-adjudications/${encodeURIComponent(payoutId)}`, { credentials: 'include' })
      if (!res.ok) return
      const data = await res.json()
      setAdjState({
        payoutId,
        historicalAccepted: data?.historicalAccepted ?? data?.active ?? [],
      })
    } catch {   }
  }

  const [gateLoading, setGateLoading] = useState<string | null>(null)
  const [gateDetails, setGateDetails] = useState<{ payoutId: string; data: any } | null>(null)

  const [payoutAttachments, setPayoutAttachments] = useState<Record<string, Array<{ id: string; filename: string; contentType: string; fileSizeBytes: number; note: string | null; uploadedByEmail: string; uploadedAt: string }>>>({})
  const [attachmentUploading, setAttachmentUploading] = useState<string | null>(null)
  const [attachmentNote, setAttachmentNote] = useState<Record<string, string>>({})

  const fetchPayoutAttachments = async (payoutId: string) => {
    try {
      const res = await fetch(`/api/admin/payouts/attachments?payoutId=${encodeURIComponent(payoutId)}`)
      const data = await res.json()
      if (res.ok) {
        setPayoutAttachments(prev => ({ ...prev, [payoutId]: data.attachments || [] }))
      }
    } catch {   }
  }

  const [payoutTimeline, setPayoutTimeline] = useState<Record<string, PayoutTimelineEvent[]>>({})
  const [timelineLoading, setTimelineLoading] = useState<string | null>(null)
  const [timelinePosting, setTimelinePosting] = useState<string | null>(null)

  const [timelineDraft, setTimelineDraft] = useState<Record<string, { message: string; visibility: 'internal' | 'trader' }>>({})

  const fetchPayoutTimeline = async (payoutId: string) => {
    setTimelineLoading(payoutId)
    try {
      const res = await fetch(`/api/admin/payouts/${encodeURIComponent(payoutId)}/note`)
      const data = await res.json()
      if (res.ok) {
        setPayoutTimeline(prev => ({ ...prev, [payoutId]: data.events || [] }))
      }
    } catch {   } finally {
      setTimelineLoading(null)
    }
  }
  const [tab, setTab] = useState<TabType>('overview')

  const [isOwner, setIsOwner] = useState(false)
  const [toast, setToast] = useState<{ type: 'success' | 'error'; text: string } | null>(null)

  const [userPage, setUserPage] = useState(1)
  const [userTotal, setUserTotal] = useState(0)
  const [userTotalPages, setUserTotalPages] = useState(0)
  const [userSearch, setUserSearch] = useState('')
  const [userSearchDebounced, setUserSearchDebounced] = useState('')
  const [accountPage, setAccountPage] = useState(1)
  const [accountTotal, setAccountTotal] = useState(0)
  const [accountTotalPages, setAccountTotalPages] = useState(0)
  const [accountSearch, setAccountSearch] = useState('')
  const [accountSearchDebounced, setAccountSearchDebounced] = useState('')

  const [userSort, setUserSort] = useState<{ field: string; dir: 'asc' | 'desc' }>({ field: 'createdAt', dir: 'desc' })
  const [accountSort, setAccountSort] = useState<{ field: string; dir: 'asc' | 'desc' }>({ field: 'createdAt', dir: 'desc' })

  const [accountStyleTab, setAccountStyleTab] = useState<'all' | StyleBrand>('all')

  const [userFilters, setUserFilters] = useState<{ status?: string; kycStatus?: string; isAffiliate?: string; emailVerified?: string; isProfessional?: string }>({})
  const [accountFilters, setAccountFilters] = useState<{ status?: string; type?: string; billingStyle?: string; provisioningStatus?: string; statuses: string[]; types: string[]; billingStyles: string[] }>({ statuses: [], types: [], billingStyles: [] })

  const [userPageSize, setUserPageSize] = useState(50)
  const [accountPageSize, setAccountPageSize] = useState(100)

  const [expandedUserIds, setExpandedUserIds] = useState<Set<string>>(new Set())
  const [userDetails, setUserDetails] = useState<Map<string, any>>(new Map())
  const [userDetailsLoading, setUserDetailsLoading] = useState<Set<string>>(new Set())
  const [expandedAccountIds, setExpandedAccountIds] = useState<Set<string>>(new Set())
  const [accountDetails, setAccountDetails] = useState<Map<string, any>>(new Map())
  const [accountDetailsLoading, setAccountDetailsLoading] = useState<Set<string>>(new Set())

  const [instasettleOrders, setInstasettleOrders] = useState<any[]>([])
  const [completedCryptoOrders, setCompletedCryptoOrders] = useState<any[]>([])
  const [instasettleLoading, setInstasettleLoading] = useState(false)
  const [cryptoBalance, setCryptoBalance] = useState<{ wallet: string; ethereum: { usdt: number; usdc: number }; polygon: { usdt: number; usdc: number }; totalUsd: number } | null>(null)
  const [cryptoBalanceLoading, setCryptoBalanceLoading] = useState(false)

  const [grantForm, setGrantForm] = useState({ email: '', accountType: 'evaluation', accountSize: 50000, billingStyle: 'standard', accountStyle: 'track' as 'track' | 'street', provider: 'volumetrica' as 'volumetrica' | 'wealthcharts', isMarketing: false, grantPin: '', reason: '' })
  const [granting, setGranting] = useState(false)

  const GRANT_PIN_TTL_MS = 5 * 60 * 1000
  const grantPinLastUsedAt = useRef(0)
  const touchGrantPin = () => { grantPinLastUsedAt.current = Date.now() }
  useEffect(() => {
    const t = setInterval(() => {
      setGrantForm(f => {
        if (!f.grantPin && !f.reason) return f
        if (Date.now() - grantPinLastUsedAt.current < GRANT_PIN_TTL_MS) return f
        return { ...f, grantPin: '', reason: '' }
      })
    }, 30_000)
    return () => clearInterval(t)

  }, [])

  const [manualAffPayForm, setManualAffPayForm] = useState({ affiliateUserId: '', amountUsd: '', method: 'ACH', reference: '', sentAt: '', notes: '' })
  const [manualAffPaySubmitting, setManualAffPaySubmitting] = useState(false)

  const [compRejLoading, setCompRejLoading] = useState(false)
  const [compRejExecuting, setCompRejExecuting] = useState(false)
  const [compRejData, setCompRejData] = useState<{
    windowDays: number
    totalRejections: number
    uniqueUsers: number
    pendingComp: number
    alreadyComped: number
    groups: Array<{
      email: string
      name: string
      surname: string
      payoutCount: number
      alreadyComped: boolean
      payouts: Array<{ id: string; tradingDays: number; winningDays: number; amount: number; createdAt: string }>
    }>
  } | null>(null)
  const [compRejSelected, setCompRejSelected] = useState<Record<string, boolean>>({})
  const [compRejResults, setCompRejResults] = useState<any>(null)
  const [backfillRunning, setBackfillRunning] = useState(false)
  const [backfillDaysBack, setBackfillDaysBack] = useState(14)
  const [backfillDryRun, setBackfillDryRun] = useState(true)
  const [backfillResult, setBackfillResult] = useState<any>(null)

  const [dedupeRunning, setDedupeRunning] = useState(false)
  const [dedupeEvalId, setDedupeEvalId] = useState('')
  const [dedupeResult, setDedupeResult] = useState<any>(null)

  const [forensicsRunning, setForensicsRunning] = useState(false)
  const [forensicsEmail, setForensicsEmail] = useState('')
  const [forensicsResult, setForensicsResult] = useState<any>(null)

  const [misorderRunning, setMisorderRunning] = useState(false)
  const [misorderResult, setMisorderResult] = useState<any>(null)

  const [purchaseBackfillRunning, setPurchaseBackfillRunning] = useState(false)
  const [purchaseBackfillDays, setPurchaseBackfillDays] = useState(1)
  const [purchaseBackfillDryRun, setPurchaseBackfillDryRun] = useState(true)
  const [purchaseBackfillResult, setPurchaseBackfillResult] = useState<any>(null)

  const [resendCredsEmail, setResendCredsEmail] = useState('')
  const [resendCredsRunning, setResendCredsRunning] = useState(false)

  const [resendActEmail, setResendActEmail] = useState('')
  const [resendActRunning, setResendActRunning] = useState(false)
  const [resendActResult, setResendActResult] = useState<{ sent: number; total: number; results: Array<{ accountId: string; ok: boolean; message: string }> } | null>(null)

  const [repairStuckEmail, setRepairStuckEmail] = useState('')
  const [repairStuckForce, setRepairStuckForce] = useState(false)
  const [repairStuckRunning, setRepairStuckRunning] = useState(false)
  const [repairStuckResult, setRepairStuckResult] = useState<{ repaired: number; total: number; results: Array<{ accountId: string; volHeader: string | null; ok: boolean; message: string }> } | null>(null)

  const [cancelAccountId, setCancelAccountId] = useState('')
  const [cancelReason, setCancelReason] = useState('')
  const [cancelDisableInVol, setCancelDisableInVol] = useState(true)
  const [cancelRunning, setCancelRunning] = useState(false)
  const [cancelResult, setCancelResult] = useState<any>(null)

  const [billingBackfillRunning, setBillingBackfillRunning] = useState(false)
  const [billingBackfillResult, setBillingBackfillResult] = useState<any>(null)

  const [payoutCertBackfillRunning, setPayoutCertBackfillRunning] = useState(false)
  const [payoutCertBackfillResult, setPayoutCertBackfillResult] = useState<any>(null)
  const [payoutCertBackfillLimit, setPayoutCertBackfillLimit] = useState(200)

  const [testEmailTemplate, setTestEmailTemplate] = useState<string>('evaluation_passed')
  const [testEmailTo, setTestEmailTo] = useState('')
  const [testEmailParams, setTestEmailParams] = useState<Record<string, string>>({
    name: 'Test User',
    accountId: 'EVAL-TEST-12345',
    accountSize: '50000',
    amount: '1000',
    reason: 'Trailing drawdown breach',
    tradingEmail: '',
    tradingPassword: 'TestPassword!234',
    maxDrawdown: '',
    activationFee: '129',
    payoutId: 'payout_test_12345',
    resetToken: 'test-reset-token-abc123',
    endDate: '2026-05-21',
    code: '123456',
    lifetimeAmount: '10000',
  })
  const [testEmailSending, setTestEmailSending] = useState(false)
  const [syncForm, setSyncForm] = useState({ email: '', volumetricaUserId: '', volumetricaAccountId: '', accountType: 'evaluation', accountSize: 50000 })
  const [syncing, setSyncing] = useState(false)

  const [confirmAction, setConfirmAction] = useState<{ id: string; type: string; input?: string; message?: string; data?: any } | null>(null)

  const showToast = useCallback((type: 'success' | 'error', text: string) => {
    setToast({ type, text })
    setTimeout(() => setToast(null), 4000)
  }, [])

  const fetchUsers = useCallback(async () => {
    try {
      const params = new URLSearchParams({ page: String(userPage), limit: String(userPageSize) })
      if (userSearchDebounced) params.set('search', userSearchDebounced)
      params.set('sortBy', userSort.field)
      params.set('sortDir', userSort.dir)
      if (userFilters.status) params.set('status', userFilters.status)
      if (userFilters.kycStatus) params.set('kycStatus', userFilters.kycStatus)
      if (userFilters.isAffiliate) params.set('isAffiliate', userFilters.isAffiliate)
      if (userFilters.emailVerified) params.set('emailVerified', userFilters.emailVerified)
      if (userFilters.isProfessional) params.set('isProfessional', userFilters.isProfessional)
      const res = await fetch(`/api/admin/users?${params}`)
      if (res.ok) {
        const data = await res.json()
        setUsers(data.users || [])
        setUserTotal(data.pagination?.total || 0)
        setUserTotalPages(data.pagination?.totalPages || 0)
      }
    } catch (err) { console.error('[Admin] fetchUsers:', err) }
  }, [userPage, userPageSize, userSearchDebounced, userSort, userFilters])

  const fetchAccounts = useCallback(async () => {
    try {
      const params = new URLSearchParams({ page: String(accountPage), limit: String(accountPageSize) })
      if (accountSearchDebounced) params.set('search', accountSearchDebounced)
      params.set('sortBy', accountSort.field)
      params.set('sortDir', accountSort.dir)
      if (accountFilters.statuses.length) params.set('status', accountFilters.statuses.join(','))
      if (accountFilters.types.length) params.set('type', accountFilters.types.join(','))
      if (accountFilters.billingStyles.length) params.set('billingStyle', accountFilters.billingStyles.join(','))
      if (accountFilters.provisioningStatus) params.set('provisioningStatus', accountFilters.provisioningStatus)
      const res = await fetch(`/api/admin/accounts?${params}`)
      if (res.ok) {
        const data = await res.json()
        setAccounts(data.accounts || [])
        setAccountTotal(data.pagination?.total || 0)
        setAccountTotalPages(data.pagination?.totalPages || 0)
      }
    } catch (err) { console.error('[Admin] fetchAccounts:', err) }
  }, [accountPage, accountPageSize, accountSearchDebounced, accountSort, accountFilters])

  const fetchPayouts = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/payouts', { cache: 'no-store' })
      if (res.ok) {
        const data = await res.json()
        setPayouts(data.payouts || [])
      } else {
        const data = await res.json().catch(() => ({}))
        console.error('[Admin] Payouts fetch error:', res.status, data.error)
        showToast('error', `Payouts: ${data.error || `HTTP ${res.status}`}`)
      }
    } catch (err: any) {
      console.error('[Admin] fetchPayouts:', err)
      showToast('error', `Payouts fetch failed: ${err.message}`)
    }
  }, [showToast])

  const fetchPaidWiseReconciliation = useCallback(async () => {
    setPaidWiseReconciliationLoading(true)
    setPaidWiseReconciliationError(null)
    try {
      const res = await fetch('/api/admin/payouts/reconcile-paid', { cache: 'no-store' })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`)
      setPaidWiseReconciliation(data)
    } catch (err: any) {
      setPaidWiseReconciliationError(err?.message || 'Failed to load reconciliation report')
    } finally {
      setPaidWiseReconciliationLoading(false)
    }
  }, [])

  const fetchData = useCallback(async (isRefresh = false) => {
    try {
      setOverviewKpiError(null)
      const userRes = await fetch('/api/auth/me')
      if (!userRes.ok) { router.push('/login'); return }
      const userData = await userRes.json()
      if (!userData.user?.isAdmin) { router.push('/dashboard'); return }
      setIsOwner(userData.user?.isOwner === true)

      const [kycRes, affiliatesRes, provisioningRes, revenueRes, visitsRes, checkoutVisitsRes, statsRes, overviewKpisRes] = await Promise.all([
        fetch('/api/admin/kyc'),
        fetch('/api/admin/affiliates'),
        fetch('/api/admin/accounts/failed-provisioning'),
        fetch('/api/admin/revenue'),
        fetch('/api/admin/visits'),
        fetch('/api/admin/checkout-visits'),
        fetch('/api/admin/stats'),
        fetch('/api/admin/overview-kpis', { cache: 'no-store' }),
      ])

      if (kycRes.ok) { const d = await kycRes.json(); setKycSubmissions(d.users || []); setKycCounts(d.counts || { pending: 0, inReview: 0, approved: 0, rejected: 0 }) }
      if (affiliatesRes.ok) { const d = await affiliatesRes.json(); setAffiliates(d.affiliates || []); setCommissions(d.commissions || []); setAffiliatePayouts(d.affiliatePayouts || []); setCoupons(d.coupons || []); setAffiliateStats(d.stats || { totalAffiliates: 0, totalCommissions: 0, pendingCommissions: 0, paidCommissions: 0, totalReferrals: 0 }) }
      if (provisioningRes.ok) { const d = await provisioningRes.json(); setFailedProvisioning(d.accounts || []) }
      if (revenueRes.ok) { const d = await revenueRes.json(); setRevenueStats({ total: d.total || 0, stripeTotal: d.stripeTotal || 0, whopTotal: d.whopTotal || 0, instasettleTotal: d.instasettleTotal || 0, authnetTotal: d.authnetTotal || 0, paymentCount: d.paymentCount || 0, stripeCount: d.stripeCount || 0, whopCount: d.whopCount || 0, instasettleCount: d.instasettleCount || 0, authnetCount: d.authnetCount || 0 }) }
      if (overviewKpisRes.ok) {
        try {
          setOverviewKpis(await overviewKpisRes.json())
        } catch {
          setOverviewKpiError('KPI snapshot returned invalid data')
        }
      } else {
        setOverviewKpiError(`KPI snapshot refresh failed (HTTP ${overviewKpisRes.status})`)
      }
      if (visitsRes.ok) { const d = await visitsRes.json(); setVisitStats({ total: d.total || 0, today: d.today || 0, thisWeek: d.thisWeek || 0, thisMonth: d.thisMonth || 0, checkoutTotal: d.checkoutTotal || 0, checkoutToday: d.checkoutToday || 0, checkoutThisWeek: d.checkoutThisWeek || 0, checkoutThisMonth: d.checkoutThisMonth || 0, pageLoadsTotal: d.pageLoadsTotal || 0, pageLoadsToday: d.pageLoadsToday || 0, pageLoadsThisWeek: d.pageLoadsThisWeek || 0, pageLoadsThisMonth: d.pageLoadsThisMonth || 0, checkoutLoadsTotal: d.checkoutLoadsTotal || 0 }) }
      if (checkoutVisitsRes.ok) { const d = await checkoutVisitsRes.json(); setCheckoutVisits(d.visits || []) }
      if (statsRes.ok) {
        const d = await statsRes.json()
        setOverviewStats({
          users: { active: d.users?.active || 0, total: d.users?.total || 0 },
          accounts: {
            passed: d.accounts?.passed || 0,
            failed: d.accounts?.failed || 0,
            funded: d.accounts?.funded || 0,
            evaluations: d.accounts?.evaluations || 0,
            passRate: d.accounts?.passRate || 0,
            totalFundingUsd: d.accounts?.totalFundingUsd || 0,
            fundedTraderCount: d.accounts?.fundedTraderCount || 0,
          },
          orders: {
            paidOrders: d.orders?.paidOrders || 0,
            distinctBuyers: d.orders?.distinctBuyers || 0,
            paidOrdersThisMonth: d.orders?.paidOrdersThisMonth || 0,
            revenueThisMonthUsd: d.orders?.revenueThisMonthUsd || 0,
            totalRevenueUsd: d.orders?.totalRevenueUsd || 0,
          },
          payouts: {
            pending: d.payouts?.pending || 0,
            paid: d.payouts?.paid || 0,
            totalPaidUsd: d.payouts?.totalPaidUsd || 0,
            uniqueRecipients: d.payouts?.uniqueRecipients || 0,
            avgPaidUsd: d.payouts?.avgPaidUsd || 0,
            conductEvaluatedTotal: d.payouts?.conductEvaluatedTotal || 0,
            avgMaePct: d.payouts?.avgMaePct || 0,
            maeSampleN: d.payouts?.maeSampleN || 0,
            avgHardDoublings: d.payouts?.avgHardDoublings || 0,
            doublingsSampleN: d.payouts?.doublingsSampleN || 0,
            avgScheduledEvents: d.payouts?.avgScheduledEvents || 0,
            scheduledSampleN: d.payouts?.scheduledSampleN || 0,
            avgOverTradingMaxDayTrades: d.payouts?.avgOverTradingMaxDayTrades || 0,
            overTradingSampleN: d.payouts?.overTradingSampleN || 0,
            avgProfitConcentrationTop1Pct: d.payouts?.avgProfitConcentrationTop1Pct || 0,
            profitConcentrationSampleN: d.payouts?.profitConcentrationSampleN || 0,
            avgBotLikeInstantWins: d.payouts?.avgBotLikeInstantWins || 0,
            botLikeSampleN: d.payouts?.botLikeSampleN || 0,
          },
        })
      }
    } catch (err) {
      console.error('[Admin] fetchData:', err)
      setOverviewKpiError('KPI snapshot refresh failed')
      if (!isRefresh) router.push('/login')
    } finally { setLoading(false) }
  }, [router])

  const refreshAll = useCallback(() => {
    fetchData(true)
    fetchUsers()
    fetchAccounts()
    fetchPayouts()
    setOverviewRefreshKey(key => key + 1)
  }, [fetchData, fetchUsers, fetchAccounts, fetchPayouts])
  const refresh = useCallback(() => { setTimeout(refreshAll, 500) }, [refreshAll])

  useEffect(() => { fetchData(false) }, [])
  useEffect(() => { const t = setTimeout(() => { setUserSearchDebounced(userSearch); setUserPage(1) }, 300); return () => clearTimeout(t) }, [userSearch])
  useEffect(() => { const t = setTimeout(() => { setAccountSearchDebounced(accountSearch); setAccountPage(1) }, 300); return () => clearTimeout(t) }, [accountSearch])
  useEffect(() => { fetchUsers() }, [fetchUsers])
  useEffect(() => { fetchAccounts() }, [fetchAccounts])

  useEffect(() => { fetchPayouts() }, [fetchPayouts])

  useEffect(() => {
    if (tab !== 'payouts') return
    fetchPayouts()
    const tick = () => { if (!document.hidden) fetchPayouts() }
    const intervalId = window.setInterval(tick, 45000)
    const handleFocus = () => fetchPayouts()
    window.addEventListener('focus', handleFocus)
    return () => {
      window.clearInterval(intervalId)
      window.removeEventListener('focus', handleFocus)
    }
  }, [tab, fetchPayouts])
  useEffect(() => {
    if (tab === 'payouts') void fetchPaidWiseReconciliation()
  }, [tab, fetchPaidWiseReconciliation])
  useEffect(() => { setUserPage(1) }, [userFilters, userPageSize])
  useEffect(() => { setAccountPage(1) }, [accountFilters, accountPageSize])

  const fetchWebhookLogs = useCallback(async (category?: string | null) => {
    setWebhookLoading(true)
    try {
      const params = new URLSearchParams({ limit: '50' })
      if (category !== null && category !== undefined) params.set('category', category)
      const res = await fetch(`/api/admin/webhook-logs?${params}`)
      if (res.ok) {
        const data = await res.json()
        setWebhookLogs(data.logs || [])
        setWebhookSummary(data.summary || null)
      }
    } catch {

    } finally {
      setWebhookLoading(false)
    }
  }, [])

  const fetchInstasettleOrders = useCallback(async () => {
    setInstasettleLoading(true)
    try {
      const res = await fetch('/api/admin/instasettle-orders')
      if (res.ok) {
        const data = await res.json()
        setInstasettleOrders(data.orders || [])
      }
    } catch (err) { console.error('[Admin] fetchInstasettleOrders:', err) }
    setInstasettleLoading(false)
  }, [])

  const fetchCryptoBalance = useCallback(async () => {
    setCryptoBalanceLoading(true)
    try {
      const res = await fetch('/api/admin/crypto-balance')
      if (res.ok) setCryptoBalance(await res.json())
    } catch (err) { console.error('[Admin] fetchCryptoBalance:', err) }
    setCryptoBalanceLoading(false)
  }, [])

  const fetchCompletedCryptoOrders = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/instasettle-orders?status=all')
      if (res.ok) {
        const data = await res.json()
        setCompletedCryptoOrders((data.orders || []).filter((o: any) => o.status === 'completed'))
      }
    } catch (err) { console.error('[Admin] fetchCompletedOrders:', err) }
  }, [])

  useEffect(() => {
    if (tab === 'tools') {
      fetchWebhookLogs(webhookFilter)
      fetchVolBillSettings()
    }
    if (tab === 'orders' || tab === 'tools') {
      fetchInstasettleOrders()
    }
    if (tab === 'orders') {
      fetchCryptoBalance()
      fetchCompletedCryptoOrders()
    }
    if (tab === 'giveaway') {
      fetchGiveawayList()
    }
  }, [tab, webhookFilter, fetchWebhookLogs, fetchInstasettleOrders, fetchCryptoBalance, fetchCompletedCryptoOrders, fetchGiveawayList, fetchVolBillSettings])

  const promptPayoutApprovalPin = (actionLabel: string): string | null => {
    const entered = window.prompt(`Payout approval PIN required to ${actionLabel}.\n\nEnter the PIN:`)
    if (entered === null) { showToast('error', 'Cancelled — no payout action was taken'); return null }
    const pin = entered.trim()
    if (!pin) { showToast('error', 'Cancelled — a payout approval PIN is required'); return null }
    return pin
  }

  const payoutPinHeader = (pin: string): Record<string, string> => ({ 'x-payout-approval-pin': pin })

  const apiAction = async (url: string, method: string, body?: any, successMsg?: string, extraHeaders?: Record<string, string>) => {
    try {
      const res = await fetch(url, {
        method,
        headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(extraHeaders || {}) },
        body: body ? JSON.stringify(body) : undefined,
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Action failed')
      if (data.message?.startsWith('Already')) {
        showToast('success', `${data.message} — no change needed`)
      } else {
        showToast('success', successMsg || data.message || 'Success')
      }
      refresh()
      return data
    } catch (err: any) {
      showToast('error', err.message === 'grant_pin_required'
        ? 'Grant PIN required or wrong — set the PIN field'
        : err.message)
      return null
    }
  }

  const approvePayoutWithEvalPin = async (payoutId: string, successMsg: string) => {
    const approvalReason = window.prompt(
      'Required approval reason (at least 8 characters). This is stored in the immutable external-manual authority record:',
    )?.trim() ?? ''
    if (approvalReason.length < 8) {
      showToast('error', 'Approval cancelled — enter a specific reason of at least 8 characters')
      return null
    }

    const approvalPin = promptPayoutApprovalPin('approve this payout')
    if (!approvalPin) return null
    const put = (extra?: any) => fetch('/api/admin/payouts', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', ...payoutPinHeader(approvalPin) },
      body: JSON.stringify({
        payoutId,
        status: 'approved',
        approvalReason,
        ...(extra || {}),
      }),
    })
    try {
      let res = await put()
      let data = await res.json().catch(() => ({}))
      if (!res.ok && (data.gate === 'compliance_eval_required' || data.gate === 'compliance_eval_running')) {
        const pin = window.prompt(
          `Compliance evaluator blocked this approval.\n\n${data.error || ''}\n\nEnter your personal grant PIN to record an external-manual approval. No money is sent.`,
        )
        if (!pin || !pin.trim()) { showToast('error', 'Override cancelled — evaluator decision stands'); return null }
        res = await put({ overridePin: pin.trim(), overrideReason: approvalReason })
        data = await res.json().catch(() => ({}))
        if (res.ok) { showToast('success', `${successMsg} — evaluator overridden`); return data }
      }
      if (!res.ok) { showToast('error', data.error || 'Action failed'); return null }
      showToast('success', successMsg)
      return data
    } catch (err: any) {
      showToast('error', err.message || 'Network error')
      return null
    }
  }

  const confirmInstasettlePayment = async (orderId: string) => {
    setUpdating(`is-${orderId}`)
    const data = await apiAction('/api/admin/confirm-instasettle', 'POST', { orderId }, 'Payment confirmed & account provisioning started')
    if (data) { fetchInstasettleOrders(); fetchCompletedCryptoOrders() }
    setUpdating(null)
  }

  const verifyCryptoAndGrant = async (orderId: string, existingTxHash?: string) => {
    let txHash = existingTxHash
    if (!txHash) {
      txHash = prompt('Enter the transaction hash (0x...):') || ''
      if (!txHash) return
    }
    setUpdating(`cv-${orderId}`)
    const data = await apiAction('/api/admin/crypto-verify', 'POST', { orderId, txHash }, 'Verified on-chain & account granted')
    if (data) { fetchInstasettleOrders(); fetchCompletedCryptoOrders() }
    setUpdating(null)
  }

  const handleGrantAccount = async (e: React.FormEvent) => {
    e.preventDefault()

    const grantBrand = grantForm.accountStyle === 'track'
      ? STYLE_BRAND_LABEL.gas
      : (grantForm.billingStyle === 'instant' ? STYLE_BRAND_LABEL.diesel : STYLE_BRAND_LABEL.electric)
    const grantSizeLabel = `$${(grantForm.accountSize / 1000).toFixed(0)}K`
    const grantPlatform = grantForm.provider === 'wealthcharts' ? 'WealthCharts' : 'DeepCharts'
    if (!window.confirm(
      `Grant this EXACT account?\n\n` +
      `Product:   ${grantSizeLabel} ${grantBrand.toUpperCase()} ${grantForm.accountType.toUpperCase()}\n` +
      `Billing:   ${grantForm.billingStyle}\n` +
      `Platform:  ${grantPlatform}\n` +
      `To:        ${grantForm.email}\n\n` +
      `Confirm the PRODUCT (${grantBrand}) is what you intend before minting.`
    )) return
    setGranting(true)

    const grantUrl = grantForm.provider === 'wealthcharts'
      ? '/api/admin/wealthcharts/grant'
      : '/api/admin/accounts/grant'

    const { grantPin, reason, ...grantFields } = grantForm
    const data = await apiAction(grantUrl, 'POST', {
      ...grantFields,
      ...(grantPin.trim() ? { grantPin: grantPin.trim() } : {}),
      ...(reason.trim() ? { reason: reason.trim() } : {}),
    }, `Account granted to ${grantForm.email}`)

    if (data) { touchGrantPin(); setGrantForm({ ...grantForm, email: '' }) }
    setGranting(false)
  }

  const handleSync = async (e: React.FormEvent) => {
    e.preventDefault()
    setSyncing(true)
    const data = await apiAction('/api/admin/sync', 'POST', syncForm, 'Sync complete')
    if (data) setSyncForm({ email: '', volumetricaUserId: '', volumetricaAccountId: '', accountType: 'evaluation', accountSize: 50000 })
    setSyncing(false)
  }

  const handleRecordManualAffPayment = async (e: React.FormEvent) => {
    e.preventDefault()
    const amountUsd = Number(manualAffPayForm.amountUsd)
    if (!manualAffPayForm.affiliateUserId) { showToast('error', 'Select an affiliate'); return }
    if (!Number.isFinite(amountUsd) || amountUsd <= 0) { showToast('error', 'Enter a valid amount'); return }
    if (!manualAffPayForm.reference.trim()) { showToast('error', 'Enter the exact provider reference'); return }
    const sentAt = new Date(manualAffPayForm.sentAt)
    if (!manualAffPayForm.sentAt || Number.isNaN(sentAt.getTime())) { showToast('error', 'Enter the provider-confirmed sent time'); return }
    const manualPin = promptPayoutApprovalPin('record this manual affiliate payment as PAID')
    if (!manualPin) return
    setManualAffPaySubmitting(true)
    const data = await apiAction('/api/admin/affiliate-payouts/manual', 'POST', {
      affiliateUserId: manualAffPayForm.affiliateUserId,
      amountUsd,
      method: manualAffPayForm.method,
      reference: manualAffPayForm.reference.trim() || undefined,
      notes: manualAffPayForm.notes.trim() || undefined,
      sentAt: sentAt.toISOString(),
      operatorAttested: true,
    }, `Recorded $${amountUsd.toFixed(2)} manual payment — commissions settled`, payoutPinHeader(manualPin))
    if (data) setManualAffPayForm({ affiliateUserId: '', amountUsd: '', method: 'ACH', reference: '', sentAt: '', notes: '' })
    setManualAffPaySubmitting(false)
  }

  const volAction = async (action: string, accountId: string, extra?: Record<string, any>) => {
    setUpdating(accountId)
    await apiAction('/api/admin/accounts/volumetrica', 'POST', { action, accountId, ...extra })
    setUpdating(null)
  }

  const retryProvisioning = async (accId: string) => {
    setUpdating(accId)
    await apiAction('/api/admin/accounts/retry-provisioning', 'POST', { accountId: accId }, 'Provisioning retried')
    setUpdating(null)
  }

  const handleLogout = () => { window.location.href = '/api/auth/logout' }

  const toggleSort = (setter: typeof setUserSort) => (field: string) => {
    setter(prev => prev.field === field ? { field, dir: prev.dir === 'asc' ? 'desc' : 'asc' } : { field, dir: 'asc' })
  }

  const toggleUserSort = toggleSort(setUserSort)
  const toggleAccountSort = toggleSort(setAccountSort)

  const toggleUserExpand = async (userId: string) => {
    setExpandedUserIds(prev => {
      const next = new Set(prev)
      if (next.has(userId)) { next.delete(userId); return next }
      next.add(userId)
      return next
    })
    if (!userDetails.has(userId)) {
      setUserDetailsLoading(prev => new Set(prev).add(userId))
      try {
        const res = await fetch(`/api/admin/users/${userId}`)
        if (res.ok) {
          const data = await res.json()
          setUserDetails(prev => new Map(prev).set(userId, data))
        }
      } catch {} finally {
        setUserDetailsLoading(prev => { const next = new Set(prev); next.delete(userId); return next })
      }
    }
  }

  const toggleAccountExpand = async (accountId: string, userId: string) => {
    setExpandedAccountIds(prev => {
      const next = new Set(prev)
      if (next.has(accountId)) { next.delete(accountId); return next }
      next.add(accountId)
      return next
    })
    if (!accountDetails.has(accountId)) {
      setAccountDetailsLoading(prev => new Set(prev).add(accountId))
      try {
        const res = await fetch(`/api/admin/users/${userId}`)
        if (res.ok) {
          const data = await res.json()
          setAccountDetails(prev => new Map(prev).set(accountId, data))
        }
      } catch {} finally {
        setAccountDetailsLoading(prev => { const next = new Set(prev); next.delete(accountId); return next })
      }
    }
  }

  const userFilterCount = Object.values(userFilters).filter(Boolean).length
  const accountFilterCount = accountFilters.statuses.length + accountFilters.types.length + accountFilters.billingStyles.length + (accountFilters.provisioningStatus ? 1 : 0)

  const accountStyleCounts = useMemo(() => {
    const counts: Record<StyleBrand, number> = { gas: 0, electric: 0, diesel: 0 }
    for (const a of accounts) {
      counts[classifyStyleBrand({ accountStyle: a.accountStyle, billingStyle: a.billingStyle })]++
    }
    return counts
  }, [accounts])
  const visibleStyleAccounts = useMemo(() => {
    if (accountStyleTab === 'all') return accounts
    return accounts.filter(
      a => classifyStyleBrand({ accountStyle: a.accountStyle, billingStyle: a.billingStyle }) === accountStyleTab,
    )
  }, [accounts, accountStyleTab])

  const kycReviewQueue = kycSubmissions.filter(kyc => {
    if (kyc.kycStatus === 'pending' || kyc.kycStatus === 'in_review') return true
    return kyc.kycStatus === 'rejected'
      && String(kyc.kycProvider ?? '').toLowerCase() === 'idenfy'
      && String(kyc.kycRejectedReason ?? '').includes('DUPLICATE_PERSONAL_DATA')
  })

  if (loading) return (
    <div className="min-h-screen bg-zinc-950 flex items-center justify-center">
      <div className="w-6 h-6 border-2 border-red-500 border-t-transparent rounded-full animate-spin" />
    </div>
  )

  const tabs: { key: TabType; label: string; badge?: number }[] = [
    { key: 'overview', label: 'Overview' },

    { key: 'tradesea', label: 'Tradesea' },

    { key: 'users', label: 'Users' },
    { key: 'accounts', label: 'Accounts' },
    { key: 'orders', label: 'Orders', badge: instasettleOrders.length || undefined },
    { key: 'refunds', label: 'Refunds' },
    { key: 'fraud', label: 'Fraud' },
    { key: 'chargebacks', label: 'Chargebacks' },
    { key: 'statements', label: 'Statements' },
    { key: 'reset-revenue', label: 'Reset Revenue' },
    { key: 'payouts', label: 'Payouts', badge: overviewStats.payouts.pending || undefined },
    { key: 'payout-proximity', label: 'Closest to Payout' },
    { key: 'kyc', label: 'KYC', badge: (kycCounts.pending + kycCounts.inReview) || undefined },
    { key: 'investigate', label: 'Investigate' },
    { key: 'affiliates', label: 'Affiliates' },
    { key: 'aff-analytics', label: 'Aff Analytics' },
    { key: 'aff-payouts', label: 'Aff Payouts', badge: affiliatePayouts.filter((p: any) => p.status === 'pending').length || undefined },
    { key: 'aff-auto-payouts', label: 'Auto Payouts' },
    { key: 'aff-requests', label: 'Account Requests' },
    { key: 'giveaway', label: 'Giveaway' },
    { key: 'tools', label: 'Tools' },
    { key: 'powerups', label: 'Powerups' },
    { key: 'vol-balance-test', label: 'Vol Balance Test' },
    { key: 'mercury', label: 'Mercury' },
    { key: 'account-styles', label: 'Account Styles' },
    { key: 'day-overrides', label: 'Day Overrides' },
    { key: 'test-emails', label: 'Test Emails' },
    { key: 'ai-pipeline', label: 'AI Pipeline' },
    { key: 'business-health', label: 'Business Health' },
    { key: 'discord-automations', label: 'Discord Automations' },
    { key: 'chat-moderation', label: 'Chat Moderation' },
    { key: 'pilottv', label: 'PilotTV' },
    { key: 'waitlist', label: 'Waitlists' },
    { key: 'blocks', label: 'Purchase Blocks' },

    ...(isOwner ? [{ key: 'support-access' as TabType, label: 'Support Access' }] : []),
  ]

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-200">
      {
 }
      <div className="lg:hidden fixed top-0 left-0 right-0 z-40 flex items-center justify-between px-3 py-2.5 bg-zinc-900/95 backdrop-blur border-b border-zinc-800/80">
        <button
          onClick={() => setMobileNavOpen(true)}
          aria-label="Open admin menu"
          className="p-2 rounded-lg hover:bg-zinc-800/60 active:bg-zinc-800 transition-colors"
        >
          <svg className="w-5 h-5 text-zinc-300" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M4 6h16M4 12h16M4 18h16" /></svg>
        </button>
        <div className="flex items-center gap-2">
          <div className="w-7 h-7 bg-gradient-to-br from-red-500 to-red-700 rounded-md flex items-center justify-center text-white font-bold text-xs shadow-lg shadow-red-600/30">R</div>
          <div className="text-sm font-semibold text-white capitalize">{tabs.find(t => t.key === tab)?.label || tab}</div>
        </div>
        <div className="w-9" />
      </div>

      { }
      {mobileNavOpen && (
        <button
          onClick={() => setMobileNavOpen(false)}
          aria-label="Close admin menu"
          className="lg:hidden fixed inset-0 z-40 bg-black/60 backdrop-blur-sm"
        />
      )}

      { }
      <aside className={`fixed left-0 top-0 bottom-0 w-56 bg-gradient-to-b from-zinc-900 to-zinc-950 border-r border-zinc-800/80 flex flex-col z-50 transition-transform duration-200 lg:translate-x-0 ${mobileNavOpen ? 'translate-x-0' : '-translate-x-full'}`}>
        <div className="p-5 border-b border-zinc-800/80">
          <Link href="/" className="flex items-center gap-2.5">
            <div className="w-8 h-8 bg-gradient-to-br from-red-500 to-red-700 rounded-lg flex items-center justify-center text-white font-bold text-sm shadow-lg shadow-red-600/30">R</div>
            <div>
              <div className="font-semibold text-sm text-white tracking-tight">{BRAND.name}</div>
              <div className="text-[10px] font-bold text-red-400 uppercase tracking-[0.16em]">Admin</div>
            </div>
          </Link>
        </div>

        <nav className="flex-1 p-3 space-y-0.5 overflow-y-auto">
          {tabs.map(t => (
            <button
              key={t.key}
              onClick={() => { setTab(t.key); setMobileNavOpen(false) }}
              className={`group relative w-full flex items-center justify-between px-3 py-2 rounded-lg text-sm transition-all ${
                tab === t.key
                  ? 'bg-gradient-to-r from-red-500/15 via-zinc-800/80 to-zinc-800/40 text-white font-semibold shadow-sm'
                  : 'text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800/50'
              }`}
            >
              {tab === t.key && (
                <span className="absolute left-0 top-1.5 bottom-1.5 w-0.5 rounded-r-full bg-gradient-to-b from-red-400 to-red-600" />
              )}
              {t.label}
              {t.badge ? <span className="bg-gradient-to-br from-red-500 to-red-700 text-white text-[10px] font-bold px-1.5 py-0.5 rounded-full min-w-[18px] text-center shadow-sm shadow-red-600/30">{t.badge}</span> : null}
            </button>
          ))}

          <div className="pt-3 mt-3 border-t border-zinc-800 space-y-0.5">
            {
 }
            <a href="/admin/agreements" className="flex items-center justify-between px-3 py-2 rounded-lg text-sm text-zinc-200 hover:text-white hover:bg-zinc-800/50 font-medium transition-colors">
              Signed Agreements
              <svg className="w-3.5 h-3.5 ml-auto" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" /></svg>
            </a>
            {
 }
            <a href="/admin/rule-changes" className="flex items-center justify-between px-3 py-2 rounded-lg text-sm text-zinc-200 hover:text-white hover:bg-zinc-800/50 font-medium transition-colors">
              Rule Changes
              <svg className="w-3.5 h-3.5 ml-auto" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" /></svg>
            </a>
            <a href={BRAND.tradingPortal} target="_blank" className="flex items-center px-3 py-2 rounded-lg text-sm text-zinc-500 hover:text-zinc-300 transition-colors">
              DeepCharts
              <svg className="w-3 h-3 ml-auto" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" /></svg>
            </a>
            <a href="https://dashboard.stripe.com" target="_blank" className="flex items-center px-3 py-2 rounded-lg text-sm text-zinc-500 hover:text-zinc-300 transition-colors">
              Stripe Dashboard
              <svg className="w-3 h-3 ml-auto" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" /></svg>
            </a>
            <a href="https://whop.com/dashboard" target="_blank" className="flex items-center px-3 py-2 rounded-lg text-sm text-zinc-500 hover:text-zinc-300 transition-colors">
              Whop Dashboard
              <svg className="w-3 h-3 ml-auto" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" /></svg>
            </a>
          </div>
        </nav>

        <div className="p-3 border-t border-zinc-800 space-y-0.5">
          <Link href="/dashboard" className="block px-3 py-2 rounded-lg text-sm text-zinc-500 hover:text-zinc-300 transition-colors">Dashboard</Link>
          <button onClick={handleLogout} className="w-full text-left px-3 py-2 rounded-lg text-sm text-red-500/70 hover:text-red-400 transition-colors">Sign Out</button>
        </div>
      </aside>

      { }
      <main className="lg:ml-56 min-h-screen pt-12 lg:pt-0">
        { }
        {toast && (
          <div className={`fixed top-4 right-4 z-50 px-4 py-2.5 rounded-lg text-sm font-medium shadow-lg border animate-in fade-in slide-in-from-top-2 ${
            toast.type === 'success' ? 'bg-zinc-900 text-emerald-300 border-emerald-500/50' : 'bg-zinc-900 text-red-300 border-red-500/50'
          }`}>
            {toast.text}
          </div>
        )}

        { }
        {confirmAction && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm">
            <div className="bg-zinc-900 border border-zinc-700 rounded-xl p-6 max-w-md w-full mx-4 shadow-2xl">
              <h3 className="font-semibold text-white mb-2">
                {confirmAction.type === 'rejectPayout'
                  ? 'Deny Payout'
                  : confirmAction.type === 'markPayoutPaid'
                    ? 'Record External Payment Receipt'
                    : 'Confirm Action'}
              </h3>
              <p className="text-sm text-zinc-400 mb-4">
                {confirmAction.type === 'disable' && 'Enter reason for disabling this account:'}
                {confirmAction.type === 'fail' && 'Enter failure reason:'}
                {confirmAction.type === 'pass' && 'This will pass the evaluation, disable the eval account, create a funded account, and email the trader.'}
                {confirmAction.type === 'delete' && 'This deletes the disabled/failed Volumetrica account, then retires the local row as a cancelled tombstone. Trades, payments, payouts, agreements, and audit evidence remain attached.'}
                {confirmAction.type === 'setPassword' && 'Enter the Volumetrica password:'}
                {confirmAction.type === 'makeAffiliate' && 'Enter affiliate code (leave blank for auto-generated):'}
                {confirmAction.type === 'togglePro' && confirmAction.message}
                {confirmAction.type === 'rejectPayout' && (confirmAction.input ? 'Pre-filled with the AI compliance evaluator’s recommended message. Edit before sending if you want different language. This message will be emailed to the trader verbatim.' : 'Enter the reason for denial. This message will be emailed to the trader verbatim.')}
                {confirmAction.type === 'markPayoutPaid' && 'Use this only after you personally verified the completed transfer in Mercury or Wise. This stores your immutable operator attestation; it does not independently query the provider and sends no money.'}
              </p>
              {confirmAction.type === 'rejectPayout' ? (
                <textarea
                  rows={4}
                  className="w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-red-500 mb-4 resize-y"
                  placeholder="e.g. Trading day count not met (7 of 8 required). Please complete one more trading day and resubmit."
                  value={confirmAction.input || ''}
                  onChange={(e) => setConfirmAction({ ...confirmAction, input: e.target.value })}
                  autoFocus
                />
              ) : confirmAction.type === 'markPayoutPaid' ? (
                <div className="space-y-3 mb-4">
                  <div className="grid grid-cols-2 gap-3">
                    <label className="text-xs text-zinc-400">
                      Rail
                      <input
                        readOnly
                        value={confirmAction.data?.paymentRail ?? ''}
                        className="mt-1 w-full px-3 py-2 bg-zinc-800/60 border border-zinc-700 rounded-lg text-sm text-zinc-300"
                      />
                    </label>
                    <label className="text-xs text-zinc-400">
                      Terminal status
                      <select
                        value={confirmAction.data?.providerStatus ?? ''}
                        onChange={(e) => setConfirmAction({
                          ...confirmAction,
                          data: { ...confirmAction.data, providerStatus: e.target.value },
                        })}
                        className="mt-1 w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-sm text-white"
                      >
                        {confirmAction.data?.paymentRail === 'wise' ? (
                          <option value="outgoing_payment_sent">outgoing_payment_sent</option>
                        ) : (
                          <>
                            <option value="completed">completed</option>
                            <option value="paid">paid</option>
                            <option value="sent">sent</option>
                          </>
                        )}
                      </select>
                    </label>
                  </div>
                  <label className="block text-xs text-zinc-400">
                    Provider transaction/reference ID
                    <input
                      type="text"
                      value={confirmAction.data?.providerReference ?? ''}
                      onChange={(e) => setConfirmAction({
                        ...confirmAction,
                        data: { ...confirmAction.data, providerReference: e.target.value },
                      })}
                      placeholder="Exact Mercury/Wise reference"
                      className="mt-1 w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-sm text-white font-mono"
                      autoFocus
                    />
                  </label>
                  <div className="grid grid-cols-2 gap-3">
                    <label className="text-xs text-zinc-400">
                      Source debit (USD)
                      <input
                        type="number"
                        min="0.01"
                        step="0.01"
                        value={confirmAction.data?.amountUsd ?? ''}
                        onChange={(e) => setConfirmAction({
                          ...confirmAction,
                          data: { ...confirmAction.data, amountUsd: e.target.value },
                        })}
                        className="mt-1 w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-sm text-white font-mono"
                      />
                    </label>
                    <label className="text-xs text-zinc-400">
                      Sent at
                      <input
                        type="datetime-local"
                        value={confirmAction.data?.sentAt ?? ''}
                        onChange={(e) => setConfirmAction({
                          ...confirmAction,
                          data: { ...confirmAction.data, sentAt: e.target.value },
                        })}
                        className="mt-1 w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-sm text-white"
                      />
                    </label>
                  </div>
                  <div className="text-[11px] text-amber-300/90">
                    Amount must exactly match the frozen source debit: ${(
                      Number(confirmAction.data?.expectedAmountCents ?? 0) / 100
                    ).toFixed(2)} USD.
                  </div>
                  <label className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-100">
                    <input
                      type="checkbox"
                      checked={confirmAction.data?.operatorAttestation === true}
                      onChange={(e) => setConfirmAction({
                        ...confirmAction,
                        data: {
                          ...confirmAction.data,
                          operatorAttestation: e.target.checked,
                        },
                      })}
                      className="mt-0.5"
                    />
                    <span>
                      I personally verified this exact terminal transfer, amount,
                      reference, and timestamp in the {confirmAction.data?.paymentRail === 'wise' ? 'Wise' : 'Mercury'} dashboard.
                    </span>
                  </label>
                </div>
              ) : ['disable', 'fail', 'delete', 'setPassword', 'makeAffiliate'].includes(confirmAction.type) && (
                <input
                  type="text"
                  className="w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-red-500 mb-4"
                  placeholder={confirmAction.type === 'setPassword' ? 'Password...' : confirmAction.type === 'makeAffiliate' ? 'Code (optional)...' : 'Enter required audit reason...'}
                  value={confirmAction.input || ''}
                  onChange={(e) => setConfirmAction({ ...confirmAction, input: e.target.value })}
                  autoFocus
                />
              )}
              <div className="flex gap-2 justify-end">
                <button onClick={() => setConfirmAction(null)} className="px-3 py-1.5 rounded-lg text-sm text-zinc-400 hover:text-white transition-colors">Cancel</button>
                <button
                  onClick={async () => {
                    const { id, type, input, data } = confirmAction
                    setConfirmAction(null)
                    if (type === 'disable') await volAction('disable', id, { reason: input || 'Disabled by admin' })
                    else if (type === 'fail') await volAction('fail', id, { reason: input || 'Failed by admin' })
                    else if (type === 'pass') await volAction('pass', id)
                    else if (type === 'delete') {
                      setUpdating(id)
                      try {
                        const retire = (force: boolean) => {
                          return fetch(
                            `/api/admin/accounts/delete?accountId=${encodeURIComponent(id)}`,
                            {
                              method: 'DELETE',
                              headers: {
                                'Content-Type': 'application/json',
                              },
                              body: JSON.stringify({
                                reason: input || 'Retired by admin',
                                force,
                              }),
                            },
                          )
                        }
                        let res = await retire(false)
                        let result = await res.json().catch(() => ({}))
                        if (!res.ok && result?.requiresForce) {
                          const detail = typeof result.tradeCount === 'number'
                            ? `${result.tradeCount} retained trade(s)`
                            : 'retained trade evidence'
                          const vendorNote = result.vendorAlreadyHandled
                            ? 'The vendor result is already recorded. This confirmation will NOT send another delete; it only permits the retained local tombstone.'
                            : 'The local row and evidence will remain, but this confirmation will send the single Volumetrica delete request.'
                          if (!confirm(`SAFETY GUARD: this funded account has ${detail}.\n\n${vendorNote}\n\nProceed with the exact forced retirement?`)) {
                            showToast('error', 'Account retirement aborted')
                            return
                          }
                          res = await retire(true)
                          result = await res.json().catch(() => ({}))
                        }
                        if (!res.ok) {
                          showToast('error', result.error || 'Account retirement failed')
                          return
                        }
                        showToast(
                          'success',
                          result.already
                            ? 'Account was already retired'
                            : 'Account retired; local evidence retained',
                        )
                        refresh()
                      } catch (error: any) {
                        showToast(
                          'error',
                          error?.message || 'Account retirement failed',
                        )
                      } finally {
                        setUpdating(null)
                      }
                    } else if (type === 'setPassword') {
                      setUpdating(id)
                      await apiAction('/api/admin/users/set-password', 'POST', { userId: id, volumetricaPassword: input }, 'Password set')
                      setUpdating(null)
                    } else if (type === 'makeAffiliate') {
                      await apiAction('/api/admin/affiliates', 'POST', { action: 'makeAffiliate', userId: id, customCode: input || undefined, commissionRate: 0.10 }, 'Affiliate created')
                    } else if (type === 'togglePro') {
                      setUpdating(id)
                      await apiAction('/api/admin/subscriptions', 'POST', { action: 'toggleProfessional', userId: id, isProfessional: data?.newVal }, `Updated to ${data?.newVal ? 'professional' : 'non-professional'}`)
                      setUpdating(null)
                    } else if (type === 'rejectPayout') {
                      setUpdating(id)
                      await apiAction('/api/admin/payouts', 'PUT', { payoutId: id, status: 'rejected', adminNotes: input }, 'Payout denied — denial email queued to the trader')
                      await fetchPayouts()
                      setUpdating(null)
                    } else if (type === 'markPayoutPaid') {
                      const paidPin = promptPayoutApprovalPin('record this payout as PAID')
                      if (!paidPin) return
                      setUpdating(id)
                      const sentAt = new Date(String(data?.sentAt ?? ''))
                      const amountCents = Math.round(Number(data?.amountUsd) * 100)
                      if (!Number.isFinite(sentAt.getTime())) {
                        showToast('error', 'Enter a valid sent timestamp')
                        setUpdating(null)
                        return
                      }
                      await apiAction('/api/admin/payouts', 'PUT', {
                        payoutId: id,
                        status: 'paid',
                        paymentReceipt: {
                          paymentRail: data?.paymentRail,
                          providerReference: String(data?.providerReference ?? '').trim(),
                          providerStatus: data?.providerStatus,
                          amountCents,
                          currency: 'USD',
                          sentAt: sentAt.toISOString(),
                          operatorAttestation: true,
                          evidenceSource: data?.paymentRail === 'wise'
                            ? 'wise_dashboard'
                            : 'mercury_dashboard',
                        },
                      }, 'Immutable operator attestation recorded — payout marked paid', payoutPinHeader(paidPin))
                      await fetchPayouts()
                      setUpdating(null)
                    }
                  }}
                  disabled={
                    (['disable', 'fail', 'delete', 'setPassword', 'rejectPayout'].includes(confirmAction.type)
                      && !confirmAction.input?.trim())
                    || (confirmAction.type === 'markPayoutPaid' && (
                      String(confirmAction.data?.providerReference ?? '').trim().length < 6
                      || !confirmAction.data?.sentAt
                      || confirmAction.data?.operatorAttestation !== true
                      || Math.round(Number(confirmAction.data?.amountUsd) * 100)
                        !== Number(confirmAction.data?.expectedAmountCents)
                    ))
                  }
                  className="px-3 py-1.5 rounded-lg text-sm font-medium bg-red-600 text-white hover:bg-red-700 disabled:opacity-40 transition-colors"
                >
                  {confirmAction.type === 'rejectPayout'
                    ? 'Deny & Email Trader'
                    : confirmAction.type === 'markPayoutPaid'
                      ? 'Attest & Mark Paid'
                      : confirmAction.type === 'delete'
                        ? 'Retire Account'
                        : 'Confirm'}
                </button>
              </div>
            </div>
          </div>
        )}

        <div className="p-6 lg:p-8 max-w-[1400px]">
          { }
          <div className="flex items-center justify-between mb-6">
            <h1 className="text-xl font-semibold text-white">{tabs.find(t => t.key === tab)?.label || 'Admin'}</h1>
            <button onClick={refreshAll} className="text-xs text-zinc-500 hover:text-zinc-300 transition-colors">Refresh</button>
          </div>

          { }
          {tab === 'overview' && (
            <div className="space-y-6">
              {
 }
              <MonthlyCycleHeader key={`cycle-${overviewRefreshKey}`} />

              {
 }
              <SalesMixCard key={`mix-${overviewRefreshKey}`} />

              {
 }
              {failedProvisioning.length > 0 && (
                <div className="bg-red-500/5 border border-red-500/20 rounded-xl p-5">
                  <div className="flex items-center gap-2 mb-3">
                    <div className="w-2 h-2 bg-red-500 rounded-full animate-pulse" />
                    <span className="text-sm font-medium text-red-400">{failedProvisioning.length} Provisioning Failures / Stale Pending</span>
                  </div>
                  <p className="text-xs text-zinc-500 mb-4">Failed rows plus pending grants older than 15 minutes. Fresh in-flight grants are excluded.</p>
                  <div className="space-y-2">
                    {failedProvisioning.map((acc: any) => (
                      <div key={acc.id} className="flex items-center justify-between bg-zinc-900/50 rounded-lg p-3">
                        <div>
                          <div className="text-sm font-medium text-white">{acc.userName || 'Unknown'}</div>
                          <div className="text-xs text-zinc-500">{acc.userEmail} — ${(acc.accountSize / 1000).toFixed(0)}K {acc.accountType}</div>
                          {acc.provisioningError && <div className="text-xs text-red-400/70 mt-0.5">{acc.provisioningError}</div>}
                        </div>
                        <ActionBtn onClick={() => retryProvisioning(acc.id)} disabled={updating === acc.id} variant="danger">
                          {updating === acc.id ? 'Retrying...' : 'Retry'}
                        </ActionBtn>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {
 }
              <SettlementHealthCard key={`settlement-${overviewRefreshKey}`} />

              {

 }
              <CashFlowCard key={`cash-${overviewRefreshKey}`} />

              { }
              <BillsPanel key={`bills-${overviewRefreshKey}`} />

              {

 }

              {

 }

              {
 }
              {overviewKpiError && (
                <div className="rounded-lg border border-red-500/25 bg-red-500/5 px-4 py-2 text-xs text-red-300">
                  {overviewKpiError}.
                  {overviewKpis
                    ? ` Showing the last successful snapshot from ${new Date(overviewKpis.generatedAt).toLocaleString('en-US')}; treat it as stale until Refresh succeeds.`
                    : ' No headline KPI values are available.'}
                </div>
              )}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                <StatCard
                  label="Open Trader Payout Requests"
                  value={overviewKpis ? formatKpiUsd(overviewKpis.traderPayouts.pendingCashUsd) : '—'}
                  color="amber"
                  sub={overviewKpis
                    ? `${overviewKpis.traderPayouts.pendingCount.toLocaleString()} open · requested cash upper bound · ${formatKpiUsd(overviewKpis.traderPayouts.pendingGrossUsd)} gross`
                    : 'Loading ledger snapshot…'}
                />
                <StatCard
                  label="Trader Payout Ledger"
                  value={overviewKpis ? formatKpiUsd(overviewKpis.traderPayouts.paidCashUsd) : '—'}
                  color="green"
                  sub={overviewKpis
                    ? `${overviewKpis.traderPayouts.paidCount.toLocaleString()} paid records · MTD ${formatKpiUsd(overviewKpis.traderPayouts.paidMtdCashUsd)} · terminal rail status ${overviewKpis.traderPayouts.paidWithTerminalRailStatusCount}/${overviewKpis.traderPayouts.paidCount}`
                    : 'Loading ledger snapshot…'}
                />
                <StatCard
                  label="Active Platform Users"
                  value={overviewKpis ? overviewKpis.activeCustomers.unique.toLocaleString() : '—'}
                  color="blue"
                  sub={overviewKpis
                    ? `DeepCharts ${overviewKpis.activeCustomers.deepcharts}${overviewKpis.activeCustomers.deepchartsSource === 'vendor_live' ? ' vendor-verified' : ' local'} · WealthCharts ${overviewKpis.activeCustomers.wealthcharts} · TradeSea ${overviewKpis.activeCustomers.tradesea} · ${overviewKpis.activeCustomers.memberships} memberships`
                    : 'Loading ledger snapshot…'}
                />
                <StatCard
                  label="Platform Billing Exposure"
                  value={overviewKpis && overviewKpis.platformRunRate.totalUsd !== null
                    ? `${formatKpiUsd(overviewKpis.platformRunRate.totalUsd)}/mo`
                    : '—'}
                  color="red"
                  sub={overviewKpis
                    ? overviewKpis.platformRunRate.deepchartsUserIds !== null
                      ? `${overviewKpis.platformRunRate.deepchartsUserIds}×$${overviewKpis.platformRunRate.rates.deepchartsPerUserUsd} DC live + ${overviewKpis.platformRunRate.wealthchartsUserIds}×$${overviewKpis.platformRunRate.rates.wealthchartsPerUserUsd} WC likely enabled + ${overviewKpis.platformRunRate.tradeseaUserIds}×$${overviewKpis.platformRunRate.rates.tradeseaPerUserUsd} TS IDs + ${overviewKpis.platformRunRate.tradeseaAccounts}×$${overviewKpis.platformRunRate.rates.tradeseaPerAccountUsd} TS accounts · ${overviewKpis.platformRunRate.billableVendorUserIds} vendor IDs · exposure, not invoice`
                      : `DeepCharts vendor read unavailable; total withheld · WC ${overviewKpis.platformRunRate.wealthchartsUserIds} likely-enabled IDs · TS ${overviewKpis.platformRunRate.tradeseaUserIds} IDs / ${overviewKpis.platformRunRate.tradeseaAccounts} accounts`
                    : 'Loading ledger snapshot…'}
                />
                <StatCard
                  label="Gross Card Charges MTD"
                  value={overviewKpis ? formatKpiUsd(overviewKpis.cardSales.mtdGrossUsd, true) : '—'}
                  color="green"
                  sub={overviewKpis
                    ? `${overviewKpis.cardSales.mtdCharges.toLocaleString()} charges · ${overviewKpis.cardSales.mtdBuyers.toLocaleString()} buyers · ${formatKpiUsd(overviewKpis.cardSales.mtdAverageChargeUsd, true)} average`
                    : 'Loading ledger snapshot…'}
                />
                <StatCard
                  label="Affiliate Liability"
                  value={overviewKpis ? formatKpiUsd(overviewKpis.affiliates.liabilityCents / 100, true) : '—'}
                  color="amber"
                  sub={overviewKpis
                    ? `${formatKpiUsd(overviewKpis.affiliates.availableToQueueCents / 100, true)} unearmarked · ${formatKpiUsd(overviewKpis.affiliates.inFlightCents / 100, true)} earmarked · ${overviewKpis.affiliates.owedAffiliateCount} commission owners (${Math.max(0, overviewKpis.affiliates.owedAffiliateCount - overviewKpis.affiliates.retiredOwedCount)} enrolled${overviewKpis.affiliates.retiredOwedCount > 0 ? ` + ${overviewKpis.affiliates.retiredOwedCount} retired/non-enrolled` : ''})`
                    : 'Loading ledger snapshot…'}
                />
                <StatCard
                  label="Affiliate Payout Ledger"
                  value={overviewKpis ? formatKpiUsd(overviewKpis.affiliates.cashPaidCents / 100, true) : '—'}
                  color="blue"
                  sub={overviewKpis
                    ? `${overviewKpis.affiliates.cashPaidCount} paid records · MTD ${formatKpiUsd(overviewKpis.affiliates.cashPaidMtdCents / 100, true)} (${overviewKpis.affiliates.cashPaidMtdCount}) · ledger, not bank-verified`
                    : 'Loading ledger snapshot…'}
                />
                <StatCard
                  label="Active Funded Notional"
                  value={overviewKpis ? formatCompactKpiUsd(overviewKpis.accounts.activeFundingUsd) : '—'}
                  color="brand"
                  sub={overviewKpis
                    ? `${overviewKpis.accounts.activeFundedAccounts} active accounts · ${overviewKpis.accounts.activeFundedTraders} traders · ${overviewKpis.accounts.passRatePct.toFixed(2)}% terminal eval pass rate`
                    : 'Loading ledger snapshot…'}
                />
              </div>

              {overviewKpis && (
                <div className="space-y-2">
                  {overviewKpis.traderPayouts.paidWithTerminalRailStatusCount < overviewKpis.traderPayouts.paidCount && (
                    <div className="rounded-lg border border-amber-500/25 bg-amber-500/5 px-4 py-2 text-xs text-amber-300">
                      Trader payout workflow gap: {(overviewKpis.traderPayouts.paidCount - overviewKpis.traderPayouts.paidWithTerminalRailStatusCount).toLocaleString()} paid ledger rows do not have a terminal Mercury/Wise workflow marker. A marker is not proof of a posted bank transaction; the paid card remains a database cash-basis ledger.
                    </div>
                  )}
                  {overviewKpis.affiliates.needsReconciliation && (
                    <div className="rounded-lg border border-amber-500/25 bg-amber-500/5 px-4 py-2 text-xs text-amber-300">
                      Affiliate ledger review: {overviewKpis.affiliates.ledgerDeltaCents !== 0
                        ? `cash payout rows differ from commission settlements allocated to cash by ${formatKpiUsd(Math.abs(overviewKpis.affiliates.ledgerDeltaCents) / 100, true)}`
                        : 'tracked cash payout rows match their allocated commission settlements'}{overviewKpis.affiliates.untrackedCashPaidCount > 0 ? `; ${overviewKpis.affiliates.untrackedCashPaidCount} legacy paid rows (${formatKpiUsd(overviewKpis.affiliates.untrackedCashPaidCents / 100, true)}) lack per-row settlement tracking` : ''}{overviewKpis.affiliates.missingReferenceCount > 0 ? `; ${overviewKpis.affiliates.missingReferenceCount} paid rows have no transaction reference` : ''}. References are ledger notes, not bank verification.
                    </div>
                  )}
                  {overviewKpis.affiliates.retiredLiabilityCents > 0 && (
                    <div className="rounded-lg border border-amber-500/25 bg-amber-500/5 px-4 py-2 text-xs text-amber-300">
                      Affiliate status review: {formatKpiUsd(overviewKpis.affiliates.retiredLiabilityCents / 100, true)} of the liability belongs to {overviewKpis.affiliates.retiredOwedCount} currently non-enrolled/retired affiliate record{overviewKpis.affiliates.retiredOwedCount === 1 ? '' : 's'}. It remains included as earned debt until an owner resolves it.
                    </div>
                  )}
                  {overviewKpis.platformRunRate.needsReconciliation && (
                    <div className="rounded-lg border border-amber-500/25 bg-amber-500/5 px-4 py-2 text-xs text-amber-300">
                      Platform-seat review: {overviewKpis.platformRunRate.deepchartsSource === 'vendor_live'
                        ? `DeepCharts live reports ${overviewKpis.platformRunRate.deepchartsUserIds} active subscriptions; ${overviewKpis.platformRunRate.deepchartsWithoutStrictActiveAccount} have no strict active local DeepCharts account${overviewKpis.platformRunRate.deepchartsLocallyMarkedDeactivated > 0 ? `, ${overviewKpis.platformRunRate.deepchartsLocallyMarkedDeactivated} are locally marked deactivated` : ''}${overviewKpis.platformRunRate.deepchartsStrictLocalButVendorInactive > 0 ? `, and ${overviewKpis.platformRunRate.deepchartsStrictLocalButVendorInactive} locally active-account users are not Active at DeepCharts` : ''}`
                        : 'the DeepCharts live subscription read failed, so its cost and the total are withheld'}{overviewKpis.platformRunRate.wealthchartsUpgradeOnlyUserIds > 0 ? `; ${overviewKpis.platformRunRate.wealthchartsUpgradeOnlyUserIds} likely-enabled WealthCharts IDs are supported only by upgraded account rows` : ''}{overviewKpis.platformRunRate.tradeseaHistoricalUserIds > 0 ? `; ${overviewKpis.platformRunRate.tradeseaHistoricalUserIds} active TradeSea IDs differ from the local user's canonical Rithmic login` : ''}. Exposure includes vendor-active/likely-enabled IDs until a vendor export or disable confirmation proves otherwise.
                    </div>
                  )}
                  <div className="text-[10px] text-zinc-600 text-right">
                    KPI snapshot generated {new Date(overviewKpis.generatedAt).toLocaleString('en-US')}
                  </div>
                </div>
              )}

              {

 }
              <CheckoutFunnelPanel key={`funnel-${overviewRefreshKey}`} />

              {
 }
              <CardsChargedPanel key={`cards-${overviewRefreshKey}`} />

              { }
              <AdminCharts key={`charts-${overviewRefreshKey}`} />

              {

 }

              { }
              <div className="bg-zinc-800/50 border border-zinc-700/50 rounded-xl overflow-hidden">
                <div className="flex items-center justify-between px-5 py-4 border-b border-zinc-700/50">
                  <div>
                    <h3 className="text-sm font-semibold text-zinc-200 uppercase tracking-wider">Checkout Visitors</h3>
                    <p className="text-xs text-zinc-400 mt-0.5">{checkoutVisits.length} unique users · follow up with leads who didn&apos;t purchase</p>
                  </div>
                  <a
                    href="/api/admin/checkout-visits?format=csv"
                    className="px-3 py-1.5 text-xs font-medium rounded-md bg-red-600 hover:bg-red-700 text-white transition-colors"
                  >
                    Export CSV
                  </a>
                </div>
                {checkoutVisits.length === 0 ? (
                  <div className="px-5 py-8 text-center text-sm text-zinc-400">No checkout visitors yet.</div>
                ) : (
                  <div className="overflow-x-auto max-h-96 overflow-y-auto">
                    <table className="w-full text-sm">
                      <thead className="bg-zinc-900/50 sticky top-0">
                        <tr>
                          <th className="text-left py-2.5 px-4 text-xs font-semibold text-zinc-400 uppercase">Email</th>
                          <th className="text-left py-2.5 px-4 text-xs font-semibold text-zinc-400 uppercase">Name</th>
                          <th className="text-left py-2.5 px-4 text-xs font-semibold text-zinc-400 uppercase">Size</th>
                          <th className="text-left py-2.5 px-4 text-xs font-semibold text-zinc-400 uppercase">Billing</th>
                          <th className="text-left py-2.5 px-4 text-xs font-semibold text-zinc-400 uppercase">Payment</th>
                          <th className="text-right py-2.5 px-4 text-xs font-semibold text-zinc-400 uppercase">Visits</th>
                          <th className="text-left py-2.5 px-4 text-xs font-semibold text-zinc-400 uppercase">Last Visit</th>
                          <th className="text-left py-2.5 px-4 text-xs font-semibold text-zinc-400 uppercase">Purchased</th>
                          <th className="text-right py-2.5 px-4 text-xs font-semibold text-zinc-400 uppercase">Spent</th>
                        </tr>
                      </thead>
                      <tbody>
                        {checkoutVisits.slice(0, 100).map((v) => (
                          <tr key={v.email} className="border-t border-zinc-700/30 hover:bg-zinc-900/30">
                            <td className="py-2.5 px-4 text-zinc-200 font-mono text-xs">{v.email}</td>
                            <td className="py-2.5 px-4 text-zinc-300">{v.name || '—'}</td>
                            <td className="py-2.5 px-4 text-zinc-300">{v.accountSize ? `$${v.accountSize.toUpperCase()}` : '—'}</td>
                            <td className="py-2.5 px-4 text-zinc-400 capitalize">{v.billingStyle || '—'}</td>
                            <td className="py-2.5 px-4">
                              {v.paymentMethod === 'card' ? (
                                <span className="px-2 py-0.5 rounded bg-blue-600/30 text-blue-300 text-xs font-medium">Card</span>
                              ) : v.paymentMethod === 'crypto' ? (
                                <span className="px-2 py-0.5 rounded bg-emerald-600/30 text-emerald-300 text-xs font-medium">Crypto</span>
                              ) : (
                                <span className="text-zinc-500 text-xs">not selected</span>
                              )}
                            </td>
                            <td className="py-2.5 px-4 text-right text-zinc-300 font-mono">{v.visitCount}</td>
                            <td className="py-2.5 px-4 text-zinc-400 text-xs">{new Date(v.lastVisitedAt).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</td>
                            <td className="py-2.5 px-4">
                              {v.purchased ? (
                                <span className="px-2 py-0.5 rounded bg-emerald-600/30 text-emerald-300 text-xs font-medium" title={v.firstPurchaseAt ? `First purchase ${new Date(v.firstPurchaseAt).toLocaleString()}` : undefined}>
                                  Yes{v.ordersCount > 1 ? ` (${v.ordersCount})` : ''}
                                </span>
                              ) : (
                                <span className="px-2 py-0.5 rounded bg-zinc-700/40 text-zinc-400 text-xs font-medium">No</span>
                              )}
                            </td>
                            <td className="py-2.5 px-4 text-right font-mono text-xs text-zinc-300">
                              {v.purchased ? `$${v.totalSpentUsd.toFixed(2)}` : '—'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {checkoutVisits.length > 100 && (
                      <div className="px-5 py-3 text-center text-xs text-zinc-400 border-t border-zinc-700/30">
                        Showing first 100 · export CSV for the full list ({checkoutVisits.length} total)
                      </div>
                    )}
                  </div>
                )}
              </div>

              {

 }

              <div className="flex gap-3">
                <button onClick={() => setTab('tools')} className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white text-sm font-medium rounded-lg transition-colors">
                  Grant Account
                </button>
                <button onClick={() => setTab('payouts')} className="px-4 py-2 bg-zinc-800 hover:bg-zinc-700 text-zinc-300 text-sm font-medium rounded-lg transition-colors border border-zinc-700">
                  Review Payouts ({overviewKpis?.traderPayouts.pendingCount ?? overviewStats.payouts.pending})
                </button>
              </div>
            </div>
          )}

          { }
          {tab === 'investigate' && (
            <TraderInvestigation />
          )}

          { }
          {tab === 'users' && (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <span className="text-xs text-zinc-500">{userTotal} total</span>
                  <button
                    onClick={async () => {
                      setUpdating('backfill-pro')
                      try {
                        const res = await fetch('/api/admin/subscriptions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'backfillProfessional' }) })
                        const data = await res.json()
                        if (res.ok && data.success) {
                          showToast('success', data.message)
                          fetchUsers()
                        } else {
                          showToast('error', data.error || 'Failed')
                        }
                      } catch { showToast('error', 'Failed to detect') } finally { setUpdating(null) }
                    }}
                    disabled={updating === 'backfill-pro'}
                    className="px-3 py-1 bg-zinc-700 hover:bg-zinc-600 text-zinc-300 text-xs font-medium rounded-lg transition-colors border border-zinc-600 disabled:opacity-50"
                  >
                    {updating === 'backfill-pro' ? 'Detecting...' : 'Detect Pro Status'}
                  </button>
                </div>
                <input
                  type="text" placeholder="Search users..." value={userSearch} onChange={e => setUserSearch(e.target.value)}
                  className="px-3 py-1.5 bg-zinc-800 border border-zinc-700 rounded-lg text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-red-500 w-64"
                />
              </div>
              { }
              <div className="flex items-center gap-2 flex-wrap">
                <select value={userFilters.status || ''} onChange={e => setUserFilters(f => ({ ...f, status: e.target.value || undefined }))} className="px-2.5 py-1.5 bg-zinc-800 border border-zinc-700 rounded-lg text-xs text-zinc-300 focus:outline-none focus:border-red-500">
                  <option value="">All Statuses</option>
                  <option value="active">Active</option>
                  <option value="past_due">Past Due</option>
                  <option value="cancelled">Cancelled</option>
                  <option value="inactive">Inactive</option>
                </select>
                <select value={userFilters.kycStatus || ''} onChange={e => setUserFilters(f => ({ ...f, kycStatus: e.target.value || undefined }))} className="px-2.5 py-1.5 bg-zinc-800 border border-zinc-700 rounded-lg text-xs text-zinc-300 focus:outline-none focus:border-red-500">
                  <option value="">All KYC</option>
                  <option value="approved">Approved</option>
                  <option value="pending">Pending</option>
                  <option value="rejected">Rejected</option>
                  <option value="not_started">Not Started</option>
                </select>
                <select value={userFilters.isAffiliate || ''} onChange={e => setUserFilters(f => ({ ...f, isAffiliate: e.target.value || undefined }))} className="px-2.5 py-1.5 bg-zinc-800 border border-zinc-700 rounded-lg text-xs text-zinc-300 focus:outline-none focus:border-red-500">
                  <option value="">Affiliate?</option>
                  <option value="true">Is Affiliate</option>
                  <option value="false">Not Affiliate</option>
                </select>
                <select value={userFilters.emailVerified || ''} onChange={e => setUserFilters(f => ({ ...f, emailVerified: e.target.value || undefined }))} className="px-2.5 py-1.5 bg-zinc-800 border border-zinc-700 rounded-lg text-xs text-zinc-300 focus:outline-none focus:border-red-500">
                  <option value="">Email Verified?</option>
                  <option value="true">Verified</option>
                  <option value="false">Not Verified</option>
                </select>
                <select value={userFilters.isProfessional || ''} onChange={e => setUserFilters(f => ({ ...f, isProfessional: e.target.value || undefined }))} className="px-2.5 py-1.5 bg-zinc-800 border border-zinc-700 rounded-lg text-xs text-zinc-300 focus:outline-none focus:border-red-500">
                  <option value="">Pro?</option>
                  <option value="true">Pro Only</option>
                  <option value="false">Non-Pro</option>
                  <option value="unknown">Unknown</option>
                </select>
                {userFilterCount > 0 && (
                  <button onClick={() => setUserFilters({})} className="px-2.5 py-1.5 bg-red-500/10 border border-red-500/20 rounded-lg text-xs text-red-400 hover:bg-red-500/20 transition-colors">
                    Clear filters ({userFilterCount})
                  </button>
                )}
              </div>
              <div className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full">
                    <thead>
                      <tr className="border-b border-zinc-700/50">
                        <SortHeader label="Name" field="name" sort={userSort} onSort={toggleUserSort} />
                        <SortHeader label="Email" field="email" sort={userSort} onSort={toggleUserSort} />
                        <SortHeader label="Country" field="country" sort={userSort} onSort={toggleUserSort} />
                        <SortHeader label="Status" field="subscriptionStatus" sort={userSort} onSort={toggleUserSort} />
                        <th className="text-left py-3 px-4 text-xs font-medium uppercase tracking-wider text-zinc-500">Pro</th>
                        <th className="text-left py-3 px-4 text-xs font-medium uppercase tracking-wider text-zinc-500">Verified</th>
                        <SortHeader label="Accounts" field="accountCount" sort={userSort} onSort={toggleUserSort} />
                        <SortHeader label="Joined" field="createdAt" sort={userSort} onSort={toggleUserSort} />
                        <th className="sticky right-0 z-20 bg-zinc-900 shadow-[-8px_0_8px_-8px_rgba(0,0,0,0.5)] text-left py-3 px-4 text-xs font-medium uppercase tracking-wider text-zinc-500">Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {users.map(u => {
                        const affData = affiliatesById.get(u.id)
                        const isExpanded = expandedUserIds.has(u.id)
                        const detail = userDetails.get(u.id)
                        const isLoadingDetail = userDetailsLoading.has(u.id)
                        return (
                          <React.Fragment key={u.id}>
                          <tr className={`border-b border-zinc-800/50 hover:bg-zinc-800/30 transition-colors cursor-pointer ${isExpanded ? 'bg-zinc-800/40' : ''}`} onClick={() => toggleUserExpand(u.id)}>
                            <td className="py-3 px-4">
                              <div className="flex items-center gap-2">
                                <svg className={`w-3.5 h-3.5 text-zinc-500 transition-transform flex-shrink-0 ${isExpanded ? 'rotate-90' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" /></svg>
                                <div>
                                  {

 }
                                  <span className="text-sm font-medium text-white">
                                    {u.name} {u.surname}
                                  </span>
                                  {affData && <span className="text-[10px] font-mono text-emerald-500 block">{affData.affiliateCode}</span>}
                                </div>
                              </div>
                            </td>
                            <td className="py-3 px-4 text-sm text-zinc-400">{u.email}</td>
                            <td className="py-3 px-4 text-sm text-zinc-500">{u.country || '—'}</td>
                            <td className="py-3 px-4">{statusBadge(u.subscriptionStatus || 'inactive')}</td>
                            <td className="py-3 px-4">
                              {u.isProfessional === true && <Badge status="warning">Pro</Badge>}
                              {u.isProfessional === false && <Badge status="info">Non-Pro</Badge>}
                              {(u.isProfessional === null || u.isProfessional === undefined) && <span className="text-xs text-zinc-600">---</span>}
                            </td>
                            <td className="py-3 px-4">
                              {u.emailVerified ? (
                                <svg className="w-4 h-4 text-emerald-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" /></svg>
                              ) : (
                                <svg className="w-4 h-4 text-zinc-600" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" /></svg>
                              )}
                            </td>
                            <td className="py-3 px-4 text-sm text-zinc-400">
                              <div className="flex items-center gap-2">
                                <span>{u.accountCount || 0}</span>
                                <UserTierChip summary={u.accountTierSummary} />
                              </div>
                            </td>
                            <td className="py-3 px-4 text-xs text-zinc-500">{new Date(u.createdAt).toLocaleDateString()}</td>
                            <td className="sticky right-0 z-10 bg-zinc-900 shadow-[-8px_0_8px_-8px_rgba(0,0,0,0.5)] py-3 px-4" onClick={e => e.stopPropagation()}>
                              <div className="flex flex-wrap gap-1">
                                <ActionBtn variant="warning" onClick={async () => {
                                  const newEmail = window.prompt(`Change ${BRAND.name} login email for ${u.email} to:`)
                                  if (!newEmail || !newEmail.trim()) return
                                  setUpdating(u.id)
                                  await apiAction('/api/admin/users/change-email', 'POST', { userId: u.id, newEmail: newEmail.trim() }, `Email updated to ${newEmail.trim()}`)
                                  setUpdating(null)
                                }} disabled={updating === u.id}>Change Email</ActionBtn>
                                {u.volumetricaUserId && !u.volumetricaPassword && (
                                  <ActionBtn variant="warning" onClick={() => setConfirmAction({ id: u.id, type: 'setPassword', input: '' })} disabled={updating === u.id}>Set Pass</ActionBtn>
                                )}
                                {

 }
                                {u.volumetricaUserId && u.volumetricaPassword && (
                                  <ActionBtn variant="info" onClick={async () => {
                                    setUpdating(u.id)
                                    await apiAction('/api/admin/users/resend-credentials', 'POST', { userId: u.id }, `Credentials sent to ${u.email}`)
                                    setUpdating(null)
                                  }} disabled={updating === u.id}>Send Creds</ActionBtn>
                                )}
                                {u.volumetricaUserId && (
                                  <ActionBtn variant="warning" onClick={async () => {
                                    setUpdating(u.id)
                                    await apiAction('/api/admin/users/reset-volumetrica-password', 'POST', { userId: u.id, sendEmail: true }, 'Password reset')
                                    setUpdating(null)
                                  }} disabled={updating === u.id}>Reset Pass</ActionBtn>
                                )}
                                {u.volumetricaUserId && (
                                  <ActionBtn variant="info" onClick={async () => {
                                    setUpdating(u.id)
                                    try {
                                      const getRes = await fetch('/api/admin/subscriptions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'get', userId: u.id }) })
                                      const getData = await getRes.json()
                                      if (!getRes.ok || !getData.subscription) { showToast('error', 'No subscription found'); return }
                                      const sub = getData.subscription
                                      const status = sub.status ?? sub.Status
                                      const subId = sub.subscriptionId || sub.SubscriptionId
                                      const confId = sub.confirmationId || sub.ConfirmationId

                                      if (status === 1) {
                                        showToast('success', 'Subscription is already Active in Volumetrica — no action needed')
                                      } else if (status === 2) {
                                        showToast('success', 'Subscription is Scheduled — waiting on Vol, no action needed')
                                      } else if (status === 4 && confId) {
                                        await apiAction('/api/admin/subscriptions', 'POST', { action: 'confirm', userId: u.id, subscriptionId: subId, confirmationId: confId }, 'PropfirmOnHold lifted (confirmed)')
                                      } else if (status === 5) {
                                        showToast('error', 'Subscription status=Error (dxFeed-side). Escalate to Volumetrica support.')
                                      } else {
                                        await apiAction('/api/admin/subscriptions', 'POST', { action: 'activate', userId: u.id, subscriptionId: subId }, 'Subscription activated')
                                      }
                                    } catch { showToast('error', 'Failed') } finally { setUpdating(null) }
                                  }} disabled={updating === u.id}>Sync Sub</ActionBtn>
                                )}
                                {u.volumetricaUserId && u.subscriptionStatus === 'active' && (
                                  <ActionBtn variant="warning" onClick={async () => {
                                    setUpdating(u.id)
                                    try {
                                      const getRes = await fetch('/api/admin/subscriptions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'get', userId: u.id }) })
                                      const getData = await getRes.json()
                                      if (!getRes.ok || !getData.subscription) { showToast('error', 'No subscription found'); return }
                                      await apiAction('/api/admin/subscriptions', 'POST', { action: 'deactivate', userId: u.id, subscriptionId: getData.subscription.subscriptionId }, 'Subscription deactivated')
                                    } catch { showToast('error', 'Failed') } finally { setUpdating(null) }
                                  }} disabled={updating === u.id}>Deactivate</ActionBtn>
                                )}
                                {u.volumetricaUserId && (
                                  <ActionBtn variant={u.isProfessional ? 'warning' : 'info'} onClick={() => {
                                    const newVal = !u.isProfessional
                                    const warn = u.subscriptionStatus === 'active'
                                      ? `This will mark ${u.name} as ${newVal ? 'professional' : 'non-professional'} and DEACTIVATE their subscription. They must re-sign the dxFeed agreement. Continue?`
                                      : `Mark ${u.name} as ${newVal ? 'professional' : 'non-professional'}?`
                                    setConfirmAction({ id: u.id, type: 'togglePro', message: warn, data: { newVal } })
                                  }} disabled={updating === u.id}>{u.isProfessional ? 'Set Non-Pro' : 'Set Pro'}</ActionBtn>
                                )}
                                {!affData ? (
                                  <ActionBtn variant="success" onClick={() => setConfirmAction({ id: u.id, type: 'makeAffiliate', input: '' })}>Make Affiliate</ActionBtn>
                                ) : (
                                  <ActionBtn variant="danger" onClick={async () => {
                                    await apiAction('/api/admin/affiliates', 'POST', { action: 'removeAffiliate', userId: u.id }, 'Affiliate removed')
                                  }}>Remove Aff</ActionBtn>
                                )}
                              </div>
                            </td>
                          </tr>
                          { }
                          {isExpanded && (
                            <tr>
                              <td colSpan={9} className="p-0">
                                <div className="bg-zinc-900/50 border-t border-zinc-700/30 px-6 py-5">
                                  {isLoadingDetail ? (
                                    <div className="flex items-center justify-center py-8">
                                      <div className="w-5 h-5 border-2 border-red-500 border-t-transparent rounded-full animate-spin" />
                                    </div>
                                  ) : detail ? (
                                    <div className="space-y-5">
                                      { }
                                      <div className="grid grid-cols-1 md:grid-cols-3 gap-x-8">
                                        <div>
                                          <InfoRow label="Phone" value={detail.user?.phone} />
                                          <InfoRow label="Country" value={detail.user?.country} />
                                          <InfoRow label="Email Verified" value={detail.user?.emailVerified ? <Badge status="success">Yes</Badge> : <Badge status="warning">No</Badge>} />
                                        </div>
                                        <div>
                                          <InfoRow label="KYC Status" value={detail.user?.kycStatus ? <span className="inline-flex items-center gap-1.5">{statusBadge(detail.user.kycStatus)}{kycProviderChip(detail.user?.kycProvider)}</span> : '—'} />
                                          <InfoRow label="Subscription" value={statusBadge(detail.user?.subscriptionStatus || 'inactive')} />
                                          <InfoRow label="Vol User ID" value={detail.user?.volumetricaUserId ? <span className="font-mono text-xs">{detail.user.volumetricaUserId}</span> : '—'} />
                                        </div>
                                        <div>
                                          <InfoRow label="Registered" value={new Date(detail.user?.createdAt || u.createdAt).toLocaleDateString()} />
                                          <InfoRow label="Referred By" value={detail.user?.referredBy ? <span className="font-mono text-emerald-400">{detail.user.referredBy}</span> : '—'} />
                                          {detail.affiliate && <InfoRow label="Affiliate" value={<span className="font-mono text-emerald-400">{detail.affiliate.code} ({(detail.affiliate.commissionRate * 100).toFixed(0)}%)</span>} />}
                                        </div>
                                      </div>

                                      { }
                                      {detail.accounts && detail.accounts.length > 0 && (
                                        <div>
                                          <h4 className="text-xs font-medium uppercase tracking-wider text-zinc-500 mb-2">Accounts ({detail.accounts.length})</h4>
                                          <div className="space-y-2">
                                            {detail.accounts.map((acc: any) => {
                                              const acct = acc.account
                                              const stats = acc.statistics
                                              const accPnl = (acct.balance || 0) - (acct.initialBalance || acct.accountSize)
                                              return (
                                                <div key={acct.id} className="bg-zinc-800/40 rounded-lg p-3 flex items-center justify-between">
                                                  <div className="flex items-center gap-4">
                                                    {statusBadge(acct.accountType)}
                                                    <AccountTierBadge splitBasisAt={acct.splitBasisAt} createdAt={acct.createdAt} />
                                                    <span className="text-sm font-mono text-zinc-300">${(acct.accountSize / 1000).toFixed(0)}K</span>
                                                    {statusBadge(acct.status)}
                                                    <span className="font-mono text-xs text-zinc-500">{acct.volumetricaAccountId}</span>
                                                  </div>
                                                  <div className="flex items-center gap-6 text-sm">
                                                    <div className="text-right">
                                                      <span className="text-zinc-400">Bal: </span>
                                                      <span className="font-mono text-white">${(acct.balance || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                                                    </div>
                                                    <div className={`font-mono ${accPnl >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                                                      {accPnl >= 0 ? '+' : ''}{accPnl.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                                                    </div>
                                                    {stats && (
                                                      <div className="text-xs text-zinc-500">
                                                        {stats.tradingDays}d / {stats.winningDays}w
                                                      </div>
                                                    )}
                                                  </div>
                                                </div>
                                              )
                                            })}
                                          </div>
                                        </div>
                                      )}

                                      {

 }
                                      <div className="hidden">
                                        <Link href={`/admin/users/${u.id}`} className="text-xs text-red-400 hover:text-red-300 transition-colors">
                                          View full profile →
                                        </Link>
                                      </div>
                                    </div>
                                  ) : (
                                    <p className="text-sm text-zinc-500 text-center py-4">Failed to load user details</p>
                                  )}
                                </div>
                              </td>
                            </tr>
                          )}
                          </React.Fragment>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
                <div className="px-4 flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-zinc-500">Show</span>
                    <select value={userPageSize} onChange={e => setUserPageSize(Number(e.target.value))} className="px-2 py-1 bg-zinc-800 border border-zinc-700 rounded text-xs text-zinc-300 focus:outline-none focus:border-red-500">
                      <option value={25}>25</option>
                      <option value={50}>50</option>
                      <option value={100}>100</option>
                    </select>
                  </div>
                  <Pagination page={userPage} totalPages={userTotalPages} total={userTotal} perPage={userPageSize} onPageChange={setUserPage} />
                </div>
              </div>
            </div>
          )}

          { }
          {tab === 'accounts' && (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-4">
                  <span className="text-xs text-zinc-500">{accountTotal} total</span>
                  <div className="flex gap-2 text-[10px] text-zinc-600">
                    <span>0=Init</span> <span>1=Active</span> <span className="text-emerald-600">2=Passed</span> <span className="text-red-600">4=Failed</span> <span>8=Disabled</span>
                  </div>
                </div>
                <div className="flex gap-2">
                  <input
                    type="text" placeholder="Search accounts..." value={accountSearch} onChange={e => setAccountSearch(e.target.value)}
                    className="px-3 py-1.5 bg-zinc-800 border border-zinc-700 rounded-lg text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-red-500 w-64"
                  />
                  <button
                    onClick={async () => {
                      const startDt = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString()
                      try {
                        const res = await fetch(`/api/admin/accounts/export-trades?startDt=${encodeURIComponent(startDt)}`)
                        if (!res.ok) throw new Error('Export failed')
                        const blob = await res.blob()
                        const url = window.URL.createObjectURL(blob)
                        const a = document.createElement('a')
                        a.href = url; a.download = `trades-${new Date().toISOString().split('T')[0]}.csv`
                        document.body.appendChild(a); a.click(); window.URL.revokeObjectURL(url); document.body.removeChild(a)
                        showToast('success', 'Trades CSV exported')
                      } catch (err: any) { showToast('error', err.message) }
                    }}
                    className="px-3 py-1.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-300 text-xs font-medium rounded-lg border border-zinc-700 transition-colors whitespace-nowrap"
                  >Export Trades CSV</button>
                  <button onClick={() => setTab('tools')} className="px-3 py-1.5 bg-red-600 hover:bg-red-700 text-white text-xs font-medium rounded-lg transition-colors whitespace-nowrap">Grant New</button>
                </div>
              </div>
              { }
              <div className="flex items-center gap-3 flex-wrap">
                <MultiFilter label="Status" selected={accountFilters.statuses} onChange={v => setAccountFilters(f => ({ ...f, statuses: v }))} options={[
                  { value: 'active', label: 'Active' }, { value: 'passed', label: 'Passed' }, { value: 'failed', label: 'Failed' },
                  { value: 'disabled', label: 'Disabled' }, { value: 'upgraded', label: 'Upgraded' }, { value: 'provisioning', label: 'Provisioning' }, { value: 'reset', label: 'Reset' },
                ]} />
                <MultiFilter label="Type" selected={accountFilters.types} onChange={v => setAccountFilters(f => ({ ...f, types: v }))} options={[
                  { value: 'evaluation', label: 'Eval' }, { value: 'funded', label: 'Funded' },
                ]} />
                <MultiFilter label="Billing" selected={accountFilters.billingStyles} onChange={v => setAccountFilters(f => ({ ...f, billingStyles: v }))} options={[
                  { value: 'standard', label: 'Standard' }, { value: 'activation', label: 'Activation' }, { value: 'instant', label: 'Instant (Diesel)' },
                ]} />
                <select value={accountFilters.provisioningStatus || ''} onChange={e => setAccountFilters(f => ({ ...f, provisioningStatus: e.target.value || undefined }))} className="px-2.5 py-1.5 bg-zinc-800 border border-zinc-700 rounded-lg text-xs text-zinc-300 focus:outline-none focus:border-red-500">
                  <option value="">All Provisioning</option>
                  <option value="completed">Completed</option>
                  <option value="pending">Pending</option>
                  <option value="failed">Failed</option>
                </select>
                {accountFilterCount > 0 && (
                  <button onClick={() => setAccountFilters({ statuses: [], types: [], billingStyles: [] })} className="px-2.5 py-1.5 bg-red-500/10 border border-red-500/20 rounded-lg text-xs text-red-400 hover:bg-red-500/20 transition-colors">
                    Clear filters ({accountFilterCount})
                  </button>
                )}
              </div>
              {

 }
              <div className="flex items-center gap-2 flex-wrap">
                {([
                  ['all', `All (${accounts.length})`, ''],
                  ['gas', `${STYLE_BRAND_LABEL.gas} (${accountStyleCounts.gas})`, STYLE_BRAND_BADGE_CLASS.gas],
                  ['electric', `${STYLE_BRAND_LABEL.electric} (${accountStyleCounts.electric})`, STYLE_BRAND_BADGE_CLASS.electric],
                  ['diesel', `${STYLE_BRAND_LABEL.diesel} (${accountStyleCounts.diesel})`, STYLE_BRAND_BADGE_CLASS.diesel],
                ] as const).map(([key, label, cls]) => {
                  const active = accountStyleTab === key
                  const brandTip = key !== 'all' ? STYLE_BRAND_TAGLINE[key as StyleBrand] : 'All account styles on this page'
                  return (
                    <button
                      key={key}
                      title={brandTip}
                      onClick={() => setAccountStyleTab(key as 'all' | StyleBrand)}
                      className={`text-xs font-semibold rounded-full px-3 py-1.5 border transition-colors ${
                        active
                          ? (key === 'all' ? 'bg-red-500/20 text-red-200 border-red-500/50' : cls)
                          : 'bg-zinc-800 text-zinc-400 border-zinc-700 hover:bg-zinc-700/60 hover:text-zinc-200'
                      }`}
                    >{label}</button>
                  )
                })}
                {accountStyleTab !== 'all' && (
                  <span className="text-[11px] text-zinc-500">{STYLE_BRAND_TAGLINE[accountStyleTab]}</span>
                )}
              </div>
              <div className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full">
                    <thead>
                      <tr className="border-b border-zinc-700/50">
                        <SortHeader label="User" field="userName" sort={accountSort} onSort={toggleAccountSort} />
                        <th className="text-left py-3 px-4 text-xs font-medium uppercase tracking-wider text-zinc-500">Account</th>
                        <SortHeader label="Type" field="accountType" sort={accountSort} onSort={toggleAccountSort} />
                        <SortHeader label="Size" field="accountSize" sort={accountSort} onSort={toggleAccountSort} />
                        <SortHeader label="Billing" field="billingStyle" sort={accountSort} onSort={toggleAccountSort} />
                        <th className="text-left py-3 px-4 text-xs font-medium uppercase tracking-wider text-zinc-500">Style</th>
                        <th className="text-left py-3 px-4 text-xs font-medium uppercase tracking-wider text-zinc-500">Breaches</th>
                        <SortHeader label="Balance" field="balance" sort={accountSort} onSort={toggleAccountSort} align="right" />
                        <SortHeader label="P&L" field="pnl" sort={accountSort} onSort={toggleAccountSort} align="right" />
                        <SortHeader label="Trading (cycle / lifetime)" field="tradingDays" sort={accountSort} onSort={toggleAccountSort} />
                        <SortHeader label="Winning (cycle / lifetime)" field="winningDays" sort={accountSort} onSort={toggleAccountSort} />
                        <SortHeader label="Payout" field="payoutEligibility" sort={accountSort} onSort={toggleAccountSort} />
                        <SortHeader label="Status" field="status" sort={accountSort} onSort={toggleAccountSort} />
                        <SortHeader label="Created" field="createdAt" sort={accountSort} onSort={toggleAccountSort} />
                        <th className="sticky right-0 z-20 bg-zinc-900 shadow-[-8px_0_8px_-8px_rgba(0,0,0,0.5)] text-left py-3 px-4 text-xs font-medium uppercase tracking-wider text-zinc-500">Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {visibleStyleAccounts.map(a => {
                        const bal = a.balance ?? a.accountSize
                        const init = a.initialBalance ?? a.accountSize
                        const pnl = bal - init
                        const styleBrand = classifyStyleBrand({ accountStyle: a.accountStyle, billingStyle: a.billingStyle })

                        const breachLabels: BreachLabel[] = (() => {
                          const ctx = { balance: bal, equity: a.equity, initialBalance: init, accountSize: a.accountSize, brand: styleBrand, accountType: a.accountType, generation: a.generation, createdAt: a.createdAt }
                          const out: BreachLabel[] = []
                          const dd = drawdownBreach(ctx); if (dd) out.push(dd)
                          const dll = dailyLossLimitLabel(ctx); if (dll) out.push(dll)
                          const cons = consistencyLabel(ctx); if (cons) out.push(cons)
                          out.push(maeLabel(ctx))
                          return out
                        })()
                        const hasBreach = breachLabels.some(b => b.breached)
                        const isExpanded = expandedAccountIds.has(a.id)
                        const detail = accountDetails.get(a.id)
                        const isLoadingDetail = accountDetailsLoading.has(a.id)
                        const matchingAccount = detail?.accounts?.find((acc: any) => acc.account.id === a.id)
                        const providerResolution = resolveStoredAccountProvider(a)
                        const canonicalProvider = providerResolution.kind === 'resolved'
                          ? providerResolution.provider
                          : 'invalid'
                        const isLegacyVolAccount =
                          a.provider === 'volumetrica'
                          && canonicalProvider === 'volumetrica'
                        const isLegacyWcAccount =
                          a.provider === 'wealthcharts'
                          && canonicalProvider === 'wealthcharts'
                        const isTradeseaAccount =
                          a.provider === 'tradesea'
                          || canonicalProvider === 'tradesea'
                        return (
                          <React.Fragment key={a.id}>
                          <tr className={`border-b border-zinc-800/50 hover:bg-zinc-800/30 transition-colors cursor-pointer ${isExpanded ? 'bg-zinc-800/40' : ''}`} onClick={() => toggleAccountExpand(a.id, a.userId)}>
                            <td className="py-3 px-4">
                              <div className="flex items-center gap-2">
                                <svg className={`w-3.5 h-3.5 text-zinc-500 transition-transform flex-shrink-0 ${isExpanded ? 'rotate-90' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" /></svg>
                                <div>
                                  {

 }
                                  <span className="text-sm font-medium text-white">
                                    {a.userName || 'Unknown'}
                                  </span>
                                  {a.purchaseBlocked && (
                                    <span
                                      className="ml-1.5 text-[9px] font-bold px-1.5 py-0.5 rounded bg-red-600 text-white border border-red-400 uppercase tracking-wide align-middle"
                                      title={a.purchaseBlockReason || 'Purchase-blocked (chargeback offender)'}
                                    >
                                      ⚠ CHARGEBACK
                                    </span>
                                  )}
                                  <div className="text-xs text-zinc-500">{a.userEmail}</div>
                                </div>
                              </div>
                            </td>
                            <td className="py-3 px-4">
                              {a.volHeader && <div className="text-xs font-semibold text-red-400">{a.volHeader}</div>}
                              <div className="font-mono text-[10px] text-zinc-600 truncate max-w-[150px]">{a.volumetricaAccountId}</div>
                              <ProviderBadge provider={canonicalProvider} className="mt-1" />
                            </td>
                            <td className="py-3 px-4">
                              <div className="flex flex-col items-start gap-1">
                                {statusBadge(a.accountType)}
                                <AccountTierBadge splitBasisAt={a.splitBasisAt} createdAt={a.createdAt} />
                              </div>
                            </td>
                            <td className="py-3 px-4 text-sm font-mono text-zinc-300">${(a.accountSize / 1000).toFixed(0)}K</td>
                            <td className="py-3 px-4"><Badge status="neutral">{a.billingStyle || 'standard'}</Badge></td>
                            <td className="py-3 px-4">
                              <span className="inline-flex items-center gap-1">
                                <span
                                  title={STYLE_BRAND_TAGLINE[styleBrand]}
                                  className={`inline-flex items-center text-[10px] font-semibold uppercase tracking-wider rounded-full px-2 py-0.5 border ${STYLE_BRAND_BADGE_CLASS[styleBrand]}`}
                                >{STYLE_BRAND_LABEL[styleBrand]}</span>
                                {a.generation && (
                                  <span
                                    title={GENERATION_TAGLINE[a.generation]}
                                    className={`inline-flex items-center text-[10px] font-semibold uppercase tracking-wider rounded-full px-2 py-0.5 border ${GENERATION_BADGE_CLASS[a.generation]}`}
                                  >{GENERATION_LABEL[a.generation]}</span>
                                )}
                              </span>
                            </td>
                            <td className="py-3 px-4">
                              <div className="flex flex-wrap gap-1 max-w-[220px]">
                                {breachLabels.map(b => (
                                  <span
                                    key={b.key}
                                    title={b.detail}
                                    className={`inline-flex items-center text-[9px] font-semibold uppercase tracking-wider rounded px-1.5 py-0.5 border ${
                                      b.breached
                                        ? 'bg-red-500/20 text-red-300 border-red-500/50 animate-none'
                                        : 'bg-zinc-700/30 text-zinc-500 border-zinc-700/50'
                                    }`}
                                  >{b.breached ? '⚠ ' : ''}{b.label}</span>
                                ))}
                                {breachLabels.length === 0 && <span className="text-[10px] text-zinc-600">—</span>}
                              </div>
                            </td>
                            <td className={`py-3 px-4 text-sm font-mono text-right ${hasBreach ? 'text-red-400 font-semibold' : 'text-zinc-300'}`}>${bal.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
                            <td className={`py-3 px-4 text-sm font-mono text-right ${pnl >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                              {pnl >= 0 ? '+' : ''}{pnl.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                            </td>
                            <td className="py-3 px-4 text-sm font-mono">
                              <div className={(a.cycleTradingDays ?? 0) >= 8 ? 'text-emerald-400' : 'text-zinc-300'}>
                                {a.cycleTradingDays ?? 0}<span className="text-zinc-600">/8</span>
                              </div>
                              <div className="text-[10px] text-zinc-500 mt-0.5" title="Lifetime trading days — never resets on payout">
                                {a.tradingDays ?? 0} lifetime
                              </div>
                            </td>
                            <td className="py-3 px-4 text-sm font-mono">
                              <div className={(a.cycleWinningDays ?? 0) >= 6 ? 'text-emerald-400' : 'text-zinc-300'}>
                                {a.cycleWinningDays ?? 0}<span className="text-zinc-600">/6</span>
                              </div>
                              <div className="text-[10px] text-zinc-500 mt-0.5" title="Lifetime winning days — never resets on payout">
                                {a.winningDays ?? 0} lifetime
                              </div>
                            </td>
                            <td className="py-3 px-4">{(() => {

                              const cycleTd = a.cycleTradingDays ?? 0
                              const cycleWd = a.cycleWinningDays ?? 0
                              const td = cycleTd >= 8
                              const wd = cycleWd >= 6
                              const targets: Record<number, number> = { 25000: 1375, 50000: 2750, 100000: 5500, 150000: 8250 }
                              const target = targets[a.accountSize] || 2750
                              const pt = pnl >= target
                              const met = [td, wd, pt].filter(Boolean).length

                              const grossRequestable = Math.min(pnl, accountMaxPayoutGross(a.accountSize, a.splitBasisAt ?? a.createdAt))

                              const tierBasis = a.splitBasisAt ?? a.createdAt
                              const traderShare = grossRequestable * accountTraderSharePct(tierBasis)
                              const potentialPayout = pnl > 0 ? `$${traderShare.toFixed(0)}` : '$0'
                              const needDays = Math.max(8 - cycleTd, 0)
                              const needWins = Math.max(6 - cycleWd, 0)
                              const needPnl = Math.max(target - pnl, 0)
                              return met === 3 ? (
                                <div>
                                  <span className="text-xs font-bold text-emerald-400 bg-emerald-400/10 px-2 py-0.5 rounded-full">ELIGIBLE</span>
                                  <div className="text-[10px] text-emerald-400 mt-0.5 font-mono">{potentialPayout}</div>
                                </div>
                              ) : (
                                <div>
                                  <span className="text-xs font-mono text-zinc-400">{met}/3</span>
                                  <div className="text-[10px] text-zinc-500 mt-0.5 leading-tight">
                                    {needDays > 0 && <div>{needDays}d left</div>}
                                    {needWins > 0 && <div>{needWins}w left</div>}
                                    {needPnl > 0 && <div>${needPnl.toFixed(0)} to target</div>}
                                  </div>
                                  {pnl > 0 && <div className="text-[10px] text-zinc-600 font-mono">{potentialPayout} ({Math.round(accountTraderSharePct(tierBasis) * 100)}%)</div>}
                                </div>
                              )
                            })()}</td>
                            <td className="py-3 px-4">
                              {statusBadge(a.status)}
                              {a.volReason && <div className="text-[10px] text-zinc-600 mt-0.5">{a.volReason}</div>}
                            </td>
                            <td className="py-3 px-4 text-xs text-zinc-500">{new Date(a.createdAt).toLocaleDateString()}</td>
                            <td className="sticky right-0 z-10 bg-zinc-900 shadow-[-8px_0_8px_-8px_rgba(0,0,0,0.5)] py-3 px-4" onClick={e => e.stopPropagation()}>
                              <div className="flex flex-wrap gap-1">
                                {isTradeseaAccount && (
                                  <span className="text-[10px] text-indigo-300">
                                    Use the TradeSea admin panel
                                  </span>
                                )}
                                {canonicalProvider === 'invalid' && (
                                  <span className="text-[10px] text-red-300">
                                    Provider identity invalid
                                  </span>
                                )}
                                {a.status === 'active' && a.accountType === 'evaluation' && isLegacyVolAccount && (
                                  <>
                                    <ActionBtn variant="success" onClick={() => setConfirmAction({ id: a.volumetricaAccountId, type: 'pass' })} disabled={updating === a.volumetricaAccountId}>Pass & Fund</ActionBtn>
                                  </>
                                )}
                                {a.status === 'active' && a.accountType === 'evaluation' && (isLegacyVolAccount || isLegacyWcAccount) && (
                                  <>
                                    <ActionBtn variant="danger" onClick={() => setConfirmAction({ id: a.volumetricaAccountId, type: 'fail', input: '' })} disabled={updating === a.volumetricaAccountId}>Fail</ActionBtn>
                                    <ActionBtn onClick={() => setConfirmAction({ id: a.volumetricaAccountId, type: 'disable', input: '' })} disabled={updating === a.volumetricaAccountId}>Disable</ActionBtn>
                                  </>
                                )}
                                {a.status === 'active' && a.accountType === 'funded' && (isLegacyVolAccount || isLegacyWcAccount) && (
                                  <>
                                    <ActionBtn variant="danger" onClick={() => setConfirmAction({ id: a.volumetricaAccountId, type: 'fail', input: '' })} disabled={updating === a.volumetricaAccountId}>Fail</ActionBtn>
                                    <ActionBtn onClick={() => setConfirmAction({ id: a.volumetricaAccountId, type: 'disable', input: '' })} disabled={updating === a.volumetricaAccountId}>Disable</ActionBtn>
                                  </>
                                )}
                                {(a.status === 'disabled' || a.status === 'failed' || a.status === 'initialized') && isLegacyVolAccount && (
                                  <ActionBtn variant="success" onClick={() => volAction('enable', a.volumetricaAccountId)} disabled={updating === a.volumetricaAccountId}>
                                    {updating === a.volumetricaAccountId ? '...' : 'Enable'}
                                  </ActionBtn>
                                )}
                                {a.status === 'passed' && a.accountType === 'evaluation' && isLegacyVolAccount && (
                                  <ActionBtn variant="success" onClick={async () => {
                                    setUpdating(a.id)
                                    await apiAction('/api/admin/accounts/activate', 'POST', { accountId: a.id }, 'Funded account activated')
                                    setUpdating(null)
                                  }} disabled={updating === a.id}>Activate Funded</ActionBtn>
                                )}
                                {(a.status === 'awaiting_activation' || a.status === 'passed') && a.accountType === 'evaluation' && isLegacyVolAccount && (
                                  <ActionBtn variant="warning" onClick={async () => {
                                    setUpdating(a.volumetricaAccountId)
                                    await volAction('resendActivation', a.volumetricaAccountId)
                                    setUpdating(null)
                                  }} disabled={updating === a.volumetricaAccountId}>Resend Activation Email</ActionBtn>
                                )}
                                {a.status === 'upgraded' && <Badge status="success">Upgraded</Badge>}
                                {(a.status === 'disabled' || a.status === 'active') && a.accountType === 'evaluation' && a.billingStyle === 'activation' && isLegacyVolAccount && (
                                  <ActionBtn variant="success" onClick={async () => {
                                    setUpdating(a.volumetricaAccountId)
                                    await volAction('unlockActivation', a.volumetricaAccountId)
                                    setUpdating(null)
                                  }} disabled={updating === a.volumetricaAccountId}>Unlock Activation</ActionBtn>
                                )}
                                {(a.status === 'disabled' || a.status === 'failed') && isLegacyVolAccount && (
                                  <ActionBtn variant="danger" onClick={() => setConfirmAction({ id: a.volumetricaAccountId, type: 'delete', input: '' })} disabled={updating === a.volumetricaAccountId}>Retire</ActionBtn>
                                )}
                                {isLegacyVolAccount && (
                                  <>
                                    <ActionBtn onClick={async () => {
                                      setUpdating(a.id)
                                      await apiAction('/api/admin/accounts/backfill-trades', 'POST', { accountId: a.id }, 'Trades backfilled')
                                      setUpdating(null)
                                    }} disabled={updating === a.id}>Backfill Trades</ActionBtn>
                                    <ActionBtn onClick={async () => {
                                      setUpdating(a.id)
                                      const data = await apiAction('/api/admin/accounts/report', 'POST', { accountId: a.id }, 'Report fetched')
                                      if (data?.report) {
                                        const r = data.report
                                        showToast('success', `Report: Balance=${r.balance ?? '?'}, Equity=${r.equity ?? '?'}, P&L=${r.pnl ?? r.dailyPL ?? '?'}, Trades=${r.totalTrades ?? '?'}`)
                                      }
                                      setUpdating(null)
                                    }} disabled={updating === a.id}>Report</ActionBtn>
                                  </>
                                )}
                              </div>
                            </td>
                          </tr>
                          { }
                          {isExpanded && (
                            <tr>
                              <td colSpan={13} className="p-0">
                                <div className="bg-zinc-900/50 border-t border-zinc-700/30 px-6 py-5">
                                  {isLoadingDetail ? (
                                    <div className="flex items-center justify-center py-8">
                                      <div className="w-5 h-5 border-2 border-red-500 border-t-transparent rounded-full animate-spin" />
                                    </div>
                                  ) : matchingAccount ? (
                                    <div className="space-y-5">
                                      { }
                                      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
                                        <div><span className="text-zinc-500">Vol Account ID: </span><span className="font-mono text-zinc-300">{a.volumetricaAccountId}</span></div>
                                        <div className="flex items-center gap-1.5"><span className="text-zinc-500">Platform: </span><ProviderBadge provider={canonicalProvider} /></div>
                                        <div><span className="text-zinc-500">Billing: </span><span className="text-zinc-300">{a.billingStyle || 'standard'}</span></div>
                                        <div>
                                          <span className="text-zinc-500">Style: </span>
                                          <span className={`inline-flex items-center text-[10px] font-semibold uppercase tracking-wider rounded-full px-2 py-0.5 border ${STYLE_BRAND_BADGE_CLASS[styleBrand]}`}>{STYLE_BRAND_LABEL[styleBrand]}</span>
                                        </div>
                                        <div><span className="text-zinc-500">Created: </span><span className="text-zinc-300">{new Date(a.createdAt).toLocaleDateString()}</span></div>
                                        {a.volReason && <div><span className="text-zinc-500">Reason: </span><span className="text-zinc-300">{a.volReason}</span></div>}
                                      </div>

                                      {

 }
                                      {(() => {
                                        const rule = brandRulesForSize(styleBrand, a.accountSize)
                                        const stats = matchingAccount.statistics
                                        const ctx = { balance: a.balance, equity: a.equity, initialBalance: a.initialBalance, accountSize: a.accountSize, brand: styleBrand, accountType: a.accountType, generation: a.generation, createdAt: a.createdAt }
                                        const dd = drawdownBreach(ctx)

                                        const cons = consistencyLabel(ctx, stats?.biggestWinDay, stats?.totalPnl)
                                        const mae = maeLabel(ctx)

                                        const maeDenyPct = resolveMaeDenyPct(styleBrand === 'gas' ? 'track' : 'street', ctx.generation, ctx.createdAt ?? null)

                                        const dll = dailyLossLimitLabel(ctx)
                                        const labels = [dd, dll, cons, mae].filter(Boolean) as BreachLabel[]
                                        const isEval = (a.accountType || '').toLowerCase() === 'evaluation'
                                        return (
                                          <div className="rounded-lg border border-zinc-700/40 bg-zinc-900/40 p-3">
                                            <div className="flex items-center justify-between mb-2">
                                              <h4 className="text-xs font-medium uppercase tracking-wider text-zinc-500">{STYLE_BRAND_LABEL[styleBrand]} rules — ${(a.accountSize / 1000).toFixed(0)}K {isEval ? 'eval' : 'funded'}</h4>
                                              <span className="text-[10px] text-zinc-600">{STYLE_BRAND_TAGLINE[styleBrand]}</span>
                                            </div>
                                            {isEval && (
                                              <div className="text-[10px] text-zinc-500 mb-2">Gas &amp; Electric evaluations share the same targets — no consistency rule, no daily loss limit on either; the drawdown follows the style (Gas trailing, Electric end-of-day, eval onward).</div>
                                            )}
                                            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px] mb-3">
                                              {isEval && <div><span className="text-zinc-500">Profit target: </span><span className="text-emerald-400">${rule.profitTarget.toLocaleString()}</span></div>}
                                              <div><span className="text-zinc-500">Max DD: </span><span className="text-red-400">${rule.maxDrawdown.toLocaleString()} ({styleBrand === 'diesel' ? 'trailing' : rule.drawdownType === 'eod' ? 'EOD' : 'trailing'})</span></div>
                                              {rule.dailyLossLimit != null && !isEval && (
                                                <div><span className="text-zinc-500">Daily loss limit: </span><span className="text-zinc-300">${rule.dailyLossLimit.toLocaleString()}</span></div>
                                              )}
                                              <div><span className="text-zinc-500">Consistency: </span><span className="text-zinc-300">{rule.fundedConsistencyPct != null && !isEval ? `${rule.fundedConsistencyPct}%` : '—'}</span></div>
                                              <div><span className="text-zinc-500">Contracts (funded): </span><span className="text-zinc-300">{rule.fundedContracts} mini / {rule.fundedContracts * 10} micro</span></div>
                                              <div><span className="text-zinc-500">MAE deny: </span><span className="text-zinc-300">{maeDenyPct}% of DD</span></div>
                                            </div>
                                            <div className="flex flex-wrap gap-1.5">
                                              {labels.map(b => (
                                                <span
                                                  key={b.key}
                                                  title={b.detail}
                                                  className={`inline-flex items-center text-[10px] font-semibold uppercase tracking-wider rounded px-2 py-0.5 border ${
                                                    b.breached
                                                      ? 'bg-red-500/20 text-red-300 border-red-500/50'
                                                      : 'bg-zinc-700/30 text-zinc-500 border-zinc-700/50'
                                                  }`}
                                                >{b.breached ? '⚠ ' : ''}{b.label}{b.detail ? ` · ${b.detail}` : ''}</span>
                                              ))}
                                            </div>
                                          </div>
                                        )
                                      })()}

                                      { }
                                      {matchingAccount.statistics ? (
                                        <>
                                          <h4 className="text-xs font-medium uppercase tracking-wider text-zinc-500 mb-2">Statistics</h4>
                                          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2">
                                            <StatCard label="Trading Days" value={matchingAccount.statistics.tradingDays} color="blue" />
                                            <StatCard label="Winning Days" value={matchingAccount.statistics.winningDays} sub="$130+ P&L" color="green" />
                                            <StatCard label="Losing Days" value={matchingAccount.statistics.losingDays} color="red" />
                                            <StatCard label="Win Rate" value={`${matchingAccount.statistics.winRate.toFixed(1)}%`} color={matchingAccount.statistics.winRate >= 50 ? 'green' : 'amber'} />
                                            <StatCard label="Total P&L" value={`$${matchingAccount.statistics.totalPnl.toFixed(2)}`} color={matchingAccount.statistics.totalPnl >= 0 ? 'green' : 'red'} />
                                            <StatCard label="Biggest Win" value={`$${matchingAccount.statistics.biggestWinDay.toFixed(2)}`} color="green" />
                                            <StatCard label="Biggest Loss" value={`$${matchingAccount.statistics.biggestLossDay.toFixed(2)}`} color="red" />
                                            <StatCard label="Avg Daily P&L" value={`$${matchingAccount.statistics.averageDailyPnl.toFixed(2)}`} color={matchingAccount.statistics.averageDailyPnl >= 0 ? 'green' : 'red'} />
                                            <StatCard label="Max Drawdown" value={`$${matchingAccount.statistics.maxDrawdown.toFixed(2)}`} color="red" />
                                            <StatCard label="High Water Mark" value={`$${matchingAccount.statistics.highWaterMark.toFixed(2)}`} color="blue" />
                                          </div>
                                        </>
                                      ) : (
                                        <p className="text-sm text-zinc-500">No statistics available</p>
                                      )}

                                      { }
                                      {matchingAccount.trades && matchingAccount.trades.length > 0 && (
                                        <div>
                                          <div className="flex items-center justify-between mb-2">
                                            <h4 className="text-xs font-medium uppercase tracking-wider text-zinc-500">Recent Trades ({matchingAccount.trades.length})</h4>
                                            <a
                                              href={`/api/admin/accounts/account-trades-csv?accountId=${encodeURIComponent(a.id)}`}
                                              download
                                              className="text-[11px] font-medium text-red-400 hover:text-red-300 underline underline-offset-2"
                                              title="Download all trades for this account as CSV (full row dump + UTC day grouping)"
                                            >
                                              Download CSV (all trades)
                                            </a>
                                          </div>
                                          <div className="overflow-x-auto rounded-lg border border-zinc-700/30">
                                            <table className="w-full text-sm">
                                              <thead>
                                                <tr className="border-b border-zinc-700/50 bg-zinc-900/30">
                                                  {['Date', 'Symbol', 'Side', 'Qty', 'Entry', 'Exit', 'P&L'].map(h => (
                                                    <th key={h} className="text-left py-2 px-3 text-[10px] font-medium uppercase tracking-wider text-zinc-500">{h}</th>
                                                  ))}
                                                </tr>
                                              </thead>
                                              <tbody>
                                                {matchingAccount.trades.slice(0, 20).map((t: any) => (
                                                  <tr key={t.id} className="border-b border-zinc-800/50 last:border-0 hover:bg-zinc-800/30">
                                                    <td className="py-1.5 px-3 text-xs text-zinc-400">{t.closedAt ? new Date(t.closedAt).toLocaleDateString() : t.createdAt ? new Date(t.createdAt).toLocaleDateString() : '—'}</td>
                                                    <td className="py-1.5 px-3 text-xs font-mono text-white">{t.symbol || '—'}</td>
                                                    <td className="py-1.5 px-3"><span className={`text-xs font-medium ${t.side === 'Buy' || t.side === 'BUY' ? 'text-emerald-400' : 'text-red-400'}`}>{t.side || '—'}</span></td>
                                                    <td className="py-1.5 px-3 text-xs text-zinc-400">{t.quantity || '—'}</td>
                                                    <td className="py-1.5 px-3 text-xs font-mono text-zinc-400">{t.entryPrice ? `$${Number(t.entryPrice).toFixed(2)}` : '—'}</td>
                                                    <td className="py-1.5 px-3 text-xs font-mono text-zinc-400">{t.exitPrice ? `$${Number(t.exitPrice).toFixed(2)}` : '—'}</td>
                                                    <td className={`py-1.5 px-3 text-xs font-mono font-medium ${(t.netPnl ?? t.pnl ?? 0) >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                                                      {t.netPnl != null ? `$${Number(t.netPnl).toFixed(2)}` : t.pnl != null ? `$${Number(t.pnl).toFixed(2)}` : '—'}
                                                    </td>
                                                  </tr>
                                                ))}
                                              </tbody>
                                            </table>
                                          </div>
                                        </div>
                                      )}

                                      {

 }
                                      <div className="hidden">
                                        <Link href={`/admin/users/${a.userId}`} className="text-xs text-red-400 hover:text-red-300 transition-colors">
                                          View user profile →
                                        </Link>
                                      </div>
                                    </div>
                                  ) : detail ? (
                                    <p className="text-sm text-zinc-500 text-center py-4">No account details available</p>
                                  ) : (
                                    <p className="text-sm text-zinc-500 text-center py-4">Failed to load account details</p>
                                  )}
                                </div>
                              </td>
                            </tr>
                          )}
                          </React.Fragment>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
                <div className="px-4 flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-zinc-500">Show</span>
                    <select value={accountPageSize} onChange={e => setAccountPageSize(Number(e.target.value))} className="px-2 py-1 bg-zinc-800 border border-zinc-700 rounded text-xs text-zinc-300 focus:outline-none focus:border-red-500">
                      <option value={25}>25</option>
                      <option value={50}>50</option>
                      <option value={100}>100</option>
                    </select>
                  </div>
                  <Pagination page={accountPage} totalPages={accountTotalPages} total={accountTotal} perPage={accountPageSize} onPageChange={setAccountPage} />
                </div>
              </div>
            </div>
          )}

          { }
          {tab === 'payouts' && (
            <div className="space-y-4">
              <a
                href="/api/admin/payouts/csv?mode=mega"
                className="flex items-center justify-between gap-4 bg-gradient-to-r from-emerald-600/15 to-emerald-500/10 hover:from-emerald-600/25 hover:to-emerald-500/20 border border-emerald-500/30 hover:border-emerald-400/50 rounded-xl p-4 transition-colors group"
              >
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-emerald-300 flex items-center gap-2">
                    <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" d="M3 16.5v2.25A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75V16.5M16.5 12L12 16.5m0 0L7.5 12m4.5 4.5V3" /></svg>
                    Download mega CSV — every payout, every trade
                  </div>
                  <div className="text-xs text-zinc-400 mt-1">
                    One row per trade with full payout, user, account, AI-eval, conduct numerics, snapshot, and trade fields. Uncapped.
                  </div>
                </div>
                <div className="flex-shrink-0 text-[11px] uppercase tracking-wider text-emerald-400 font-semibold border border-emerald-500/40 rounded px-2 py-1 group-hover:bg-emerald-500/10">CSV</div>
              </a>
              <div className="bg-amber-500/5 border border-amber-500/20 rounded-xl p-4">
                <div className="text-xs font-medium text-amber-400 mb-2">Payout Requirements</div>
                <div className="grid grid-cols-4 gap-4 text-xs text-zinc-400">
                  <span>8 trading days min</span>
                  <span>6 winning days ($130+)</span>
                  <span>Gross cap per size: $1K / $1.5K / $2K / $2.5K</span>
                  <span>No overnight/weekend holds (hold = cycle payout denied)</span>
                </div>
                <div className="mt-2 text-[10px] text-zinc-500 leading-relaxed">
                  Per-account gross cap keys on size (25K/50K/100K/150K); net = gross × trader share (90% new / 80% legacy).
                  Style-aware payout-engine checks: single-trade MAE deny at <span className="text-zinc-300">30% of DD (Gas)</span> /{' '}
                  <span className="text-zinc-300">50% (Electric &amp; Diesel)</span>; Electric/Diesel funded also run a 30% consistency
                  check (single best day &gt; 30% of cycle net → standalone AUTO-DENY since 2026-06-21).
                </div>
              </div>
              <div className="bg-red-500/5 border border-red-500/25 rounded-xl p-4">
                <div className="flex items-start justify-between gap-4 flex-wrap">
                  <div>
                    <div className="text-sm font-semibold text-red-300">Wise ownership and provider reconciliation</div>
                    <div className="text-xs text-zinc-400 mt-1">
                      Read-only audit across every local status of selected-Wise payouts whose recipient ownership does not authoritatively match a verified trader {BRAND.name} login. Local lifecycle status and Wise provider evidence are shown separately.
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void fetchPaidWiseReconciliation()}
                    disabled={paidWiseReconciliationLoading}
                    className="text-xs font-semibold rounded-lg px-3 py-2 border border-red-500/40 bg-red-500/10 text-red-300 hover:bg-red-500/20 disabled:opacity-50"
                  >
                    {paidWiseReconciliationLoading ? 'Refreshing…' : 'Refresh evidence'}
                  </button>
                </div>
                {paidWiseReconciliationError ? (
                  <div className="mt-3 text-xs text-red-300">{paidWiseReconciliationError}</div>
                ) : paidWiseReconciliation?.wiseEmailMismatches ? (() => {
                  const report = paidWiseReconciliation.wiseEmailMismatches
                  const rows: any[] = Array.isArray(report.rows) ? report.rows : []
                  const labels: Record<string, string> = {
                    provider_confirmed_sent: 'Confirmed sent',
                    provider_terminal_not_sent: 'Terminal not sent',
                    provider_state_unresolved: 'Provider unresolved',
                    pre_transfer_failed: 'Pre-transfer failed',
                    no_provider_evidence: 'No provider evidence',
                    inconsistent_local_evidence: 'Inconsistent evidence',
                  }
                  return (
                    <div className="mt-4 space-y-3">
                      <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                        <div className="rounded-lg border border-zinc-700 bg-zinc-900/60 p-3">
                          <div className="text-[10px] uppercase tracking-wider text-zinc-500">Ownership exceptions</div>
                          <div className="text-xl font-mono font-bold text-white mt-1">{Number(report.total || 0)}</div>
                        </div>
                        <div className="rounded-lg border border-zinc-700 bg-zinc-900/60 p-3">
                          <div className="text-[10px] uppercase tracking-wider text-zinc-500">Gross requested</div>
                          <div className="text-xl font-mono font-bold text-white mt-1">${Number(report.grossUsd || 0).toLocaleString()}</div>
                        </div>
                        <div className="rounded-lg border border-emerald-700/50 bg-emerald-950/20 p-3">
                          <div className="text-[10px] uppercase tracking-wider text-emerald-500">Provider confirmed</div>
                          <div className="text-xl font-mono font-bold text-emerald-300 mt-1">{Number(report.counts?.provider_confirmed_sent || 0)}</div>
                        </div>
                        <div className="rounded-lg border border-red-700/50 bg-red-950/20 p-3">
                          <div className="text-[10px] uppercase tracking-wider text-red-400">Needs reconciliation</div>
                          <div className="text-xl font-mono font-bold text-red-300 mt-1">{rows.filter(row => row.requiresReconciliation).length}</div>
                        </div>
                      </div>
                      {rows.length > 0 ? (
                        <div className="overflow-x-auto rounded-lg border border-zinc-700">
                          <table className="w-full text-left text-xs">
                            <thead className="bg-zinc-900 text-zinc-500 uppercase tracking-wider text-[10px]">
                              <tr>
                                <th className="px-3 py-2">Payout / trader</th>
                                <th className="px-3 py-2">Wise recipient relation</th>
                                <th className="px-3 py-2">Gross</th>
                                <th className="px-3 py-2">Provider evidence</th>
                                <th className="px-3 py-2" />
                              </tr>
                            </thead>
                            <tbody>
                              {rows.map(row => (
                                <tr key={row.id} className="border-t border-zinc-800 bg-zinc-950/30">
                                  <td className="px-3 py-2">
                                    <div className="text-zinc-200 font-medium">{row.userName || row.userEmail}</div>
                                    <div className="font-mono text-[10px] text-zinc-500">{row.id}</div>
                                    <div className="text-[10px] text-zinc-400 mt-1">
                                      Local status: <span className="font-mono text-zinc-200">{row.localStatus || 'unknown'}</span>
                                    </div>
                                  </td>
                                  <td className="px-3 py-2">
                                    <div className={row.recipientOwnership === 'other_pilot_user'
                                        ? 'text-red-300 font-semibold'
                                        : 'text-amber-300'}>
                                      {row.recipientOwnership === 'other_pilot_user'
                                        ? `Belongs to another ${BRAND.name} user`
                                        : row.recipientOwnership === 'missing'
                                          ? 'Recipient email missing'
                                          : row.recipientOwnership === 'owner_email_unverified'
                                            ? 'Matches owner email, but mailbox is unverified'
                                            : 'Different, unregistered email'}
                                    </div>
                                    <div className="font-mono text-[10px] text-zinc-500 break-all">{row.wiseRecipientEmail || '—'}</div>
                                  </td>
                                  <td className="px-3 py-2 font-mono text-zinc-200">${Number(row.grossAmountUsd || 0).toLocaleString()}</td>
                                  <td className="px-3 py-2">
                                    <span className={`inline-flex rounded px-2 py-1 border text-[10px] font-semibold ${row.providerConfirmed ? 'border-emerald-600/50 bg-emerald-500/10 text-emerald-300' : 'border-red-600/50 bg-red-500/10 text-red-300'}`}>
                                      {labels[row.classification] || row.classification}
                                    </span>
                                    <div className="text-[10px] text-zinc-500 mt-1 max-w-sm">{row.reason}</div>
                                  </td>
                                  <td className="px-3 py-2 text-right">
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setPayoutSearch(String(row.id))
                                        setPayoutFilter('all')
                                        setExpandedPayout(String(row.id))
                                      }}
                                      className="text-red-300 hover:text-red-200 underline whitespace-nowrap"
                                    >
                                      Find payout
                                    </button>
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      ) : (
                        <div className="text-xs text-emerald-300">No selected-Wise ownership exceptions found.</div>
                      )}
                    </div>
                  )
                })() : (
                  <div className="mt-3 text-xs text-zinc-500">{paidWiseReconciliationLoading ? 'Loading all-status Wise history…' : 'No report loaded.'}</div>
                )}
              </div>
              { }
              <div className="flex items-center gap-3 flex-wrap">
                <div className="relative flex-1 min-w-[240px]">
                  <svg className="w-4 h-4 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-5.197-5.197m0 0A7.5 7.5 0 105.196 5.196a7.5 7.5 0 0010.607 10.607z" /></svg>
                  <input
                    type="text"
                    placeholder="Search payouts — trader, email, account, amount, status…"
                    value={payoutSearch}
                    onChange={e => setPayoutSearch(e.target.value)}
                    className="w-full pl-9 pr-9 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-red-500"
                  />
                  {payoutSearch && (
                    <button
                      onClick={() => setPayoutSearch('')}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-300"
                      aria-label="Clear search"
                    >
                      <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" /></svg>
                    </button>
                  )}
                </div>
                <div className="flex-shrink-0 text-xs text-zinc-500">
                  {visiblePayouts.length} of {payouts.length}
                </div>
              </div>
              {
 }
              <div className="flex items-center gap-2 flex-wrap">
                {([
                  ['all', 'All'],
                  ['pending', 'Pending'],
                  ['pending_review', 'In Review'],
                  ['approved', 'Approved'],
                  ['paid', 'Paid'],
                  ['rejected', 'Rejected'],
                  ['awaiting_kyc', 'Awaiting KYC'],
                ] as const).map(([key, label]) => {
                  const count = key === 'all' ? payouts.length : (payoutStatusCounts[key] || 0)
                  if (key !== 'all' && count === 0) return null
                  const active = payoutFilter === key
                  return (
                    <button
                      key={key}
                      onClick={() => setPayoutFilter(key)}
                      className={`text-xs font-semibold rounded-full px-3 py-1.5 border transition-colors ${
                        active
                          ? 'bg-red-500/20 text-red-200 border-red-500/50'
                          : 'bg-zinc-800 text-zinc-400 border-zinc-700 hover:bg-zinc-700/60 hover:text-zinc-200'
                      }`}
                    >
                      {label} <span className="tabular-nums opacity-70">{count}</span>
                    </button>
                  )
                })}
                <div className="ml-auto flex items-center gap-2">
                  <label className="text-[11px] text-zinc-500">Sort</label>
                  <select
                    value={payoutSort}
                    onChange={e => setPayoutSort(e.target.value as typeof payoutSort)}
                    className="bg-zinc-800 border border-zinc-700 rounded-lg text-xs text-zinc-200 px-2 py-1.5 focus:outline-none focus:border-red-500"
                  >
                    <option value="recent">Newest first</option>
                    <option value="oldest">Oldest first</option>
                    <option value="amount-high">Amount: high → low</option>
                    <option value="amount-low">Amount: low → high</option>
                  </select>
                </div>
              </div>
              {

 }
              {(() => {
                const reviewQueue = payouts.filter(p => p.status === 'pending_review')
                if (reviewQueue.length === 0) return null
                const byReason = reviewQueue.reduce<Record<string, number>>((acc, p) => {
                  const key = p.reviewReason || 'unspecified'
                  acc[key] = (acc[key] || 0) + 1
                  return acc
                }, {})
                return (
                  <div className="bg-amber-500/10 border border-amber-500/30 rounded-xl p-4">
                    <div className="flex items-center justify-between gap-4 flex-wrap">
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-amber-300 flex items-center gap-2">
                          <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126zM12 15.75h.007v.008H12v-.008z" /></svg>
                          Manual review queue: {reviewQueue.length} payout{reviewQueue.length === 1 ? '' : 's'} need{reviewQueue.length === 1 ? 's' : ''} a human
                        </div>
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          {Object.entries(byReason).map(([reason, count]) => (
                            <span key={reason} className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-amber-500/30 bg-amber-500/10 text-[10px] font-semibold uppercase tracking-wider text-amber-300">
                              {(REVIEW_REASON_LABELS[reason] || reason.replace(/_/g, ' '))}: {count}
                            </span>
                          ))}
                        </div>
                      </div>
                      <button
                        onClick={() => setPayoutFilter(payoutFilter === 'pending_review' ? 'all' : 'pending_review')}
                        className={`flex-shrink-0 text-xs font-semibold rounded-lg px-3 py-2 border transition-colors ${
                          payoutFilter === 'pending_review'
                            ? 'bg-amber-500/30 text-amber-200 border-amber-400/50'
                            : 'bg-amber-500/10 text-amber-300 border-amber-500/30 hover:bg-amber-500/20'
                        }`}
                      >
                        {payoutFilter === 'pending_review' ? 'Show all payouts' : 'Show review queue only'}
                      </button>
                    </div>
                  </div>
                )
              })()}
              {payouts.length === 0 ? (
                <div className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl p-16 text-center text-sm text-zinc-500">No payout requests</div>
              ) : (
                <div className="space-y-3">
                  { }
                  <div className="hidden sm:flex items-center gap-4 px-5 py-2 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                    <div className="w-4 flex-shrink-0" /> { }
                    <div className="flex-1 min-w-0 grid grid-cols-6 gap-3">
                      <div>Trader</div>
                      <div>Account</div>
                      <div>Amount</div>
                      <div>Eligibility</div>
                      <div>Requested</div>
                      <div>Status</div>
                    </div>
                  </div>
                  {visiblePayouts.length === 0 && (
                    <div className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl p-10 text-center text-sm text-zinc-500">
                      No payouts match your search.
                    </div>
                  )}
                  {visiblePayouts.map(p => {
                    const isExpanded = expandedPayout === p.id
                    const tradingDays = p.tradingDays || 0
                    const winningDays = p.winningDays || 0
                    const tradingOk = tradingDays >= 8
                    const winningOk = winningDays >= 6
                    return (
                      <div key={p.id} className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl overflow-hidden">
                        { }
                        <div
                          className="flex items-center gap-4 px-5 py-4 cursor-pointer hover:bg-zinc-800/50 transition-colors"
                          onClick={() => {
                            const willExpand = !isExpanded
                            setExpandedPayout(willExpand ? p.id : null)
                            if (willExpand && !payoutAttachments[p.id]) {
                              fetchPayoutAttachments(p.id)
                            }
                            if (willExpand && !payoutTimeline[p.id]) {
                              fetchPayoutTimeline(p.id)
                            }
                          }}
                        >
                          <svg className={`w-4 h-4 text-zinc-500 transition-transform flex-shrink-0 ${isExpanded ? 'rotate-90' : ''}`} fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" d="M8.25 4.5l7.5 7.5-7.5 7.5" /></svg>
                          <div className="flex-1 min-w-0 grid grid-cols-2 sm:grid-cols-6 gap-3 items-center">
                            <div className="min-w-0">
                              <div className="text-sm font-medium text-white truncate">{p.userName}</div>
                              <div className="text-xs text-zinc-500 truncate">{p.userEmail}</div>
                            </div>
                            <div className="min-w-0">
                              {

 }
                              {(p.accountExternalId || p.volHeader) ? <div className="text-xs font-semibold text-red-400 font-mono truncate" title={String(p.accountExternalId || p.volHeader)}>{p.accountExternalId || p.volHeader}</div> : <div className="text-xs text-zinc-600">—</div>}
                              <div className="text-[10px] text-zinc-500">{p.accountSize ? `$${(p.accountSize/1000).toFixed(0)}K ${p.accountType || ''}`.trim() : ''}</div>
                              {(() => {

                                const brand = classifyStyleBrand({ accountStyle: p.accountStyle, billingStyle: p.billingStyle })

                                const gen = classifyGeneration({ accountStyle: p.accountStyle, splitBasisAt: p.accountSplitBasisAt ?? p.accountCreatedAt, legacyMigrationBonus: p.accountLegacyMigrationBonus === true })
                                return (
                                  <>
                                    <span className={`inline-block mt-0.5 px-1.5 py-0.5 rounded border text-[9px] font-semibold ${STYLE_BRAND_BADGE_CLASS[brand]}`}>
                                      {STYLE_BRAND_LABEL[brand]}
                                    </span>
                                    <span className={`inline-block mt-0.5 ml-1 px-1.5 py-0.5 rounded border text-[9px] font-semibold ${GENERATION_BADGE_CLASS[gen]}`}>
                                      {GENERATION_LABEL[gen]}
                                    </span>
                                  </>
                                )
                              })()}
                              { }
                              <ProviderBadge provider={p.accountProvider} className="mt-0.5 ml-1" />
                              { }
                              <AccountTierBadge splitBasisAt={p.accountSplitBasisAt} createdAt={p.accountCreatedAt} className="mt-0.5" />
                              {

 }
                              {p.accountGiveawayStatus && (
                                <span
                                  title={p.accountGiveawayStatus === 'confirmed'
                                    ? 'Free account (granted or 100%-off code) — payout is pure cost, no purchase revenue'
                                    : 'Possibly a free account — not positively verified, review before paying'}
                                  className={`inline-block mt-0.5 ml-1 px-1.5 py-0.5 rounded border text-[9px] font-semibold ${p.accountGiveawayStatus === 'confirmed' ? 'border-amber-500 text-amber-300 bg-amber-500/10' : 'border-zinc-500 text-zinc-400 bg-zinc-500/10'}`}
                                >
                                  {p.accountGiveawayStatus === 'confirmed' ? 'FREE ACCT' : 'FREE?'}
                                </span>
                              )}
                              {

 }
                              <button
                                type="button"
                                title={p.accountIsMarketing
                                  ? 'Internal: marketing / owner account (not a real customer). Click to remove the tag.'
                                  : "Tag this payout's account as an internal marketing / owner account"}
                                onClick={async () => {
                                  if (!p.accountId) { showToast('error', 'No account id on this payout'); return }
                                  try {
                                    const res = await fetch('/api/admin/accounts/marketing', {
                                      method: 'POST',
                                      headers: { 'content-type': 'application/json' },
                                      body: JSON.stringify({ accountId: p.accountId, isMarketing: !p.accountIsMarketing }),
                                    })
                                    const d = await res.json().catch(() => ({}))
                                    if (res.ok) { showToast('success', p.accountIsMarketing ? 'Marketing tag removed' : 'Tagged as marketing / owner'); await fetchPayouts() }
                                    else showToast('error', d.error || 'Failed to update tag')
                                  } catch (err: any) {
                                    showToast('error', err?.message || 'Network error')
                                  }
                                }}
                                className={`inline-block mt-0.5 ml-1 px-1.5 py-0.5 rounded border text-[9px] font-semibold cursor-pointer transition-colors ${p.accountIsMarketing ? 'border-sky-500 text-sky-300 bg-sky-500/10' : 'border-zinc-700 text-zinc-500 bg-zinc-800/40 hover:text-zinc-300 hover:border-zinc-600'}`}
                              >
                                {p.accountIsMarketing ? 'MARKETING' : 'tag mkt'}
                              </button>

                            </div>
                            <div className="text-lg font-mono font-bold text-emerald-400">${(typeof p.amount === 'number' ? p.amount : parseFloat(String(p.amount)) || 0).toLocaleString()}</div>
                            <div className="text-[11px] leading-tight space-y-0.5">
                              <div className="flex items-center gap-1.5">
                                <span className="text-zinc-500 w-12">Trading</span>
                                <span className={tradingOk ? 'text-emerald-400 font-semibold' : 'text-red-400 font-semibold'}>{tradingDays}/8</span>
                                {tradingOk && <span className="text-emerald-400">✓</span>}
                              </div>
                              <div className="flex items-center gap-1.5">
                                <span className="text-zinc-500 w-12">Winning</span>
                                <span className={winningOk ? 'text-emerald-400 font-semibold' : 'text-red-400 font-semibold'}>{winningDays}/6</span>
                                {winningOk && <span className="text-emerald-400">✓</span>}
                              </div>
                            </div>
                            <div className="text-xs text-zinc-400">{p.createdAt ? new Date(p.createdAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—'}</div>
                            <div className="flex flex-col items-start gap-1">
                              {statusBadge(p.status)}
                              {

 }
                              {p.status === 'pending_review' && reviewReasonBadge(p.reviewReason)}
                              {

 }
                              {p.purchaseBlocked && (
                                <span
                                  className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-red-600 text-white border border-red-400 uppercase tracking-wide animate-pulse"
                                  title={p.purchaseBlockReason || 'Purchase-blocked (chargeback offender)'}
                                >
                                  ⚠ CHARGEBACK
                                </span>
                              )}
                              {

 }
                              {

 }
                              {p.dxSelfCertification === 'PRO' && (
                                <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-purple-950 text-purple-300 border border-purple-700 uppercase tracking-wide">
                                  PRO user · $540/mo data fees
                                </span>
                              )}
                              {

 }
                              {(p.professionalTraderHistory === 'former' || p.professionalTraderHistory === 'current') && (
                                <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-sky-950 text-sky-300 border border-sky-700 uppercase tracking-wide">
                                  {p.professionalTraderHistory === 'current' ? 'Pro trader (current)' : 'Ex-pro trader'} · live-path candidate
                                </span>
                              )}
                              {p.identityOverlap?.sharedBank?.length ? (
                                <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-red-950 text-red-300 border border-red-700 uppercase tracking-wide">
                                  ⚠ Shared bank · {p.identityOverlap.sharedBank.length} other user{p.identityOverlap.sharedBank.length === 1 ? '' : 's'}
                                </span>
                              ) : p.identityOverlap?.sharedName?.length ? (
                                <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-amber-950 text-amber-300 border border-amber-700 uppercase tracking-wide">
                                  Shared name · {p.identityOverlap.sharedName.length} other user{p.identityOverlap.sharedName.length === 1 ? '' : 's'}
                                </span>
                              ) : p.identityOverlap?.sharedAddress?.length ? (
                                <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-400 border border-zinc-600 uppercase tracking-wide">
                                  Shared address · {p.identityOverlap.sharedAddress.length}
                                </span>
                              ) : null}
                              {p.paymentMethod === 'wise' && p.wiseEmailMismatch && (
                                <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-red-950 text-red-200 border border-red-500 uppercase tracking-wide">
                                  ⚠ Wise email mismatch{p.wiseEmailOwnedByOtherUser ? ` · other ${BRAND.name} user` : ''}
                                </span>
                              )}
                            </div>
                          </div>
                        </div>

                        { }
                        {isExpanded && (
                          <div className="border-t border-zinc-700/50 px-5 py-4 bg-zinc-900/30">
                            {p.paymentMethod === 'wise' && p.wiseEmailMismatch && (
                              <div className="mb-4 rounded-xl border border-red-500/40 bg-red-500/10 p-4">
                                <div className="text-xs font-bold uppercase tracking-wider text-red-300">Payment blocked: Wise email ownership mismatch</div>
                                <div className="mt-1 text-xs text-zinc-300">
                                  The submitted Wise email does not match this trader&apos;s {BRAND.name} login{p.wiseEmailOwnedByOtherUser ? ` and belongs to another registered ${BRAND.name} user` : ''}. Do not approve, send, or mark paid. Compliance must adjudicate the destination and verify any provider transfer independently.
                                </div>
                              </div>
                            )}
                            {

 }
                            {p.identityOverlap && (p.identityOverlap.sharedBank?.length || p.identityOverlap.sharedName?.length || p.identityOverlap.sharedAddress?.length) ? (
                              <div className={`mb-4 rounded-xl border p-4 ${p.identityOverlap.sharedBank?.length ? 'bg-red-500/5 border-red-500/30' : 'bg-amber-500/5 border-amber-500/25'}`}>
                                <div className={`text-xs font-bold uppercase tracking-wider mb-2 ${p.identityOverlap.sharedBank?.length ? 'text-red-400' : 'text-amber-400'}`}>
                                  ⚠ Compliance: payout destination overlaps other accounts
                                </div>
                                <div className="space-y-2 text-xs">
                                  {p.identityOverlap.sharedBank?.length ? (
                                    <div>
                                      <span className="font-semibold text-red-300">SAME BANK ACCOUNT (fraud-grade)</span>
                                      <span className="text-zinc-400"> — this exact routing + account number also receives payouts for: </span>
                                      <span className="font-mono text-red-200">{p.identityOverlap.sharedBank.map((x: any) => x.email).join(', ')}</span>
                                    </div>
                                  ) : null}
                                  {p.identityOverlap.sharedName?.length ? (
                                    <div>
                                      <span className="font-semibold text-amber-300">SAME ACCOUNT-HOLDER NAME</span>
                                      <span className="text-zinc-400"> — the same person's name is the payout recipient on: </span>
                                      <span className="font-mono text-amber-200">{p.identityOverlap.sharedName.map((x: any) => x.email).join(', ')}</span>
                                    </div>
                                  ) : null}
                                  {p.identityOverlap.sharedAddress?.length ? (
                                    <div>
                                      <span className="font-semibold text-zinc-300">SAME ADDRESS</span>
                                      <span className="text-zinc-400"> — shared with {p.identityOverlap.sharedAddress.length} other user{p.identityOverlap.sharedAddress.length === 1 ? '' : 's'}. Weak alone (fintech sponsor banks list their HQ for every customer, e.g. Lead Bank 1801 Main St KC) — treat as corroboration next to a bank/name hit.</span>
                                      {p.identityOverlap.sharedAddress.length <= 20 ? (
                                        <span className="font-mono text-zinc-400"> {p.identityOverlap.sharedAddress.map((x: any) => x.email).join(', ')}</span>
                                      ) : null}
                                    </div>
                                  ) : null}
                                  <div className="text-[11px] text-zinc-500 italic">Flag-only: nothing is auto-denied. Verify before paying.</div>
                                </div>
                              </div>
                            ) : null}
                            <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-4">
                              {

 }
                              <div>
                                <div className="text-xs text-zinc-500 mb-1">Account #</div>
                                {p.accountExternalId || p.volHeader ? (
                                  <div className="flex gap-1.5 items-center">
                                    <span className="text-sm font-mono text-white select-all break-all">{p.accountExternalId || p.volHeader}</span>
                                    <button
                                      onClick={(e) => { e.stopPropagation(); navigator.clipboard.writeText(String(p.accountExternalId || p.volHeader)); showToast('success', 'Account # copied') }}
                                      className="text-[10px] text-zinc-400 hover:text-zinc-200 underline shrink-0"
                                      title="Copy account number"
                                    >copy</button>
                                  </div>
                                ) : (
                                  <div className="text-sm text-zinc-600">—</div>
                                )}
                              </div>
                              <div>
                                <div className="text-xs text-zinc-500 mb-1">Payment Method</div>
                                <div className="text-sm text-white capitalize">
                                  {p.paymentMethod === 'ach' ? 'ACH Transfer' : p.paymentMethod === 'wire' ? 'Wire Transfer' : p.paymentMethod === 'international_wire' ? 'International Wire (Mercury)' : p.paymentMethod === 'wise' ? 'Wise (International)' : p.paymentMethod === 'bank' ? 'Bank Transfer' : p.paymentMethod}
                                </div>
                              </div>
                              <div>
                                <div className="text-xs text-zinc-500 mb-1">Payment Details</div>
                                {(() => {
                                  let d: any = null
                                  try {
                                    d = typeof p.paymentDetails === 'string' ? JSON.parse(p.paymentDetails) : p.paymentDetails
                                  } catch {   }
                                  if (p.paymentMethod === 'wise' && d) {
                                    const originalEmail = typeof d.email === 'string' ? d.email : ''
                                    const payableEmail = p.wiseEmailMatchesAccount
                                      ? originalEmail
                                      : ''
                                    return (
                                      <div className="text-xs text-zinc-300 space-y-1.5 min-w-[220px]">
                                        {d.accountHolderName && (
                                          <div className="font-medium text-white">{String(d.accountHolderName)}</div>
                                        )}
                                        <div>
                                          <div className="text-[10px] uppercase tracking-wider text-zinc-500">Original signed email</div>
                                          <div className="font-mono break-all text-zinc-400">{originalEmail || '—'}</div>
                                        </div>
                                        {!p.wiseEmailMismatch && payableEmail && (
                                          <div className="flex items-center gap-1.5">
                                            <span className="text-zinc-500">Wise email</span>
                                            <span className="font-mono break-all select-all">{payableEmail}</span>
                                            <button
                                              type="button"
                                              onClick={(event) => {
                                                event.stopPropagation()
                                                navigator.clipboard.writeText(payableEmail)
                                                showToast('success', 'Wise email copied')
                                              }}
                                              className="text-[10px] text-zinc-400 hover:text-zinc-200 underline shrink-0"
                                            >copy</button>
                                          </div>
                                        )}
                                        {p.wiseEmailMismatch && (
                                          <div className="text-red-300 font-semibold">
                                            No payable destination — compliance review required
                                          </div>
                                        )}
                                        <div className="text-zinc-500">
                                          {[d.country, d.currency].filter(Boolean).map(String).join(' · ') || '—'}
                                        </div>
                                      </div>
                                    )
                                  }
                                  if (d && (d.type === 'ach' || d.type === 'wire')) {
                                    const addrParts = [d.address?.address1, d.address?.city, d.address?.state, d.address?.postalCode].filter(Boolean)
                                    return (
                                      <div className="text-xs text-zinc-300 space-y-1">
                                        {d.accountHolderName && <div className="font-medium text-white">{d.accountHolderName}</div>}
                                        {d.routingNumber && (
                                          <div className="flex gap-1.5"><span className="text-zinc-500 w-16">Routing</span><span className="font-mono">{d.routingNumber}</span></div>
                                        )}
                                        {d.accountNumber && (
                                          <div className="flex gap-1.5 items-center">
                                            <span className="text-zinc-500 w-16">Account</span>
                                            <span className="font-mono select-all">{d.accountNumber}</span>
                                            <button
                                              onClick={(e) => { e.stopPropagation(); navigator.clipboard.writeText(String(d.accountNumber)); showToast('success', 'Account # copied') }}
                                              className="text-[10px] text-zinc-400 hover:text-zinc-200 underline"
                                              title="Copy account number"
                                            >copy</button>
                                          </div>
                                        )}
                                        {d.routingNumber && (
                                          <div className="flex gap-1.5 items-center -mt-0.5">
                                            <span className="text-zinc-500 w-16"></span>
                                            <button
                                              onClick={(e) => { e.stopPropagation(); navigator.clipboard.writeText(String(d.routingNumber)); showToast('success', 'Routing # copied') }}
                                              className="text-[10px] text-zinc-400 hover:text-zinc-200 underline"
                                              title="Copy routing number"
                                            >copy routing</button>
                                          </div>
                                        )}
                                        {d.accountType && (
                                          <div className="flex gap-1.5"><span className="text-zinc-500 w-16">Type</span><span className="capitalize">{d.accountType.replace(/([A-Z])/g, ' $1').trim()}</span></div>
                                        )}
                                        {addrParts.length > 0 && (
                                          <div className="text-zinc-400 pt-1 border-t border-zinc-700/50">{addrParts.join(', ')}</div>
                                        )}
                                      </div>
                                    )
                                  }
                                  if (d && d.type === 'crypto') {
                                    return (
                                      <div className="text-xs text-zinc-300 space-y-1">
                                        <div className="uppercase font-medium text-white">{d.network}</div>
                                        <div className="font-mono text-[10px] break-all text-zinc-400">{d.address}</div>
                                      </div>
                                    )
                                  }
                                  return <div className="text-sm text-white break-words whitespace-pre-wrap">{(typeof p.paymentDetails === 'string' && p.paymentDetails) ? p.paymentDetails : '—'}</div>
                                })()}
                              </div>
                              <div>
                                <div className="text-xs text-zinc-500 mb-1">Account</div>
                                {p.volHeader && <div className="text-sm font-semibold text-red-400">{p.volHeader}</div>}
                                <div className="font-mono text-[10px] text-zinc-500">{p.accountSize ? `${(p.accountSize/1000).toFixed(0)}K ${p.accountType || ''}` : p.accountId}</div>
                                <div className="mt-1 flex items-center gap-1">
                                  <ProviderBadge provider={p.accountProvider} />
                                  <AccountTierBadge splitBasisAt={p.accountSplitBasisAt} createdAt={p.accountCreatedAt} />
                                  {(() => {

                                    const gen = classifyGeneration({ accountStyle: p.accountStyle, splitBasisAt: p.accountSplitBasisAt ?? p.accountCreatedAt, legacyMigrationBonus: p.accountLegacyMigrationBonus === true })
                                    return (
                                      <span className={`inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide border ${GENERATION_BADGE_CLASS[gen]}`}>
                                        {GENERATION_LABEL[gen]}
                                      </span>
                                    )
                                  })()}
                                </div>
                              </div>
                              <div>
                                <div className="text-xs text-zinc-500 mb-1">Payout ID</div>
                                <div className="text-sm text-white font-mono break-all">{p.id}</div>
                                {String(p.status).toLowerCase() === 'paid'
                                  && (p.paymentMethod !== 'wise'
                                    || (!!p.wiseTransferId && p.wiseSendStatus === 'outgoing_payment_sent')) && (
                                  <a
                                    href={`/api/admin/payouts/receipt?payoutId=${encodeURIComponent(p.id)}`}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex items-center gap-1.5 mt-2 px-3 py-1.5 rounded-md text-xs font-semibold bg-emerald-600/15 text-emerald-300 border border-emerald-500/40 hover:bg-emerald-600/25"
                                  >
                                    <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" d="M3 16.5v2.25A2.25 2.25 0 005.25 21h13.5A2.25 2.25 0 0021 18.75V16.5M16.5 12L12 16.5m0 0L7.5 12m4.5 4.5V3" /></svg>
                                    Receipt (print / PDF)
                                  </a>
                                )}
                                {String(p.status).toLowerCase() === 'paid'
                                  && p.paymentMethod === 'wise'
                                  && (!p.wiseTransferId || p.wiseSendStatus !== 'outgoing_payment_sent') && (
                                  <div className="mt-2 text-[10px] font-semibold text-red-300">
                                    Receipt blocked — provider reconciliation required
                                  </div>
                                )}
                              </div>
                              {

 }
                              <div>
                                <div className="text-xs text-zinc-500 mb-1">Trader registered address (KYC)</div>
                                {(() => {
                                  const regParts = [p.userAddress, p.userCity, p.userState, p.userPostalCode, p.userCountry].filter(Boolean)

                                  const method = String(p.paymentMethod || '').toLowerCase()
                                  const destAddressIsReal = method === 'wise' || method === 'international_wire' || method === 'crypto'
                                  let payoutCountry: string | null = null
                                  try {
                                    const d: any = typeof p.paymentDetails === 'string' ? JSON.parse(p.paymentDetails) : p.paymentDetails
                                    payoutCountry = d?.address?.country || d?.country || null
                                  } catch {   }
                                  const norm = (s: any) => String(s || '').trim().toLowerCase()
                                  const countryMismatch = destAddressIsReal && !!(payoutCountry && p.userCountry && norm(payoutCountry) !== norm(p.userCountry))
                                  if (regParts.length === 0) {
                                    return <div className="text-xs text-amber-400/90">No registered address on file — request KYC before paying.</div>
                                  }
                                  return (
                                    <div className="text-xs text-zinc-300 space-y-1">
                                      <div className="whitespace-pre-wrap">{regParts.join(', ')}</div>
                                      {p.userPhone && (
                                        <div className="flex gap-1.5"><span className="text-zinc-500 w-12">Phone</span><span className="font-mono">{p.userPhone}</span></div>
                                      )}
                                      {countryMismatch && (
                                        <div className="mt-1 text-[11px] text-amber-400 font-medium">
                                          ⚠ Payout destination ({payoutCountry}) ≠ registered country ({p.userCountry}) — verify.
                                        </div>
                                      )}
                                      {!destAddressIsReal && (
                                        <div className="mt-1 text-[10px] text-zinc-500 italic">Payment address above is the sponsor bank, not the trader — compare against the ID they send.</div>
                                      )}
                                    </div>
                                  )
                                })()}
                              </div>
                            </div>
                            {

 }
                            <ComplianceWarningsPanel userId={p.userId} showToast={showToast} />
                            { }
                            {(p.mercurySendStatus || p.mercuryTransactionId || p.mercuryStatus) && (() => {
                              const liveStatus = p.mercurySendStatus || p.mercuryStatus || 'unknown'
                              const dotColor =
                                liveStatus === 'approved' || liveStatus === 'sent' || liveStatus === 'completed' ? 'bg-emerald-400' :
                                liveStatus === 'failed' || liveStatus === 'cancelled' || liveStatus === 'rejected' ? 'bg-red-400' :
                                liveStatus === 'pendingApproval' || liveStatus === 'proposing' || liveStatus === 'proposing_v2' || liveStatus === 'executing' || liveStatus === 'pending' ? 'bg-amber-400' :
                                'bg-zinc-400'
                              return (
                                <div className="mb-4 p-3 rounded-lg bg-zinc-800/50 border border-zinc-700/50">
                                  <div className="text-xs text-zinc-500 mb-1">Mercury Payment</div>
                                  <div className="flex items-center gap-2 flex-wrap">
                                    <span className={`inline-block w-2 h-2 rounded-full ${dotColor}`} />
                                    <span className="text-sm text-white">{liveStatus}</span>
                                    {p.mercuryRequestId && (
                                      <span className="text-xs text-zinc-500 font-mono ml-2">req: {p.mercuryRequestId.slice(0, 12)}…</span>
                                    )}
                                    {p.mercuryTransactionId && (
                                      <span className="text-xs text-zinc-500 font-mono ml-2">txn: {p.mercuryTransactionId.slice(0, 12)}…</span>
                                    )}
                                  </div>
                                  {p.mercurySendFailureReason && (
                                    <div className="mt-2 text-xs text-red-300 break-words whitespace-pre-wrap font-mono">
                                      {p.mercurySendFailureReason}
                                    </div>
                                  )}
                                </div>
                              )
                            })()}
                            {

 }
                            {p.paymentMethod === 'wise' && (p.wiseSendStatus || p.wiseTransferId) && (() => {
                              const liveStatus = p.wiseSendStatus || 'unknown'
                              const dotColor =
                                liveStatus === 'outgoing_payment_sent' ? 'bg-emerald-400' :
                                liveStatus === 'failed' || liveStatus === 'cancelled' || liveStatus === 'funds_refunded' || liveStatus === 'charged_back' ? 'bg-red-400' :
                                liveStatus === 'proposing' || liveStatus === 'proposing_v2' || liveStatus === 'executing' || liveStatus === 'incoming_payment_waiting' || liveStatus === 'incoming_payment_initiated' || liveStatus === 'processing' || liveStatus === 'funds_converted' || liveStatus === 'bounced_back' || liveStatus === 'unknown' ? 'bg-amber-400' :
                                'bg-zinc-400'
                              return (
                                <div className="mb-4 p-3 rounded-lg bg-zinc-800/50 border border-zinc-700/50">
                                  <div className="text-xs text-zinc-500 mb-1">Wise Transfer</div>
                                  <div className="flex items-center gap-2 flex-wrap">
                                    <span className={`inline-block w-2 h-2 rounded-full ${dotColor}`} />
                                    <span className="text-sm text-white">{liveStatus}</span>
                                    {p.wiseTransferId && (
                                      <span className="text-xs text-zinc-500 font-mono ml-2">transfer: {p.wiseTransferId.slice(0, 12)}…</span>
                                    )}
                                    {p.wiseRecipientId && (
                                      <span className="text-xs text-zinc-500 font-mono ml-2">recipient: {p.wiseRecipientId.slice(0, 12)}…</span>
                                    )}
                                  </div>
                                  {p.wiseSendFailureReason && (
                                    <div className="mt-2 text-xs text-red-300 break-words whitespace-pre-wrap font-mono">
                                      {p.wiseSendFailureReason}
                                    </div>
                                  )}
                                </div>
                              )
                            })()}
                            <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-4">
                              <div>
                                <div className="text-xs text-zinc-500 mb-1">Trading Days</div>
                                <div className={`text-sm font-bold ${(p.tradingDays || 0) >= 8 ? 'text-emerald-400' : 'text-red-400'}`}>{p.tradingDays || 0} / 8 required</div>
                              </div>
                              <div>
                                <div className="text-xs text-zinc-500 mb-1">Winning Days</div>
                                <div className={`text-sm font-bold ${(p.winningDays || 0) >= 6 ? 'text-emerald-400' : 'text-red-400'}`}>{p.winningDays || 0} / 6 required</div>
                              </div>
                              <div>
                                <div className="text-xs text-zinc-500 mb-1">Status</div>
                                <div className="flex flex-col items-start gap-1.5">
                                  {statusBadge(p.status)}
                                  {p.status === 'pending_review' && reviewReasonBadge(p.reviewReason)}
                                </div>
                              </div>
                              <div>
                                <div className="text-xs text-zinc-500 mb-1">Submitted</div>
                                <div className="text-sm text-white">{p.createdAt ? new Date(p.createdAt).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—'}</div>
                              </div>
                            </div>
                            {

 }
                            {p.status === 'pending_review' && (
                              <div className="mb-4 p-3 rounded-lg bg-amber-500/10 border border-amber-500/30">
                                <div className="flex items-center gap-2 mb-1">
                                  <span className="text-xs font-semibold uppercase tracking-wider text-amber-300">Manual review queue</span>
                                  {reviewReasonBadge(p.reviewReason)}
                                </div>
                                <div className="text-xs text-amber-200/80">
                                  {p.reviewReason
                                    ? `Routed to a human by the compliance pipeline. Reason: ${REVIEW_REASON_LABELS[p.reviewReason] || p.reviewReason}. Approve for external payment handling or Reject below.`
                                    : 'Parked for a human to action. Approve for external payment handling or Reject below.'}
                                </div>
                              </div>
                            )}
                            {p.adminNotes && (
                              <div className="mb-4">
                                <div className="text-xs text-zinc-500 mb-1">Admin Notes</div>
                                <div className="text-sm text-zinc-300 bg-zinc-800/50 p-3 rounded-lg">{p.adminNotes}</div>
                              </div>
                            )}
                            { }
                            <div className="flex flex-wrap gap-2 pt-2 border-t border-zinc-700/30">
                              {(p.status === 'pending' || p.status === 'pending_review' || p.status === 'rejected') && (
                                <>
                                  <ActionBtn variant="success" onClick={async () => {
                                    if (p.status === 'rejected' && !confirm('Re-approve this rejected payout?\n\nThis records external-manual approval only; it does not file or send a payment. Make sure this rejection was a mistake and the trader has not already been paid another way.')) return
                                    setUpdating(p.id); await approvePayoutWithEvalPin(p.id, p.status === 'rejected' ? 'Re-approved' : 'Approved'); await fetchPayouts(); setUpdating(null)
                                  }} disabled={updating === p.id || (p.paymentMethod === 'wise' && p.wiseEmailMismatch)}>{p.status === 'rejected' ? 'Re-approve' : 'Approve'}</ActionBtn>
                                  <ActionBtn variant="danger" onClick={() => setConfirmAction({ id: p.id, type: 'rejectPayout', input: p.aiEvalMessage ?? '' })} disabled={updating === p.id}>Reject</ActionBtn>
                                </>
                              )}
                              {p.status === 'approved' && (
                                <>
                                  <ActionBtn
                                      variant="info"
                                      onClick={() => {
                                        const now = new Date()
                                        const localSentAt = new Date(
                                          now.getTime() - now.getTimezoneOffset() * 60_000,
                                        ).toISOString().slice(0, 16)
                                        const fallbackShare = accountTraderSharePct(
                                          p.accountSplitBasisAt ?? p.accountCreatedAt,
                                        )
                                        const fallbackCents = Math.floor(
                                          Math.round(Number(p.amount) * 100)
                                          * Math.round(fallbackShare * 10_000)
                                          / 10_000,
                                        )
                                        const amountCents =
                                          p.paymentReceiptExpectedAmountCents
                                          ?? fallbackCents
                                        setConfirmAction({
                                          id: p.id,
                                          type: 'markPayoutPaid',
                                          data: {
                                            paymentRail: p.paymentMethod === 'wise' ? 'wise' : 'mercury',
                                            providerReference: '',
                                            providerStatus: p.paymentMethod === 'wise'
                                              ? 'outgoing_payment_sent'
                                              : 'completed',
                                            amountUsd: (amountCents / 100).toFixed(2),
                                            expectedAmountCents: amountCents,
                                            sentAt: localSentAt,
                                            operatorAttestation: false,
                                          },
                                        })
                                      }}
                                      disabled={updating === p.id || (p.paymentMethod === 'wise' && p.wiseEmailMismatch)}
                                    >
                                      Attest & Mark Paid
                                    </ActionBtn>
                                  <ActionBtn variant="danger" onClick={() => setConfirmAction({ id: p.id, type: 'rejectPayout', input: p.aiEvalMessage ?? '' })} disabled={updating === p.id}>Reject</ActionBtn>
                                </>
                              )}
                              {p.status === 'rejected' && (
                                <ActionBtn
                                  variant="info"
                                  onClick={async () => {
                                    if (!confirm(`Reopen this payout? The trader will be emailed that we're taking a closer look, status flips to pending, and the AI eval re-runs with the current (looser) rules.`)) return

                                    const reopenPin = promptPayoutApprovalPin('reopen this payout for re-evaluation')
                                    if (!reopenPin) return
                                    setUpdating(p.id)
                                    try {
                                      const res = await fetch(`/api/admin/payouts/${p.id}/requeue-eval`, { method: 'POST', headers: payoutPinHeader(reopenPin) })
                                      const data = await res.json()
                                      if (!res.ok) {
                                        showToast('error', data.error || 'Reopen failed')
                                      } else {
                                        showToast('success', 'Reopened — trader notified, eval re-running')
                                        await fetchPayouts()
                                      }
                                    } catch (err: any) {
                                      showToast('error', err.message || 'Network error')
                                    } finally {
                                      setUpdating(null)
                                    }
                                  }}
                                  disabled={updating === p.id}
                                >
                                  Reopen → Pending
                                </ActionBtn>
                              )}
                              <a href={`/api/admin/payouts/trades/${p.id}`} target="_blank" rel="noopener noreferrer" className="px-3 py-1.5 rounded-md text-xs font-medium border bg-zinc-700/50 text-zinc-300 hover:bg-zinc-700 border-zinc-600/50 text-center transition-colors">
                                Download Trades
                              </a>
                              <ActionBtn
                                variant="info"
                                onClick={async () => {
                                  setEvalRunning(p.id)
                                  try {
                                    const res = await fetch(`/api/admin/payouts/evaluate/${p.id}`, { method: 'POST' })
                                    const data = await res.json()
                                    if (!res.ok) {
                                      showToast('error', data.error || 'Compliance eval failed')
                                    } else {
                                      setEvalReport({ payoutId: p.id, report: data.report, meta: data.meta })

                                      loadAdjudications(p.id)
                                      setEvalMsgDraft(data.report?.recommended_message_to_trader ?? '')
                                      setEvalMsgOriginal(data.report?.recommended_message_to_trader ?? '')
                                    }
                                  } catch (err: any) {
                                    showToast('error', err.message || 'Network error')
                                  } finally {
                                    setEvalRunning(null)
                                  }
                                }}
                                disabled={evalRunning === p.id || updating === p.id}
                              >
                                {evalRunning === p.id ? 'Evaluating…' : 'Compliance Eval'}
                              </ActionBtn>
                              <ActionBtn
                                variant="default"
                                onClick={async () => {
                                  setGateLoading(p.id)
                                  try {
                                    const res = await fetch(`/api/admin/payouts/${p.id}/gate-details`)
                                    const data = await res.json()
                                    if (!res.ok) {
                                      showToast('error', data.error || 'Gate details failed')
                                    } else {
                                      setGateDetails({ payoutId: p.id, data })
                                    }
                                  } catch (err: any) {
                                    showToast('error', err.message || 'Network error')
                                  } finally {
                                    setGateLoading(null)
                                  }
                                }}
                                disabled={gateLoading === p.id || updating === p.id}
                              >
                                {gateLoading === p.id ? 'Loading…' : 'Pre-Pay Gate'}
                              </ActionBtn>
                              <ActionBtn variant="danger" onClick={async () => {
                                if (!confirm('Delete this payout request? The user will be able to submit a new one.')) return
                                setUpdating(p.id)
                                await apiAction('/api/admin/payouts', 'DELETE', { payoutId: p.id }, 'Payout deleted')
                                await fetchPayouts()
                                setUpdating(null)
                              }} disabled={updating === p.id}>Delete</ActionBtn>
                            </div>

                            {

 }
                            <div className="mt-4 pt-4 border-t border-zinc-700/30 space-y-3">
                              <div className="flex items-center justify-between gap-2">
                                <div className="text-xs font-semibold uppercase tracking-wide text-zinc-400">
                                  Evidence Attachments {payoutAttachments[p.id]?.length ? `(${payoutAttachments[p.id].length})` : ''}
                                </div>
                                <button
                                  className="text-[11px] text-zinc-500 hover:text-zinc-300"
                                  onClick={() => fetchPayoutAttachments(p.id)}
                                >
                                  Refresh
                                </button>
                              </div>

                              {payoutAttachments[p.id] && payoutAttachments[p.id].length > 0 && (
                                <div className="space-y-2">
                                  {payoutAttachments[p.id].map(att => {
                                    const isImage = att.contentType.startsWith('image/')
                                    const fileUrl = `/api/admin/payouts/attachments/${att.id}`
                                    const sizeKb = Math.round(att.fileSizeBytes / 1024)
                                    return (
                                      <div key={att.id} className="bg-zinc-800/40 border border-zinc-700/40 rounded-md p-3 space-y-2">
                                        <div className="flex items-start justify-between gap-3 text-[11px]">
                                          <div className="min-w-0 flex-1">
                                            <div className="text-zinc-200 font-medium truncate" title={att.filename}>
                                              {att.filename}
                                            </div>
                                            <div className="text-zinc-500 mt-0.5">
                                              {att.contentType} · {sizeKb} KB · {att.uploadedByEmail} · {new Date(att.uploadedAt).toLocaleString()}
                                            </div>
                                            {att.note && (
                                              <div className="text-zinc-300 mt-1.5 italic break-words">{att.note}</div>
                                            )}
                                          </div>
                                          <div className="flex flex-col gap-1.5 flex-shrink-0">
                                            <a
                                              href={fileUrl}
                                              target="_blank"
                                              rel="noopener noreferrer"
                                              className="px-2.5 py-1 rounded text-[10px] font-medium border bg-zinc-700/50 text-zinc-300 hover:bg-zinc-700 border-zinc-600/50 text-center"
                                            >
                                              Open
                                            </a>
                                            <button
                                              className="px-2.5 py-1 rounded text-[10px] font-medium border bg-red-500/10 text-red-400 hover:bg-red-500/20 border-red-500/30"
                                              onClick={async () => {
                                                if (!confirm(`Delete attachment "${att.filename}"? This is permanent (audit-logged but bytes are gone).`)) return
                                                try {
                                                  const res = await fetch(`/api/admin/payouts/attachments/${att.id}`, { method: 'DELETE' })
                                                  const data = await res.json()
                                                  if (res.ok) {
                                                    showToast('success', 'Attachment deleted')
                                                    await fetchPayoutAttachments(p.id)
                                                  } else {
                                                    showToast('error', data.error || 'Delete failed')
                                                  }
                                                } catch (err: any) {
                                                  showToast('error', err.message || 'Network error')
                                                }
                                              }}
                                            >
                                              Delete
                                            </button>
                                          </div>
                                        </div>
                                        {isImage && (
                                          <a href={fileUrl} target="_blank" rel="noopener noreferrer" className="block">
                                            <img
                                              src={fileUrl}
                                              alt={att.filename}
                                              className="max-h-64 w-auto rounded border border-zinc-700/40 bg-zinc-900/40"
                                              loading="lazy"
                                            />
                                          </a>
                                        )}
                                      </div>
                                    )
                                  })}
                                </div>
                              )}

                              { }
                              <div className="bg-zinc-800/30 border border-dashed border-zinc-700/60 rounded-md p-3 space-y-2">
                                <div className="text-[11px] text-zinc-400">
                                  Attach a screenshot or PDF (max 5 MB). Stored against this payout for audit / dispute evidence.
                                </div>
                                <input
                                  type="text"
                                  placeholder="Optional note (e.g. 'Vol dashboard screenshot at approve time')"
                                  value={attachmentNote[p.id] || ''}
                                  onChange={e => setAttachmentNote(prev => ({ ...prev, [p.id]: e.target.value }))}
                                  className="w-full px-2.5 py-1.5 bg-zinc-900/60 border border-zinc-700/50 rounded text-xs text-white placeholder-zinc-500 focus:outline-none focus:border-zinc-500"
                                />
                                <input
                                  type="file"
                                  accept="image/png,image/jpeg,image/jpg,image/gif,image/webp,application/pdf"
                                  disabled={attachmentUploading === p.id}
                                  onChange={async (e) => {
                                    const file = e.target.files?.[0]
                                    if (!file) return
                                    setAttachmentUploading(p.id)
                                    try {
                                      const fd = new FormData()
                                      fd.append('payoutId', p.id)
                                      fd.append('file', file)
                                      if (attachmentNote[p.id]) fd.append('note', attachmentNote[p.id])
                                      const res = await fetch('/api/admin/payouts/attachments', {
                                        method: 'POST',
                                        body: fd,
                                      })
                                      const data = await res.json()
                                      if (res.ok) {
                                        showToast('success', `Attached ${file.name}`)
                                        setAttachmentNote(prev => ({ ...prev, [p.id]: '' }))
                                        await fetchPayoutAttachments(p.id)
                                      } else {
                                        showToast('error', data.error || 'Upload failed')
                                      }
                                    } catch (err: any) {
                                      showToast('error', err.message || 'Network error')
                                    } finally {
                                      setAttachmentUploading(null)

                                      e.target.value = ''
                                    }
                                  }}
                                  className="block w-full text-[11px] text-zinc-400 file:mr-3 file:py-1 file:px-3 file:rounded file:border-0 file:text-[11px] file:font-medium file:bg-zinc-700 file:text-zinc-200 hover:file:bg-zinc-600 file:cursor-pointer cursor-pointer"
                                />
                                {attachmentUploading === p.id && (
                                  <div className="text-[11px] text-amber-400">Uploading…</div>
                                )}
                              </div>
                            </div>

                            {

 }
                            <div className="mt-4 pt-4 border-t border-zinc-700/30 space-y-3">
                              <div className="flex items-center justify-between gap-2">
                                <div className="text-xs font-semibold uppercase tracking-wide text-zinc-400">
                                  Payout Timeline {payoutTimeline[p.id]?.length ? `(${payoutTimeline[p.id].length})` : ''}
                                </div>
                                <button
                                  className="text-[11px] text-zinc-500 hover:text-zinc-300 disabled:opacity-40"
                                  onClick={() => fetchPayoutTimeline(p.id)}
                                  disabled={timelineLoading === p.id}
                                >
                                  {timelineLoading === p.id ? 'Loading…' : 'Refresh'}
                                </button>
                              </div>

                              { }
                              {timelineLoading === p.id && !payoutTimeline[p.id] ? (
                                <div className="text-[11px] text-zinc-500">Loading timeline…</div>
                              ) : payoutTimeline[p.id] && payoutTimeline[p.id].length > 0 ? (
                                <div className="space-y-2">
                                  {payoutTimeline[p.id].map(ev => {
                                    const isTraderVisible = ev.visibility === 'trader'
                                    return (
                                      <div key={ev.id} className="bg-zinc-800/40 border border-zinc-700/40 rounded-md p-3">
                                        <div className="flex items-start justify-between gap-3">
                                          <div className="min-w-0 flex-1">
                                            <div className="text-xs text-zinc-200 break-words whitespace-pre-wrap">
                                              {ev.message || ev.eventType}
                                            </div>
                                            <div className="text-[10px] text-zinc-500 mt-1">
                                              {ev.actor} · {ev.actorKind}
                                              {ev.stage ? ` · ${ev.stage}` : ''}
                                              {' · '}
                                              {ev.createdAt ? new Date(ev.createdAt).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—'}
                                            </div>
                                          </div>
                                          <span className={`flex-shrink-0 px-1.5 py-0.5 rounded border text-[9px] font-semibold ${isTraderVisible ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30' : 'bg-amber-500/10 text-amber-300/90 border-amber-500/30'}`}>
                                            {isTraderVisible ? 'Trader-visible' : 'Internal'}
                                          </span>
                                        </div>
                                      </div>
                                    )
                                  })}
                                </div>
                              ) : (
                                <div className="text-[11px] text-zinc-500">No timeline events yet.</div>
                              )}

                              { }
                              {(() => {
                                const draft: { message: string; visibility: 'internal' | 'trader' } = timelineDraft[p.id] || { message: '', visibility: 'internal' }
                                const message = draft.message
                                const visibility = draft.visibility
                                const posting = timelinePosting === p.id
                                return (
                                  <div className="bg-zinc-800/30 border border-dashed border-zinc-700/60 rounded-md p-3 space-y-2">
                                    <div className="text-[11px] text-zinc-400">
                                      Post an update to this payout&apos;s timeline. This does <span className="text-zinc-300 font-medium">not</span> change status.
                                    </div>
                                    <textarea
                                      rows={2}
                                      placeholder="e.g. Verifying bank details — expect payout within 24h"
                                      value={message}
                                      onChange={e => setTimelineDraft(prev => ({ ...prev, [p.id]: { message: e.target.value, visibility } }))}
                                      className="w-full px-2.5 py-1.5 bg-zinc-900/60 border border-zinc-700/50 rounded text-xs text-white placeholder-zinc-500 focus:outline-none focus:border-zinc-500 resize-y"
                                    />
                                    <div className="flex flex-wrap items-center gap-2">
                                      <div className="inline-flex rounded-md border border-zinc-700/60 overflow-hidden">
                                        <button
                                          type="button"
                                          onClick={() => setTimelineDraft(prev => ({ ...prev, [p.id]: { message, visibility: 'internal' } }))}
                                          className={`px-2.5 py-1 text-[10px] font-semibold transition-colors ${visibility === 'internal' ? 'bg-amber-500/20 text-amber-200' : 'bg-zinc-800/60 text-zinc-400 hover:text-zinc-200'}`}
                                        >
                                          Internal note (admin only)
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => setTimelineDraft(prev => ({ ...prev, [p.id]: { message, visibility: 'trader' } }))}
                                          className={`px-2.5 py-1 text-[10px] font-semibold border-l border-zinc-700/60 transition-colors ${visibility === 'trader' ? 'bg-emerald-500/20 text-emerald-200' : 'bg-zinc-800/60 text-zinc-400 hover:text-zinc-200'}`}
                                        >
                                          Trader-visible update
                                        </button>
                                      </div>
                                      <div className="ml-auto">
                                        <ActionBtn
                                          variant={visibility === 'trader' ? 'success' : 'warning'}
                                          disabled={posting || !message.trim()}
                                          onClick={async () => {
                                            const text = message.trim()
                                            if (!text) return
                                            setTimelinePosting(p.id)
                                            try {
                                              const res = await fetch(`/api/admin/payouts/${p.id}/note`, {
                                                method: 'POST',
                                                headers: { 'Content-Type': 'application/json' },
                                                body: JSON.stringify({ message: text, visibility }),
                                              })
                                              const data = await res.json()
                                              if (res.ok) {
                                                showToast('success', visibility === 'trader' ? 'Trader-visible update posted' : 'Internal note added')
                                                setTimelineDraft(prev => ({ ...prev, [p.id]: { message: '', visibility } }))
                                                await fetchPayoutTimeline(p.id)
                                              } else {
                                                showToast('error', data.error || 'Failed to post update')
                                              }
                                            } catch (err: any) {
                                              showToast('error', err.message || 'Network error')
                                            } finally {
                                              setTimelinePosting(null)
                                            }
                                          }}
                                        >
                                          {posting ? 'Posting…' : 'Post update'}
                                        </ActionBtn>
                                      </div>
                                    </div>
                                    <div className={`text-[10px] ${visibility === 'trader' ? 'text-emerald-400/80' : 'text-amber-400/70'}`}>
                                      {visibility === 'trader'
                                        ? 'The trader will see this in their payout tracker activity log.'
                                        : 'Admin-only. The trader will NOT see this.'}
                                    </div>
                                  </div>
                                )
                              })()}
                            </div>
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          )}

          { }
          {tab === 'kyc' && (
            <div className="space-y-6">
              <div className="grid grid-cols-4 gap-4">
                <StatCard label="Pending" value={kycCounts.pending} color="amber" />
                <StatCard label="In review" value={kycCounts.inReview} color="blue" />
                <StatCard label="Approved" value={kycCounts.approved} color="green" />
                <StatCard label="Rejected" value={kycCounts.rejected} color="red" />
              </div>

              <div>
                <SectionTitle>Verification Reviews</SectionTitle>
                {kycReviewQueue.length === 0 ? (
                  <div className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl p-12 text-center text-sm text-zinc-500">No verifications need review</div>
                ) : (
                  <div className="space-y-3">
                    {kycReviewQueue.map(kyc => (
                      <div key={kyc.id} className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl p-5">
                        <div className="flex justify-between items-start mb-4">
                          <div>
                            <div className="text-sm font-medium text-white">{kyc.name} {kyc.surname}</div>
                            <div className="text-xs text-zinc-500">{kyc.email}</div>
                          </div>
                          <div className="flex items-center gap-1.5">
                            <Badge status={kyc.kycStatus === 'rejected' ? 'error' : 'warning'}>
                              {kyc.kycStatus === 'in_review' ? 'iDenfy review' : kyc.kycStatus}
                            </Badge>
                            {kycProviderChip(kyc.kycProvider)}
                          </div>
                        </div>
                        <div className="grid grid-cols-3 gap-3 text-xs mb-4">
                          <div><span className="text-zinc-500">DOB:</span> <span className="text-zinc-300">{kyc.dateOfBirth || '—'}</span></div>
                          <div><span className="text-zinc-500">Phone:</span> <span className="text-zinc-300">{kyc.phone || '—'}</span></div>
                          <div><span className="text-zinc-500">Country:</span> <span className="text-zinc-300">{kyc.country || '—'}</span></div>
                          <div><span className="text-zinc-500">Address:</span> <span className="text-zinc-300">{kyc.address || '—'}</span></div>
                          <div><span className="text-zinc-500">City:</span> <span className="text-zinc-300">{[kyc.city, kyc.state].filter(Boolean).join(', ') || '—'}</span></div>
                          <div><span className="text-zinc-500">Postal:</span> <span className="text-zinc-300">{kyc.postalCode || '—'}</span></div>
                        </div>
                        {kyc.kycRejectedReason && (
                          <div className="mb-4 rounded-lg border border-amber-500/20 bg-amber-500/5 px-3 py-2 text-xs text-amber-200">
                            iDenfy evidence: {kyc.kycRejectedReason}
                          </div>
                        )}
                        {String(kyc.kycProvider ?? '').toLowerCase() === 'idenfy' ? (
                          <div className="space-y-2">
                            {['pending', 'in_review', 'rejected'].includes(kyc.kycStatus) ? (
                              <ActionBtn variant="success" onClick={async () => {
                                const reason = prompt(
                                  'Required audit reason (at least 8 characters). The server will re-check this exact live scan and sync it only if iDenfy now reports APPROVED:',
                                )
                                if (!reason || reason.trim().length < 8) return
                                setUpdating(kyc.id)
                                await apiAction(
                                  '/api/admin/kyc',
                                  'POST',
                                  { userId: kyc.id, action: 'adjudicate_idenfy', reason: reason.trim() },
                                  'iDenfy verification adjudicated',
                                )
                                setUpdating(null)
                              }} disabled={updating === kyc.id}>Sync live iDenfy approval</ActionBtn>
                            ) : (
                              <div className="text-xs text-zinc-500">
                                Active iDenfy attempt — wait for the signed verdict; force-approval is disabled.
                              </div>
                            )}
                          </div>
                        ) : (
                          <div className="flex gap-2">
                            <ActionBtn variant="success" onClick={async () => {
                              setUpdating(kyc.id)
                              await apiAction('/api/admin/kyc', 'POST', { userId: kyc.id, action: 'approve' }, 'KYC approved')
                              setUpdating(null)
                            }} disabled={updating === kyc.id}>Approve manually</ActionBtn>
                            <ActionBtn variant="danger" onClick={async () => {
                              const reason = prompt('Rejection reason:')
                              if (!reason) return
                              setUpdating(kyc.id)
                              await apiAction('/api/admin/kyc', 'POST', { userId: kyc.id, action: 'reject', reason }, 'KYC rejected')
                              setUpdating(null)
                            }} disabled={updating === kyc.id}>Reject</ActionBtn>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div>
                <SectionTitle>All Submissions</SectionTitle>
                <div className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl overflow-x-auto">
                  {kycSubmissions.length === 0 ? (
                    <p className="text-sm text-zinc-500 text-center py-12">No submissions</p>
                  ) : (
                    <table className="w-full min-w-[800px]">
                      <thead>
                        <tr className="border-b border-zinc-700/50">
                          {['User', 'Country', 'DOB', 'Submitted', 'Status', 'Provider'].map(h => (
                            <th key={h} className="text-left py-3 px-4 text-xs font-medium uppercase tracking-wider text-zinc-500">{h}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {kycSubmissions.map(kyc => (
                          <tr key={kyc.id} className="border-b border-zinc-800/50">
                            <td className="py-3 px-4">
                              <div className="text-sm text-white">{kyc.name} {kyc.surname}</div>
                              <div className="text-xs text-zinc-500">{kyc.email}</div>
                            </td>
                            <td className="py-3 px-4 text-xs text-zinc-400">{kyc.country || '—'}</td>
                            <td className="py-3 px-4 text-xs text-zinc-400">{kyc.dateOfBirth || '—'}</td>
                            <td className="py-3 px-4 text-xs text-zinc-500">{kyc.kycSubmittedAt ? new Date(kyc.kycSubmittedAt).toLocaleDateString() : '—'}</td>
                            <td className="py-3 px-4">{statusBadge(kyc.kycStatus)}</td>
                            <td className="py-3 px-4">{kycProviderChip(kyc.kycProvider)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              </div>
            </div>
          )}

          { }
          {tab === 'affiliates' && (
            <div className="space-y-6">
              <div>
                <SectionTitle>Sitewide Coupon Codes</SectionTitle>
                <div className="mb-3 flex gap-2">
                  <ActionBtn variant="success" onClick={async () => {
                    const code = prompt('Coupon code (e.g. SUMMER25):')
                    if (!code) return
                    const discount = prompt('Discount rate (e.g. 0.25 for 25% off, 0.95 for 95% off):')
                    if (!discount) return
                    const desc = prompt('Description (optional):')
                    await apiAction('/api/admin/affiliates', 'POST', {
                      action: 'createCoupon',
                      couponCode: code,
                      couponDiscount: parseFloat(discount),
                      adminNotes: desc || undefined,
                    }, 'Coupon created')
                  }}>+ Create Coupon</ActionBtn>
                  {

 }
                  <button
                    onClick={async () => {
                      if (!ACTIVE_PROMO.live) { alert('No site promo is active right now — nothing to match to.'); return }
                      const pct = Math.round(ACTIVE_PROMO.rate * 100)
                      if (!confirm(`Match EVERY affiliate code's buyer discount to the active promo ${ACTIVE_PROMO.code} (${pct}% off)?\n\nThis overwrites all affiliate discount rates to the live site promo. Affiliates set to "no discount" are left alone.`)) return
                      await apiAction('/api/admin/affiliates', 'POST', { action: 'matchAffiliateDiscountToPromo' }, `Affiliates matched to ${ACTIVE_PROMO.code}`)
                    }}
                    title={`Set every affiliate's buyer discount to the currently active site promo (${ACTIVE_PROMO.code} ${Math.round(ACTIVE_PROMO.rate * 100)}%)`}
                    className="px-3 py-1.5 rounded-lg text-sm font-bold text-black bg-gradient-to-b from-amber-300 to-yellow-500 hover:from-amber-200 hover:to-yellow-400 border border-amber-300/60 shadow-[0_0_14px_rgba(245,200,66,0.45)] transition-all"
                  >
                    ★ Match affiliates → {ACTIVE_PROMO.live ? `${ACTIVE_PROMO.code} ${Math.round(ACTIVE_PROMO.rate * 100)}%` : 'promo off'}
                  </button>
                </div>
                <div className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl overflow-x-auto">
                  {coupons.length === 0 ? (
                    <p className="text-sm text-zinc-500 text-center py-8">No coupon codes yet. Create one above.</p>
                  ) : (
                    <table className="w-full min-w-[700px]">
                      <thead>
                        <tr className="border-b border-zinc-700/50">
                          {['Code', 'Discount', 'Uses', 'Status', 'Description', 'Actions'].map(h => (
                            <th key={h} className="text-left py-3 px-4 text-xs font-medium uppercase tracking-wider text-zinc-500">{h}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {coupons.map((c: any) => (
                          <tr key={c.id} className="border-b border-zinc-800/50 hover:bg-zinc-800/30 transition-colors">
                            <td className="py-3 px-4 font-mono text-sm text-emerald-400 font-bold">{c.code}</td>
                            <td className="py-3 px-4 text-sm text-white">{Math.round(c.discountRate * 100)}% off</td>
                            <td className="py-3 px-4 text-sm text-zinc-300">{c.useCount}{c.maxUses ? ` / ${c.maxUses}` : ''}</td>
                            <td className="py-3 px-4">{c.active ? <span className="px-2 py-0.5 rounded-full text-xs font-medium bg-emerald-900/50 text-emerald-300 border border-emerald-700/50">Active</span> : <span className="px-2 py-0.5 rounded-full text-xs font-medium bg-zinc-700/50 text-zinc-400 border border-zinc-600/50">Disabled</span>}</td>
                            <td className="py-3 px-4 text-xs text-zinc-400">{c.description || '—'}</td>
                            <td className="py-3 px-4">
                              <div className="flex gap-1">
                                <ActionBtn variant="info" onClick={() => apiAction('/api/admin/affiliates', 'POST', { action: 'toggleCoupon', couponId: c.id, couponActive: !c.active }, c.active ? 'Disabled' : 'Enabled')}>
                                  {c.active ? 'Disable' : 'Enable'}
                                </ActionBtn>
                                <ActionBtn variant="danger" onClick={() => apiAction('/api/admin/affiliates', 'POST', { action: 'deleteCoupon', couponId: c.id }, 'Deleted')}>Delete</ActionBtn>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              </div>

              {

 }
              <div className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl p-4 flex flex-col sm:flex-row sm:items-end gap-4">
                <div className="flex-1 min-w-0">
                  <label className="block text-xs font-medium uppercase tracking-wider text-zinc-400 mb-1">
                    Default discount for ALL affiliates
                  </label>
                  <p className="text-xs text-zinc-500 mb-2">
                    Overrides every affiliate&apos;s custom discount. Reset clears all overrides, falling back to system defaults (10% standard / 35% activation).
                  </p>
                  <div className="flex items-center gap-2 max-w-[260px]">
                    <input
                      type="number"
                      step="1"
                      min="1"
                      max="99"
                      placeholder="e.g. 30"
                      value={bulkDiscountPercent}
                      onChange={(e) => setBulkDiscountPercent(e.target.value)}
                      className="w-full px-3 py-2 bg-zinc-900 border border-zinc-700 rounded-lg text-white text-sm focus:outline-none focus:border-blue-500"
                    />
                    <span className="text-zinc-400 text-sm">% off</span>
                  </div>
                </div>
                <div className="flex gap-2 flex-wrap">
                  <button
                    onClick={async () => {
                      const pct = parseFloat(bulkDiscountPercent)
                      if (isNaN(pct) || pct < 1 || pct > 99) {
                        showToast('error', 'Enter a percentage between 1 and 99')
                        return
                      }
                      const rate = pct / 100
                      if (!confirm(`Apply ${pct}% discount to ALL ${affiliates.length} affiliates? This overwrites any per-affiliate override.`)) return
                      await apiAction('/api/admin/affiliates', 'POST', {
                        action: 'massUpdateRates',
                        massDiscountRate: rate,
                      }, `Discount set to ${pct}% for all affiliates`)
                      setBulkDiscountPercent('')
                    }}
                    className="px-4 py-2 bg-emerald-700/60 hover:bg-emerald-600/60 text-emerald-100 text-sm font-semibold rounded-lg border border-emerald-600/40 transition-colors"
                  >
                    Apply to All
                  </button>
                  <button
                    onClick={async () => {
                      if (!confirm(`Reset ALL ${affiliates.length} affiliates back to system defaults (10% standard / 35% activation)?`)) return
                      await apiAction('/api/admin/affiliates', 'POST', {
                        action: 'massUpdateRates',
                        massDiscountRate: 0,
                      }, 'All affiliates reset to system defaults')
                      setBulkDiscountPercent('')
                    }}
                    className="px-4 py-2 bg-zinc-800 hover:bg-zinc-700 text-zinc-300 text-sm font-semibold rounded-lg border border-zinc-700 transition-colors"
                  >
                    Reset to Defaults
                  </button>
                </div>
              </div>

              <div className="flex justify-end gap-2 flex-wrap">
                <button
                  onClick={async () => {
                    const rate = prompt('Set ALL affiliates commission rate (e.g. 0.20 for 20%):\nLeave empty to skip.')
                    const discount = prompt('Set ALL affiliates discount rate (e.g. 0.30 for 30% off):\nEnter 0 to reset to defaults. Leave empty to skip.')
                    if (!rate && !discount && discount !== '0') return
                    if (!confirm(`Update ALL affiliates?\n${rate ? `Commission: ${Math.round(parseFloat(rate) * 100)}%` : 'Commission: no change'}\n${discount != null && discount !== '' ? (discount === '0' ? 'Discount: reset to defaults' : `Discount: ${Math.round(parseFloat(discount) * 100)}% off`) : 'Discount: no change'}`)) return
                    await apiAction('/api/admin/affiliates', 'POST', {
                      action: 'massUpdateRates',
                      massCommissionRate: rate ? parseFloat(rate) : undefined,
                      massDiscountRate: discount != null && discount !== '' ? parseFloat(discount) : undefined,
                    }, 'All affiliates updated')
                  }}
                  className="px-3 py-1.5 bg-blue-900/50 hover:bg-blue-800/50 text-blue-300 text-xs font-medium rounded-lg border border-blue-700/50 transition-colors"
                >
                  Mass Update Rates
                </button>
                <button
                  onClick={async () => {
                    if (!confirm('Scan Stripe for missed affiliate commissions? This checks all subscriptions with promo codes and creates any missing commission records.')) return
                    setUpdating('backfill-affiliates')
                    try {
                      const res = await fetch('/api/admin/affiliates', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ action: 'backfillFromStripe' }),
                      })
                      const data = await res.json()
                      if (res.ok && data.success) {
                        const r = data.results
                        showToast('success', `Backfill complete: ${r.subscriptionsScanned} subs, ${r.sessionsScanned || 0} sessions, ${r.paymentsScanned || 0} payments scanned — ${r.commissionsCreated} commissions created, ${r.referredByFixed} referrals fixed${r.errors?.length ? ` (${r.errors.length} errors)` : ''}`)
                        fetchData()
                      } else {
                        showToast('error', data.error || 'Backfill failed')
                      }
                    } catch { showToast('error', 'Backfill request failed') }
                    setUpdating(null)
                  }}
                  disabled={updating === 'backfill-affiliates'}
                  className="px-3 py-1.5 bg-emerald-900/50 hover:bg-emerald-800/50 text-emerald-300 text-xs font-medium rounded-lg border border-emerald-700/50 transition-colors disabled:opacity-50"
                >
                  {updating === 'backfill-affiliates' ? 'Scanning Stripe...' : 'Backfill from Stripe'}
                </button>
                <button
                  onClick={async () => {
                    try {
                      const res = await fetch('/api/admin/affiliate-sales')
                      if (!res.ok) throw new Error('Download failed')
                      const blob = await res.blob()
                      const url = window.URL.createObjectURL(blob)
                      const a = document.createElement('a')
                      a.href = url; a.download = `affiliate-sales-${new Date().toISOString().split('T')[0]}.csv`
                      document.body.appendChild(a); a.click(); window.URL.revokeObjectURL(url); document.body.removeChild(a)
                    } catch { showToast('error', 'CSV download failed') }
                  }}
                  className="px-3 py-1.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-300 text-xs font-medium rounded-lg border border-zinc-700 transition-colors"
                >
                  Export CSV
                </button>
              </div>

              <div className="grid grid-cols-2 lg:grid-cols-6 gap-4">
                <StatCard label="Affiliates" value={affiliateStats.totalAffiliates} />
                <StatCard label="Revenue Generated" value={`$${(affiliateStats.totalRevenue / 100).toFixed(2)}`} color="blue" />
                <StatCard label="Total Owed" value={`$${(affiliateStats.totalOwed / 100).toFixed(2)}`} color="green" />
                <StatCard label="Pending" value={`$${(affiliateStats.pendingCommissions / 100).toFixed(2)}`} color="amber" />
                <StatCard label="Paid Out" value={`$${(affiliateStats.paidCommissions / 100).toFixed(2)}`} />
                <StatCard label="Total Sales" value={affiliateStats.totalSales} />
              </div>

              <div>
                <SectionTitle>Active Affiliates</SectionTitle>
                <div className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl overflow-x-auto">
                  {affiliates.length === 0 ? (
                    <p className="text-sm text-zinc-500 text-center py-12">No affiliates</p>
                  ) : (
                    <table className="w-full min-w-[1100px]">
                      <thead>
                        <tr className="border-b border-zinc-700/50">
                          {[
                            { key: 'Affiliate' },
                            { key: 'Code' },
                            { key: 'Commission' },
                            { key: 'Discount' },
                            { key: 'Partner', title: 'Multi-level Partner Program. "Partner" = enrolled (can earn override on recruits’ sales + sees the recruitment link). ↑CODE = this affiliate’s sponsor. ovr = their override rate as a sponsor (default 1%).' },
                            { key: 'Clicks (30d)', title: 'Unique visitors (by pf_vid cookie) in the last 30 days whose URL carried this affiliate’s code as ?ref= or ?utm_campaign=. Legacy pre-cookie rows count as 1 each.' },
                            { key: 'Total Clicks', title: 'Lifetime unique visitors who hit the site with this affiliate code in the URL.' },
                            { key: 'Signups' },
                            { key: 'Sales' },
                            { key: 'CTR %', title: 'Click-through rate: paid sales ÷ total tracked clicks × 100' },
                            { key: 'Revenue' },
                            { key: 'Their Cut' },
                            { key: 'Pending' },
                            { key: 'Actions' },
                          ].map(h => (
                            <th
                              key={h.key}
                              title={h.title}
                              className={`text-left py-3 px-4 text-xs font-medium uppercase tracking-wider text-zinc-500 ${h.key === 'Actions' ? 'sticky right-0 z-20 bg-zinc-900 shadow-[-8px_0_8px_-8px_rgba(0,0,0,0.5)]' : ''} ${h.title ? 'cursor-help underline decoration-dotted decoration-zinc-600 underline-offset-2' : ''}`}
                            >{h.key}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {affiliates.map(aff => (
                          <tr key={aff.id} className="border-b border-zinc-800/50 hover:bg-zinc-800/30 transition-colors">
                            <td className="py-3 px-4">
                              <div className="text-sm font-medium text-white">{aff.name}</div>
                              <div className="text-xs text-zinc-500">{aff.email}</div>
                            </td>
                            <td className="py-3 px-4 font-mono text-xs text-emerald-400">{aff.affiliateCode}</td>
                            <td className="py-3 px-4 text-sm text-zinc-300">{(aff.commissionRate * 100).toFixed(0)}%</td>
                            <td className="py-3 px-4 text-sm text-zinc-300">{aff.affiliateDiscountRate ? `${(aff.affiliateDiscountRate * 100).toFixed(0)}%` : <span className="text-zinc-500">default</span>}</td>
                            <td className="py-3 px-4 text-xs">
                              {aff.partnerProgramEnabled
                                ? <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-violet-900/50 text-violet-300 border border-violet-700/50">Partner</span>
                                : <span className="text-zinc-600">—</span>}
                              {aff.parentAffiliateCode && <div className="text-[10px] text-zinc-500 mt-0.5">↑ {aff.parentAffiliateCode}</div>}
                              {aff.partnerProgramEnabled && <div className="text-[10px] text-zinc-500 mt-0.5">ovr {aff.overrideRate != null ? `${(aff.overrideRate * 100).toFixed(2)}%` : 'def'}</div>}
                              {aff.partnerProgramEnabled && (aff.overrideEarningsPending || aff.overrideEarningsPaid) ? (
                                <div className="text-[10px] text-emerald-500/80 mt-0.5 font-mono">+${(((aff.overrideEarningsPending || 0) + (aff.overrideEarningsPaid || 0)) / 100).toFixed(2)}</div>
                              ) : null}
                            </td>
                            <td className="py-3 px-4 text-sm text-zinc-300 tabular-nums">{(aff.clicksRecent || 0).toLocaleString('en-US')}</td>
                            <td className="py-3 px-4 text-sm text-zinc-300 tabular-nums">{(aff.clicksTotal || 0).toLocaleString('en-US')}</td>
                            <td className="py-3 px-4 text-sm text-zinc-300">{aff.totalSignups || 0}</td>
                            <td className="py-3 px-4 text-sm text-zinc-300">{aff.sales || 0}</td>
                            <td className="py-3 px-4 text-sm text-emerald-400 tabular-nums">{(aff.conversionRate || 0).toFixed(2)}%</td>
                            <td className="py-3 px-4 font-mono text-xs text-blue-400">${((aff.revenueGenerated || 0) / 100).toFixed(2)}</td>
                            <td className="py-3 px-4 font-mono text-xs text-emerald-400">${((aff.theirCut || 0) / 100).toFixed(2)}</td>
                            <td className="py-3 px-4 font-mono text-xs text-amber-400">${((aff.pendingAmount || 0) / 100).toFixed(2)}</td>
                            <td className="sticky right-0 z-10 bg-zinc-900 shadow-[-8px_0_8px_-8px_rgba(0,0,0,0.5)] py-3 px-4">
                              <div className="flex gap-1">
                                <ActionBtn variant="info" onClick={async () => {
                                  const code = prompt('New affiliate code:', aff.affiliateCode)
                                  if (code && code !== aff.affiliateCode) await apiAction('/api/admin/affiliates', 'POST', { action: 'changeAffiliateCode', userId: aff.id, newCode: code }, 'Code updated')
                                }}>Code</ActionBtn>
                                <ActionBtn variant="info" onClick={async () => {
                                  const rate = prompt('New commission rate (e.g. 0.20 for 20%):', String(aff.commissionRate))
                                  if (rate) await apiAction('/api/admin/affiliates', 'POST', { action: 'updateCommissionRate', userId: aff.id, commissionRate: parseFloat(rate) }, 'Commission rate updated')
                                }}>Commission</ActionBtn>
                                <ActionBtn variant="info" onClick={async () => {
                                  const rate = prompt('Customer discount % off (e.g. 0.15 for 15% off).\nLeave empty or enter 0 to reset to defaults (10% standard, 35% activation):', aff.affiliateDiscountRate ? String(aff.affiliateDiscountRate) : '')
                                  if (rate === null) return
                                  if (!rate || rate === '0') {
                                    await apiAction('/api/admin/affiliates', 'POST', { action: 'setDiscountRate', userId: aff.id, discountRate: null }, 'Discount reset to defaults')
                                  } else {
                                    await apiAction('/api/admin/affiliates', 'POST', { action: 'setDiscountRate', userId: aff.id, discountRate: parseFloat(rate) }, 'Discount rate updated')
                                  }
                                }}>Discount</ActionBtn>
                                <ActionBtn variant={aff.partnerProgramEnabled ? 'success' : 'info'} onClick={() => apiAction('/api/admin/affiliates', 'POST', { action: 'togglePartnerProgram', userId: aff.id, enabled: !aff.partnerProgramEnabled }, aff.partnerProgramEnabled ? 'Partner program disabled' : 'Partner program enabled')}>
                                  {aff.partnerProgramEnabled ? 'Partner ✓' : 'Partner'}
                                </ActionBtn>
                                <ActionBtn variant="info" onClick={async () => {
                                  const code = prompt('Sponsor (parent) affiliate code — who recruited this affiliate?\nLeave empty to CLEAR the sponsor:', aff.parentAffiliateCode || '')
                                  if (code === null) return
                                  if (!code.trim()) {
                                    await apiAction('/api/admin/affiliates', 'POST', { action: 'clearParent', userId: aff.id }, 'Sponsor cleared')
                                  } else {
                                    await apiAction('/api/admin/affiliates', 'POST', { action: 'assignParent', userId: aff.id, parentCode: code.trim() }, 'Sponsor assigned')
                                  }
                                }}>Sponsor</ActionBtn>
                                <ActionBtn variant="info" onClick={async () => {
                                  const rate = prompt('Override rate for THIS affiliate as a sponsor (e.g. 0.01 for 1% of recruits’ gross sales).\nLeave empty to reset to the 1% default:', aff.overrideRate != null ? String(aff.overrideRate) : '')
                                  if (rate === null) return
                                  if (!rate.trim()) {
                                    await apiAction('/api/admin/affiliates', 'POST', { action: 'setOverrideRate', userId: aff.id, overrideRate: null }, 'Override rate reset to default')
                                  } else {
                                    await apiAction('/api/admin/affiliates', 'POST', { action: 'setOverrideRate', userId: aff.id, overrideRate: parseFloat(rate) }, 'Override rate updated')
                                  }
                                }}>Override %</ActionBtn>
                                <ActionBtn variant="danger" onClick={() => apiAction('/api/admin/affiliates', 'POST', { action: 'removeAffiliate', userId: aff.id }, 'Removed')}>Remove</ActionBtn>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              </div>

              <div>
                <SectionTitle>Referral Tree</SectionTitle>
                <p className="text-xs text-zinc-500 mb-3">Who signed up under who. Roots are enrolled Partners (or anyone with recruits); indented rows are their recruited sub-affiliates. Override earnings shown are what the sponsor has earned from recruits’ sales.</p>
                <div className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl p-4">
                  {(() => {
                    const byParent = new Map<string, any[]>()
                    for (const a of affiliates) {
                      if (a.parentAffiliateUserId) {
                        const arr = byParent.get(a.parentAffiliateUserId) || []
                        arr.push(a)
                        byParent.set(a.parentAffiliateUserId, arr)
                      }
                    }
                    const idSet = new Set(affiliates.map(a => a.id))

                    const roots = affiliates.filter(a =>
                      (a.partnerProgramEnabled || byParent.has(a.id)) &&
                      (!a.parentAffiliateUserId || !idSet.has(a.parentAffiliateUserId))
                    )
                    if (roots.length === 0) {
                      return <p className="text-sm text-zinc-500 text-center py-6">No partner relationships yet. Enable the Partner Program on an affiliate, then assign sponsors to build the tree.</p>
                    }
                    const renderNode = (a: any, depth: number): any => {
                      const kids = byParent.get(a.id) || []
                      const ovr = (a.overrideEarningsPending || 0) + (a.overrideEarningsPaid || 0)
                      return (
                        <div key={a.id} style={{ marginLeft: depth * 22 }} className="py-1.5 border-l border-zinc-700/40 pl-3">
                          <div className="flex items-center gap-2 flex-wrap">
                            {depth > 0 && <span className="text-zinc-600 text-xs">↳</span>}
                            <span className="font-mono text-xs text-emerald-400">{a.affiliateCode || '—'}</span>
                            <span className="text-sm text-white">{a.name}</span>
                            {a.partnerProgramEnabled && <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-violet-900/50 text-violet-300 border border-violet-700/50">Partner</span>}
                            {a.partnerProgramEnabled && ovr > 0 && <span className="text-[10px] font-mono text-emerald-500/80">override +${(ovr / 100).toFixed(2)}</span>}
                            <span className="text-[10px] text-zinc-600">{kids.length > 0 ? `${kids.length} recruit${kids.length === 1 ? '' : 's'}` : ''}</span>
                          </div>
                          {depth < 10 && kids.map(child => renderNode(child, depth + 1))}
                        </div>
                      )
                    }
                    return <div className="space-y-1">{roots.map(r => renderNode(r, 0))}</div>
                  })()}
                </div>
              </div>

              <div>
                <SectionTitle>Commission History</SectionTitle>
                <div className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl overflow-x-auto">
                  {commissions.length === 0 ? (
                    <p className="text-sm text-zinc-500 text-center py-12">No commissions</p>
                  ) : (
                    <table className="w-full min-w-[900px]">
                      <thead>
                        <tr className="border-b border-zinc-700/50">
                          {['Date', 'Affiliate', 'Referred', 'Product', 'Sale', 'Rate', 'Commission', 'Status', 'Actions'].map(h => (
                            <th key={h} className="text-left py-3 px-4 text-xs font-medium uppercase tracking-wider text-zinc-500">{h}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {commissions.map(c => (
                          <tr key={c.id} className="border-b border-zinc-800/50 hover:bg-zinc-800/30 transition-colors">
                            <td className="py-3 px-4 text-xs text-zinc-500">{new Date(c.createdAt).toLocaleDateString()}</td>
                            <td className="py-3 px-4">
                              <div className="text-xs text-white">{c.affiliateName}</div>
                              <div className="text-[10px] text-zinc-500">{c.affiliateEmail}</div>
                            </td>
                            <td className="py-3 px-4">
                              <div className="text-xs text-white">{c.referredName}</div>
                              <div className="text-[10px] text-zinc-500">{c.referredEmail}</div>
                            </td>
                            <td className="py-3 px-4 text-xs text-zinc-400">{c.paymentType ? c.paymentType.replace(/_/g, ' ') : '—'}</td>
                            <td className="py-3 px-4 font-mono text-xs text-blue-400">{c.paymentAmount ? `$${(c.paymentAmount / 100).toFixed(2)}` : '—'}</td>
                            <td className="py-3 px-4 text-xs text-zinc-300">{c.affiliateRate ? `${(c.affiliateRate * 100).toFixed(0)}%` : '—'}</td>
                            <td className="py-3 px-4 font-mono text-xs text-emerald-400">${(c.amount / 100).toFixed(2)}</td>
                            <td className="py-3 px-4">{statusBadge(c.status)}</td>
                            <td className="py-3 px-4">
                              {c.status === 'pending' && <ActionBtn variant="success" onClick={() => apiAction('/api/admin/affiliates', 'POST', { action: 'approveCommission', commissionId: c.id }, 'Approved')}>Approve</ActionBtn>}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              </div>

              <div>
                <SectionTitle>Affiliate Payout Requests</SectionTitle>
                <div className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl px-4 py-6">
                  <p className="text-sm text-zinc-400">
                    Affiliate payouts are now managed in the dedicated{' '}
                    <button onClick={() => setTab('aff-payouts')} className="text-red-400 hover:text-red-300 underline underline-offset-2">
                      Aff Payouts
                    </button>{' '}
                    tab — approve, distribute, and reject requests there.
                  </p>
                </div>
              </div>

            </div>
          )}

          { }
          { }

          { }
          {tab === 'orders' && (
            <div className="space-y-6">
              { }
              <div>
                <div className="flex items-center justify-between mb-4">
                  <SectionTitle>Wallet Balances</SectionTitle>
                  <button onClick={fetchCryptoBalance} className="text-xs text-zinc-500 hover:text-zinc-300 transition-colors">
                    {cryptoBalanceLoading ? 'Loading...' : 'Refresh'}
                  </button>
                </div>
                {cryptoBalance ? (
                  <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
                    <StatCard label="ETH USDT" value={`$${cryptoBalance.ethereum.usdt.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`} color="green" />
                    <StatCard label="ETH USDC" value={`$${cryptoBalance.ethereum.usdc.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`} color="blue" />
                    <StatCard label="Polygon USDT" value={`$${cryptoBalance.polygon.usdt.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`} color="green" />
                    <StatCard label="Polygon USDC" value={`$${cryptoBalance.polygon.usdc.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`} color="blue" />
                    <StatCard label="Total Balance" value={`$${cryptoBalance.totalUsd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`} color="brand" />
                  </div>
                ) : (
                  <div className="text-xs text-zinc-500">{cryptoBalanceLoading ? 'Fetching on-chain balances...' : 'Click refresh to load balances'}</div>
                )}
                {cryptoBalance && (
                  <p className="text-xs text-zinc-600 mt-2 font-mono">{cryptoBalance.wallet}</p>
                )}
              </div>

              { }
              <div className="grid grid-cols-3 gap-4">
                <StatCard label="Crypto Revenue" value={`$${(revenueStats.instasettleTotal / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`} color="amber" sub={`${revenueStats.instasettleCount} completed payments`} />
                <StatCard label="Pending Orders" value={instasettleOrders.length} color="amber" sub="Awaiting payment or verification" />
                <StatCard label="Completed Orders" value={completedCryptoOrders.length} color="green" sub="Verified and provisioned" />
              </div>

              { }
              <div>
                <div className="flex items-center justify-between mb-4">
                  <SectionTitle>Pending Orders</SectionTitle>
                  <div className="flex items-center gap-3">
                    <a href="/api/admin/instasettle-orders/csv" className="text-xs text-zinc-500 hover:text-zinc-300 transition-colors">Export CSV</a>
                    <button onClick={fetchInstasettleOrders} className="text-xs text-zinc-500 hover:text-zinc-300 transition-colors">Refresh</button>
                  </div>
                </div>
                {instasettleLoading ? (
                  <div className="text-xs text-zinc-500">Loading...</div>
                ) : instasettleOrders.length === 0 ? (
                  <div className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl p-5">
                    <p className="text-xs text-zinc-500">No pending crypto orders.</p>
                  </div>
                ) : (
                  <div className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl overflow-hidden overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="border-b border-zinc-700/50">
                          <th className="py-2.5 px-3 text-left text-xs font-medium uppercase tracking-wider text-zinc-500">Order</th>
                          <th className="py-2.5 px-3 text-left text-xs font-medium uppercase tracking-wider text-zinc-500">Email</th>
                          <th className="py-2.5 px-3 text-left text-xs font-medium uppercase tracking-wider text-zinc-500">Plan</th>
                          <th className="py-2.5 px-3 text-right text-xs font-medium uppercase tracking-wider text-zinc-500">Amount</th>
                          <th className="py-2.5 px-3 text-left text-xs font-medium uppercase tracking-wider text-zinc-500">Code</th>
                          <th className="py-2.5 px-3 text-left text-xs font-medium uppercase tracking-wider text-zinc-500">Method</th>
                          <th className="py-2.5 px-3 text-left text-xs font-medium uppercase tracking-wider text-zinc-500">TX / Ref</th>
                          <th className="py-2.5 px-3 text-left text-xs font-medium uppercase tracking-wider text-zinc-500">Date</th>
                          <th className="sticky right-0 z-20 bg-zinc-900 shadow-[-8px_0_8px_-8px_rgba(0,0,0,0.5)] py-2.5 px-3 text-right text-xs font-medium uppercase tracking-wider text-zinc-500">Action</th>
                        </tr>
                      </thead>
                      <tbody>
                        {instasettleOrders.map((order: any) => (
                          <tr key={order.id} className="border-b border-zinc-700/30 last:border-0 hover:bg-zinc-800/50 transition-colors">
                            <td className="py-2.5 px-3 text-xs font-mono text-zinc-400">{order.id.slice(0, 14)}...</td>
                            <td className="py-2.5 px-3 text-xs text-white">{order.email}</td>
                            <td className="py-2.5 px-3 text-xs text-zinc-300">{order.productId?.replace(/_/g, ' ')}</td>
                            <td className="py-2.5 px-3 text-xs text-right text-white font-medium">${order.amountUsd}</td>
                            <td className="py-2.5 px-3 text-xs font-mono">{order.affiliateCode ? <span className="text-emerald-400">{order.affiliateCode}</span> : <span className="text-zinc-600">—</span>}</td>
                            <td className="py-2.5 px-3 text-xs">{order.paymentMethod === 'card' ? <span className="px-1.5 py-0.5 rounded bg-blue-600/30 text-blue-300 font-medium">Card</span> : <span className="px-1.5 py-0.5 rounded bg-emerald-600/30 text-emerald-300 font-medium">{order.cryptoType ? `${order.cryptoType.toUpperCase()}/${order.network || 'eth'}` : 'Crypto'}</span>}</td>
                            <td className="py-2.5 px-3 text-xs font-mono text-zinc-400">{order.paymentMethod === 'card' ? (order.authnetTransId ? <span className="text-blue-400">AuthNet: {order.authnetTransId}</span> : <span className="text-amber-500">awaiting webhook</span>) : (order.txHashSubmitted ? <a href={`https://etherscan.io/tx/${order.txHashSubmitted}`} target="_blank" className="text-blue-400 hover:underline">{order.txHashSubmitted.slice(0, 10)}...</a> : <span className="text-amber-500">awaiting</span>)}</td>
                            <td className="py-2.5 px-3 text-xs text-zinc-400">{new Date(order.createdAt).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</td>
                            <td className="sticky right-0 z-10 bg-zinc-900 shadow-[-8px_0_8px_-8px_rgba(0,0,0,0.5)] py-2.5 px-3 text-right">
                              <div className="flex gap-1 justify-end">
                                {order.txHashSubmitted ? (
                                  <ActionBtn onClick={() => verifyCryptoAndGrant(order.id, order.txHashSubmitted)} disabled={updating === `cv-${order.id}`} variant="success">
                                    {updating === `cv-${order.id}` ? 'Verifying...' : 'Verify & Grant'}
                                  </ActionBtn>
                                ) : (
                                  <ActionBtn onClick={() => verifyCryptoAndGrant(order.id)} disabled={updating === `cv-${order.id}`} variant="info">
                                    {updating === `cv-${order.id}` ? 'Verifying...' : 'Enter TX & Verify'}
                                  </ActionBtn>
                                )}
                                <ActionBtn onClick={() => confirmInstasettlePayment(order.id)} disabled={updating === `is-${order.id}`} variant="warning">
                                  {updating === `is-${order.id}` ? '...' : 'Force Grant'}
                                </ActionBtn>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              { }
              <div>
                <SectionTitle>Completed Orders</SectionTitle>
                {completedCryptoOrders.length === 0 ? (
                  <div className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl p-5">
                    <p className="text-xs text-zinc-500">No completed orders yet.</p>
                  </div>
                ) : (
                  <div className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl overflow-hidden overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="border-b border-zinc-700/50">
                          <th className="py-2.5 px-3 text-left text-xs font-medium uppercase tracking-wider text-zinc-500">Order</th>
                          <th className="py-2.5 px-3 text-left text-xs font-medium uppercase tracking-wider text-zinc-500">Email</th>
                          <th className="py-2.5 px-3 text-left text-xs font-medium uppercase tracking-wider text-zinc-500">Plan</th>
                          <th className="py-2.5 px-3 text-right text-xs font-medium uppercase tracking-wider text-zinc-500">Amount</th>
                          <th className="py-2.5 px-3 text-left text-xs font-medium uppercase tracking-wider text-zinc-500">Code</th>
                          <th className="py-2.5 px-3 text-left text-xs font-medium uppercase tracking-wider text-zinc-500">Method</th>
                          <th className="py-2.5 px-3 text-left text-xs font-medium uppercase tracking-wider text-zinc-500">TX / Ref</th>
                          <th className="py-2.5 px-3 text-left text-xs font-medium uppercase tracking-wider text-zinc-500">Date</th>
                        </tr>
                      </thead>
                      <tbody>
                        {completedCryptoOrders.map((order: any) => (
                          <tr key={order.id} className="border-b border-zinc-700/30 last:border-0 hover:bg-zinc-800/50 transition-colors">
                            <td className="py-2.5 px-3 text-xs font-mono text-zinc-400">{order.id.slice(0, 14)}...</td>
                            <td className="py-2.5 px-3 text-xs text-white">{order.email}</td>
                            <td className="py-2.5 px-3 text-xs text-zinc-300">{order.productId?.replace(/_/g, ' ')}</td>
                            <td className="py-2.5 px-3 text-xs text-right text-emerald-400 font-medium">${order.amountUsd}</td>
                            <td className="py-2.5 px-3 text-xs font-mono">{order.affiliateCode ? <span className="text-emerald-400">{order.affiliateCode}</span> : <span className="text-zinc-600">—</span>}</td>
                            <td className="py-2.5 px-3 text-xs">{order.paymentMethod === 'card' ? <span className="px-1.5 py-0.5 rounded bg-blue-600/30 text-blue-300 font-medium">Card</span> : <span className="px-1.5 py-0.5 rounded bg-emerald-600/30 text-emerald-300 font-medium">{order.cryptoType ? `${order.cryptoType.toUpperCase()}` : 'Crypto'}</span>}</td>
                            <td className="py-2.5 px-3 text-xs font-mono">{order.paymentMethod === 'card' ? (order.authnetTransId ? <span className="text-blue-400">AuthNet: {order.authnetTransId}</span> : '—') : (order.txHashSubmitted || order.txidOut ? <a href={`https://etherscan.io/tx/${order.txHashSubmitted || order.txidOut}`} target="_blank" className="text-blue-400 hover:underline">{(order.txHashSubmitted || order.txidOut || '').slice(0, 10)}...</a> : '—')}</td>
                            <td className="py-2.5 px-3 text-xs text-zinc-400">{new Date(order.createdAt).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}

          { }
          {tab === 'aff-analytics' && (
            <div className="space-y-4">
              <div>
                <SectionTitle>Affiliate Analytics</SectionTitle>
                <p className="text-xs text-zinc-500 mb-3">
                  Per-affiliate click windows, conversion funnels, and per-click economics from <code>page_visits</code> + <code>payments</code> + <code>commissions</code>. Click any column header to sort.
                </p>
              </div>
              <AffAnalyticsPanel />
            </div>
          )}

          { }
          {tab === 'aff-auto-payouts' && <AffiliateAutoPayoutsTab />}
          {tab === 'aff-requests' && <AffiliateRequestsTab showToast={showToast} />}
          {tab === 'payout-proximity' && <PayoutProximityTab />}

          {tab === 'aff-payouts' && (
            <div className="space-y-6">
              {
 }
              <div className="max-w-lg">
                <SectionTitle>Record Manual Payment</SectionTitle>
                <form onSubmit={handleRecordManualAffPayment} className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl p-6 space-y-5">
                  <p className="text-xs text-zinc-500 -mt-1">
                    Record only a payment whose exact Mercury or Wise terminal reference and sent time are visible in the provider dashboard. Wire, crypto, and Other remain unsupported here.
                  </p>
                  <div>
                    <label className="block text-xs font-medium text-zinc-400 mb-1.5">Affiliate</label>
                    {affiliates.length > 0 ? (
                      <select required value={manualAffPayForm.affiliateUserId} onChange={e => setManualAffPayForm({ ...manualAffPayForm, affiliateUserId: e.target.value })}
                        className="w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-sm text-white focus:outline-none focus:border-red-500">
                        <option value="">Select an affiliate…</option>
                        {affiliates.map(aff => (
                          <option key={aff.id} value={aff.id}>
                            {aff.name ? `${aff.name} — ${aff.email}` : aff.email}{typeof aff.pendingAmount === 'number' ? ` (owed $${(aff.pendingAmount / 100).toFixed(2)})` : ''}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input type="text" required value={manualAffPayForm.affiliateUserId} onChange={e => setManualAffPayForm({ ...manualAffPayForm, affiliateUserId: e.target.value })}
                        className="w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-red-500" placeholder="Affiliate user ID" />
                    )}
                  </div>
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-medium text-zinc-400 mb-1.5">Amount (USD)</label>
                      <input type="number" step="0.01" min="0" required value={manualAffPayForm.amountUsd} onChange={e => setManualAffPayForm({ ...manualAffPayForm, amountUsd: e.target.value })}
                        className="w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-red-500" placeholder="0.00" />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-zinc-400 mb-1.5">Method</label>
                      <select value={manualAffPayForm.method} onChange={e => setManualAffPayForm({ ...manualAffPayForm, method: e.target.value })}
                        className="w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-sm text-white focus:outline-none focus:border-red-500">
                        <option value="ACH">Mercury ACH</option>
                        <option value="Wise">Wise</option>
                      </select>
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-zinc-400 mb-1.5">Exact provider reference</label>
                    <input type="text" required value={manualAffPayForm.reference} onChange={e => setManualAffPayForm({ ...manualAffPayForm, reference: e.target.value })}
                      className="w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-red-500" placeholder="Mercury transaction or Wise transfer ID" />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-zinc-400 mb-1.5">Provider sent time</label>
                    <input type="datetime-local" required value={manualAffPayForm.sentAt} onChange={e => setManualAffPayForm({ ...manualAffPayForm, sentAt: e.target.value })}
                      className="w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-sm text-white focus:outline-none focus:border-red-500" />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-zinc-400 mb-1.5">Notes <span className="text-zinc-600">(optional)</span></label>
                    <input type="text" value={manualAffPayForm.notes} onChange={e => setManualAffPayForm({ ...manualAffPayForm, notes: e.target.value })}
                      className="w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-red-500" placeholder="optional context" />
                  </div>
                  <button type="submit" disabled={manualAffPaySubmitting} className="w-full py-2.5 bg-red-600 hover:bg-red-700 text-white text-sm font-medium rounded-lg transition-colors disabled:opacity-40">
                    {manualAffPaySubmitting ? 'Recording…' : 'Record Manual Payment'}
                  </button>
                </form>
              </div>

              <div>
                <SectionTitle>Affiliate Payout Queue</SectionTitle>
                <p className="text-xs text-zinc-500 mb-3">
                  Payouts run automatically on the 1st of each month. Mark Paid requires an exact terminal Mercury/Wise reference and provider sent time; it settles the underlying commissions atomically.
                </p>
                <div className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl overflow-x-auto">
                  {affiliatePayouts.length === 0 ? (
                    <p className="text-sm text-zinc-500 text-center py-12">No payout requests</p>
                  ) : (
                    <table className="w-full">
                      <thead>
                        <tr className="border-b border-zinc-700/50">
                          {['Date', 'Affiliate', 'Amount', 'Method', 'Destination', 'Status', 'Actions'].map(h => (
                            <th key={h} className="text-left py-3 px-4 text-xs font-medium uppercase tracking-wider text-zinc-500">{h}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {affiliatePayouts.map((p: any) => {
                          const d = p.payoutDetails
                          let destHtml: React.ReactNode = <span className="text-zinc-600">—</span>
                          if (d?.type === 'ach') {
                            const addr = d.address || {}
                            const addrLine1 = [addr.address1, addr.address2].filter(Boolean).join(' ')
                            const addrLine2 = [addr.city, addr.state, addr.postalCode].filter(Boolean).join(', ')
                            const fullAddress = [addr.address1, addr.address2, addr.city, addr.state, addr.postalCode, addr.country].filter(Boolean).join(', ')
                            destHtml = (
                              <div className="text-xs space-y-1">
                                <div className="font-medium text-white">{d.accountHolderName}</div>
                                <div className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 text-[11px]">
                                  <span className="text-zinc-500">Routing</span>
                                  <span className="font-mono text-zinc-300 flex items-center gap-1.5">
                                    {d.routingNumber}
                                    <button
                                      onClick={(e) => { e.stopPropagation(); navigator.clipboard.writeText(d.routingNumber); showToast('success', 'Routing copied') }}
                                      className="text-zinc-500 hover:text-red-400 transition-colors"
                                      title="Copy"
                                    >
                                      <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" /></svg>
                                    </button>
                                  </span>
                                  <span className="text-zinc-500">Account</span>
                                  <span className="font-mono text-zinc-300 flex items-center gap-1.5">
                                    {d.accountNumber}
                                    <button
                                      onClick={(e) => { e.stopPropagation(); navigator.clipboard.writeText(d.accountNumber); showToast('success', 'Account # copied') }}
                                      className="text-zinc-500 hover:text-red-400 transition-colors"
                                      title="Copy"
                                    >
                                      <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" /></svg>
                                    </button>
                                  </span>
                                  <span className="text-zinc-500">Type</span>
                                  <span className="capitalize text-zinc-300">{d.accountType}</span>
                                </div>
                                {addrLine1 && (
                                  <div className="pt-1 mt-1 border-t border-zinc-700/40 text-[11px] text-zinc-400 flex items-start gap-1.5">
                                    <div className="flex-1">
                                      <div>{addrLine1}</div>
                                      {addrLine2 && <div>{addrLine2}{addr.country && addr.country !== 'US' ? ` · ${addr.country}` : ''}</div>}
                                    </div>
                                    <button
                                      onClick={(e) => { e.stopPropagation(); navigator.clipboard.writeText(fullAddress); showToast('success', 'Address copied') }}
                                      className="text-zinc-500 hover:text-red-400 transition-colors flex-shrink-0 mt-0.5"
                                      title="Copy address"
                                    >
                                      <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" /></svg>
                                    </button>
                                  </div>
                                )}
                              </div>
                            )
                          } else if (d?.type === 'crypto') {
                            destHtml = (
                              <div className="text-xs space-y-1">
                                <div className="uppercase font-medium text-white tracking-wider">{d.network}</div>
                                <div className="flex items-center gap-1.5">
                                  <span className="font-mono text-[10px] text-zinc-300 break-all">{d.address.slice(0, 8)}…{d.address.slice(-6)}</span>
                                  <button
                                    onClick={() => { navigator.clipboard.writeText(d.address); showToast('success', 'Address copied') }}
                                    className="text-zinc-500 hover:text-red-400 transition-colors flex-shrink-0"
                                    title="Copy full address"
                                  >
                                    <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" /></svg>
                                  </button>
                                </div>
                              </div>
                            )
                          } else if (p.payoutEmail) {
                            destHtml = <div className="text-xs text-zinc-500">{p.payoutEmail} <span className="text-zinc-600">(legacy)</span></div>
                          }

                          const ref = p.txnReference
                          const notes = p.adminNotes
                          const busy = updating === p.id

                          return (
                            <tr key={p.id} className="border-b border-zinc-800/50 hover:bg-zinc-800/30 transition-colors align-top">
                              <td className="py-3 px-4 text-xs text-zinc-500 whitespace-nowrap">
                                <div>{new Date(p.createdAt).toLocaleDateString()}</div>
                                <div className="text-[10px] text-zinc-600">{new Date(p.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</div>
                              </td>
                              <td className="py-3 px-4">
                                <div className="text-sm font-medium text-white">{p.affiliateName}</div>
                                <div className="text-xs text-zinc-500">{p.affiliateEmail}</div>
                              </td>
                              <td className="py-3 px-4 font-mono text-sm text-emerald-400 whitespace-nowrap">${(p.amount / 100).toFixed(2)}</td>
                              <td className="py-3 px-4 text-xs text-zinc-400 uppercase whitespace-nowrap">{p.payoutMethod || '—'}</td>
                              <td className="py-3 px-4 max-w-xs">{destHtml}</td>
                              <td className="py-3 px-4">
                                <div className="flex flex-wrap items-center gap-1">
                                  {statusBadge(p.status)}
                                  {p.source === 'auto_cron' && (
                                    <span className="inline-flex items-center px-1.5 py-0.5 rounded-md border border-zinc-600/50 bg-zinc-700/30 text-[9px] font-semibold uppercase tracking-wider text-zinc-400" title="Created by the 1st-of-month auto-payout cron">auto</span>
                                  )}
                                  {p.source === 'manual' && (
                                    <span className="inline-flex items-center px-1.5 py-0.5 rounded-md border border-sky-500/30 bg-sky-500/15 text-[9px] font-semibold uppercase tracking-wider text-sky-300" title="Recorded by an admin as an out-of-band payment">manual</span>
                                  )}
                                  {p.mercurySendStatus && (
                                    <span
                                      className={`inline-flex items-center px-1.5 py-0.5 rounded-md border text-[9px] font-semibold uppercase tracking-wider ${p.mercurySendStatus === 'approved' ? 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300' : p.mercurySendStatus === 'failed' || p.mercurySendStatus === 'rejected' || p.mercurySendStatus === 'cancelled' ? 'border-red-500/30 bg-red-500/15 text-red-300' : 'border-amber-500/30 bg-amber-500/15 text-amber-300'}`}
                                      title={p.mercuryRequestId ? `Mercury request ${p.mercuryRequestId}` : 'Mercury send status'}
                                    >
                                      Mercury: {p.mercurySendStatus}
                                    </span>
                                  )}
                                </div>
                                {p.heldReason && (
                                  <div className="mt-1 text-[10px] text-amber-300/90 flex items-start gap-1">
                                    <span aria-hidden>⚠</span>
                                    <span>Held: {p.heldReason}</span>
                                  </div>
                                )}
                                {ref && <div className="text-[10px] font-mono text-zinc-500 mt-1 break-all">{ref}</div>}
                                {notes && <div className="text-[10px] text-zinc-500 mt-1 italic">"{notes}"</div>}
                              </td>
                              <td className="py-3 px-4">
                                <div className="flex flex-col gap-1">
                                  {p.status !== 'paid' && p.status !== 'rejected' && (
                                    <ActionBtn variant="info" onClick={async () => {
                                      const input = prompt('New payout amount (USD):', (p.amount / 100).toFixed(2))
                                      if (input === null) return
                                      const newAmountUsd = Number(input)
                                      if (!Number.isFinite(newAmountUsd) || newAmountUsd <= 0) { showToast('error', 'Enter a valid amount'); return }
                                      setUpdating(p.id)
                                      await apiAction(`/api/admin/affiliate-payouts/${p.id}`, 'PATCH', { action: 'editAmount', amountUsd: newAmountUsd }, 'Amount updated')
                                      setUpdating(null)
                                    }} disabled={busy}>Edit $</ActionBtn>
                                  )}
                                  {p.status === 'pending' && (
                                    <>
                                      <ActionBtn variant="success" onClick={async () => {
                                        const affApprovePin = promptPayoutApprovalPin('approve this affiliate payout')
                                        if (!affApprovePin) return
                                        setUpdating(p.id)
                                        await apiAction(`/api/admin/affiliate-payouts/${p.id}`, 'PATCH', { action: 'approve' }, 'Payout approved', payoutPinHeader(affApprovePin))
                                        setUpdating(null)
                                      }} disabled={busy}>Approve</ActionBtn>
                                      <ActionBtn variant="danger" onClick={async () => {
                                        const reason = prompt('Rejection reason:')
                                        if (reason === null) return
                                        setUpdating(p.id)
                                        await apiAction(`/api/admin/affiliate-payouts/${p.id}`, 'PATCH', { action: 'reject', adminNotes: reason }, 'Payout rejected')
                                        setUpdating(null)
                                      }} disabled={busy}>Reject</ActionBtn>
                                    </>
                                  )}
                                  {p.status === 'approved' && (
                                    <>
                                      <ActionBtn variant="success" onClick={async () => {
                                        const method = String(p.payoutMethod || '').trim().toLowerCase()
                                        const paymentRail = method === 'wise' ? 'wise' : method === 'ach' || method === 'mercury' ? 'mercury' : null
                                        if (!paymentRail) {
                                          showToast('error', 'This payout method is not a typed Mercury/Wise rail and cannot be marked paid here.')
                                          return
                                        }
                                        const txn = prompt(`Required ${paymentRail === 'wise' ? 'Wise transfer' : 'Mercury transaction'} reference:`) || ''
                                        if (!txn.trim()) { showToast('error', 'Provider reference is required'); return }
                                        const sentAtInput = prompt('Required provider sent time (ISO 8601, copied from Mercury/Wise):') || ''
                                        const sentAt = new Date(sentAtInput)
                                        if (!sentAtInput.trim() || Number.isNaN(sentAt.getTime())) { showToast('error', 'A valid provider sent time is required'); return }
                                        if (!confirm(`I attest that ${paymentRail === 'wise' ? 'Wise' : 'Mercury'} shows this exact payment as sent.`)) return
                                        const affPaidPin = promptPayoutApprovalPin('record this affiliate payout as PAID')
                                        if (!affPaidPin) return
                                        setUpdating(p.id)
                                        await apiAction(`/api/admin/affiliate-payouts/${p.id}`, 'PATCH', {
                                          action: 'markPaid',
                                          paymentRail,
                                          providerReference: txn.trim(),
                                          sentAt: sentAt.toISOString(),
                                          operatorAttested: true,
                                        }, 'Marked paid — commissions settled', payoutPinHeader(affPaidPin))
                                        setUpdating(null)
                                      }} disabled={busy}>Mark Paid</ActionBtn>
                                      <ActionBtn variant="danger" onClick={async () => {
                                        const reason = prompt('Rejection reason:')
                                        if (reason === null) return
                                        setUpdating(p.id)
                                        await apiAction(`/api/admin/affiliate-payouts/${p.id}`, 'PATCH', { action: 'reject', adminNotes: reason }, 'Payout rejected')
                                        setUpdating(null)
                                      }} disabled={busy}>Reject</ActionBtn>
                                    </>
                                  )}
                                </div>
                              </td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  )}
                </div>
              </div>
            </div>
          )}

          { }
          {tab === 'giveaway' && (
            <div className="space-y-6">
              { }
              <GiveawaySubmissionsPanel showToast={showToast} />
              <a
                href="/admin/live"
                target="_blank"
                rel="noreferrer"
                className="block rounded-xl border border-amber-500/40 bg-gradient-to-r from-amber-500/15 to-rose-500/15 p-4 hover:from-amber-500/25 hover:to-rose-500/25 transition-colors"
              >
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="text-xs font-bold uppercase tracking-widest text-amber-300 mb-0.5">Sunday livestream</div>
                    <div className="text-sm font-semibold text-white">Live Giveaway Control →</div>
                    <div className="text-xs text-zinc-400 mt-0.5">Free email-entry raffle + flash-sale codes for on-stream draws.</div>
                  </div>
                  <span className="text-2xl">🎙️</span>
                </div>
              </a>
              <div className="flex items-start justify-between gap-4 flex-wrap">
                <div>
                  <SectionTitle>Giveaway Monitor</SectionTitle>
                  <p className="text-xs text-zinc-500 max-w-2xl">
                    Each $1 spent on a plan = 1 ticket. Entries are auto-created on payment completion (idempotent on payment_id). Refunded payments void their entries automatically. Draw is weighted-random via crypto.randomInt with an SHA-256 audit hash recorded server-side.
                  </p>
                </div>
                <button
                  onClick={fetchGiveawayList}
                  disabled={giveawayLoading}
                  className="px-3 py-1.5 rounded-md text-xs font-medium bg-zinc-800/80 hover:bg-zinc-700 text-zinc-300 border border-zinc-700/60 disabled:opacity-40"
                >
                  {giveawayLoading ? 'Refreshing…' : 'Refresh'}
                </button>
              </div>

              { }
              <div className="max-w-3xl">
                <SectionTitle>Create giveaway</SectionTitle>
                <div className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl p-5 space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-zinc-400 mb-1.5">Slug (URL-safe)</label>
                      <input type="text" value={createGiveawayForm.slug} onChange={e => setCreateGiveawayForm({ ...createGiveawayForm, slug: e.target.value })} placeholder="mac-mini-q1-2026" className="w-full px-3 py-2 bg-zinc-900 border border-zinc-700 rounded-lg text-sm text-white font-mono focus:outline-none focus:border-red-500" />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-zinc-400 mb-1.5">Title</label>
                      <input type="text" value={createGiveawayForm.title} onChange={e => setCreateGiveawayForm({ ...createGiveawayForm, title: e.target.value })} placeholder="Win a Mac mini" className="w-full px-3 py-2 bg-zinc-900 border border-zinc-700 rounded-lg text-sm text-white focus:outline-none focus:border-red-500" />
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-zinc-400 mb-1.5">Prize label</label>
                    <input type="text" value={createGiveawayForm.prizeLabel} onChange={e => setCreateGiveawayForm({ ...createGiveawayForm, prizeLabel: e.target.value })} placeholder="Mac mini M4 (16GB / 512GB)" className="w-full px-3 py-2 bg-zinc-900 border border-zinc-700 rounded-lg text-sm text-white focus:outline-none focus:border-red-500" />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-zinc-400 mb-1.5">Description (shown on landing page)</label>
                    <textarea value={createGiveawayForm.description} onChange={e => setCreateGiveawayForm({ ...createGiveawayForm, description: e.target.value })} rows={2} className="w-full px-3 py-2 bg-zinc-900 border border-zinc-700 rounded-lg text-sm text-white focus:outline-none focus:border-red-500" />
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-zinc-400 mb-1.5">Hero image URL</label>
                      <input type="url" value={createGiveawayForm.heroImageUrl} onChange={e => setCreateGiveawayForm({ ...createGiveawayForm, heroImageUrl: e.target.value })} placeholder="https://…/mac-mini.png" className="w-full px-3 py-2 bg-zinc-900 border border-zinc-700 rounded-lg text-sm text-white font-mono focus:outline-none focus:border-red-500" />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-zinc-400 mb-1.5">Ends at (ISO or datetime-local)</label>
                      <input type="datetime-local" value={createGiveawayForm.endsAt} onChange={e => setCreateGiveawayForm({ ...createGiveawayForm, endsAt: e.target.value })} className="w-full px-3 py-2 bg-zinc-900 border border-zinc-700 rounded-lg text-sm text-white focus:outline-none focus:border-red-500" />
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-zinc-400 mb-1.5">Video URL (YouTube / Vimeo / direct mp4)</label>
                    <input type="text" value={createGiveawayForm.videoUrl} onChange={e => setCreateGiveawayForm({ ...createGiveawayForm, videoUrl: e.target.value })} placeholder="/giveaway-ad.mp4 or https://example.com/social…" className="w-full px-3 py-2 bg-zinc-900 border border-zinc-700 rounded-lg text-sm text-white font-mono focus:outline-none focus:border-red-500" />
                    <p className="text-[10px] text-zinc-500 mt-1">Leave blank to use the default <code className="text-zinc-400">/giveaway-ad.mp4</code> bundled with the site.</p>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-zinc-400 mb-1.5">Required promo code (gates entries)</label>
                    <input type="text" value={createGiveawayForm.requiredPromoCode} onChange={e => setCreateGiveawayForm({ ...createGiveawayForm, requiredPromoCode: e.target.value.toUpperCase() })} placeholder="CARMEET" className="w-full px-3 py-2 bg-zinc-900 border border-zinc-700 rounded-lg text-sm text-white font-mono uppercase focus:outline-none focus:border-red-500" />
                    <p className="text-[10px] text-zinc-500 mt-1">When set, only orders that applied this code (affiliate or coupon) get auto-entered. Blank = open to every funded purchase.</p>
                  </div>
                  <button
                    onClick={async () => {
                      if (!createGiveawayForm.slug || !createGiveawayForm.title || !createGiveawayForm.endsAt) {
                        showToast('error', 'Slug, title, and end date required'); return
                      }
                      setCreatingGiveaway(true)
                      try {
                        const res = await fetch('/api/admin/giveaway', {
                          method: 'POST',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({
                            slug: createGiveawayForm.slug,
                            title: createGiveawayForm.title,
                            description: createGiveawayForm.description || undefined,
                            prizeLabel: createGiveawayForm.prizeLabel || undefined,
                            heroImageUrl: createGiveawayForm.heroImageUrl || undefined,
                            videoUrl: createGiveawayForm.videoUrl || undefined,
                            requiredPromoCode: createGiveawayForm.requiredPromoCode || undefined,
                            endsAt: new Date(createGiveawayForm.endsAt).toISOString(),
                          }),
                        })
                        const data = await res.json()
                        if (res.ok) {
                          showToast('success', `Created ${data.giveaway.slug}`)
                          setCreateGiveawayForm({ slug: '', title: '', description: '', prizeLabel: '', heroImageUrl: '', videoUrl: '', requiredPromoCode: '', endsAt: '' })
                          await fetchGiveawayList()
                        } else {
                          showToast('error', data.error || 'Create failed')
                        }
                      } catch (err: any) {
                        showToast('error', err.message || 'Network error')
                      } finally {
                        setCreatingGiveaway(false)
                      }
                    }}
                    disabled={creatingGiveaway}
                    className="w-full py-2.5 bg-red-600 hover:bg-red-700 text-white text-sm font-medium rounded-lg transition-colors disabled:opacity-40"
                  >
                    {creatingGiveaway ? 'Creating…' : 'Create giveaway'}
                  </button>
                </div>
              </div>

              { }
              {giveawayMonitor && (
                <div className="space-y-4">
                  <SectionTitle>Active giveaway: {giveawayMonitor.giveaway.title}</SectionTitle>

                  { }
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    <div className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl p-4">
                      <div className="text-[10px] uppercase tracking-widest text-zinc-500 font-bold">Total tickets</div>
                      <div className="text-2xl font-black text-white tabular-nums mt-1">{(giveawayMonitor.stats.totalTickets || 0).toLocaleString()}</div>
                    </div>
                    <div className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl p-4">
                      <div className="text-[10px] uppercase tracking-widest text-zinc-500 font-bold">Participants</div>
                      <div className="text-2xl font-black text-white tabular-nums mt-1">{(giveawayMonitor.stats.uniqueParticipants || 0).toLocaleString()}</div>
                    </div>
                    <div className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl p-4">
                      <div className="text-[10px] uppercase tracking-widest text-zinc-500 font-bold">Entries</div>
                      <div className="text-2xl font-black text-white tabular-nums mt-1">{(giveawayMonitor.stats.totalEntries || 0).toLocaleString()}</div>
                    </div>
                    <div className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl p-4">
                      <div className="text-[10px] uppercase tracking-widest text-zinc-500 font-bold">Voided tickets</div>
                      <div className="text-2xl font-black text-amber-400 tabular-nums mt-1">{(giveawayMonitor.stats.voidedTickets || 0).toLocaleString()}</div>
                    </div>
                  </div>

                  { }
                  <div className="flex flex-wrap gap-3 items-center">
                    <a
                      href={`/admin/giveaway-draw/${giveawayMonitor.giveaway.id}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-gradient-to-r from-red-500 to-red-700 text-white font-bold text-sm shadow-[0_8px_24px_rgba(220,20,60,0.35)] hover:shadow-[0_12px_32px_rgba(220,20,60,0.45)] hover:scale-105 transition-all"
                    >
                      Open Live Draw (new tab)
                      <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" /></svg>
                    </a>
                    <a href={`/giveaway`} target="_blank" rel="noopener noreferrer" className="px-3 py-2 rounded-md text-xs font-medium bg-zinc-800/80 text-zinc-300 hover:bg-zinc-700 border border-zinc-700/60">
                      View public landing →
                    </a>
                    <button
                      onClick={async () => {
                        const code = giveawayMonitor.giveaway.requiredPromoCode || prompt('Promo code to sync (case-insensitive):', 'CARMEET') || ''
                        if (!code.trim()) return
                        if (!confirm(`Sync pool to "${code}":\n\n  • Insert entries for every completed order with this code\n  • VOID active entries whose order did NOT use this code\n\nIdempotent. Continue?`)) return
                        try {
                          const res = await fetch(`/api/admin/giveaway/${giveawayMonitor.giveaway.id}/backfill`, {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ code: code.trim() }),
                          })
                          const data = await res.json()
                          if (res.ok) {
                            showToast('success', `Synced — inserted ${data.inserted}, voided ${data.voided}, skipped ${data.skipped}`)
                            await fetchGiveawayList()
                          } else {
                            showToast('error', data.error || 'Sync failed')
                          }
                        } catch (err: any) {
                          showToast('error', err.message || 'Sync error')
                        }
                      }}
                      className="px-3 py-2 rounded-md text-xs font-medium bg-amber-500/15 text-amber-300 hover:bg-amber-500/25 border border-amber-500/30"
                    >
                      Sync pool to {giveawayMonitor.giveaway.requiredPromoCode ? giveawayMonitor.giveaway.requiredPromoCode : 'code'} →
                    </button>
                    <span className="text-xs text-zinc-500">
                      Status: <span className="font-mono text-zinc-300">{giveawayMonitor.giveaway.status}</span> · Ends: <span className="font-mono text-zinc-300">{new Date(giveawayMonitor.giveaway.endsAt).toLocaleString()}</span>
                      {giveawayMonitor.giveaway.requiredPromoCode && <> · Code-gated: <span className="font-mono text-amber-300">{giveawayMonitor.giveaway.requiredPromoCode}</span></>}
                    </span>
                  </div>

                  {giveawayMonitor.giveaway.winnerUserId && (
                    <div className="bg-emerald-500/10 border border-emerald-500/30 rounded-xl p-4 text-sm">
                      <div className="font-bold text-emerald-300 mb-1">Winner drawn</div>
                      <div className="text-emerald-200">User ID: <span className="font-mono">{giveawayMonitor.giveaway.winnerUserId}</span></div>
                      <div className="text-emerald-200 text-xs mt-1">Hash: <span className="font-mono">{giveawayMonitor.giveaway.drawSeedHash?.slice(0, 32)}…</span></div>
                    </div>
                  )}

                  { }
                  {giveawayMonitor.stats.byChannel && giveawayMonitor.stats.byChannel.length > 0 && (
                    <div>
                      <SectionTitle>By channel (UTM campaign)</SectionTitle>
                      <div className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl overflow-x-auto">
                        <table className="w-full text-sm min-w-[500px]">
                          <thead><tr className="border-b border-zinc-700/50">
                            <th className="text-left py-2.5 px-4 text-xs font-medium uppercase tracking-wider text-zinc-500">Campaign</th>
                            <th className="text-right py-2.5 px-4 text-xs font-medium uppercase tracking-wider text-zinc-500">Participants</th>
                            <th className="text-right py-2.5 px-4 text-xs font-medium uppercase tracking-wider text-zinc-500">Tickets</th>
                          </tr></thead>
                          <tbody>
                            {giveawayMonitor.stats.byChannel.map((ch: any, i: number) => (
                              <tr key={i} className="border-b border-zinc-800/50 last:border-0">
                                <td className="py-2.5 px-4 font-mono text-xs text-zinc-300">{ch.utmCampaign || <span className="text-zinc-500">(direct / no campaign)</span>}</td>
                                <td className="py-2.5 px-4 text-right text-zinc-300 tabular-nums">{ch.participants.toLocaleString()}</td>
                                <td className="py-2.5 px-4 text-right text-zinc-300 tabular-nums font-bold">{ch.tickets.toLocaleString()}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}

                  {

 }
                  {giveawayMonitor.recent && giveawayMonitor.recent.length > 0 && (
                    <div>
                      <SectionTitle>Recent entries (last {giveawayMonitor.recent.length})</SectionTitle>
                      <div className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl overflow-x-auto">
                        <table className="w-full text-sm min-w-[900px]">
                          <thead><tr className="border-b border-zinc-700/50">
                            <th className="text-left py-2.5 px-4 text-xs font-medium uppercase tracking-wider text-zinc-500">When</th>
                            <th className="text-left py-2.5 px-4 text-xs font-medium uppercase tracking-wider text-zinc-500">User</th>
                            <th className="text-left py-2.5 px-4 text-xs font-medium uppercase tracking-wider text-zinc-500">Email</th>
                            <th className="text-left py-2.5 px-4 text-xs font-medium uppercase tracking-wider text-zinc-500">Order</th>
                            <th className="text-right py-2.5 px-4 text-xs font-medium uppercase tracking-wider text-zinc-500">Spent</th>
                            <th className="text-right py-2.5 px-4 text-xs font-medium uppercase tracking-wider text-zinc-500">Tickets</th>
                            <th className="text-left py-2.5 px-4 text-xs font-medium uppercase tracking-wider text-zinc-500">Status</th>
                          </tr></thead>
                          <tbody>
                            {giveawayMonitor.recent.map((r: any) => (
                              <tr key={r.entryId} className="border-b border-zinc-800/50 last:border-0 hover:bg-zinc-800/30 transition-colors">
                                <td className="py-2.5 px-4 text-xs text-zinc-400 whitespace-nowrap">{new Date(r.createdAt).toLocaleString()}</td>
                                <td className="py-2.5 px-4 text-sm text-white font-medium">{r.name || '—'} {r.surname || ''}</td>
                                <td className="py-2.5 px-4 text-xs text-zinc-400 font-mono truncate max-w-[200px]" title={r.email}>{r.email}</td>
                                <td className="py-2.5 px-4 text-xs text-zinc-400 font-mono truncate max-w-[180px]" title={r.orderId || ''}>{(r.productId || r.orderId || '—').toString().slice(0, 24)}</td>
                                <td className="py-2.5 px-4 text-right text-zinc-300 tabular-nums font-mono">${(r.amountDollars || 0).toLocaleString()}</td>
                                <td className="py-2.5 px-4 text-right text-emerald-400 tabular-nums font-bold">{(r.ticketCount || 0).toLocaleString()}</td>
                                <td className="py-2.5 px-4 text-xs">
                                  <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider border ${r.status === 'active' ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30' : 'bg-amber-500/15 text-amber-300 border-amber-500/30'}`}>{r.status}</span>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      <p className="text-[10px] text-zinc-500 mt-2">Each row stitches user → payment → order. Voided rows = refund/chargeback clawback.</p>
                    </div>
                  )}

                  { }
                  <div>
                    <SectionTitle>Participants ({giveawayMonitor.participants.length})</SectionTitle>
                    <div className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl overflow-x-auto">
                      <table className="w-full text-sm min-w-[700px]">
                        <thead><tr className="border-b border-zinc-700/50">
                          <th className="text-left py-2.5 px-4 text-xs font-medium uppercase tracking-wider text-zinc-500">#</th>
                          <th className="text-left py-2.5 px-4 text-xs font-medium uppercase tracking-wider text-zinc-500">User</th>
                          <th className="text-left py-2.5 px-4 text-xs font-medium uppercase tracking-wider text-zinc-500">Email</th>
                          <th className="text-right py-2.5 px-4 text-xs font-medium uppercase tracking-wider text-zinc-500">Entries</th>
                          <th className="text-right py-2.5 px-4 text-xs font-medium uppercase tracking-wider text-zinc-500">Tickets</th>
                          <th className="text-right py-2.5 px-4 text-xs font-medium uppercase tracking-wider text-zinc-500">Voided</th>
                          <th className="text-right py-2.5 px-4 text-xs font-medium uppercase tracking-wider text-zinc-500">Last entry</th>
                        </tr></thead>
                        <tbody>
                          {giveawayMonitor.participants.length === 0 ? (
                            <tr><td colSpan={7} className="py-8 text-center text-zinc-500 text-xs">No entries yet — first purchase under the active giveaway will populate this.</td></tr>
                          ) : giveawayMonitor.participants.map((p: any, i: number) => (
                            <tr key={p.userId} className="border-b border-zinc-800/50 last:border-0 hover:bg-zinc-800/30 transition-colors">
                              <td className="py-2.5 px-4 font-mono text-xs text-zinc-500">{i + 1}</td>
                              <td className="py-2.5 px-4 text-sm text-white font-medium">{p.name} {p.surname}</td>
                              <td className="py-2.5 px-4 text-xs text-zinc-400 font-mono truncate max-w-[200px]" title={p.email}>{p.email}</td>
                              <td className="py-2.5 px-4 text-right text-zinc-300 tabular-nums">{p.entries}</td>
                              <td className="py-2.5 px-4 text-right text-emerald-400 tabular-nums font-bold">{p.tickets.toLocaleString()}</td>
                              <td className="py-2.5 px-4 text-right text-amber-400 tabular-nums">{p.voidedTickets > 0 ? p.voidedTickets.toLocaleString() : <span className="text-zinc-600">—</span>}</td>
                              <td className="py-2.5 px-4 text-right text-xs text-zinc-500">{new Date(p.lastEntryAt).toLocaleDateString()}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
              )}

              {giveawayList.length > 1 && (
                <div className="max-w-3xl">
                  <SectionTitle>All giveaways</SectionTitle>
                  <div className="space-y-1.5">
                    {giveawayList.map((g: any) => (
                      <div key={g.id} className="flex items-center justify-between bg-zinc-800/30 border border-zinc-700/50 rounded-md px-3 py-2 text-sm">
                        <div className="flex items-center gap-3">
                          <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider border ${g.status === 'active' ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30' : g.status === 'ended' ? 'bg-zinc-700/50 text-zinc-400 border-zinc-600/50' : 'bg-amber-500/15 text-amber-300 border-amber-500/30'}`}>{g.status}</span>
                          <span className="font-medium text-white">{g.title}</span>
                          <span className="font-mono text-xs text-zinc-500">{g.slug}</span>
                        </div>
                        <div className="flex items-center gap-3">
                          <span className="text-xs text-zinc-500">Ends {new Date(g.endsAt).toLocaleDateString()}</span>
                          <a href={`/admin/giveaway-draw/${g.id}`} target="_blank" rel="noopener noreferrer" className="text-xs font-medium text-red-400 hover:text-red-300">Live draw →</a>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          { }
          {tab === 'tools' && (
            <div className="space-y-6">
              {
 }
              <a
                href="/admin/agreements"
                target="_blank"
                rel="noreferrer"
                className="block rounded-xl border border-sky-500/40 bg-gradient-to-r from-sky-500/15 to-emerald-500/15 p-4 hover:from-sky-500/25 hover:to-emerald-500/25 transition-colors"
              >
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="text-xs font-bold uppercase tracking-widest text-sky-300 mb-0.5">Legal</div>
                    <div className="text-sm font-semibold text-white">Signed Agreements →</div>
                    <div className="text-xs text-zinc-400 mt-0.5">Every signed Funded Account Agreement (waiver) — counts, who signed, and a stamped-PDF download per record.</div>
                  </div>
                  <span className="text-2xl">📝</span>
                </div>
              </a>

              { }
              <div className="max-w-lg">
                <SectionTitle>Grant Account</SectionTitle>
                <form onSubmit={handleGrantAccount} className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl p-6 space-y-5">
                  <div>
                    <label className="block text-xs font-medium text-zinc-400 mb-1.5">User Email</label>
                    <input type="email" required value={grantForm.email} onChange={e => setGrantForm({ ...grantForm, email: e.target.value })}
                      className="w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-red-500" placeholder="user@example.com" />
                    <p className="text-[10px] text-zinc-600 mt-1">User must already be registered.</p>
                  </div>
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-medium text-zinc-400 mb-1.5">Account Size</label>
                      <select value={grantForm.accountSize} onChange={e => setGrantForm({ ...grantForm, accountSize: parseInt(e.target.value) })}
                        className="w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-sm text-white focus:outline-none focus:border-red-500">
                        <option value={25000}>$25,000</option>
                        <option value={50000}>$50,000</option>
                        <option value={100000}>$100,000</option>
                        <option value={150000}>$150,000</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-zinc-400 mb-1.5">Account Type</label>
                      <select value={grantForm.accountType} onChange={e => setGrantForm({ ...grantForm, accountType: e.target.value })}
                        className="w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-sm text-white focus:outline-none focus:border-red-500">
                        <option value="evaluation">Evaluation</option>
                        <option value="funded">Funded</option>
                      </select>
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-zinc-400 mb-1.5">Billing Style</label>
                    <div className="flex gap-1">
                      {(['standard', 'activation', 'instant'] as const).map(s => (
                        <button key={s} type="button" onClick={() => setGrantForm({ ...grantForm, billingStyle: s })}
                          className={`flex-1 py-1.5 rounded-lg text-xs font-medium transition-colors ${grantForm.billingStyle === s ? 'bg-red-600 text-white' : 'bg-zinc-800 text-zinc-400 hover:text-white border border-zinc-700'}`}>
                          {s === 'standard' ? 'Standard' : s === 'activation' ? 'Activation' : 'Instant'}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-zinc-400 mb-1.5">Platform / Provider</label>
                    <div className="flex gap-1">
                      {(['volumetrica', 'wealthcharts'] as const).map(pv => (
                        <button key={pv} type="button" onClick={() => setGrantForm({ ...grantForm, provider: pv })}
                          className={`flex-1 py-1.5 rounded-lg text-xs font-medium transition-colors ${grantForm.provider === pv ? 'bg-red-600 text-white' : 'bg-zinc-800 text-zinc-400 hover:text-white border border-zinc-700'}`}>
                          {pv === 'volumetrica' ? 'DeepCharts' : 'WealthCharts'}
                        </button>
                      ))}
                    </div>
                    <p className="text-[10px] text-zinc-600 mt-1">
                      {grantForm.provider === 'wealthcharts'
                        ? 'Grants synchronously on WealthCharts (REST). Credentials email sent on success.'
                        : 'Grants on DeepCharts / Volumetrica (the default platform).'}
                    </p>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-zinc-400 mb-1.5">Account Style</label>
                    <div className="flex gap-1">
                      {(['track', 'street'] as const).map(st => (
                        <button key={st} type="button" onClick={() => setGrantForm({ ...grantForm, accountStyle: st })}
                          className={`flex-1 py-1.5 rounded-lg text-xs font-medium transition-colors ${grantForm.accountStyle === st ? 'bg-red-600 text-white' : 'bg-zinc-800 text-zinc-400 hover:text-white border border-zinc-700'}`}>
                          {st === 'track'
                            ? STYLE_BRAND_LABEL.gas
                            : (grantForm.billingStyle === 'instant' ? STYLE_BRAND_LABEL.diesel : STYLE_BRAND_LABEL.electric)}
                        </button>
                      ))}
                    </div>
                    <p className="text-[10px] text-zinc-600 mt-1">
                      {grantForm.accountStyle === 'track'
                        ? STYLE_BRAND_TAGLINE.gas
                        : (grantForm.billingStyle === 'instant' ? STYLE_BRAND_TAGLINE.diesel : STYLE_BRAND_TAGLINE.electric)}
                    </p>
                  </div>
                  <div className="bg-zinc-900/50 rounded-lg p-4 space-y-2 text-xs">
                    <div className="flex justify-between"><span className="text-zinc-500">Style</span><span className="text-white font-mono">{grantForm.accountStyle === 'track' ? STYLE_BRAND_LABEL.gas : (grantForm.billingStyle === 'instant' ? STYLE_BRAND_LABEL.diesel : STYLE_BRAND_LABEL.electric)}</span></div>
                    <div className="flex justify-between"><span className="text-zinc-500">Size</span><span className="text-white font-mono">${grantForm.accountSize.toLocaleString()}</span></div>
                    <div className="flex justify-between"><span className="text-zinc-500">Profit Target</span><span className="text-emerald-400 font-mono">${grantForm.accountSize === 25000 ? '1,375' : grantForm.accountSize === 50000 ? '2,750' : grantForm.accountSize === 100000 ? '5,500' : '8,250'}</span></div>
                    <div className="flex justify-between"><span className="text-zinc-500">Max Drawdown</span><span className="text-red-400 font-mono">${grantForm.accountSize === 25000 ? '1,000' : grantForm.accountSize === 50000 ? '2,000' : grantForm.accountSize === 100000 ? '3,500' : '5,000'}</span></div>
                  </div>
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-medium text-zinc-400 mb-1.5">Grant PIN</label>
                      <input type="password" autoComplete="new-password" value={grantForm.grantPin} onChange={e => { touchGrantPin(); setGrantForm({ ...grantForm, grantPin: e.target.value }) }}
                        className="w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-red-500" placeholder="Grant PIN (if enabled)" />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-zinc-400 mb-1.5">Reason <span className="text-zinc-600">(audit log)</span></label>
                      <input type="text" value={grantForm.reason} onChange={e => { touchGrantPin(); setGrantForm({ ...grantForm, reason: e.target.value }) }}
                        className="w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-red-500" placeholder="e.g. marketing comp for X" />
                    </div>
                  </div>
                  {

 }
                  <label className="flex items-center gap-2 mb-2 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={grantForm.isMarketing}
                      onChange={e => setGrantForm({ ...grantForm, isMarketing: e.target.checked })}
                      className="w-4 h-4 accent-sky-600"
                    />
                    <span className="text-xs text-zinc-300">Marketing / owner account <span className="text-zinc-500">(internal tag — not a real customer)</span></span>
                  </label>
                  <button type="submit" disabled={granting} className="w-full py-2.5 bg-red-600 hover:bg-red-700 text-white text-sm font-medium rounded-lg transition-colors disabled:opacity-40">
                    {granting ? 'Granting...' : `Grant ${grantForm.accountType === 'funded' ? 'Funded' : 'Evaluation'} Account`}
                  </button>
                </form>
              </div>

              {

 }
              <div className="max-w-4xl">
                <SectionTitle>Comp Rejected Traders</SectionTitle>
                <div className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl p-6 space-y-4">
                  <p className="text-xs text-zinc-500 leading-relaxed">
                    Traders rejected for &lt;8 trading days in the past 14 days. Each unique trader gets one free $50K evaluation
                    + a goodwill email (&ldquo;tightened submission flow — here&apos;s a free eval&rdquo;). Idempotent: re-running skips
                    anyone already comped (marker stored in <span className="font-mono">admin_notes</span>).
                  </p>

                  <div className="flex gap-2">
                    <button
                      type="button"
                      disabled={compRejLoading}
                      onClick={async () => {
                        setCompRejLoading(true)
                        setCompRejResults(null)
                        try {
                          const res = await fetch('/api/admin/payouts/comp-rejected-traders')
                          const data = await res.json()
                          if (!res.ok) {
                            showToast('error', data?.error || 'Failed to load')
                          } else {
                            setCompRejData(data)

                            const sel: Record<string, boolean> = {}
                            for (const g of data.groups) {
                              if (!g.alreadyComped) sel[g.email] = true
                            }
                            setCompRejSelected(sel)
                          }
                        } catch (err: any) {
                          showToast('error', err?.message || 'Network error')
                        } finally {
                          setCompRejLoading(false)
                        }
                      }}
                      className="px-4 py-2 bg-zinc-700 hover:bg-zinc-600 text-white text-sm font-medium rounded-lg transition-colors disabled:opacity-40"
                    >
                      {compRejLoading ? 'Loading...' : compRejData ? 'Refresh List' : 'Load Affected Traders'}
                    </button>

                    {compRejData && compRejData.pendingComp > 0 && (
                      <button
                        type="button"
                        disabled={compRejExecuting}
                        onClick={async () => {
                          const selectedEmails = Object.entries(compRejSelected).filter(([, v]) => v).map(([k]) => k)
                          if (selectedEmails.length === 0) {
                            showToast('error', 'Select at least one trader to comp')
                            return
                          }
                          const confirmed = window.confirm(
                            `Comp ${selectedEmails.length} trader${selectedEmails.length === 1 ? '' : 's'} with a free $50K evaluation + send goodwill email?\n\nThis cannot be reversed. Vol account provisioning fires immediately for users with complete profiles.`,
                          )
                          if (!confirmed) return
                          setCompRejExecuting(true)
                          setCompRejResults(null)
                          try {
                            const res = await fetch('/api/admin/payouts/comp-rejected-traders', {
                              method: 'POST',
                              headers: { 'Content-Type': 'application/json' },
                              body: JSON.stringify({ emails: selectedEmails }),
                            })
                            const data = await res.json()
                            if (!res.ok) {
                              showToast('error', data?.error || 'Comp failed')
                            } else {
                              setCompRejResults(data)
                              showToast('success', `Comped ${data.comped} trader${data.comped === 1 ? '' : 's'}.${data.grantFailed ? ` ${data.grantFailed} grant failure(s).` : ''}${data.emailFailed ? ` ${data.emailFailed} email failure(s).` : ''}`)

                              const fresh = await fetch('/api/admin/payouts/comp-rejected-traders').then(r => r.json())
                              setCompRejData(fresh)
                              setCompRejSelected({})
                            }
                          } catch (err: any) {
                            showToast('error', err?.message || 'Network error')
                          } finally {
                            setCompRejExecuting(false)
                          }
                        }}
                        className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white text-sm font-medium rounded-lg transition-colors disabled:opacity-40"
                      >
                        {compRejExecuting ? 'Comping...' : `Comp ${Object.values(compRejSelected).filter(Boolean).length} Selected`}
                      </button>
                    )}
                  </div>

                  {compRejData && (
                    <div className="bg-zinc-900/50 rounded-lg p-4 space-y-3 text-xs">
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                        <div>
                          <div className="text-zinc-500">Rejected payouts (14d)</div>
                          <div className="text-white font-mono text-lg">{compRejData.totalRejections}</div>
                        </div>
                        <div>
                          <div className="text-zinc-500">Unique traders</div>
                          <div className="text-white font-mono text-lg">{compRejData.uniqueUsers}</div>
                        </div>
                        <div>
                          <div className="text-zinc-500">Pending comp</div>
                          <div className="text-red-400 font-mono text-lg">{compRejData.pendingComp}</div>
                        </div>
                        <div>
                          <div className="text-zinc-500">Already comped</div>
                          <div className="text-emerald-400 font-mono text-lg">{compRejData.alreadyComped}</div>
                        </div>
                      </div>
                    </div>
                  )}

                  {compRejData && compRejData.groups.length > 0 && (
                    <div className="overflow-x-auto border border-zinc-800 rounded-lg">
                      <table className="w-full text-xs">
                        <thead className="bg-zinc-900/50 text-zinc-400">
                          <tr>
                            <th className="px-3 py-2 text-left w-8"></th>
                            <th className="px-3 py-2 text-left">Email</th>
                            <th className="px-3 py-2 text-left">Name</th>
                            <th className="px-3 py-2 text-center">Rejected</th>
                            <th className="px-3 py-2 text-center">Latest TD/WD</th>
                            <th className="px-3 py-2 text-center">Latest amount</th>
                            <th className="px-3 py-2 text-center">Status</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-zinc-800">
                          {compRejData.groups.map(g => {
                            const latest = g.payouts[0]
                            const disabled = g.alreadyComped
                            return (
                              <tr key={g.email} className={disabled ? 'opacity-50' : ''}>
                                <td className="px-3 py-2">
                                  <input
                                    type="checkbox"
                                    disabled={disabled}
                                    checked={!!compRejSelected[g.email]}
                                    onChange={e => setCompRejSelected({ ...compRejSelected, [g.email]: e.target.checked })}
                                    className="rounded"
                                  />
                                </td>
                                <td className="px-3 py-2 font-mono text-zinc-300">{g.email}</td>
                                <td className="px-3 py-2 text-zinc-300">{[g.name, g.surname].filter(Boolean).join(' ') || <span className="text-zinc-600">(passwordless)</span>}</td>
                                <td className="px-3 py-2 text-center font-mono text-zinc-300">{g.payoutCount}</td>
                                <td className="px-3 py-2 text-center font-mono text-zinc-400">{latest.tradingDays}/{latest.winningDays}</td>
                                <td className="px-3 py-2 text-center font-mono text-zinc-400">${latest.amount.toLocaleString()}</td>
                                <td className="px-3 py-2 text-center">
                                  {g.alreadyComped
                                    ? <span className="px-2 py-0.5 bg-emerald-900/40 text-emerald-400 rounded text-[10px] font-medium">COMPED</span>
                                    : <span className="px-2 py-0.5 bg-red-900/40 text-red-400 rounded text-[10px] font-medium">PENDING</span>}
                                </td>
                              </tr>
                            )
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {compRejData && compRejData.groups.length === 0 && (
                    <div className="bg-zinc-900/30 border border-zinc-800 rounded-lg p-4 text-center text-xs text-zinc-500">
                      No rejected payouts in the 14-day window.
                    </div>
                  )}

                  {compRejResults && (
                    <div className="bg-zinc-900/50 rounded-lg p-4 space-y-2 text-xs">
                      <div className="text-zinc-300 font-medium">Last run results:</div>
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                        <div><span className="text-zinc-500">Processed:</span> <span className="font-mono text-white">{compRejResults.processed}</span></div>
                        <div><span className="text-zinc-500">Comped:</span> <span className="font-mono text-emerald-400">{compRejResults.comped}</span></div>
                        <div><span className="text-zinc-500">Already comped:</span> <span className="font-mono text-zinc-400">{compRejResults.alreadyComped}</span></div>
                        <div><span className="text-zinc-500">Grant failed:</span> <span className="font-mono text-red-400">{compRejResults.grantFailed}</span></div>
                      </div>
                      {Array.isArray(compRejResults.results) && compRejResults.results.some((r: any) => !r.ok) && (
                        <div className="mt-2 pt-2 border-t border-zinc-800">
                          <div className="text-red-400 font-medium mb-1">Failures:</div>
                          <ul className="space-y-1 text-zinc-400">
                            {compRejResults.results.filter((r: any) => !r.ok).map((r: any) => (
                              <li key={r.email} className="font-mono text-[11px]">
                                {r.email} → {r.status}{r.detail ? ` (${r.detail})` : ''}
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>

              <div className="max-w-2xl">
                <SectionTitle>Resend Volumetrica Credentials</SectionTitle>
                <div className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl p-6 space-y-4">
                  <p className="text-xs text-zinc-500">
                    Emails the user their <strong>original</strong> Volumetrica password as it
                    was first issued — no rotation. Use this when a trader reports they lost their
                    welcome email and need their credentials resent. If we don&apos;t have the
                    original password cached, use the per-user <em>Reset Pass</em> button in
                    the Users tab instead (that one rotates).
                  </p>
                  <div>
                    <label className="block text-xs font-medium text-zinc-400 mb-1.5">User email</label>
                    <input
                      type="email"
                      value={resendCredsEmail}
                      onChange={e => setResendCredsEmail(e.target.value)}
                      placeholder="trader@example.com"
                      className="w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-sm text-white focus:outline-none focus:border-red-500"
                    />
                  </div>
                  <button
                    onClick={async () => {
                      const email = resendCredsEmail.trim().toLowerCase()
                      if (!email) { showToast('error', 'Enter an email address'); return }
                      setResendCredsRunning(true)
                      try {
                        const res = await fetch('/api/admin/users/resend-credentials', {
                          method: 'POST',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({ email }),
                        })
                        const data = await res.json()
                        if (res.ok) {
                          showToast('success', data.message || `Credentials sent to ${email}`)
                          setResendCredsEmail('')
                        } else {
                          showToast('error', data.error || 'Failed to resend credentials')
                        }
                      } catch (err: any) {
                        showToast('error', err.message || 'Failed')
                      } finally {
                        setResendCredsRunning(false)
                      }
                    }}
                    disabled={resendCredsRunning || !resendCredsEmail.trim()}
                    className="w-full py-2.5 bg-red-600 hover:bg-red-700 text-white text-sm font-medium rounded-lg transition-colors disabled:opacity-40"
                  >
                    {resendCredsRunning ? 'Sending...' : 'Resend original credentials'}
                  </button>
                </div>
              </div>

              <div className="max-w-2xl">
                <SectionTitle>Resend Activation Fee Email</SectionTitle>
                <div className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl p-6 space-y-4">
                  <p className="text-xs text-zinc-500">
                    For activation-billing customers stuck after their eval(s) passed
                    — re-sends the &quot;pay your $129 to unlock the funded account&quot;
                    email. Finds every evaluation owned by this user in <code className="text-zinc-300">passed</code>,
                    <code className="text-zinc-300">awaiting_activation</code>, or <code className="text-zinc-300">pending_activation</code>
                    status with <code className="text-zinc-300">billingStyle=activation</code> and fires the email for each.
                    Lazy-creates the activation invoice if missing. Safe to re-run; the email links to <code className="text-zinc-300">/dashboard</code> where they click Activate.
                  </p>
                  <div>
                    <label className="block text-xs font-medium text-zinc-400 mb-1.5">User email</label>
                    <input
                      type="email"
                      value={resendActEmail}
                      onChange={e => setResendActEmail(e.target.value)}
                      placeholder="trader@example.com"
                      className="w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-sm text-white focus:outline-none focus:border-red-500"
                    />
                  </div>
                  <button
                    onClick={async () => {
                      const email = resendActEmail.trim().toLowerCase()
                      if (!email) { showToast('error', 'Enter an email address'); return }
                      setResendActRunning(true)
                      setResendActResult(null)
                      try {
                        const res = await fetch('/api/admin/accounts/resend-activation-email', {
                          method: 'POST',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({ userEmail: email }),
                        })
                        const data = await res.json()
                        if (res.ok) {
                          setResendActResult({ sent: data.sent, total: data.total, results: data.results || [] })
                          showToast('success', `Sent ${data.sent} of ${data.total} activation email(s)`)
                        } else {
                          showToast('error', data.error || 'Failed to resend')
                        }
                      } catch (err: any) {
                        showToast('error', err.message || 'Network error')
                      } finally {
                        setResendActRunning(false)
                      }
                    }}
                    disabled={resendActRunning || !resendActEmail.trim()}
                    className="w-full py-2.5 bg-red-600 hover:bg-red-700 text-white text-sm font-medium rounded-lg transition-colors disabled:opacity-40"
                  >
                    {resendActRunning ? 'Sending...' : 'Resend activation fee email(s)'}
                  </button>
                  {resendActResult && (
                    <div className="bg-zinc-900/50 rounded-lg p-3 space-y-1.5">
                      <div className="text-xs text-zinc-400">
                        {resendActResult.sent} of {resendActResult.total} sent
                      </div>
                      {resendActResult.results.map(r => (
                        <div key={r.accountId} className="flex items-start justify-between gap-2 text-[11px]">
                          <span className="font-mono text-zinc-500 truncate max-w-[180px]" title={r.accountId}>
                            {r.accountId.slice(0, 14)}…
                          </span>
                          <span className={r.ok ? 'text-emerald-400' : 'text-amber-400'}>
                            {r.ok ? '✓' : '✗'} {r.message}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              <div className="max-w-2xl">
                <SectionTitle>Repair Stuck-Upgraded Activation Evals</SectionTitle>
                <div className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl p-6 space-y-4">
                  <p className="text-xs text-zinc-500">
                    For activation-billing customers whose passed evals were wrongly marked
                    <code className="text-zinc-300"> upgraded</code> by the pre-rev-14 auto-activate
                    bug (legacy <code className="text-zinc-300">activation_fee</code> billing-style mismatch)
                    and never charged the $129 fee. This tool finds every
                    <code className="text-zinc-300"> upgraded</code> activation-billing eval and inspects
                    any linked funded counterpart. Ghosts (vol id <code className="text-zinc-300">pending</code>,
                    failed provisioning, or status <code className="text-zinc-300">!= active</code>)
                    are cancelled, and the eval is reverted to
                    <code className="text-zinc-300"> awaiting_activation</code> with a fresh activation-fee email.
                    Healthy-looking funded counterparts are skipped unless you check Force.
                  </p>
                  <div>
                    <label className="block text-xs font-medium text-zinc-400 mb-1.5">User email</label>
                    <input
                      type="email"
                      value={repairStuckEmail}
                      onChange={e => setRepairStuckEmail(e.target.value)}
                      placeholder="trader@example.com"
                      className="w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-sm text-white focus:outline-none focus:border-red-500"
                    />
                  </div>
                  <label className="flex items-start gap-2 text-xs text-zinc-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={repairStuckForce}
                      onChange={e => setRepairStuckForce(e.target.checked)}
                      className="mt-0.5 w-4 h-4 rounded border-zinc-600 bg-zinc-800"
                    />
                    <span>
                      <span className="text-amber-300 font-medium">Force</span> revert even if funded counterpart
                      looks healthy. Only use after manually confirming in Volumetrica that the eval is still in
                      Success / not actually upgraded. Cancels the linked funded record.
                    </span>
                  </label>
                  <button
                    onClick={async () => {
                      const email = repairStuckEmail.trim().toLowerCase()
                      if (!email) { showToast('error', 'Enter an email address'); return }
                      setRepairStuckRunning(true)
                      setRepairStuckResult(null)
                      try {
                        const res = await fetch('/api/admin/accounts/repair-stuck-upgraded', {
                          method: 'POST',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({ userEmail: email, force: repairStuckForce }),
                        })
                        const data = await res.json()
                        if (res.ok) {
                          setRepairStuckResult({ repaired: data.repaired, total: data.total, results: data.results || [] })
                          showToast('success', `Repaired ${data.repaired} of ${data.total}`)
                        } else {
                          showToast('error', data.error || 'Repair failed')
                        }
                      } catch (err: any) {
                        showToast('error', err.message || 'Network error')
                      } finally {
                        setRepairStuckRunning(false)
                      }
                    }}
                    disabled={repairStuckRunning || !repairStuckEmail.trim()}
                    className="w-full py-2.5 bg-red-600 hover:bg-red-700 text-white text-sm font-medium rounded-lg transition-colors disabled:opacity-40"
                  >
                    {repairStuckRunning ? 'Repairing...' : 'Repair stuck-upgraded evals'}
                  </button>
                  {repairStuckResult && (
                    <div className="bg-zinc-900/50 rounded-lg p-3 space-y-1.5">
                      <div className="text-xs text-zinc-400">
                        {repairStuckResult.repaired} of {repairStuckResult.total} repaired
                      </div>
                      {repairStuckResult.results.map(r => (
                        <div key={r.accountId} className="flex items-start justify-between gap-2 text-[11px]">
                          <span className="font-mono text-zinc-500 truncate max-w-[200px]" title={r.accountId}>
                            {r.volHeader || `${r.accountId.slice(0, 14)}…`}
                          </span>
                          <span className={r.ok ? 'text-emerald-400' : 'text-amber-400'}>
                            {r.ok ? '✓' : '✗'} {r.message}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              <div className="max-w-2xl">
                <SectionTitle>Cancel Account</SectionTitle>
                <div className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl p-6 space-y-4">
                  <p className="text-xs text-zinc-500">
                    Soft-delete an account row at the customer's request, or to clean up a spurious
                    creation (e.g. a funded row that appeared without a corresponding eval pass).
                    Sets the local row to <code className="text-zinc-300">status=&apos;cancelled&apos;</code>{' '}
                    with an audit-trail string in <code className="text-zinc-300">provisioning_error</code>{' '}
                    and writes a <code className="text-zinc-300">webhook_logs</code> entry with{' '}
                    <code className="text-zinc-300">source=&apos;admin-cancel-account&apos;</code>.
                    Optionally calls Volumetrica <code className="text-zinc-300">disableAccount</code>{' '}
                    so the customer&apos;s Vol login no longer surfaces it.
                  </p>
                  <div>
                    <label className="block text-xs font-medium text-zinc-400 mb-1.5">Account ID</label>
                    <input
                      type="text"
                      value={cancelAccountId}
                      onChange={e => setCancelAccountId(e.target.value)}
                      placeholder="acc_motc6758_..."
                      className="w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-sm text-white font-mono focus:outline-none focus:border-red-500"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-zinc-400 mb-1.5">Reason (audit trail)</label>
                    <textarea
                      value={cancelReason}
                      onChange={e => setCancelReason(e.target.value)}
                      placeholder="e.g. Spurious creation; no parent eval; customer requested removal."
                      rows={2}
                      className="w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-sm text-white focus:outline-none focus:border-red-500"
                    />
                  </div>
                  <label className="flex items-start gap-2 text-xs text-zinc-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={cancelDisableInVol}
                      onChange={e => setCancelDisableInVol(e.target.checked)}
                      className="mt-0.5 w-4 h-4 rounded border-zinc-600 bg-zinc-800"
                    />
                    <span>
                      Also send one <code className="text-zinc-300">disable</code> request to Volumetrica
                      (recommended — detaches the Vol-side counterpart so the customer&apos;s
                      Vol login no longer shows it).
                    </span>
                  </label>
                  <button
                    onClick={async () => {
                      const id = cancelAccountId.trim()
                      const reason = cancelReason.trim()
                      if (!id) { showToast('error', 'Enter an account ID'); return }
                      if (!reason) { showToast('error', 'Enter a reason for the audit trail'); return }
                      if (!confirm(`Cancel account ${id}?\n\nReason: ${reason}\n\nVol-disable: ${cancelDisableInVol ? 'YES' : 'no'}\n\nThis is a soft-delete — the row stays in the database with status='cancelled'.`)) return
                      setCancelRunning(true)
                      setCancelResult(null)
                      try {
                        const flow = await runAdminAccountCancelFlow({
                          submit: async (force: boolean) => {
                            const response = await fetch(
                              '/api/admin/accounts/cancel',
                              {
                                method: 'POST',
                                headers: {
                                  'Content-Type': 'application/json',
                                },
                                body: JSON.stringify({
                                  accountId: id,
                                  reason,
                                  disableInVol: cancelDisableInVol,
                                  force,
                                }),
                              },
                            )
                            const data = await response.json()
                              .catch(() => ({}))
                            return { ok: response.ok, data }
                          },
                          confirmTradeGuard: (data) => {
                            const detail = typeof data.tradeCount === 'number'
                              ? `${data.tradeCount} trade(s) recorded`
                              : 'trade-history check could not run'
                            const vendorNote = data.vendorAlreadyHandled
                              ? 'The vendor result is already recorded. This confirmation will NOT send another disable request.'
                              : 'If Vol-disable is selected, this confirmation permits the single vendor request.'
                            return confirm(`SAFETY GUARD: this account is an ACTIVE funded account (${detail}).\n\n${vendorNote}\n\nCancelling will stop the customer from trading it.\n\nAre you absolutely sure you want to proceed?`)
                          },
                          confirmVendorAmbiguity: () => {
                            const typed = prompt(
                              `UNKNOWN VENDOR OUTCOME: Volumetrica did not return conclusive success.\n\nCheck account ${id} directly in Volumetrica before continuing. This confirmation will only tombstone the local row; it will NOT send another disable request.\n\nAfter verifying the vendor state, type the exact account ID to confirm:`,
                            )
                            return typed?.trim() === id
                          },
                        })
                        if (flow.kind === 'aborted') {
                          showToast(
                            'error',
                            flow.gate === 'vendor_ambiguous'
                              ? 'Cancel aborted — vendor state was not confirmed'
                              : 'Cancel aborted (safety guard)',
                          )
                          return
                        }
                        if (flow.kind === 'blocked') {
                          showToast(
                            'error',
                            flow.response.data.error
                              || 'Cancel stopped by an unexpected or repeated safety gate',
                          )
                          return
                        }
                        const { ok, data } = flow.response
                        if (ok) {
                          setCancelResult(data)
                          showToast('success', data.already ? 'Already cancelled' : 'Account cancelled')
                          setCancelAccountId('')
                          setCancelReason('')
                        } else {
                          showToast('error', data.error || 'Cancel failed')
                        }
                      } catch (err: any) {
                        showToast('error', err.message || 'Network error')
                      } finally {
                        setCancelRunning(false)
                      }
                    }}
                    disabled={cancelRunning || !cancelAccountId.trim() || !cancelReason.trim()}
                    className="w-full py-2.5 bg-red-600 hover:bg-red-700 text-white text-sm font-medium rounded-lg transition-colors disabled:opacity-40"
                  >
                    {cancelRunning ? 'Cancelling...' : 'Cancel account'}
                  </button>
                  {cancelResult && (
                    <div className="bg-zinc-900/50 rounded-lg p-3 text-[11px] space-y-1">
                      <div className="text-emerald-400">
                        ✓ Account {cancelResult.account?.id?.slice(0, 14)}… status set to <span className="font-mono">{cancelResult.account?.status}</span>
                      </div>
                      {cancelResult.vol?.attempted && (
                        <div className={cancelResult.vol.success ? 'text-emerald-400' : 'text-amber-400'}>
                          Vol disable: {cancelResult.vol.success ? '✓ success' : `✗ ${cancelResult.vol.message || 'failed'}`}
                        </div>
                      )}
                      {cancelResult.already && (
                        <div className="text-zinc-400">Was already cancelled — no change made.</div>
                      )}
                    </div>
                  )}
                </div>
              </div>

              <div className="max-w-3xl">
                <SectionTitle>Purchase Reconciliation</SectionTitle>
                <div className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl p-6 space-y-4">
                  <p className="text-xs text-zinc-500">
                    Scans every paid order in the last N days (Authnet-charged or crypto-verified) and
                    confirms an account was granted and provisioned. Remedies: re-runs order completion
                    for orders missing an account, and resets <code className="text-zinc-300">provisioning_status</code>
                    to <code className="text-zinc-300">pending</code> for accounts stuck at
                    <code className="text-zinc-300"> volumetrica_account_id = &apos;pending&apos;</code>.
                  </p>
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-medium text-zinc-400 mb-1.5">Days Back</label>
                      <input type="number" min={1} max={14} value={purchaseBackfillDays}
                        onChange={e => setPurchaseBackfillDays(Math.min(14, Math.max(1, parseInt(e.target.value) || 1)))}
                        className="w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-sm text-white focus:outline-none focus:border-red-500" />
                    </div>
                    <div className="flex items-end">
                      <label className="flex items-center gap-2 text-sm text-zinc-300 cursor-pointer">
                        <input type="checkbox" checked={purchaseBackfillDryRun}
                          onChange={e => setPurchaseBackfillDryRun(e.target.checked)}
                          className="w-4 h-4 rounded border-zinc-600 bg-zinc-800" />
                        Dry run (preview only, don&apos;t take action)
                      </label>
                    </div>
                  </div>
                  <button
                    onClick={async () => {
                      setPurchaseBackfillRunning(true)
                      setPurchaseBackfillResult(null)
                      try {
                        const res = await fetch('/api/admin/backfill-purchases', {
                          method: 'POST',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({ daysBack: purchaseBackfillDays, dryRun: purchaseBackfillDryRun }),
                        })
                        const data = await res.json()
                        setPurchaseBackfillResult(data)
                        if (res.ok) {
                          const tail = purchaseBackfillDryRun
                            ? `OK ${data.ok} · would fix ${data.wouldFix} · errors ${data.errors}`
                            : `OK ${data.ok} · fixed ${data.fixed} · errors ${data.errors}`
                          showToast('success', `Scanned ${data.scanned} — ${tail}`)
                          if (!purchaseBackfillDryRun) refresh()
                        } else {
                          showToast('error', data.error || 'Scan failed')
                        }
                      } catch (err: any) {
                        showToast('error', err.message)
                      } finally {
                        setPurchaseBackfillRunning(false)
                      }
                    }}
                    disabled={purchaseBackfillRunning}
                    className={`w-full py-2.5 ${purchaseBackfillDryRun ? 'bg-blue-600 hover:bg-blue-700' : 'bg-red-600 hover:bg-red-700'} text-white text-sm font-medium rounded-lg transition-colors disabled:opacity-40`}
                  >
                    {purchaseBackfillRunning
                      ? 'Scanning...'
                      : purchaseBackfillDryRun
                        ? 'Preview Reconciliation (Dry Run)'
                        : 'Run Reconciliation — Grant Missing Accounts'}
                  </button>
                  {purchaseBackfillResult && (
                    <div className="mt-4 bg-zinc-900/50 rounded-lg p-4 max-h-96 overflow-y-auto">
                      <div className="text-xs text-zinc-400 mb-3">
                        Scanned <span className="text-white font-semibold">{purchaseBackfillResult.scanned}</span> ·
                        OK <span className="text-emerald-400 font-semibold">{purchaseBackfillResult.ok}</span> ·
                        {purchaseBackfillResult.dryRun
                          ? <> Would fix <span className="text-amber-300 font-semibold">{purchaseBackfillResult.wouldFix}</span></>
                          : <> Fixed <span className="text-amber-300 font-semibold">{purchaseBackfillResult.fixed}</span></>} ·
                        Errors <span className="text-red-400 font-semibold">{purchaseBackfillResult.errors}</span>
                      </div>
                      <table className="w-full text-xs">
                        <thead>
                          <tr className="text-zinc-500 border-b border-zinc-700/50">
                            <th className="text-left py-1.5 px-2">Email</th>
                            <th className="text-left py-1.5 px-2">Product</th>
                            <th className="text-right py-1.5 px-2">Amount</th>
                            <th className="text-left py-1.5 px-2">Paid via</th>
                            <th className="text-left py-1.5 px-2">Diagnosis</th>
                            <th className="text-left py-1.5 px-2">Action</th>
                            <th className="text-left py-1.5 px-2">Note</th>
                          </tr>
                        </thead>
                        <tbody>
                          {(purchaseBackfillResult.report || []).map((r: any) => (
                            <tr key={r.orderId} className="border-b border-zinc-800/50">
                              <td className="py-1.5 px-2 text-zinc-300 truncate max-w-[180px]" title={r.userEmail}>{r.userEmail}</td>
                              <td className="py-1.5 px-2 font-mono text-zinc-400 text-[10px] truncate max-w-[160px]" title={r.productId}>{r.productId}</td>
                              <td className="py-1.5 px-2 text-right font-mono text-zinc-400">${r.amountUsd?.toFixed(2)}</td>
                              <td className="py-1.5 px-2 text-zinc-400">{r.paymentMethod}{r.authnetTransId ? ` · ${String(r.authnetTransId).slice(0, 8)}` : ''}</td>
                              <td className="py-1.5 px-2">
                                <span className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${
                                  r.diagnosis === 'OK' ? 'bg-emerald-600/30 text-emerald-300' :
                                  r.diagnosis === 'ERROR' ? 'bg-red-600/30 text-red-300' :
                                  'bg-amber-600/30 text-amber-300'
                                }`}>{r.diagnosis.replace(/_/g, ' ')}</span>
                              </td>
                              <td className="py-1.5 px-2 text-zinc-400 text-[10px]">{r.action.replace(/_/g, ' ')}</td>
                              <td className="py-1.5 px-2 text-zinc-500 text-[11px] truncate max-w-[220px]" title={r.message}>{r.message || '—'}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </div>

              <div className="max-w-2xl">
                <SectionTitle>Backfill Missed Passes</SectionTitle>
                <div className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl p-6 space-y-4">
                  <p className="text-xs text-zinc-500">
                    Scans recent evaluations for accounts that hit their profit target + winning days but weren&apos;t auto-upgraded.
                    For each one, marks as passed and grants a funded account (standard/instant) or creates activation invoice.
                    Skips accounts that already have a funded account.
                  </p>
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-medium text-zinc-400 mb-1.5">Days Back</label>
                      <input type="number" min={1} max={90} value={backfillDaysBack} onChange={e => setBackfillDaysBack(Math.min(90, Math.max(1, parseInt(e.target.value) || 14)))}
                        className="w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-sm text-white focus:outline-none focus:border-red-500" />
                    </div>
                    <div className="flex items-end">
                      <label className="flex items-center gap-2 text-sm text-zinc-300 cursor-pointer">
                        <input type="checkbox" checked={backfillDryRun} onChange={e => setBackfillDryRun(e.target.checked)}
                          className="w-4 h-4 rounded border-zinc-600 bg-zinc-800" />
                        Dry run (preview only, don&apos;t take action)
                      </label>
                    </div>
                  </div>
                  <button
                    onClick={async () => {
                      setBackfillRunning(true)
                      setBackfillResult(null)
                      try {
                        const res = await fetch('/api/admin/backfill-passes', {
                          method: 'POST',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({ daysBack: backfillDaysBack, dryRun: backfillDryRun }),
                        })
                        const data = await res.json()
                        setBackfillResult(data)
                        if (res.ok) {
                          showToast('success', `Scanned ${data.scanned} — ${backfillDryRun ? 'would grant' : 'granted'} ${data.granted}, skipped ${data.skipped}, errors ${data.errors}`)
                          if (!backfillDryRun) refresh()
                        } else {
                          showToast('error', data.error || 'Backfill failed')
                        }
                      } catch (err: any) {
                        showToast('error', err.message)
                      } finally {
                        setBackfillRunning(false)
                      }
                    }}
                    disabled={backfillRunning}
                    className={`w-full py-2.5 ${backfillDryRun ? 'bg-blue-600 hover:bg-blue-700' : 'bg-red-600 hover:bg-red-700'} text-white text-sm font-medium rounded-lg transition-colors disabled:opacity-40`}
                  >
                    {backfillRunning ? 'Scanning...' : backfillDryRun ? 'Preview Backfill (Dry Run)' : 'Run Backfill — Grant Funded Accounts'}
                  </button>
                  {backfillResult && (
                    <div className="mt-4 bg-zinc-900/50 rounded-lg p-4 max-h-96 overflow-y-auto">
                      <div className="text-xs text-zinc-400 mb-3">
                        Scanned <span className="text-white font-semibold">{backfillResult.scanned}</span> ·
                        Granted <span className="text-emerald-400 font-semibold">{backfillResult.granted}</span> ·
                        Skipped <span className="text-zinc-300 font-semibold">{backfillResult.skipped}</span> ·
                        Errors <span className="text-red-400 font-semibold">{backfillResult.errors}</span>
                      </div>
                      <table className="w-full text-xs">
                        <thead>
                          <tr className="text-zinc-500 border-b border-zinc-700/50">
                            <th className="text-left py-1.5 px-2">Vol ID</th>
                            <th className="text-right py-1.5 px-2">Size</th>
                            <th className="text-right py-1.5 px-2">P&L</th>
                            <th className="text-right py-1.5 px-2">Win Days</th>
                            <th className="text-left py-1.5 px-2">Action</th>
                            <th className="text-left py-1.5 px-2">Note</th>
                          </tr>
                        </thead>
                        <tbody>
                          {(backfillResult.report || []).map((r: any) => (
                            <tr key={r.accountId} className="border-b border-zinc-800/50">
                              <td className="py-1.5 px-2 font-mono text-zinc-300">{(r.volumetricaAccountId || '').slice(0, 8)}</td>
                              <td className="py-1.5 px-2 text-right text-zinc-400">${(r.accountSize / 1000).toFixed(0)}K</td>
                              <td className={`py-1.5 px-2 text-right font-mono ${r.pnl >= r.profitTarget ? 'text-emerald-400' : 'text-zinc-400'}`}>${r.pnl?.toFixed(0)}</td>
                              <td className="py-1.5 px-2 text-right font-mono text-zinc-400">{r.winningDays}</td>
                              <td className="py-1.5 px-2">
                                <span className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${
                                  r.action === 'granted_funded' ? 'bg-emerald-600/30 text-emerald-300' :
                                  r.action === 'error' ? 'bg-red-600/30 text-red-300' :
                                  'bg-zinc-700 text-zinc-400'
                                }`}>{r.action.replace(/_/g, ' ')}</span>
                              </td>
                              <td className="py-1.5 px-2 text-zinc-500 text-[11px]">{r.message || '—'}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </div>

              <div className="max-w-2xl">
                <SectionTitle>Dedupe Duplicate Funded Accounts</SectionTitle>
                <div className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl p-6 space-y-4">
                  <p className="text-xs text-zinc-500">
                    One-shot fix for the race that produced multiple funded accounts from a single passed eval (worst observed: 17).
                    Keeps the <span className="text-zinc-300 font-semibold">oldest</span> funded row per eval, marks the surplus
                    rows <code className="text-zinc-400">status=cancelled</code>, and calls Volumetrica
                    <code className="text-zinc-400">disableAccount(forceClose:true)</code> on the phantoms. Safe to re-run.
                  </p>
                  <div>
                    <label className="block text-xs font-medium text-zinc-400 mb-1.5">Eval account ID (optional — blank scans every duplicated eval)</label>
                    <input
                      type="text"
                      value={dedupeEvalId}
                      onChange={e => setDedupeEvalId(e.target.value)}
                      placeholder="acc_xxxxxxxxxxxxxxx"
                      className="w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-sm text-white font-mono focus:outline-none focus:border-red-500"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <button
                      onClick={async () => {
                        setDedupeRunning(true)
                        setDedupeResult(null)
                        try {
                          const body: any = { dryRun: true }
                          if (dedupeEvalId.trim()) body.evalAccountId = dedupeEvalId.trim()
                          const res = await fetch('/api/admin/dedupe-funded-accounts', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify(body),
                          })
                          const data = await res.json()
                          setDedupeResult(data)
                          if (res.ok) {
                            const surplus = (data.reports || []).reduce((n: number, r: any) => n + r.removed.length, 0)
                            showToast('success', `${data.evalsAffected} eval(s) with dupes — would cancel ${surplus} surplus rows`)
                          } else {
                            showToast('error', data.error || 'Dedupe preview failed')
                          }
                        } catch (err: any) {
                          showToast('error', err.message)
                        } finally {
                          setDedupeRunning(false)
                        }
                      }}
                      disabled={dedupeRunning}
                      className="py-2.5 bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium rounded-lg transition-colors disabled:opacity-40"
                    >
                      {dedupeRunning ? 'Working…' : 'Preview (Dry Run)'}
                    </button>
                    <button
                      onClick={async () => {
                        const target = dedupeEvalId.trim() ? `eval ${dedupeEvalId.trim()}` : 'EVERY duplicated eval'
                        if (!window.confirm(`Cancel surplus funded rows + disable phantom Vol accounts for ${target}? Keeps the oldest funded per eval. Safe to re-run.`)) return
                        setDedupeRunning(true)
                        setDedupeResult(null)
                        try {
                          const body: any = { dryRun: false }
                          if (dedupeEvalId.trim()) body.evalAccountId = dedupeEvalId.trim()
                          const res = await fetch('/api/admin/dedupe-funded-accounts', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify(body),
                          })
                          const data = await res.json()
                          setDedupeResult(data)
                          if (res.ok) {
                            showToast('success', `Cancelled ${data.surplusRowsRemoved} · Disabled ${data.volDisabled} · Deleted ${data.volDeleted || 0} · Already gone ${(data.volDisableAlreadyGone || 0) + (data.volDeleteAlreadyGone || 0)} · Failed ${(data.volDisableFailed || 0) + (data.volDeleteFailed || 0)}`)
                            refresh()
                          } else {
                            showToast('error', data.error || 'Dedupe failed')
                          }
                        } catch (err: any) {
                          showToast('error', err.message)
                        } finally {
                          setDedupeRunning(false)
                        }
                      }}
                      disabled={dedupeRunning}
                      className="py-2.5 bg-red-600 hover:bg-red-700 text-white text-sm font-medium rounded-lg transition-colors disabled:opacity-40"
                    >
                      {dedupeRunning ? 'Cleaning…' : 'Run Dedupe — Cancel Dupes + Disable + DELETE Vol'}
                    </button>
                  </div>
                  {dedupeResult && (
                    <div className="mt-4 bg-zinc-900/50 rounded-lg p-4 max-h-96 overflow-y-auto">
                      <div className="text-xs text-zinc-400 mb-3">
                        Evals with dupes <span className="text-white font-semibold">{dedupeResult.evalsAffected}</span> ·
                        Surplus {dedupeResult.dryRun ? 'to cancel' : 'cancelled'} <span className="text-emerald-400 font-semibold">
                          {dedupeResult.dryRun
                            ? (dedupeResult.reports || []).reduce((n: number, r: any) => n + r.removed.length, 0)
                            : dedupeResult.surplusRowsRemoved}
                        </span> ·
                        Vol disabled <span className="text-emerald-400 font-semibold">{dedupeResult.volDisabled}</span> ·
                        Vol deleted <span className="text-emerald-400 font-semibold">{dedupeResult.volDeleted || 0}</span> ·
                        Already gone <span className="text-zinc-400 font-semibold" title="Vol returned 404 — account was already removed from Volumetrica (prior dedupe run or never registered). This is the desired terminal state, not a failure.">{(dedupeResult.volDisableAlreadyGone || 0) + (dedupeResult.volDeleteAlreadyGone || 0)}</span> ·
                        Vol failures <span className={`font-semibold ${((dedupeResult.volDisableFailed || 0) + (dedupeResult.volDeleteFailed || 0)) > 0 ? 'text-amber-400' : 'text-zinc-500'}`}>{(dedupeResult.volDisableFailed || 0) + (dedupeResult.volDeleteFailed || 0)}</span>
                      </div>
                      {(dedupeResult.reports || []).length > 0 && (
                        <table className="w-full text-xs">
                          <thead>
                            <tr className="text-zinc-500 border-b border-zinc-700/50">
                              <th className="text-left py-1.5 px-2">Eval ID</th>
                              <th className="text-left py-1.5 px-2">Kept Funded</th>
                              <th className="text-right py-1.5 px-2">Surplus</th>
                            </tr>
                          </thead>
                          <tbody>
                            {dedupeResult.reports.map((r: any) => (
                              <tr key={r.evalAccountId} className="border-b border-zinc-800/50">
                                <td className="py-1.5 px-2 font-mono text-zinc-300">{r.evalAccountId}</td>
                                <td className="py-1.5 px-2 font-mono text-zinc-400">{r.kept.id}</td>
                                <td className="py-1.5 px-2 text-right text-red-300 font-semibold">{r.removed.length}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      )}
                    </div>
                  )}
                </div>
              </div>

              <div className="max-w-3xl">
                <SectionTitle>Misorder Audit (find Aaron-Farrell-style cases site-wide)</SectionTitle>
                <div className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl p-6 space-y-4">
                  <p className="text-xs text-zinc-500">
                    Scans every duplicate funded group across the entire user base and flags cases where the
                    <span className="text-zinc-300 font-semibold"> KEPT </span>row is dead (failed/disabled/blown)
                    but a sibling
                    <span className="text-zinc-300 font-semibold"> CANCELLED </span>row had real trading activity.
                    These are the traders the original &quot;oldest wins&quot; dedupe ordering screwed over — their
                    progress is sitting on a disabled account. Read-only; restore is manual per-trader.
                  </p>
                  <button
                    onClick={async () => {
                      setMisorderRunning(true)
                      setMisorderResult(null)
                      try {
                        const res = await fetch('/api/admin/dedupe-misorder-audit')
                        const data = await res.json()
                        setMisorderResult(data)
                        if (!res.ok) { showToast('error', data.error || 'Audit failed'); return }
                        showToast(data.misorderedGroups > 0 ? 'error' : 'success',
                          `${data.misorderedGroups} misordered group(s) found` +
                          (data.misorderedGroups > 0 ? ' — manual restore needed' : ' — all dedupes are clean'))
                      } catch (err: any) {
                        showToast('error', err.message)
                      } finally {
                        setMisorderRunning(false)
                      }
                    }}
                    disabled={misorderRunning}
                    className="w-full py-2.5 bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium rounded-lg transition-colors disabled:opacity-40"
                  >
                    {misorderRunning ? 'Scanning…' : 'Scan for misordered dedupes'}
                  </button>
                  {misorderResult && (
                    <div className="mt-4 bg-zinc-900/50 rounded-lg p-4 max-h-[500px] overflow-y-auto">
                      <div className="text-xs text-zinc-400 mb-3">
                        Misordered groups: <span className={`font-semibold ${misorderResult.misorderedGroups > 0 ? 'text-amber-300' : 'text-emerald-300'}`}>{misorderResult.misorderedGroups}</span>
                      </div>
                      {(misorderResult.reports || []).length > 0 && (
                        <table className="w-full text-[11px]">
                          <thead>
                            <tr className="text-zinc-500 border-b border-zinc-700/50">
                              <th className="text-left py-1 px-2">User</th>
                              <th className="text-left py-1 px-2">Kept (dead)</th>
                              <th className="text-left py-1 px-2">Should-Restore</th>
                              <th className="text-right py-1 px-2">Trades</th>
                              <th className="text-right py-1 px-2">Net P&amp;L</th>
                              <th className="text-left py-1 px-2">Reason</th>
                            </tr>
                          </thead>
                          <tbody>
                            {misorderResult.reports.map((r: any) => (
                              <tr key={r.evalAccountId} className="border-b border-zinc-800/40">
                                <td className="py-1 px-2 text-zinc-300">
                                  {r.userName || '—'}
                                  <div className="text-[10px] text-zinc-500 font-mono">{r.userEmail || r.userId}</div>
                                </td>
                                <td className="py-1 px-2 font-mono text-zinc-300" title={r.keptAccount.volumetricaAccountId || r.keptAccount.id}>
                                  {r.keptAccount.volHeader || r.keptAccount.volumetricaAccountId || r.keptAccount.id}
                                  <div className="text-[10px] text-red-300">{r.keptAccount.status}</div>
                                </td>
                                <td className="py-1 px-2 font-mono text-emerald-300" title={r.liveCancelledAccount.volumetricaAccountId}>
                                  {r.liveCancelledAccount.volHeader || r.liveCancelledAccount.volumetricaAccountId}
                                  <div className="text-[10px] text-zinc-500">{r.liveCancelledAccount.id}</div>
                                </td>
                                <td className="py-1 px-2 text-right font-mono text-zinc-300">{r.liveCancelledAccount.tradeCount}</td>
                                <td className={`py-1 px-2 text-right font-mono ${r.liveCancelledAccount.netPnl > 0 ? 'text-emerald-300' : r.liveCancelledAccount.netPnl < 0 ? 'text-red-300' : 'text-zinc-400'}`}>
                                  ${r.liveCancelledAccount.netPnl.toFixed(0)}
                                </td>
                                <td className="py-1 px-2 text-zinc-500 text-[10px] max-w-[240px]">{r.reason}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      )}
                    </div>
                  )}
                </div>
              </div>

              <div className="max-w-2xl">
                <SectionTitle>Race Forensics (per-trader evidence pack)</SectionTitle>
                <div className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl p-6 space-y-4">
                  <p className="text-xs text-zinc-500">
                    When a trader emails &quot;why was my account disabled?&quot; — paste their email here to get the
                    evidence pack: which funded rows they own, which were duplicates from the auto-activate race,
                    which one was kept (oldest), the seconds-apart creation timestamps, and the trade count on
                    EACH account (so you can tell if they were trading on the kept original or the cancelled phantom).
                  </p>
                  <div>
                    <label className="block text-xs font-medium text-zinc-400 mb-1.5">Trader email</label>
                    <input
                      type="email"
                      value={forensicsEmail}
                      onChange={e => setForensicsEmail(e.target.value)}
                      placeholder="trader@example.com"
                      className="w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-sm text-white focus:outline-none focus:border-red-500"
                    />
                  </div>
                  <button
                    onClick={async () => {
                      if (!forensicsEmail.trim()) { showToast('error', 'Email required'); return }
                      setForensicsRunning(true)
                      setForensicsResult(null)
                      try {
                        const res = await fetch(`/api/admin/dedupe-forensics?email=${encodeURIComponent(forensicsEmail.trim())}`)
                        const data = await res.json()
                        setForensicsResult(data)
                        if (!res.ok) { showToast('error', data.error || 'Lookup failed'); return }
                        showToast('success', `${data.summary.totalFundedRows} funded row(s), ${data.summary.duplicateGroups} duplicate group(s), ${data.summary.cancelledRows} cancelled`)
                      } catch (err: any) {
                        showToast('error', err.message)
                      } finally {
                        setForensicsRunning(false)
                      }
                    }}
                    disabled={forensicsRunning}
                    className="w-full py-2.5 bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium rounded-lg transition-colors disabled:opacity-40"
                  >
                    {forensicsRunning ? 'Looking up…' : 'Pull evidence pack'}
                  </button>
                  {forensicsResult?.user && (
                    <div className="mt-4 bg-zinc-900/50 rounded-lg p-4 space-y-4 max-h-[600px] overflow-y-auto">
                      <div className="text-xs">
                        <span className="text-zinc-500">User</span>{' '}
                        <span className="text-white font-semibold">{forensicsResult.user.name}</span>{' '}
                        <span className="text-zinc-400">({forensicsResult.user.email})</span>{' '}
                        <span className="text-zinc-500 font-mono ml-2">vol_user={forensicsResult.user.volumetricaUserId || '(none)'}</span>
                      </div>
                      <div className="text-xs text-zinc-400">
                        Funded rows total: <span className="text-white font-semibold">{forensicsResult.summary.totalFundedRows}</span> ·
                        Duplicate groups: <span className={`font-semibold ${forensicsResult.summary.duplicateGroups > 0 ? 'text-amber-300' : 'text-zinc-300'}`}>{forensicsResult.summary.duplicateGroups}</span> ·
                        Cancelled rows: <span className="text-red-300 font-semibold">{forensicsResult.summary.cancelledRows}</span>
                      </div>
                      {forensicsResult.groups.map((g: any, gi: number) => (
                        <div key={gi} className={`rounded-lg p-3 border ${g.isDuplicateGroup ? 'border-amber-700/50 bg-amber-900/10' : 'border-zinc-700/50 bg-zinc-900/30'}`}>
                          <div className="text-[11px] mb-2">
                            {g.evalKey ? (
                              <>
                                <span className="text-zinc-500">Eval ID</span>{' '}
                                <span className="font-mono text-zinc-300">{g.evalKey}</span>
                                {g.evalAccount && (
                                  <span className="ml-2 text-zinc-500">
                                    (status=<span className="text-zinc-300">{g.evalAccount.status}</span>,
                                    size=<span className="text-zinc-300">${(g.evalAccount.accountSize / 1000).toFixed(0)}K</span>,
                                    billing=<span className="text-zinc-300">{g.evalAccount.billingStyle}</span>)
                                  </span>
                                )}
                              </>
                            ) : (
                              <span className="text-zinc-400">Standalone (instant-funded, no eval link)</span>
                            )}
                          </div>
                          {g.isDuplicateGroup && g.raceWindowSeconds != null && (
                            <div className="text-[11px] text-amber-300 mb-2">
                              ⚠ Duplicates created <span className="font-semibold">{g.raceWindowSeconds}s</span> apart {g.raceWindowSeconds < 60 ? '(matches race-condition window)' : '(outside typical race window — may be manual)'}
                            </div>
                          )}
                          <table className="w-full text-[11px]">
                            <thead>
                              <tr className="text-zinc-500 border-b border-zinc-700/50">
                                <th className="text-left py-1 px-2">Account #</th>
                                <th className="text-left py-1 px-2">Local ID</th>
                                <th className="text-left py-1 px-2">Status</th>
                                <th className="text-left py-1 px-2">Created</th>
                                <th className="text-right py-1 px-2">Trades</th>
                                <th className="text-right py-1 px-2">Net P&amp;L</th>
                                <th className="text-left py-1 px-2">Notes</th>
                              </tr>
                            </thead>
                            <tbody>
                              {g.accounts.map((a: any, ai: number) => {
                                const isKept = ai === 0 && g.isDuplicateGroup
                                const isCancelled = a.status === 'cancelled'
                                return (
                                  <tr key={a.id} className={`border-b border-zinc-800/40 ${isKept ? 'bg-emerald-900/10' : isCancelled ? 'bg-red-900/10' : ''}`}>
                                    <td className="py-1 px-2 font-mono text-zinc-100 font-semibold" title={a.volumetricaAccountId}>
                                      {a.volHeader || a.volumetricaAccountId}
                                    </td>
                                    <td className="py-1 px-2 font-mono text-zinc-400 text-[10px]">{a.id}</td>
                                    <td className="py-1 px-2">
                                      <span className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${
                                        isKept ? 'bg-emerald-600/30 text-emerald-300' :
                                        isCancelled ? 'bg-red-600/30 text-red-300' :
                                        'bg-zinc-700 text-zinc-300'
                                      }`}>
                                        {isKept ? 'KEPT' : a.status}
                                      </span>
                                    </td>
                                    <td className="py-1 px-2 text-zinc-400">{new Date(a.createdAt).toLocaleString()}</td>
                                    <td className="py-1 px-2 text-right font-mono text-zinc-300">{a.tradeCount}</td>
                                    <td className={`py-1 px-2 text-right font-mono ${a.totalNetPnl > 0 ? 'text-emerald-300' : a.totalNetPnl < 0 ? 'text-red-300' : 'text-zinc-400'}`}>
                                      ${a.totalNetPnl.toFixed(2)}
                                    </td>
                                    <td className="py-1 px-2 text-zinc-500 text-[10px] max-w-[260px] truncate" title={a.provisioningError || ''}>
                                      {a.provisioningError || '—'}
                                    </td>
                                  </tr>
                                )
                              })}
                            </tbody>
                          </table>
                        </div>
                      ))}
                      {forensicsResult.dedupeEvents?.length > 0 && (
                        <div className="mt-3">
                          <div className="text-[11px] text-zinc-500 mb-1">Webhook log events (last 50, related to this trader's evals):</div>
                          <div className="rounded-lg border border-zinc-700/50 max-h-48 overflow-y-auto">
                            <table className="w-full text-[10px]">
                              <thead className="bg-zinc-900/60">
                                <tr className="text-zinc-500">
                                  <th className="text-left py-1 px-2">When</th>
                                  <th className="text-left py-1 px-2">Source</th>
                                  <th className="text-left py-1 px-2">Entity</th>
                                  <th className="text-left py-1 px-2">Payload</th>
                                </tr>
                              </thead>
                              <tbody>
                                {forensicsResult.dedupeEvents.map((ev: any) => (
                                  <tr key={ev.id} className="border-b border-zinc-800/40">
                                    <td className="py-1 px-2 text-zinc-400">{new Date(ev.createdAt).toLocaleString()}</td>
                                    <td className="py-1 px-2 text-zinc-300">{ev.source}</td>
                                    <td className="py-1 px-2 font-mono text-zinc-500">{ev.entityId}</td>
                                    <td className="py-1 px-2 font-mono text-zinc-500 truncate max-w-[280px]" title={JSON.stringify(ev.payload)}>
                                      {ev.payload ? JSON.stringify(ev.payload).slice(0, 80) : '—'}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>

              <div className="max-w-2xl">
                <SectionTitle>Backfill Billing State</SectionTitle>
                <div className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl p-6 space-y-4">
                  <p className="text-xs text-zinc-500">
                    One-shot: recomputes Volumetrica active/expired state for every existing user based on their account set.
                    Sets <code className="text-zinc-400">subscription_expires_at</code> to 1 calendar month after the user&apos;s
                    most recent account purchase (or <code className="text-zinc-400">NULL</code> if they hold a live funded).
                    Safe to re-run. Users already deactivated (<code className="text-zinc-400">volumetrica_deactivated_at</code>)
                    stay deactivated unless they qualify again — in which case we reactivate on Volumetrica.
                  </p>
                  <button
                    onClick={async () => {
                      setBillingBackfillRunning(true)
                      setBillingBackfillResult(null)
                      try {
                        const res = await fetch('/api/admin/backfill-billing-state', { method: 'POST' })
                        const data = await res.json()
                        setBillingBackfillResult(data)
                        if (res.ok) {
                          showToast('success', `Processed ${data.processed}/${data.total} — ${data.active} active, ${data.expired} expired, ${data.errors} errors`)
                        } else {
                          showToast('error', data.error || 'Backfill failed')
                        }
                      } catch (err: any) {
                        showToast('error', err.message)
                      } finally {
                        setBillingBackfillRunning(false)
                      }
                    }}
                    disabled={billingBackfillRunning}
                    className="w-full py-2.5 bg-red-600 hover:bg-red-700 text-white text-sm font-medium rounded-lg transition-colors disabled:opacity-40"
                  >
                    {billingBackfillRunning ? 'Recomputing...' : 'Run Billing-State Backfill'}
                  </button>
                  {billingBackfillResult && (
                    <div className="text-xs text-zinc-400 bg-zinc-900/50 rounded-lg p-3 space-y-1">
                      <div>Total: <span className="text-white font-semibold">{billingBackfillResult.total}</span></div>
                      <div>Processed: <span className="text-white font-semibold">{billingBackfillResult.processed}</span></div>
                      <div>Active: <span className="text-emerald-400 font-semibold">{billingBackfillResult.active}</span></div>
                      <div>Expired: <span className="text-amber-300 font-semibold">{billingBackfillResult.expired}</span></div>
                      <div>Errors: <span className="text-red-400 font-semibold">{billingBackfillResult.errors}</span></div>
                    </div>
                  )}
                </div>
              </div>

              <div className="max-w-2xl">
                <SectionTitle>Backfill Payout Certificates</SectionTitle>
                <div className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl p-6 space-y-4">
                  <p className="text-xs text-zinc-500">
                    Walks every <code className="text-zinc-400">payout_requests</code> row with <code className="text-zinc-400">status=&apos;paid&apos;</code> that doesn&apos;t already have a certificate
                    and (a) inserts a <code className="text-zinc-400">payout_certificates</code> row, (b) emails the trader a verifiable QR-coded PDF.
                    Idempotent — re-running won&apos;t duplicate (UNIQUE index on payout_request_id).
                    Throttled at 300ms between sends so Resend doesn&apos;t rate-limit us.
                  </p>
                  <div className="bg-amber-950/30 border border-amber-900/40 rounded-lg p-3 text-xs text-amber-300">
                    <p className="font-semibold mb-1">Heads up</p>
                    <p className="text-amber-200/80">
                      Live runs <strong>email every trader</strong> for every past paid payout that&apos;s missing a cert. A trader with 5 past payouts will get 5 backfill emails (one per cert). Dry-run first to see the count before you press the live button.
                    </p>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-zinc-400 mb-1.5">Limit per run (1–500)</label>
                    <input
                      type="number"
                      min={1}
                      max={500}
                      value={payoutCertBackfillLimit}
                      onChange={e => setPayoutCertBackfillLimit(Math.max(1, Math.min(500, parseInt(e.target.value) || 200)))}
                      className="w-32 px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-sm text-white focus:outline-none focus:border-red-500"
                    />
                    <p className="text-[10px] text-zinc-600 mt-1">Re-run to continue past the cap. Oldest-first order.</p>
                  </div>
                  <div className="flex gap-2">
                    <button
                      onClick={async () => {
                        setPayoutCertBackfillRunning(true)
                        setPayoutCertBackfillResult(null)
                        try {
                          const res = await fetch('/api/admin/backfill-payout-certs', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ dryRun: true, limit: payoutCertBackfillLimit }),
                          })
                          const data = await res.json()
                          setPayoutCertBackfillResult({ ...data, mode: 'dry-run' })
                          if (res.ok) {
                            const wouldIssue = (data.items || []).filter((i: any) => i.status === 'dry-run-would-issue').length
                            showToast('success', `Dry-run: ${wouldIssue} would be issued, ${data.alreadyHadCert || 0} already had certs (of ${data.totalPaidScanned || 0} total paid)`)
                          } else {
                            showToast('error', data.error || 'Dry-run failed')
                          }
                        } catch (err: any) {
                          showToast('error', err.message)
                        } finally {
                          setPayoutCertBackfillRunning(false)
                        }
                      }}
                      disabled={payoutCertBackfillRunning}
                      className="flex-1 py-2.5 bg-zinc-800 hover:bg-zinc-700 text-white text-sm font-medium rounded-lg transition-colors disabled:opacity-40 border border-zinc-700"
                    >
                      {payoutCertBackfillRunning ? 'Running...' : 'Dry Run (count only, no emails)'}
                    </button>
                    <button
                      onClick={async () => {
                        if (!confirm(`Live run will email every trader missing a cert (up to ${payoutCertBackfillLimit} payouts). Continue?`)) return
                        setPayoutCertBackfillRunning(true)
                        setPayoutCertBackfillResult(null)
                        try {
                          const res = await fetch('/api/admin/backfill-payout-certs', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ dryRun: false, limit: payoutCertBackfillLimit }),
                          })
                          const data = await res.json()
                          setPayoutCertBackfillResult({ ...data, mode: 'live' })
                          if (res.ok) {
                            showToast('success', `Issued ${data.created || 0} certs, emailed ${data.emailed || 0}, ${data.failed || 0} failed`)
                          } else {
                            showToast('error', data.error || 'Backfill failed')
                          }
                        } catch (err: any) {
                          showToast('error', err.message)
                        } finally {
                          setPayoutCertBackfillRunning(false)
                        }
                      }}
                      disabled={payoutCertBackfillRunning}
                      className="flex-1 py-2.5 bg-red-600 hover:bg-red-700 text-white text-sm font-medium rounded-lg transition-colors disabled:opacity-40"
                    >
                      {payoutCertBackfillRunning ? 'Issuing + emailing...' : 'Live Run (issue + email)'}
                    </button>
                  </div>
                  {payoutCertBackfillResult && (
                    <div className="text-xs text-zinc-400 bg-zinc-900/50 rounded-lg p-3 space-y-1">
                      <div className="flex items-center justify-between mb-1">
                        <span className="font-semibold text-white">Last run</span>
                        <span className={`text-[10px] uppercase tracking-wider px-2 py-0.5 rounded-full ${payoutCertBackfillResult.mode === 'live' ? 'bg-red-900/40 text-red-300 ring-1 ring-red-800' : 'bg-zinc-800 text-zinc-400 ring-1 ring-zinc-700'}`}>
                          {payoutCertBackfillResult.mode === 'live' ? 'Live' : 'Dry-run'}
                        </span>
                      </div>
                      <div>Paid payouts scanned: <span className="text-white font-semibold">{payoutCertBackfillResult.totalPaidScanned ?? '—'}</span></div>
                      <div>Already had cert: <span className="text-zinc-300 font-semibold">{payoutCertBackfillResult.alreadyHadCert ?? 0}</span></div>
                      {payoutCertBackfillResult.mode === 'live' ? (
                        <>
                          <div>Certs created: <span className="text-emerald-400 font-semibold">{payoutCertBackfillResult.created ?? 0}</span></div>
                          <div>Traders emailed: <span className="text-emerald-400 font-semibold">{payoutCertBackfillResult.emailed ?? 0}</span></div>
                          <div>Failed: <span className="text-red-400 font-semibold">{payoutCertBackfillResult.failed ?? 0}</span></div>
                          <div>Skipped (no user): <span className="text-amber-300 font-semibold">{payoutCertBackfillResult.skippedNoUser ?? 0}</span></div>
                        </>
                      ) : (
                        <div>Would issue: <span className="text-amber-300 font-semibold">{(payoutCertBackfillResult.items || []).filter((i: any) => i.status === 'dry-run-would-issue').length}</span></div>
                      )}
                      {Array.isArray(payoutCertBackfillResult.items) && payoutCertBackfillResult.items.length > 0 && (
                        <details className="mt-2">
                          <summary className="cursor-pointer text-zinc-500 hover:text-zinc-300">Per-payout breakdown ({payoutCertBackfillResult.items.length})</summary>
                          <div className="mt-2 max-h-60 overflow-auto bg-zinc-950/60 rounded-md p-2 space-y-0.5 font-mono text-[10px]">
                            {payoutCertBackfillResult.items.map((it: any, i: number) => (
                              <div key={i} className="flex items-center justify-between gap-2 py-0.5 border-b border-zinc-800/50 last:border-0">
                                <span className="text-zinc-500 truncate">{it.payoutId}</span>
                                <span className="text-zinc-400 truncate flex-1">{it.userEmail || '—'}</span>
                                <span className={
                                  it.status === 'emailed' ? 'text-emerald-400' :
                                  it.status === 'created' ? 'text-emerald-300' :
                                  it.status === 'already-had-cert' ? 'text-zinc-500' :
                                  it.status === 'dry-run-would-issue' ? 'text-amber-300' :
                                  it.status === 'failed' ? 'text-red-400' :
                                  'text-amber-300'
                                }>{it.status}</span>
                              </div>
                            ))}
                          </div>
                        </details>
                      )}
                    </div>
                  )}
                </div>
              </div>

              <div className="max-w-lg">
                <SectionTitle>Sync / Fix Account</SectionTitle>
                <form onSubmit={handleSync} className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl p-6 space-y-5">
                  <p className="text-xs text-zinc-500">Manually link a user with their Volumetrica account when automatic sync failed.</p>
                  <div>
                    <label className="block text-xs font-medium text-zinc-400 mb-1.5">User Email</label>
                    <input type="email" required value={syncForm.email} onChange={e => setSyncForm({ ...syncForm, email: e.target.value })}
                      className="w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-red-500" placeholder="user@example.com" />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-zinc-400 mb-1.5">Volumetrica User ID</label>
                    <input type="text" value={syncForm.volumetricaUserId} onChange={e => setSyncForm({ ...syncForm, volumetricaUserId: e.target.value })}
                      className="w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-sm text-white font-mono placeholder-zinc-500 focus:outline-none focus:border-red-500" placeholder="abc123-def456..." />
                  </div>
                  <hr className="border-zinc-700/50" />
                  <p className="text-xs text-zinc-500">Optionally register a specific account:</p>
                  <div>
                    <label className="block text-xs font-medium text-zinc-400 mb-1.5">Volumetrica Account ID</label>
                    <input type="text" value={syncForm.volumetricaAccountId} onChange={e => setSyncForm({ ...syncForm, volumetricaAccountId: e.target.value })}
                      className="w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-sm text-white font-mono placeholder-zinc-500 focus:outline-none focus:border-red-500" placeholder="xyz789..." />
                  </div>
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-medium text-zinc-400 mb-1.5">Type</label>
                      <select value={syncForm.accountType} onChange={e => setSyncForm({ ...syncForm, accountType: e.target.value })}
                        className="w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-sm text-white focus:outline-none focus:border-red-500">
                        <option value="evaluation">Evaluation</option>
                        <option value="funded">Funded</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-zinc-400 mb-1.5">Size</label>
                      <select value={syncForm.accountSize} onChange={e => setSyncForm({ ...syncForm, accountSize: parseInt(e.target.value) })}
                        className="w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-sm text-white focus:outline-none focus:border-red-500">
                        <option value={25000}>$25,000</option>
                        <option value={50000}>$50,000</option>
                        <option value={100000}>$100,000</option>
                        <option value={150000}>$150,000</option>
                      </select>
                    </div>
                  </div>
                  <button type="submit" disabled={syncing} className="w-full py-2.5 bg-red-600 hover:bg-red-700 text-white text-sm font-medium rounded-lg transition-colors disabled:opacity-40">
                    {syncing ? 'Syncing...' : 'Sync Account'}
                  </button>
                </form>
              </div>

              <div className="max-w-lg">
                <SectionTitle>Repair dxFeed Subscriptions</SectionTitle>
                <div className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl p-6 space-y-4">
                  <p className="text-xs text-zinc-500">Force deactivate + reactivate all dxFeed subscriptions to fix &quot;ACCOUNT_NOT_FOUND&quot; errors. Creates missing subscriptions for users that don&apos;t have one.</p>
                  <button
                    onClick={async () => {
                      if (!confirm('This will cycle all user subscriptions (deactivate → reactivate). Continue?')) return
                      setUpdating('repair-subs')
                      try {
                        const res = await fetch('/api/admin/subscriptions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'repairSubscriptions' }) })
                        const data = await res.json()
                        if (res.ok && data.success) {
                          showToast('success', data.message)
                          console.log('[Admin] Repair results:', data.results)
                        } else {
                          showToast('error', data.error || 'Repair failed')
                        }
                      } catch (err) { showToast('error', 'Repair failed') } finally { setUpdating(null) }
                    }}
                    disabled={updating === 'repair-subs'}
                    className="w-full py-2.5 bg-amber-600 hover:bg-amber-700 text-white text-sm font-medium rounded-lg transition-colors disabled:opacity-40"
                  >
                    {updating === 'repair-subs' ? 'Repairing...' : 'Repair All Subscriptions'}
                  </button>
                </div>
              </div>

              {

 }
              <div>
                <SectionTitle>Volumetrica Invoice</SectionTitle>
                <div className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl p-5 max-w-2xl">
                  <p className="text-xs text-zinc-500 mb-4">
                    Track the monthly Volumetrica/Devexperts invoice so the cycle header can fact-check the projected cost against the real bill. Enter the day-of-month the invoice arrives and the latest known amount.
                  </p>
                  <div className="grid grid-cols-2 gap-3 max-w-md">
                    <label className="block">
                      <span className="text-xs text-zinc-400 block mb-1">Invoice day (1–28)</span>
                      <input
                        type="number"
                        min={1}
                        max={28}
                        step={1}
                        value={volBillDueDay}
                        onChange={(e) => setVolBillDueDay(e.target.value)}
                        placeholder="e.g. 21"
                        className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-3 py-2 text-white text-sm focus:border-red-500 focus:outline-none"
                      />
                    </label>
                    <label className="block">
                      <span className="text-xs text-zinc-400 block mb-1">Invoice amount (USD)</span>
                      <input
                        type="number"
                        min={0}
                        step="0.01"
                        value={volBillAmountUsd}
                        onChange={(e) => setVolBillAmountUsd(e.target.value)}
                        placeholder="e.g. 2450.00"
                        className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-3 py-2 text-white text-sm focus:border-red-500 focus:outline-none"
                      />
                    </label>
                  </div>
                  <div className="mt-4 flex items-center gap-3">
                    <button
                      onClick={saveVolBillSettings}
                      disabled={volBillLoading}
                      className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white text-sm font-medium rounded-lg transition-colors disabled:opacity-40"
                    >
                      {volBillLoading ? 'Saving…' : 'Save'}
                    </button>
                    {volBillUpdatedAt && (
                      <span className="text-[11px] text-zinc-500">
                        Updated {new Date(volBillUpdatedAt).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })}
                      </span>
                    )}
                  </div>
                </div>
              </div>

              <div>
                <SectionTitle>External Tools</SectionTitle>
                <div className="grid grid-cols-2 gap-4 max-w-lg">
                  <a href={BRAND.tradingPortal} target="_blank" className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl p-5 hover:border-zinc-600 transition-colors group">
                    <div className="text-sm font-medium text-white group-hover:text-red-400 transition-colors">DeepCharts</div>
                    <p className="text-xs text-zinc-500 mt-1">Powered by Volumetrica Trading. Manage users, accounts, and trading rules.</p>
                  </a>
                  <a href="https://dashboard.stripe.com" target="_blank" className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl p-5 hover:border-zinc-600 transition-colors group">
                    <div className="text-sm font-medium text-white group-hover:text-red-400 transition-colors">Stripe Dashboard</div>
                    <p className="text-xs text-zinc-500 mt-1">Legacy payments. Manage existing subscriptions and refunds.</p>
                  </a>
                  <a href={BRAND.walletExplorer} target="_blank" className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl p-5 hover:border-zinc-600 transition-colors group">
                    <div className="text-sm font-medium text-white group-hover:text-red-400 transition-colors">Etherscan</div>
                    <p className="text-xs text-zinc-500 mt-1">View incoming crypto payments on Ethereum.</p>
                  </a>
                  <a href="https://whop.com/dashboard" target="_blank" className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl p-5 hover:border-zinc-600 transition-colors group">
                    <div className="text-sm font-medium text-white group-hover:text-red-400 transition-colors">Whop Dashboard</div>
                    <p className="text-xs text-zinc-500 mt-1">Legacy payments. Manage existing subscriptions and memberships.</p>
                  </a>
                </div>
              </div>

              { }
              <div>
                <SectionTitle>Reconcile Orphan Funded Accounts</SectionTitle>
                <div className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl p-5 max-w-2xl">
                  <p className="text-xs text-zinc-500 mb-3">
                    Sweeps every user with a Volumetrica account, finds funded accounts that exist in Volumetrica with no matching local row (orphans from copy-trading races), and links them to their parent eval.
                    Auto-applies high-confidence repairs only (one matching parent eval). Re-sends the funded email on each repair.
                    The 6-hourly cron runs the same logic automatically; this button is for the one-time backfill / on-demand check.
                  </p>
                  <div className="flex gap-2 flex-wrap">
                    <button
                      onClick={async () => {
                        setUpdating('reconcile-precheck')
                        try {
                          const res = await fetch('/api/admin/reconcile-precheck')
                          const data = await res.json()
                          if (!res.ok) throw new Error(data.error || 'Precheck failed')
                          showToast(
                            'success',
                            `Precheck: ${data.partialCompletions.count} partial completions, ${data.danglingUpgradedEvals.count} dangling upgraded evals. See console for full rows.`,
                          )
                          console.log('[Admin] Reconcile precheck:', data)
                        } catch (err: any) {
                          showToast('error', err.message)
                        } finally {
                          setUpdating(null)
                        }
                      }}
                      disabled={updating === 'reconcile-precheck'}
                      className="px-3 py-1.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-300 text-xs font-medium rounded-lg border border-zinc-700 transition-colors disabled:opacity-40"
                      title="Read-only: counts partial-completion orders and dangling upgraded evals"
                    >
                      {updating === 'reconcile-precheck' ? 'Checking...' : 'Precheck queue size'}
                    </button>
                    <button
                      onClick={async () => {
                        setUpdating('reconcile-dry')
                        try {
                          const res = await fetch('/api/admin/accounts/reconcile-orphans/sweep', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ dryRun: true, limit: 200 }),
                          })
                          const data = await res.json()
                          if (!res.ok) throw new Error(data.error || 'Dry-run failed')
                          showToast('success', `Dry-run: ${data.usersScanned}/${data.usersConsidered} users, ${data.totalOrphans} orphans found (would apply ${data.totalApplied}, skip ${data.totalSkipped}). See console for details.`)
                          console.log('[Admin] Sweep dry-run:', data)
                        } catch (err: any) {
                          showToast('error', err.message)
                        } finally {
                          setUpdating(null)
                        }
                      }}
                      disabled={updating === 'reconcile-dry'}
                      className="px-3 py-1.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-300 text-xs font-medium rounded-lg border border-zinc-700 transition-colors disabled:opacity-40"
                    >
                      {updating === 'reconcile-dry' ? 'Scanning...' : 'Dry-run sweep'}
                    </button>
                    <button
                      onClick={async () => {
                        if (!confirm('Apply orphan reconciliation across all users? This will INSERT missing local funded rows, mark parent evals upgraded, and re-send the funded email for each high-confidence repair.')) return
                        setUpdating('reconcile-apply')
                        try {
                          const res = await fetch('/api/admin/accounts/reconcile-orphans/sweep', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ dryRun: false, limit: 200, autoApplyOnly: true }),
                          })
                          const data = await res.json()
                          if (!res.ok) throw new Error(data.error || 'Apply failed')
                          showToast('success', `Applied: ${data.totalApplied} fixed, ${data.totalSkipped} skipped (low confidence), ${data.totalErrors} errors. See console for details.`)
                          console.log('[Admin] Sweep apply:', data)
                        } catch (err: any) {
                          showToast('error', err.message)
                        } finally {
                          setUpdating(null)
                        }
                      }}
                      disabled={updating === 'reconcile-apply'}
                      className="px-3 py-1.5 bg-emerald-700 hover:bg-emerald-600 text-white text-xs font-medium rounded-lg transition-colors disabled:opacity-40"
                    >
                      {updating === 'reconcile-apply' ? 'Applying...' : 'Apply sweep (high-confidence)'}
                    </button>
                  </div>
                </div>
              </div>

              { }
              <div>
                <SectionTitle>Economic News (Trading Inhibit)</SectionTitle>
                <div className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl p-5">
                  <p className="text-xs text-zinc-500 mb-3">Economic events that can inhibit trading during announcements. Fetched from Volumetrica API.</p>
                  <button
                    onClick={async () => {
                      const data = await apiAction('/api/admin/economic-news', 'GET', undefined, 'Economic news loaded')
                      if (data?.events) {
                        showToast('success', `${Array.isArray(data.events) ? data.events.length : 0} economic events loaded. Check console for details.`)
                        console.log('[Admin] Economic news events:', data.events)
                      }
                    }}
                    className="px-3 py-1.5 bg-zinc-800 hover:bg-zinc-700 text-zinc-300 text-xs font-medium rounded-lg border border-zinc-700 transition-colors"
                  >Fetch Economic Events</button>
                </div>
              </div>

              { }
              <div>
                <div className="flex items-center justify-between mb-4">
                  <SectionTitle>Webhook Diagnostics</SectionTitle>
                  <button onClick={() => fetchWebhookLogs(webhookFilter)} className="text-xs text-zinc-500 hover:text-zinc-300 transition-colors">
                    Refresh
                  </button>
                </div>

                { }
                {webhookSummary && (
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-4">
                    <div className="bg-zinc-800/50 border border-zinc-700/50 rounded-lg p-3 text-center">
                      <div className="text-lg font-bold text-white">{webhookSummary.total}</div>
                      <div className="text-[10px] text-zinc-500 uppercase">Total Logs</div>
                    </div>
                    <div className="bg-zinc-800/50 border border-zinc-700/50 rounded-lg p-3 text-center">
                      <div className="text-lg font-bold text-blue-400">{webhookSummary.byCategory?.['Trade Report'] || 0}</div>
                      <div className="text-[10px] text-zinc-500 uppercase">Trade Reports</div>
                    </div>
                    <div className="bg-zinc-800/50 border border-zinc-700/50 rounded-lg p-3 text-center">
                      <div className={`text-lg font-bold ${webhookSummary.errors > 0 ? 'text-red-400' : 'text-emerald-400'}`}>{webhookSummary.errors}</div>
                      <div className="text-[10px] text-zinc-500 uppercase">Errors</div>
                    </div>
                    <div className="bg-zinc-800/50 border border-zinc-700/50 rounded-lg p-3 text-center">
                      <div className={`text-lg font-bold ${webhookSummary.unprocessed > 0 ? 'text-amber-400' : 'text-emerald-400'}`}>{webhookSummary.unprocessed}</div>
                      <div className="text-[10px] text-zinc-500 uppercase">Unprocessed</div>
                    </div>
                  </div>
                )}

                { }
                <div className="flex gap-2 mb-4">
                  {[
                    { label: 'All', value: null },
                    { label: 'Accounts (0)', value: '0' },
                    { label: 'Positions (1)', value: '1' },
                    { label: 'Subscriptions (2)', value: '2' },
                    { label: 'Trade Reports (3)', value: '3' },
                  ].map(f => (
                    <button
                      key={f.label}
                      onClick={() => setWebhookFilter(f.value)}
                      className={`px-3 py-1.5 rounded-md text-xs font-medium border transition-colors ${
                        webhookFilter === f.value
                          ? 'bg-red-500/20 text-red-400 border-red-500/30'
                          : 'bg-zinc-800/50 text-zinc-400 border-zinc-700/50 hover:bg-zinc-800'
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>

                { }
                <div className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl overflow-x-auto">
                  {webhookLoading ? (
                    <div className="text-center py-8">
                      <div className="w-6 h-6 border-2 border-red-500 border-t-transparent rounded-full animate-spin mx-auto" />
                    </div>
                  ) : webhookLogs.length === 0 ? (
                    <div className="text-center py-12">
                      <p className="text-sm text-zinc-500">No webhook logs found</p>
                      <p className="text-xs text-zinc-600 mt-1">
                        {webhookFilter === '3' ? 'No Trade Report webhooks received. Check Volumetrica webhook configuration.' : 'Webhooks will appear here once Volumetrica sends events.'}
                      </p>
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-sm">
                        <thead>
                          <tr className="border-b border-zinc-700/50">
                            {['Time', 'Category', 'Entity', 'Status', 'Error'].map(h => (
                              <th key={h} className="text-left py-2 px-3 text-[10px] font-medium uppercase tracking-wider text-zinc-500">{h}</th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {webhookLogs.map((log: any) => (
                            <tr key={log.id} className="border-b border-zinc-800/50 last:border-0 hover:bg-zinc-800/30">
                              <td className="py-2 px-3 text-xs text-zinc-400 whitespace-nowrap">
                                {log.createdAt ? new Date(log.createdAt).toLocaleString() : '—'}
                              </td>
                              <td className="py-2 px-3">
                                <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-medium border ${
                                  log.category === 3 ? 'bg-blue-500/10 text-blue-400 border-blue-500/20' :
                                  log.category === 0 ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20' :
                                  'bg-zinc-700/50 text-zinc-400 border-zinc-600/50'
                                }`}>
                                  {log.categoryName} (e{log.event})
                                </span>
                              </td>
                              <td className="py-2 px-3 text-xs font-mono text-zinc-400 max-w-[150px] truncate">
                                {log.entityId || '—'}
                              </td>
                              <td className="py-2 px-3">
                                {log.processed ? (
                                  <span className="text-[10px] text-emerald-400">Processed</span>
                                ) : (
                                  <span className="text-[10px] text-amber-400">Unprocessed</span>
                                )}
                                {log.statusAfter && (
                                  <span className="text-[10px] text-zinc-500 ml-1">→ {log.statusAfter}</span>
                                )}
                              </td>
                              <td className="py-2 px-3 text-xs text-red-400 max-w-[200px] truncate">
                                {log.errorMessage || ''}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {tab === 'mercury' && (
            <MercuryPanel />
          )}

          {tab === 'account-styles' && (
            <AccountStylesTab apiAction={apiAction} />
          )}

          {tab === 'day-overrides' && (
            <DayOverridesTab accounts={accounts} apiAction={apiAction} />
          )}

          {tab === 'test-emails' && (
            <div className="space-y-6">
              <SectionTitle>Send Test Emails</SectionTitle>
              <div className="max-w-2xl bg-zinc-800/30 border border-zinc-700/50 rounded-xl p-6 space-y-5">
                <p className="text-xs text-zinc-500">
                  Send any transactional email template to an arbitrary address for preview / design QA.
                  Required fields depend on the template — unused fields are safely ignored.
                </p>

                <div>
                  <label className="block text-xs font-medium text-zinc-400 mb-1.5">Template</label>
                  <select
                    value={testEmailTemplate}
                    onChange={e => setTestEmailTemplate(e.target.value)}
                    className="w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-sm text-white focus:outline-none focus:border-red-500"
                  >
                    <optgroup label="Account lifecycle">
                      <option value="welcome">Welcome</option>
                      <option value="account_created">Account Created (eval)</option>
                      <option value="evaluation_passed">Evaluation Passed (certificate)</option>
                      <option value="evaluation_failed">Evaluation Failed</option>
                      <option value="evaluation_expired">Evaluation Expired (25-day)</option>
                      <option value="funded_activated">Funded Account Activated</option>
                      <option value="activation_fee">Activation Fee Invoice</option>
                      <option value="credentials">Trading Credentials</option>
                    </optgroup>
                    <optgroup label="Payouts">
                      <option value="payout_requested">Payout Requested</option>
                      <option value="payout_approved">Payout Approved</option>
                      <option value="payout_paid">Payout Paid</option>
                      <option value="payout_rejected">Payout Rejected</option>
                      <option value="payout_certificate">Lifetime Payout Certificate (test, with verifiable QR)</option>
                    </optgroup>
                    <optgroup label="Compliance & billing">
                      <option value="kyc_approved">KYC Approved</option>
                      <option value="kyc_rejected">KYC Rejected</option>
                      <option value="payment_failed">Payment Failed</option>
                      <option value="refund">Refund Notification</option>
                      <option value="subscription_cancelled">Subscription Cancelled</option>
                      <option value="cancellation_scheduled">Cancellation Scheduled</option>
                    </optgroup>
                    <optgroup label="Auth">
                      <option value="password_reset">Password Reset</option>
                      <option value="verification_code">Verification Code</option>
                    </optgroup>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-zinc-400 mb-1.5">Recipient Email *</label>
                  <input
                    type="email"
                    required
                    value={testEmailTo}
                    onChange={e => setTestEmailTo(e.target.value)}
                    placeholder="you@example.com"
                    className="w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-red-500"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-zinc-400 mb-1.5">Recipient Name</label>
                  <input
                    type="text"
                    value={testEmailParams.name}
                    onChange={e => setTestEmailParams({ ...testEmailParams, name: e.target.value })}
                    className="w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-sm text-white focus:outline-none focus:border-red-500"
                  />
                </div>

                { }
                {['account_created', 'evaluation_passed', 'evaluation_failed', 'funded_activated', 'activation_fee'].includes(testEmailTemplate) && (
                  <>
                    <div className="grid grid-cols-2 gap-4">
                      <div>
                        <label className="block text-xs font-medium text-zinc-400 mb-1.5">Account ID</label>
                        <input type="text" value={testEmailParams.accountId}
                          onChange={e => setTestEmailParams({ ...testEmailParams, accountId: e.target.value })}
                          className="w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-sm text-white focus:outline-none focus:border-red-500" />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-zinc-400 mb-1.5">Account Size ($)</label>
                        <select value={testEmailParams.accountSize}
                          onChange={e => setTestEmailParams({ ...testEmailParams, accountSize: e.target.value })}
                          className="w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-sm text-white focus:outline-none focus:border-red-500">
                          <option value="25000">$25,000</option>
                          <option value="50000">$50,000</option>
                          <option value="100000">$100,000</option>
                          <option value="150000">$150,000</option>
                        </select>
                      </div>
                    </div>
                  </>
                )}

                { }
                {['payout_requested', 'payout_approved', 'payout_paid', 'payout_rejected', 'refund'].includes(testEmailTemplate) && (
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-medium text-zinc-400 mb-1.5">Amount ($)</label>
                      <input type="number" min={0} step="0.01" value={testEmailParams.amount}
                        onChange={e => setTestEmailParams({ ...testEmailParams, amount: e.target.value })}
                        className="w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-sm text-white focus:outline-none focus:border-red-500" />
                    </div>
                    {testEmailTemplate === 'payout_requested' && (
                      <div>
                        <label className="block text-xs font-medium text-zinc-400 mb-1.5">Payout ID</label>
                        <input type="text" value={testEmailParams.payoutId}
                          onChange={e => setTestEmailParams({ ...testEmailParams, payoutId: e.target.value })}
                          className="w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-sm text-white focus:outline-none focus:border-red-500" />
                      </div>
                    )}
                  </div>
                )}

                { }
                {['evaluation_failed', 'payout_rejected', 'kyc_rejected', 'refund'].includes(testEmailTemplate) && (
                  <div>
                    <label className="block text-xs font-medium text-zinc-400 mb-1.5">Reason</label>
                    <input type="text" value={testEmailParams.reason}
                      onChange={e => setTestEmailParams({ ...testEmailParams, reason: e.target.value })}
                      className="w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-sm text-white focus:outline-none focus:border-red-500" />
                  </div>
                )}

                { }
                {['credentials', 'account_created', 'funded_activated'].includes(testEmailTemplate) && (
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-medium text-zinc-400 mb-1.5">Trading Email (optional)</label>
                      <input type="text" value={testEmailParams.tradingEmail}
                        onChange={e => setTestEmailParams({ ...testEmailParams, tradingEmail: e.target.value })}
                        placeholder="leave blank to skip creds section"
                        className="w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-red-500" />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-zinc-400 mb-1.5">Trading Password</label>
                      <input type="text" value={testEmailParams.tradingPassword}
                        onChange={e => setTestEmailParams({ ...testEmailParams, tradingPassword: e.target.value })}
                        className="w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-sm text-white focus:outline-none focus:border-red-500" />
                    </div>
                  </div>
                )}

                { }
                {testEmailTemplate === 'activation_fee' && (
                  <div>
                    <label className="block text-xs font-medium text-zinc-400 mb-1.5">Activation Fee ($)</label>
                    <input type="number" min={0} step="1" value={testEmailParams.activationFee}
                      onChange={e => setTestEmailParams({ ...testEmailParams, activationFee: e.target.value })}
                      className="w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-sm text-white focus:outline-none focus:border-red-500" />
                  </div>
                )}

                { }
                {testEmailTemplate === 'cancellation_scheduled' && (
                  <div>
                    <label className="block text-xs font-medium text-zinc-400 mb-1.5">End Date (YYYY-MM-DD)</label>
                    <input type="text" value={testEmailParams.endDate}
                      onChange={e => setTestEmailParams({ ...testEmailParams, endDate: e.target.value })}
                      className="w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-sm text-white focus:outline-none focus:border-red-500" />
                  </div>
                )}

                { }
                {testEmailTemplate === 'verification_code' && (
                  <div>
                    <label className="block text-xs font-medium text-zinc-400 mb-1.5">Code</label>
                    <input type="text" value={testEmailParams.code}
                      onChange={e => setTestEmailParams({ ...testEmailParams, code: e.target.value })}
                      className="w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-sm text-white focus:outline-none focus:border-red-500" />
                  </div>
                )}

                { }
                {testEmailTemplate === 'payout_certificate' && (
                  <div>
                    <label className="block text-xs font-medium text-zinc-400 mb-1.5">Lifetime Payouts ($)</label>
                    <input type="number" min={0} step="100" value={testEmailParams.lifetimeAmount}
                      onChange={e => setTestEmailParams({ ...testEmailParams, lifetimeAmount: e.target.value })}
                      className="w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-sm text-white focus:outline-none focus:border-red-500" />
                  </div>
                )}

                { }
                {testEmailTemplate === 'password_reset' && (
                  <div>
                    <label className="block text-xs font-medium text-zinc-400 mb-1.5">Reset Token</label>
                    <input type="text" value={testEmailParams.resetToken}
                      onChange={e => setTestEmailParams({ ...testEmailParams, resetToken: e.target.value })}
                      className="w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-sm text-white font-mono focus:outline-none focus:border-red-500" />
                  </div>
                )}

                <button
                  onClick={async () => {
                    if (!testEmailTo) {
                      showToast('error', 'Recipient email required')
                      return
                    }
                    setTestEmailSending(true)
                    try {
                      const res = await fetch('/api/admin/send-test-email', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                          template: testEmailTemplate,
                          to: testEmailTo,
                          params: testEmailParams,
                        }),
                      })
                      const data = await res.json()
                      if (res.ok) {
                        showToast('success', `Sent '${testEmailTemplate}' to ${testEmailTo}`)
                      } else {
                        showToast('error', data.error || 'Send failed')
                      }
                    } catch (err: any) {
                      showToast('error', err.message)
                    } finally {
                      setTestEmailSending(false)
                    }
                  }}
                  disabled={testEmailSending || !testEmailTo}
                  className="w-full py-2.5 bg-red-600 hover:bg-red-700 text-white text-sm font-medium rounded-lg transition-colors disabled:opacity-40"
                >
                  {testEmailSending ? 'Sending...' : 'Send Test Email'}
                </button>
              </div>
            </div>
          )}

          {tab === 'ai-pipeline' && (
            <AIPipelineTab showToast={showToast} />
          )}

          {tab === 'business-health' && (
            <BusinessHealthTab showToast={showToast} />
          )}

          {tab === 'discord-automations' && (
            <DiscordAutomationsTab showToast={showToast} />
          )}

          {tab === 'chat-moderation' && (
            <ChatModerationTab showToast={showToast} />
          )}

          {tab === 'tradesea' && (
            <TradeseaAdminPanel embedded />
          )}

          {tab === 'tradesea-test' && (
            <TradeseaTestTab showToast={showToast} />
          )}

          {tab === 'pilottv' && (
            <PilotTVSignupsTab showToast={showToast} />
          )}

          {tab === 'waitlist' && (
            <WaitlistTab showToast={showToast} />
          )}

          {tab === 'blocks' && (
            <PurchaseBlocksTab showToast={showToast} />
          )}

          {tab === 'support-access' && isOwner && (
            <SupportAccessTab showToast={showToast} />
          )}

          {tab === 'refunds' && (
            <RefundsTab showToast={showToast} />
          )}

          {tab === 'fraud' && (
            <FraudConsoleTab showToast={showToast} />
          )}

          {tab === 'chargebacks' && (
            <ChargebacksTab showToast={showToast} />
          )}

          {tab === 'statements' && (
            <ProcessorStatementsTab showToast={showToast} />
          )}

          {tab === 'reset-revenue' && (
            <ResetRevenueTab />
          )}

          {tab === 'powerups' && (
            <PowerupsTab showToast={showToast} />
          )}

          {tab === 'vol-balance-test' && (
            <VolBalanceTestTab showToast={showToast} />
          )}
        </div>

        { }
        {evalReport && (
          <div
            className="fixed inset-0 z-50 flex items-start sm:items-center justify-center bg-black/60 backdrop-blur-sm overflow-y-auto py-6 px-4"
            onClick={() => !evalApplying && setEvalReport(null)}
          >
            <div
              className="bg-zinc-900 border border-zinc-700 rounded-xl max-w-3xl w-full shadow-2xl my-auto"
              onClick={e => e.stopPropagation()}
            >
              {(() => {
                const r = evalReport.report
                const decisionColor = r.decision === 'APPROVE'
                  ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30'
                  : r.decision === 'DENY'
                    ? 'bg-red-500/10 text-red-400 border-red-500/30'
                    : 'bg-amber-500/10 text-amber-400 border-amber-500/30'
                return (
                  <>
                    <div className="px-6 py-5 border-b border-zinc-700 flex items-center justify-between gap-4">
                      <div>
                        <h3 className="text-base font-semibold text-white">Compliance Evaluation</h3>
                        <p className="text-xs text-zinc-500 mt-0.5">
                          Payout {evalReport.payoutId.slice(0, 14)}… · ${r.payout_amount} · {evalReport.meta.tradeCount} trades · {evalReport.meta.model}
                        </p>
                        {r.account_generation != null && (
                          <div className="flex items-center gap-2 mt-2">
                            {
 }
                            <span className={`px-2 py-0.5 rounded text-[11px] font-bold border ${
                              r.account_generation >= 3
                                ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30'
                                : 'bg-amber-500/10 text-amber-400 border-amber-500/30'
                            }`}>
                              Gen {r.account_generation}
                            </span>
                            <span className="text-[11px] text-zinc-500">
                              {r.account_style === 'street' ? 'Electric/Diesel' : 'Gas'} · {r.mae_deny_pct}% MAE
                              {r.account_generation < 3 ? ' · old rules — not yet bumped' : ' · current rules'}
                            </span>
                          </div>
                        )}
                      </div>
                      <span className={`px-3 py-1.5 rounded-md text-xs font-bold border ${decisionColor}`}>
                        {r.decision}
                      </span>
                    </div>

                    <div className="px-6 py-5 max-h-[60vh] overflow-y-auto space-y-5 text-sm">
                      { }
                      <div>
                        <div className="text-xs font-semibold uppercase tracking-wide text-zinc-400 mb-2">Hard-rule checks</div>
                        <div className="space-y-1.5">
                          {Object.entries(r.checks || {}).map(([key, val]: any) => {
                            const unverifiable = val.verifiable === false
                            return (
                              <div key={key} className="flex items-start justify-between gap-3 text-xs bg-zinc-800/40 rounded-md px-3 py-2">
                                <span className="font-mono text-zinc-400">{key}</span>
                                <span className={unverifiable ? 'text-amber-400' : val.passed ? 'text-emerald-400' : 'text-red-400'}>
                                  {unverifiable ? '? unverifiable' : val.passed ? '✓ pass' : '✗ fail'}
                                  {' · '}
                                  {key === 'min_trading_days' || key === 'min_winning_days' ? `${val.value} / ${val.required}` : ''}
                                  {key === 'payout_cap'
                                    ? (val.size_cap_usd != null
                                        ? `$${val.value} · size cap $${Number(val.size_cap_usd).toLocaleString()}${Number(val.value) > Number(val.size_cap_usd) ? ' ⚠ OVER size cap' : ''}`
                                        : `$${val.value}`)
                                    : ''}
                                  {key === 'profit_share_limit'
                                    ? `$${Number(val.requested_gross_usd || 0).toLocaleString()} requested · ${val.allowed_gross_usd == null ? '50% limit unavailable' : `$${Number(val.allowed_gross_usd).toLocaleString()} allowed`}`
                                    : ''}
                                  {key === 'open_positions' ? `${val.count} open` : ''}
                                  {key === 'contracted_holds'
                                    ? `${val.overnight_count || 0} overnight · ${val.weekend_count || 0} weekend${val.applies ? ' · signed ban applies' : ' · pre-ban agreement'}`
                                    : ''}
                                  {key === 'min_profit_per_win' && Array.isArray(val.violations) && val.violations.length > 0
                                    ? `${val.violations.length} non-qualifying green day(s)`
                                    : ''}
                                </span>
                              </div>
                            )
                          })}
                        </div>
                      </div>

                      {r.evidence_summary?.mae && (
                        <div>
                          <div className="text-xs font-semibold uppercase tracking-wide text-sky-400 mb-2">Reconstruction evidence</div>
                          <div className="flex flex-wrap gap-1.5">
                            {r.evidence_summary?.mae && (
                              <span className="px-2 py-1 rounded border border-sky-500/30 bg-sky-500/10 text-[11px] font-mono text-sky-300">
                                MAE {r.evidence_summary.mae.mode} · {r.evidence_summary.mae.provider} · {r.evidence_summary.mae.clean} clean / {r.evidence_summary.mae.breached} breach / {r.evidence_summary.mae.unresolved} unresolved{r.evidence_summary.mae.budget_exhausted ? ' · BUDGET EXHAUSTED' : ''}
                              </span>
                            )}
                            {r.evidence_summary?.mae && Object.keys(r.evidence_summary.mae.bars_failures ?? {}).some(k => /^vendor_http_|^no_api_key|^vendor_error|^vendor_partial_response/.test(k)) && (
                              <span className="px-2 py-1 rounded border border-red-500/40 bg-red-500/10 text-[11px] font-mono text-red-300">
                                BARS VENDOR FAILURE: {Object.entries(r.evidence_summary.mae.bars_failures).filter(([k]) => /^vendor_http_|^no_api_key|^vendor_error|^vendor_partial_response/.test(k)).map(([k, v]) => `${k}×${v}`).join(' ')} — check DATABENTO_API_KEY
                              </span>
                            )}
                          </div>
                        </div>
                      )}

                      {r.provider_data_coverage?.complete === false && (() => {
                        const adj = adjState?.payoutId === evalReport.payoutId ? adjState : null
                        const historicalByToken = new Map(
                          (adj?.historicalAccepted ?? []).map((a: any) => [a.token, a]),
                        )
                        return (
                          <div>
                            <div className="text-xs font-semibold uppercase tracking-wide text-amber-400 mb-1">Missing provider evidence</div>
                            <p className="text-[10px] text-zinc-500 mb-2">
                              Shown for transparency — none of this denies a payout. A missing input can
                              only do one of two things: if it belongs to a rule the trader must PROVE to
                              get paid (trading days, winning days, the cap, the profit-share limit), the
                              payout holds and retries. If it belongs to a rule that would ACCUSE the
                              trader, that rule passes — we never manufacture a breach from absent data.
                            </p>
                            <div className="space-y-1.5">
                              {(r.provider_data_coverage.missing || []).map((token: string) => {
                                const historical = historicalByToken.get(token) as any
                                return (
                                  <div key={token} className="flex items-start justify-between gap-2 text-xs bg-zinc-800/40 rounded-md px-3 py-2">
                                    <div className="min-w-0">
                                      <span className="font-mono text-[11px] text-amber-300">{token}</span>
                                      <p className="text-[11px] leading-snug text-zinc-400 mt-0.5">
                                        {describeMissingEvidenceToken(token)}
                                      </p>
                                    </div>
                                    {historical && (
                                      <span
                                        className="px-2 py-0.5 rounded border border-zinc-600 text-[10px] text-zinc-400 shrink-0"
                                        title={`${historical.reason ?? 'No reason recorded'} · ${historical.adjudicatedByEmail ?? historical.adjudicatedBy ?? 'unknown admin'}`}
                                      >
                                        Historical sign-off · audit only
                                      </span>
                                    )}
                                  </div>
                                )
                              })}
                            </div>
                            {(adj?.historicalAccepted?.length ?? 0) > 0 && (
                              <p className="text-[10px] text-zinc-500 mt-1.5">
                                Historical sign-offs are retained for audit only. They do not clear missing evidence or change this payout&apos;s verdict.
                              </p>
                            )}
                          </div>
                        )
                      })()}

                      {
 }
                      {r.informational && (
                        <div>
                          <div className="text-xs font-semibold uppercase tracking-wide text-zinc-400 mb-2">
                            {r.informational.holds_ban_applies ? 'Contracted position-hold rule' : 'Position holds (informational)'}
                          </div>
                          <div className="space-y-1.5">
                            <div className="flex items-start justify-between gap-3 text-xs bg-zinc-800/40 rounded-md px-3 py-2">
                              <span className="font-mono text-zinc-400">overnight_holds</span>
                              <span className="text-zinc-300">{r.informational.overnight_holds?.count ?? 0} trade(s) held across a session close (16:00 CT)</span>
                            </div>
                            <div className="flex items-start justify-between gap-3 text-xs bg-zinc-800/40 rounded-md px-3 py-2">
                              <span className="font-mono text-zinc-400">weekend_holds</span>
                              <span className="text-zinc-300">{r.informational.weekend_holds?.count ?? 0} trade(s) spanning a weekend</span>
                            </div>
                          </div>
                        </div>
                      )}

                      { }
                      {Array.isArray(r.gambling_flags) && r.gambling_flags.length > 0 && (
                        <div>
                          <div className="text-xs font-semibold uppercase tracking-wide text-zinc-400 mb-2">Gambling flags</div>
                          <div className="space-y-2">
                            {r.gambling_flags.map((f: any, i: number) => (
                              <div
                                key={i}
                                className={`text-xs px-3 py-2 rounded-md border ${
                                  f.severity === 'severe'
                                    ? 'bg-red-500/10 border-red-500/30 text-red-300'
                                    : 'bg-amber-500/10 border-amber-500/30 text-amber-300'
                                }`}
                              >
                                <div className="font-bold uppercase tracking-wider text-[10px] mb-1">
                                  {f.severity} · {f.type}
                                </div>
                                <div>{f.detail}</div>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      {r.violations_summary && (
                        <div>
                          <div className="text-xs font-semibold uppercase tracking-wide text-zinc-400 mb-2">Summary</div>
                          <p className="text-zinc-300 leading-relaxed">{r.violations_summary}</p>
                        </div>
                      )}

                      {

 }
                      {(r.recommended_message_to_trader || evalMsgDraft || r.decision === 'REVIEW') && (
                        <div>
                          <div className="flex items-center justify-between mb-2">
                            <div className="text-xs font-semibold uppercase tracking-wide text-zinc-400">Recommended message to trader — editable</div>
                            <div className="flex items-center gap-2">
                              {evalMsgDraft !== evalMsgOriginal && (
                                <button
                                  onClick={() => setEvalMsgDraft(evalMsgOriginal)}
                                  disabled={evalMsgSaving}
                                  className="px-2 py-1 text-[10px] font-semibold rounded border border-zinc-600 text-zinc-400 hover:bg-zinc-800 disabled:opacity-40"
                                >
                                  Revert to AI draft
                                </button>
                              )}
                              <button
                                onClick={async () => {
                                  const msg = evalMsgDraft.trim()
                                  if (!msg) { showToast('error', 'Message cannot be empty'); return }
                                  setEvalMsgSaving(true)
                                  try {
                                    const res = await fetch(`/api/admin/payouts/${encodeURIComponent(evalReport!.payoutId)}/eval-message`, {
                                      method: 'PATCH',
                                      headers: { 'content-type': 'application/json' },

                                      body: JSON.stringify({ message: msg, evalGeneration: evalReport!.meta?.evalGeneration ?? null }),
                                    })
                                    const body = await res.json().catch(() => ({}))
                                    if (res.ok) {
                                      showToast('success', 'Trader message saved — Reject/Deny flows now use your edit.')

                                      setEvalReport(prev => prev ? { ...prev, report: { ...prev.report, recommended_message_to_trader: msg } } : prev)
                                      setEvalMsgDraft(msg)
                                      await fetchPayouts()
                                    } else {
                                      showToast('error', body.error || `Save failed (HTTP ${res.status})`)
                                    }
                                  } catch (err: any) {
                                    showToast('error', err?.message || 'Save failed')
                                  } finally {
                                    setEvalMsgSaving(false)
                                  }
                                }}
                                disabled={evalMsgSaving || evalMsgDraft.trim() === (r.recommended_message_to_trader ?? '').trim()}
                                className="px-2.5 py-1 text-[10px] font-semibold rounded border border-emerald-500/40 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25 disabled:opacity-40 disabled:cursor-not-allowed"
                              >
                                {evalMsgSaving ? 'Saving…' : 'Save message'}
                              </button>
                            </div>
                          </div>
                          <textarea
                            value={evalMsgDraft}
                            onChange={e => setEvalMsgDraft(e.target.value)}
                            rows={Math.min(14, Math.max(6, evalMsgDraft.split('\n').length + 2))}
                            maxLength={8000}
                            spellCheck
                            className="w-full text-xs whitespace-pre-wrap bg-zinc-800/40 border border-zinc-700 focus:border-zinc-500 outline-none rounded-md p-3 text-zinc-300 leading-relaxed resize-y"
                          />
                          <div className="mt-1 text-[10px] text-zinc-500">
                            Saved text is what the Reject modal prefills and what BOTH deny paths email the trader — the evaluator-DENY hard pass and the APPROVE/REVIEW override. Edit, then Save before acting — unsaved edits are not sent, and an override deny is blocked until this is non-empty and saved.
                          </div>
                        </div>
                      )}
                    </div>

                    <div className="px-6 py-4 border-t border-zinc-700 flex flex-wrap gap-2 justify-end">
                      <button
                        onClick={() => setEvalReport(null)}
                        disabled={evalApplying}
                        className="px-4 py-2 text-xs font-semibold rounded-md border border-zinc-600 text-zinc-300 hover:bg-zinc-800 disabled:opacity-40"
                      >
                        Dry Pass (close, no action)
                      </button>
                      {

 }
                      {(r.decision === 'APPROVE' || r.decision === 'REVIEW') && (
                        <button
                          onClick={async () => {

                            const savedMessage = (r.recommended_message_to_trader ?? '').trim()
                            if (!savedMessage) {
                              showToast('error', 'Write the denial reason the trader will receive in the message box, Save it, then apply the override.')
                              return
                            }

                            if (savedMessage === evalMsgOriginal.trim()) {
                              showToast('error', `This is still the evaluator's own ${r.decision} draft. Write and Save the denial reason the trader will receive before overriding.`)
                              return
                            }
                            if (evalMsgDraft.trim() !== savedMessage) {
                              showToast('error', 'Your trader-message edit is unsaved. Save it (or revert) before overriding — the email sends the saved text.')
                              return
                            }
                            if (!confirm(`OVERRIDE the evaluator's ${r.decision} and DENY this payout?\n\nThe trader receives the rejection email with your SAVED trader message as the reason. Your admin identity and the overridden ${r.decision} are recorded in the audit log.`)) return
                            setEvalApplying(true)
                            try {
                              const res = await fetch('/api/admin/payouts', {
                                method: 'PUT',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({
                                  payoutId: evalReport.payoutId,
                                  status: 'rejected',
                                  adminNotes: savedMessage,
                                  evalOverride: { evaluatorDecision: r.decision },
                                }),
                              })
                              const data = await res.json()
                              if (!res.ok) {
                                showToast('error', data.error || 'Failed to apply override deny')
                              } else {
                                showToast('success', `Denied (override of evaluator ${r.decision})`)
                                setEvalReport(null)
                                await fetchPayouts()
                              }
                            } catch (err: any) {
                              showToast('error', err.message || 'Network error')
                            } finally {
                              setEvalApplying(false)
                            }
                          }}
                          disabled={evalApplying}
                          className="px-4 py-2 text-xs font-bold rounded-md text-white bg-red-600 hover:bg-red-700 disabled:opacity-40"
                        >
                          {evalApplying ? 'Applying…' : 'Hard Pass — DENY (override)'}
                        </button>
                      )}
                      {

 }
                      {(r.decision === 'DENY' || r.decision === 'REVIEW') && (
                        <button
                          onClick={async () => {
                            setEvalApplying(true)
                            try {
                              const ok = await approvePayoutWithEvalPin(evalReport.payoutId, 'Approved (evaluator overridden)')
                              if (ok) { setEvalReport(null); await fetchPayouts() }
                            } finally {
                              setEvalApplying(false)
                            }
                          }}
                          disabled={evalApplying}
                          className="px-4 py-2 text-xs font-bold rounded-md text-white bg-amber-600 hover:bg-amber-700 disabled:opacity-40"
                        >
                          {evalApplying ? 'Applying…' : 'Override — APPROVE (PIN)'}
                        </button>
                      )}
                      <button
                        onClick={async () => {

                          if (r.decision === 'DENY'
                              && evalMsgDraft.trim() !== (r.recommended_message_to_trader ?? '').trim()) {
                            showToast('error', 'Your trader-message edit is unsaved. Save it (or revert) before applying DENY — the email sends the saved text.')
                            return
                          }
                          if (!confirm(`Hard pass: apply ${r.decision} to this payout?\n\nAPPROVE → records an external-manual approval after a required reason; it does not send money.\nDENY → marks rejected with the recommended message as admin note.\nREVIEW → moves to pending_review (parked for a human).`)) return
                          setEvalApplying(true)
                          try {
                            if (r.decision === 'APPROVE') {
                              const approved = await approvePayoutWithEvalPin(
                                evalReport.payoutId,
                                'Approved after evaluator review',
                              )
                              if (approved) {
                                setEvalReport(null)
                                await fetchPayouts()
                              }
                              return
                            }
                            let body: any
                            if (r.decision === 'DENY') {
                              body = {
                                payoutId: evalReport.payoutId,
                                status: 'rejected',
                                adminNotes: r.recommended_message_to_trader || r.violations_summary || 'Denied by compliance evaluator',
                              }
                            } else {

                              const reasonLabel = r.review_reason ? (REVIEW_REASON_LABELS[r.review_reason] || r.review_reason) : null
                              body = {
                                payoutId: evalReport.payoutId,
                                status: 'pending_review',
                                adminNotes: `${reasonLabel ? `[review: ${reasonLabel}] ` : ''}${r.violations_summary || 'Flagged for manual review by compliance evaluator'}`,
                              }
                            }
                            const res = await fetch('/api/admin/payouts', {
                              method: 'PUT',
                              headers: { 'Content-Type': 'application/json' },
                              body: JSON.stringify(body),
                            })
                            const data = await res.json()
                            if (!res.ok) {
                              showToast('error', data.error || 'Failed to apply decision')
                            } else {
                              showToast('success', `Applied ${r.decision}`)
                              setEvalReport(null)
                              await fetchPayouts()
                            }
                          } catch (err: any) {
                            showToast('error', err.message || 'Network error')
                          } finally {
                            setEvalApplying(false)
                          }
                        }}
                        disabled={evalApplying}
                        className={`px-4 py-2 text-xs font-bold rounded-md text-white disabled:opacity-40 ${
                          r.decision === 'APPROVE'
                            ? 'bg-emerald-600 hover:bg-emerald-700'
                            : r.decision === 'DENY'
                              ? 'bg-red-600 hover:bg-red-700'
                              : 'bg-amber-600 hover:bg-amber-700'
                        }`}
                      >
                        {evalApplying ? 'Applying…' : `Hard Pass — ${r.decision}`}
                      </button>
                    </div>
                  </>
                )
              })()}
            </div>
          </div>
        )}

        {

 }
        {gateDetails && (
          <div
            className="fixed inset-0 z-50 flex items-start sm:items-center justify-center bg-black/60 backdrop-blur-sm overflow-y-auto py-6 px-4"
            onClick={() => setGateDetails(null)}
          >
            <div
              className="bg-zinc-900 border border-zinc-700 rounded-xl max-w-2xl w-full shadow-2xl my-auto"
              onClick={e => e.stopPropagation()}
            >
              {(() => {
                const d = gateDetails.data || {}
                const b = d.breakdown || {}
                const eligible = !!b.eligible
                const verdictColor = eligible
                  ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30'
                  : 'bg-red-500/10 text-red-400 border-red-500/30'
                const accts: any[] = Array.isArray(b.accounts) ? b.accounts : []
                return (
                  <>
                    <div className="px-6 py-5 border-b border-zinc-700 flex items-center justify-between gap-4">
                      <div>
                        <h3 className="text-base font-semibold text-white">Pre-Pay Eligibility Gate</h3>
                        <p className="text-xs text-zinc-500 mt-0.5">
                          Payout {gateDetails.payoutId.slice(0, 14)}… · ${d.payoutAmount} · floor {b.minTradingDays}/{b.minWinningDays} days · recomputed at request time
                        </p>
                      </div>
                      <span className={`px-3 py-1.5 rounded-md text-xs font-bold border ${verdictColor}`}>
                        {eligible ? 'ELIGIBLE' : 'NOT ELIGIBLE'}
                      </span>
                    </div>

                    <div className="px-6 py-5 max-h-[60vh] overflow-y-auto space-y-5 text-sm">
                      { }
                      <div className={`text-xs px-3 py-2.5 rounded-md border leading-relaxed ${
                        eligible
                          ? 'bg-emerald-500/5 border-emerald-500/20 text-emerald-300'
                          : 'bg-red-500/5 border-red-500/20 text-red-300'
                      }`}>
                        {eligible
                          ? 'This gate PASSES — it would not block the payout. If the payout was still denied, the cause is elsewhere: a doubling-down warning escalation, the $2,000 cycle cap, a fraud/account-status check, or a manual reject.'
                          : (d.gateDenyReason || 'This gate would DENY the payout.')}
                      </div>

                      { }
                      <div>
                        <div className="text-xs font-semibold uppercase tracking-wide text-zinc-400 mb-2">Best across funded accounts (gate uses the MAX)</div>
                        <div className="space-y-1.5">
                          <div className="flex items-start justify-between gap-3 text-xs bg-zinc-800/40 rounded-md px-3 py-2">
                            <span className="font-mono text-zinc-400">trading_days</span>
                            <span className={b.bestTradingDays >= b.minTradingDays ? 'text-emerald-400' : 'text-red-400'}>
                              {b.bestTradingDays >= b.minTradingDays ? '✓' : '✗'} {b.bestTradingDays} / {b.minTradingDays}
                            </span>
                          </div>
                          <div className="flex items-start justify-between gap-3 text-xs bg-zinc-800/40 rounded-md px-3 py-2">
                            <span className="font-mono text-zinc-400">winning_days</span>
                            <span className={b.bestWinningDays >= b.minWinningDays ? 'text-emerald-400' : 'text-red-400'}>
                              {b.bestWinningDays >= b.minWinningDays ? '✓' : '✗'} {b.bestWinningDays} / {b.minWinningDays}
                            </span>
                          </div>
                          <div className="flex items-start justify-between gap-3 text-xs bg-zinc-800/40 rounded-md px-3 py-2">
                            <span className="font-mono text-zinc-400">funded_accounts</span>
                            <span className="text-zinc-300">{b.fundedAccountCount}</span>
                          </div>
                        </div>
                      </div>

                      { }
                      <div>
                        <div className="text-xs font-semibold uppercase tracking-wide text-zinc-400 mb-2">Per-account detail</div>
                        {accts.length > 0 ? (
                          <div className="space-y-2">
                            {accts.map((a: any, i: number) => (
                              <div
                                key={a.accountId || i}
                                className={`text-xs px-3 py-2.5 rounded-md border ${
                                  a.meetsFloor
                                    ? 'bg-emerald-500/5 border-emerald-500/20'
                                    : 'bg-zinc-800/40 border-zinc-700/40'
                                }`}
                              >
                                <div className="flex items-center justify-between gap-2 mb-1.5">
                                  <span className="font-mono text-zinc-200">{a.label}</span>
                                  <span className={a.meetsFloor ? 'text-emerald-400 font-semibold' : 'text-zinc-500 font-semibold'}>
                                    {a.meetsFloor ? '✓ PASS' : '✗ fail'}
                                  </span>
                                </div>
                                <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-zinc-400">
                                  <span>trading: <span className={a.tradingDays >= b.minTradingDays ? 'text-emerald-400' : 'text-red-400'}>{a.tradingDays}/{b.minTradingDays}</span></span>
                                  <span>winning: <span className={a.winningDays >= b.minWinningDays ? 'text-emerald-400' : 'text-red-400'}>{a.winningDays}/{b.minWinningDays}</span></span>
                                  <span>provider: <span className="text-zinc-300">{a.provider}</span></span>
                                  <span>size: <span className="text-zinc-300">${typeof a.accountSize === 'number' ? a.accountSize.toLocaleString() : a.accountSize}</span></span>
                                  <span className="col-span-2">cycle anchor: <span className="text-zinc-300">{a.anchorIso ? new Date(a.anchorIso).toLocaleString() : 'account creation (no prior reset)'}</span></span>
                                  {(a.tradingDaysOverride != null || a.winningDaysOverride != null) && (
                                    <span className="col-span-2 text-amber-400">admin override floor: {a.tradingDaysOverride ?? '—'} trading / {a.winningDaysOverride ?? '—'} winning</span>
                                  )}
                                </div>
                              </div>
                            ))}
                          </div>
                        ) : (
                          <p className="text-zinc-500 text-xs">
                            No active/passed funded accounts for this user — the gate denies as <span className="font-mono">no_funded_account</span>.
                          </p>
                        )}
                      </div>

                      <p className="text-[11px] text-zinc-600 leading-relaxed">
                        Recomputed live, anchored to this request's created-at
                        ({d.anchorBasis ? new Date(d.anchorBasis).toLocaleString() : '—'}) — the same
                        cycle window the auto-eval's pre-pay gate used. This is the SECOND gate; the AI
                        compliance verdict is separate. A green AI verdict on a denied payout usually
                        means this gate (or a warning/cap) overrode it.
                      </p>
                    </div>

                    <div className="px-6 py-4 border-t border-zinc-700 flex justify-end">
                      <button
                        onClick={() => setGateDetails(null)}
                        className="px-4 py-2 text-xs font-semibold rounded-md border border-zinc-600 text-zinc-300 hover:bg-zinc-800"
                      >
                        Close
                      </button>
                    </div>
                  </>
                )
              })()}
            </div>
          </div>
        )}
      </main>
    </div>
  )
}

interface PipelineState {
  switch: {
    enabled: boolean
    lastToggledAt: string | null
    lastToggledBy: string | null
    lastReason: string | null
  }
  spend: { todayCents: number; reservedCents: number; capCents: number; remainingCents: number }
  last24h: Record<string, number>
  policy: {
    auto_fix_enabled: boolean
    auto_merge_after_approval: boolean
    mercury_send_enabled: boolean
    daily_usd_cap: number
    per_signature_cooldown_minutes: number
    max_iterations_per_bug: number
    models: Record<string, string>
  } | null
  recentEvents: Array<{
    id: number
    type: string
    surface: string | null
    userId: string | null
    discordUserId: string | null
    bugReportId: number | null
    errorReportId: number | null
    proposalId: number | null
    model: string | null
    costCents: number | null
    data: unknown
    createdAt: string
  }>
}

type ConfirmStep = 'idle' | 'confirm1' | 'confirm2' | 'submitting'

interface BusinessHealthInsights {
  headline?: string
  overall_grade?: 'A' | 'B' | 'C' | 'D' | 'F'
  health_areas?: Array<{ area: string; status: 'strong' | 'okay' | 'weak' | 'critical'; comment: string }>
  funnel_observations?: { biggest_drop_step?: string; biggest_drop_pct?: number; comment?: string }
  what_is_working?: string[]
  what_is_bleeding?: string[]
  this_week_actions?: string[]
  watch_list?: string[]
  kpi_movers?: Array<{ metric: string; direction: 'up' | 'down' | 'flat'; comment: string }>
}

interface BusinessHealthReport {
  id: number
  generatedAt: string
  model: string
  kpiSnapshot: any
  insights: BusinessHealthInsights
  tokensIn: number
  tokensOut: number
  costCents: number
}

function GiveawaySubmissionsPanel({ showToast }: { showToast: (type: 'success' | 'error', text: string) => void }) {
  const [subs, setSubs] = useState<any[]>([])
  const [loading, setLoading] = useState(true)
  const [filter, setFilter] = useState<'all' | 'pending' | 'approved' | 'rejected'>('pending')
  const [busy, setBusy] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const q = filter === 'all' ? '' : `?status=${filter}`
      const r = await fetch(`/api/admin/giveaway/submissions${q}`, { cache: 'no-store' })
      const j = await r.json()
      setSubs(Array.isArray(j?.submissions) ? j.submissions : [])
    } catch { setSubs([]) } finally { setLoading(false) }
  }, [filter])
  useEffect(() => { load() }, [load])

  async function moderate(submissionId: string, patch: any) {
    setBusy(submissionId)
    try {
      const r = await fetch('/api/admin/giveaway/submissions', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ submissionId, ...patch }),
      })
      const j = await r.json()
      if (!r.ok) throw new Error(j?.error || 'Failed')
      showToast('success', 'Updated.')
      load()
    } catch (e: any) { showToast('error', e?.message || 'Failed') } finally { setBusy(null) }
  }

  const statusColor: Record<string, string> = { pending: 'text-amber-300', approved: 'text-emerald-300', rejected: 'text-red-300' }

  return (
    <div className="bg-zinc-900/40 border border-zinc-800 rounded-xl p-5">
      <div className="flex items-center justify-between gap-3 flex-wrap mb-4">
        <div>
          <h3 className="text-sm font-semibold text-white">Giveaway video submissions</h3>
          <p className="text-xs text-zinc-500 mt-0.5">Judged skill contest. Approve to publish to the public showcase. Score is admin-only.</p>
        </div>
        <div className="flex rounded-lg overflow-hidden border border-zinc-700">
          {(['pending', 'approved', 'rejected', 'all'] as const).map(f => (
            <button key={f} onClick={() => setFilter(f)}
              className={`px-3 py-1.5 text-xs font-semibold capitalize ${filter === f ? 'bg-red-500/20 text-red-300' : 'bg-zinc-800 text-zinc-400 hover:text-zinc-200'}`}>{f}</button>
          ))}
        </div>
      </div>
      {loading ? (
        <div className="text-sm text-zinc-500">Loading…</div>
      ) : subs.length === 0 ? (
        <div className="text-sm text-zinc-500">No {filter === 'all' ? '' : filter} submissions.</div>
      ) : (
        <div className="space-y-3">
          {subs.map((s: any) => (
            <div key={s.id} className="rounded-lg border border-zinc-700/60 bg-zinc-800/30 p-4">
              <div className="flex items-start justify-between gap-3 flex-wrap">
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-white">{s.title || 'Untitled entry'}</div>
                  <div className="text-xs text-zinc-400">{s.name || '—'} · <span className="font-mono">{s.email}</span></div>
                  <a href={s.videoUrl} target="_blank" rel="noreferrer" className="text-xs text-sky-300 hover:text-sky-200 break-all">{s.videoUrl} ↗</a>
                  {s.caption && <p className="text-xs text-zinc-400 mt-1">{s.caption}</p>}
                </div>
                <div className="flex flex-col items-end gap-1 flex-shrink-0">
                  <span className={`text-[11px] font-bold uppercase ${statusColor[s.status] || 'text-zinc-400'}`}>{s.status}</span>
                  {s.featured && <span className="text-[10px] font-bold text-red-300">★ Featured</span>}
                  {s.adminScore != null && <span className="text-[11px] text-zinc-400">Score {s.adminScore}</span>}
                </div>
              </div>
              <div className="flex items-center gap-2 mt-3 flex-wrap">
                <input
                  type="number" min={0} max={100} placeholder="Score"
                  defaultValue={s.adminScore ?? ''}
                  onBlur={e => { const v = e.target.value === '' ? null : Number(e.target.value); if (v !== (s.adminScore ?? null)) moderate(s.id, { score: v }) }}
                  className="w-20 px-2 py-1 bg-zinc-900 border border-zinc-700 rounded text-xs text-white font-mono"
                />
                <button disabled={busy === s.id} onClick={() => moderate(s.id, { status: 'approved' })}
                  className="px-3 py-1 rounded text-xs font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 hover:bg-emerald-500/25 disabled:opacity-40">Approve</button>
                <button disabled={busy === s.id} onClick={() => moderate(s.id, { status: 'rejected' })}
                  className="px-3 py-1 rounded text-xs font-semibold bg-red-500/15 text-red-300 border border-red-500/30 hover:bg-red-500/25 disabled:opacity-40">Reject</button>
                <button disabled={busy === s.id} onClick={() => moderate(s.id, { featured: !s.featured })}
                  className="px-3 py-1 rounded text-xs font-semibold bg-zinc-700/50 text-zinc-200 border border-zinc-600 hover:bg-zinc-700 disabled:opacity-40">{s.featured ? 'Unfeature' : 'Feature'}</button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function SalesMixCard() {
  const [days, setDays] = useState(30)
  const [data, setData] = useState<any>(null)
  const [loading, setLoading] = useState(true)
  useEffect(() => {
    let alive = true
    setLoading(true)
    fetch(`/api/admin/sales-mix?days=${days}`, { cache: 'no-store' })
      .then(r => r.json())
      .then(d => { if (alive) setData(d?.error ? null : d) })
      .catch(() => { if (alive) setData(null) })
      .finally(() => { if (alive) setLoading(false) })
    return () => { alive = false }
  }, [days])

  const BRAND_COLOR: Record<string, string> = { Gas: '#f59e0b', Electric: '#38bdf8', Diesel: '#a78bfa' }
  const sizeLabel = (s: number) => `${s / 1000}K`

  return (
    <div className="bg-zinc-900/40 border border-zinc-800 rounded-xl p-5">
      <div className="flex items-center justify-between gap-3 flex-wrap mb-4">
        <div>
          <h3 className="text-sm font-semibold text-white">Sales mix — purchased account units</h3>
          <p className="text-xs text-zinc-500 mt-0.5">
            Paid checkouts, last {days} days. Multi-account carts are expanded; checkout revenue is not guessed per line item.
          </p>
        </div>
        <div className="flex rounded-lg overflow-hidden border border-zinc-700">
          {[7, 30, 90].map(d => (
            <button
              key={d}
              onClick={() => setDays(d)}
              className={`px-3 py-1.5 text-xs font-semibold ${days === d ? 'bg-red-500/20 text-red-300' : 'bg-zinc-800 text-zinc-400 hover:text-zinc-200'}`}
            >{d}d</button>
          ))}
        </div>
      </div>

      {loading && !data ? (
        <div className="text-sm text-zinc-500">Loading…</div>
      ) : !data ? (
        <div className="text-sm text-zinc-500">No sales data.</div>
      ) : (
        <>
          { }
          <div className="grid grid-cols-3 gap-3 mb-5">
            {data.brands.map((b: string) => {
              const t = data.brandTotals[b]
              const pct = data.totals.units > 0 ? Math.round((t.units / data.totals.units) * 100) : 0
              return (
                <div key={b} className="rounded-lg border border-zinc-700/60 bg-zinc-800/30 p-3">
                  <div className="flex items-center gap-2 mb-1">
                    <span className="w-2.5 h-2.5 rounded-full" style={{ background: BRAND_COLOR[b] }} />
                    <span className="text-sm font-semibold text-white">{b}</span>
                    <span className="text-xs text-zinc-500 ml-auto">{pct}%</span>
                  </div>
                  <div className="text-lg font-bold text-white">{t.units.toLocaleString()} <span className="text-xs font-normal text-zinc-500">units</span></div>
                </div>
              )
            })}
          </div>

          { }
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-zinc-500 border-b border-zinc-800">
                  <th className="text-left font-medium py-2 pr-3">Brand</th>
                  {data.sizes.map((s: number) => (
                    <th key={s} className="text-right font-medium py-2 px-3">{sizeLabel(s)}</th>
                  ))}
                  <th className="text-right font-medium py-2 pl-3">Total</th>
                </tr>
              </thead>
              <tbody>
                {data.brands.map((b: string) => (
                  <tr key={b} className="border-b border-zinc-800/50">
                    <td className="py-2 pr-3">
                      <span className="inline-flex items-center gap-2">
                        <span className="w-2 h-2 rounded-full" style={{ background: BRAND_COLOR[b] }} />
                        <span className="text-zinc-200 font-medium">{b}</span>
                      </span>
                    </td>
                    {data.sizes.map((s: number) => {
                      const cell = data.grid[b][s]
                      return (
                        <td key={s} className="text-right py-2 px-3 tabular-nums">
                          {cell.units > 0 ? (
                            <span className="text-zinc-200">{cell.units}</span>
                          ) : <span className="text-zinc-700">—</span>}
                        </td>
                      )
                    })}
                    <td className="text-right py-2 pl-3 font-semibold text-white tabular-nums">{data.brandTotals[b].units}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  )
}

function BusinessHealthTab({ showToast }: { showToast: (type: 'success' | 'error', text: string) => void }) {
  const [report, setReport] = useState<BusinessHealthReport | null>(null)
  const [loading, setLoading] = useState(true)
  const [running, setRunning] = useState(false)
  const [history, setHistory] = useState<BusinessHealthReport[]>([])
  const [historyOpen, setHistoryOpen] = useState(false)

  const fetchLatest = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/business-health')
      const data = await res.json()
      if (res.ok) setReport(data.report)
    } catch (err) {
      console.error('[BusinessHealthTab] fetch latest:', err)
    } finally {
      setLoading(false)
    }
  }, [])

  const fetchHistory = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/business-health?history=14')
      const data = await res.json()
      if (res.ok) setHistory(data.reports || [])
    } catch (err) {
      console.error('[BusinessHealthTab] fetch history:', err)
    }
  }, [])

  useEffect(() => { fetchLatest() }, [fetchLatest])

  const runNow = async () => {
    setRunning(true)
    try {
      const res = await fetch('/api/admin/business-health/run', { method: 'POST' })
      const data = await res.json()
      if (!res.ok) {
        showToast('error', data?.error || `Run failed (HTTP ${res.status})`)
        return
      }
      showToast('success', 'Business-health report generated')
      await fetchLatest()
      if (historyOpen) await fetchHistory()
    } catch (err: any) {
      showToast('error', err?.message || 'Run failed')
    } finally {
      setRunning(false)
    }
  }

  const toggleHistory = async () => {
    const next = !historyOpen
    setHistoryOpen(next)
    if (next && history.length === 0) await fetchHistory()
  }

  if (loading) {
    return <div className="p-8 text-center text-zinc-500">Loading business-health report…</div>
  }

  const insights = report?.insights
  const gradeColor: Record<string, string> = {
    A: 'text-emerald-400 border-emerald-700/60 bg-emerald-900/20',
    B: 'text-lime-400 border-lime-700/60 bg-lime-900/20',
    C: 'text-amber-400 border-amber-700/60 bg-amber-900/20',
    D: 'text-orange-400 border-orange-700/60 bg-orange-900/20',
    F: 'text-red-400 border-red-700/60 bg-red-900/20',
  }
  const statusColor: Record<string, string> = {
    strong: 'bg-emerald-600/20 text-emerald-300',
    okay: 'bg-zinc-700/60 text-zinc-300',
    weak: 'bg-amber-600/20 text-amber-300',
    critical: 'bg-red-600/20 text-red-300',
  }
  const directionIcon: Record<string, string> = { up: '↑', down: '↓', flat: '→' }
  const directionColor: Record<string, string> = { up: 'text-emerald-400', down: 'text-red-400', flat: 'text-zinc-500' }

  return (
    <div className="space-y-5">
      <div className="bg-zinc-800/50 border border-zinc-700/50 rounded-xl px-5 py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-zinc-200 uppercase tracking-wider">Business Health (Opus 4.7)</h3>
          <p className="text-xs text-zinc-500 mt-0.5">
            Auto-generated daily at 08:00 UTC. {report?.generatedAt && <>Last: {new Date(report.generatedAt).toLocaleString()} · {report.model}</>}
          </p>
        </div>
        <div className="flex gap-2">
          <button
            onClick={toggleHistory}
            className="px-3 py-1.5 text-xs font-medium rounded-md bg-zinc-700 hover:bg-zinc-600 text-zinc-200 transition-colors"
          >
            {historyOpen ? 'Hide' : 'View'} History
          </button>
          <button
            onClick={runNow}
            disabled={running}
            className="px-3 py-1.5 text-xs font-medium rounded-md bg-red-600 hover:bg-red-700 text-white transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {running ? 'Running…' : 'Run Now'}
          </button>
        </div>
      </div>

      {!report && (
        <div className="bg-zinc-800/50 border border-zinc-700/50 rounded-xl p-8 text-center text-sm text-zinc-500">
          No reports yet. Click <span className="text-zinc-300">Run Now</span> to generate the first one — the daily cron will take over from there.
        </div>
      )}

      {report && insights && (
        <>
          { }
          <div className="bg-zinc-800/50 border border-zinc-700/50 rounded-xl p-5 flex items-start gap-5">
            {insights.overall_grade && (
              <div className={`w-20 h-20 flex items-center justify-center rounded-xl border-2 text-4xl font-bold ${gradeColor[insights.overall_grade] || 'text-zinc-300 border-zinc-700 bg-zinc-900'}`}>
                {insights.overall_grade}
              </div>
            )}
            <div className="flex-1 min-w-0">
              <h2 className="text-lg font-semibold text-white leading-snug">{insights.headline || 'No headline'}</h2>
              {insights.funnel_observations?.comment && (
                <p className="text-xs text-zinc-400 mt-2">
                  <span className="text-zinc-300">Funnel:</span> {insights.funnel_observations.comment}
                  {insights.funnel_observations.biggest_drop_step && (
                    <> · Biggest drop @ <span className="text-amber-300">{insights.funnel_observations.biggest_drop_step}</span> ({insights.funnel_observations.biggest_drop_pct}%)</>
                  )}
                </p>
              )}
            </div>
          </div>

          { }
          {insights.health_areas && insights.health_areas.length > 0 && (
            <div className="bg-zinc-800/50 border border-zinc-700/50 rounded-xl p-5">
              <h3 className="text-xs font-semibold text-zinc-400 uppercase tracking-wider mb-3">Health Areas</h3>
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                {insights.health_areas.map((h, i) => (
                  <div key={i} className="bg-zinc-900/50 rounded-lg p-3">
                    <div className="flex items-center justify-between mb-1.5">
                      <span className="text-xs font-medium text-zinc-300 capitalize">{h.area.replace(/_/g, ' ')}</span>
                      <span className={`text-[10px] font-semibold uppercase tracking-wider px-1.5 py-0.5 rounded ${statusColor[h.status] || 'bg-zinc-700/60 text-zinc-300'}`}>{h.status}</span>
                    </div>
                    <p className="text-xs text-zinc-400 leading-relaxed">{h.comment}</p>
                  </div>
                ))}
              </div>
            </div>
          )}

          { }
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="bg-zinc-800/50 border border-emerald-900/40 rounded-xl p-4">
              <h4 className="text-xs font-semibold text-emerald-400 uppercase tracking-wider mb-2">What's Working</h4>
              <ul className="text-sm text-zinc-300 space-y-1.5 list-disc list-inside">
                {(insights.what_is_working || []).map((s, i) => <li key={i}>{s}</li>)}
              </ul>
            </div>
            <div className="bg-zinc-800/50 border border-red-900/40 rounded-xl p-4">
              <h4 className="text-xs font-semibold text-red-400 uppercase tracking-wider mb-2">What's Bleeding</h4>
              <ul className="text-sm text-zinc-300 space-y-1.5 list-disc list-inside">
                {(insights.what_is_bleeding || []).map((s, i) => <li key={i}>{s}</li>)}
              </ul>
            </div>
            <div className="bg-zinc-800/50 border border-amber-900/40 rounded-xl p-4">
              <h4 className="text-xs font-semibold text-amber-400 uppercase tracking-wider mb-2">This Week's Actions</h4>
              <ul className="text-sm text-zinc-300 space-y-1.5 list-disc list-inside">
                {(insights.this_week_actions || []).map((s, i) => <li key={i}>{s}</li>)}
              </ul>
            </div>
          </div>

          { }
          {(insights.kpi_movers?.length || insights.watch_list?.length) ? (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {insights.kpi_movers && insights.kpi_movers.length > 0 && (
                <div className="bg-zinc-800/50 border border-zinc-700/50 rounded-xl p-4">
                  <h4 className="text-xs font-semibold text-zinc-400 uppercase tracking-wider mb-2">KPI Movers</h4>
                  <div className="space-y-2">
                    {insights.kpi_movers.map((m, i) => (
                      <div key={i} className="text-sm text-zinc-300 flex items-start gap-2">
                        <span className={`text-lg leading-none ${directionColor[m.direction] || 'text-zinc-500'}`}>{directionIcon[m.direction] || '•'}</span>
                        <span className="flex-1"><span className="text-zinc-200 font-medium">{m.metric}</span> — {m.comment}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
              {insights.watch_list && insights.watch_list.length > 0 && (
                <div className="bg-zinc-800/50 border border-zinc-700/50 rounded-xl p-4">
                  <h4 className="text-xs font-semibold text-zinc-400 uppercase tracking-wider mb-2">Watch List</h4>
                  <ul className="text-sm text-zinc-300 space-y-1.5 list-disc list-inside">
                    {insights.watch_list.map((w, i) => <li key={i}>{w}</li>)}
                  </ul>
                </div>
              )}
            </div>
          ) : null}

          { }
          {historyOpen && (
            <div className="bg-zinc-800/50 border border-zinc-700/50 rounded-xl p-4">
              <h4 className="text-xs font-semibold text-zinc-400 uppercase tracking-wider mb-3">Recent Reports</h4>
              {history.length === 0 ? (
                <div className="text-sm text-zinc-500">No older reports yet.</div>
              ) : (
                <ul className="divide-y divide-zinc-800">
                  {history.map(h => (
                    <li key={h.id} className="py-2 text-sm flex items-center justify-between">
                      <div>
                        <span className="text-zinc-300">{new Date(h.generatedAt).toLocaleString()}</span>
                        {h.insights?.overall_grade && (
                          <span className={`ml-3 text-xs font-semibold px-2 py-0.5 rounded ${gradeColor[h.insights.overall_grade] || 'text-zinc-400'}`}>
                            Grade {h.insights.overall_grade}
                          </span>
                        )}
                      </div>
                      <span className="text-[10px] text-zinc-500">${(h.costCents / 100).toFixed(2)} · {h.tokensIn + h.tokensOut} tok</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          <div className="text-[10px] text-zinc-600 text-right">
            {report.model} · {report.tokensIn.toLocaleString()} in / {report.tokensOut.toLocaleString()} out · ${(report.costCents / 100).toFixed(3)} cost
          </div>
        </>
      )}
    </div>
  )
}

function AIPipelineTab({ showToast }: { showToast: (type: 'success' | 'error', text: string) => void }) {
  const [state, setState] = useState<PipelineState | null>(null)
  const [loading, setLoading] = useState(true)
  const [eventFilter, setEventFilter] = useState<string>('')
  const [expandedEvent, setExpandedEvent] = useState<number | null>(null)

  const [confirmStep, setConfirmStep] = useState<ConfirmStep>('idle')
  const [confirmAction, setConfirmAction] = useState<'enable' | 'disable' | null>(null)
  const [reason, setReason] = useState('')
  const [typedToken, setTypedToken] = useState('')

  const fetchState = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/ai/pipeline/state', { credentials: 'include' })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        showToast('error', data.error || `Failed to load pipeline state (${res.status})`)
        return
      }
      const data: PipelineState = await res.json()
      setState(data)
    } catch (err: any) {
      showToast('error', err?.message || 'Network error')
    } finally {
      setLoading(false)
    }
  }, [showToast])

  useEffect(() => {
    fetchState()
    const interval = setInterval(fetchState, 15_000)
    return () => clearInterval(interval)
  }, [fetchState])

  const openKill = () => {
    setConfirmAction('disable')
    setReason('')
    setTypedToken('')
    setConfirmStep('confirm1')
  }
  const openEnable = () => {
    setConfirmAction('enable')
    setReason('')
    setTypedToken('')
    setConfirmStep('confirm1')
  }
  const closeModal = () => {
    setConfirmStep('idle')
    setConfirmAction(null)
    setReason('')
    setTypedToken('')
  }

  const expectedToken = confirmAction === 'enable' ? 'ENABLE' : 'KILL'

  const submitToggle = async () => {
    if (!confirmAction) return
    if (typedToken !== expectedToken) return
    setConfirmStep('submitting')
    try {
      const res = await fetch('/api/admin/ai/pipeline/toggle', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          enabled: confirmAction === 'enable',
          reason: reason.trim() || undefined,
          confirmToken: expectedToken,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        showToast('error', data.error || `Toggle failed (${res.status})`)
        setConfirmStep('confirm2')
        return
      }
      showToast('success', confirmAction === 'enable' ? 'Pipeline re-enabled' : 'Pipeline KILLED — no Anthropic calls will run')
      closeModal()
      await fetchState()
    } catch (err: any) {
      showToast('error', err?.message || 'Network error')
      setConfirmStep('confirm2')
    }
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center py-12">
        <div className="w-6 h-6 border-2 border-red-500 border-t-transparent rounded-full animate-spin" />
      </div>
    )
  }
  if (!state) {
    return <div className="text-zinc-400 text-sm">Failed to load pipeline state.</div>
  }

  const enabled = state.switch.enabled
  const spendDollars = (state.spend.todayCents / 100).toFixed(2)
  const reservedDollars = (state.spend.reservedCents / 100).toFixed(2)
  const capDollars = (state.spend.capCents / 100).toFixed(0)
  const spendPercent = state.spend.capCents > 0
    ? Math.round((state.spend.todayCents / state.spend.capCents) * 100)
    : 0
  const total24h = Object.values(state.last24h).reduce((a, b) => a + b, 0)

  const filteredEvents = eventFilter
    ? state.recentEvents.filter(e => e.type === eventFilter || e.surface === eventFilter)
    : state.recentEvents
  const eventTypes = Array.from(new Set(state.recentEvents.map(e => e.type))).sort()

  return (
    <div className="space-y-6">
      { }
      <div className={`rounded-xl border p-6 ${enabled ? 'bg-emerald-500/5 border-emerald-500/30' : 'bg-red-500/5 border-red-500/40'}`}>
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div>
            <div className="text-xs font-semibold uppercase tracking-wider text-zinc-500 mb-1">Pipeline status</div>
            <div className={`text-3xl font-black ${enabled ? 'text-emerald-400' : 'text-red-400'}`}>
              {enabled ? '🟢 RUNNING' : '🔴 KILLED'}
            </div>
            <div className="text-xs text-zinc-500 mt-2">
              {state.switch.lastToggledAt ? (
                <>
                  Last toggled {new Date(state.switch.lastToggledAt).toLocaleString()}{' '}
                  {state.switch.lastToggledBy && <>by <span className="text-zinc-300">{state.switch.lastToggledBy}</span></>}
                  {state.switch.lastReason && <> — "{state.switch.lastReason}"</>}
                </>
              ) : (
                'Never toggled (default: enabled)'
              )}
            </div>
          </div>
          <div>
            {enabled ? (
              <button
                onClick={openKill}
                className="px-5 py-3 bg-red-600 hover:bg-red-700 text-white text-sm font-bold rounded-lg shadow-lg shadow-red-900/40"
              >
                Kill Pipeline
              </button>
            ) : (
              <button
                onClick={openEnable}
                className="px-5 py-3 bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-bold rounded-lg shadow-lg shadow-emerald-900/40"
              >
                Re-enable Pipeline
              </button>
            )}
          </div>
        </div>
      </div>

      { }
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCard
          label="Spend today"
          value={`$${spendDollars}`}
          sub={`${spendPercent}% of $${capDollars} cap · $${reservedDollars} held`}
          color={spendPercent > 95 ? 'red' : spendPercent > 80 ? 'amber' : undefined}
        />
        <StatCard label="Events 24h" value={total24h} sub="Across all surfaces" />
        <StatCard
          label="Fix-agent"
          value={state.policy?.auto_fix_enabled ? 'enabled' : 'disabled'}
          sub={state.policy?.auto_merge_after_approval ? 'auto-merge on' : 'auto-merge off'}
          color={state.policy?.auto_fix_enabled ? 'green' : 'amber'}
        />
        <StatCard
          label="Mercury sends"
          value={state.policy?.mercury_send_enabled ? 'enabled' : 'disabled'}
          sub="config/bot/bot-policy.yaml"
          color={state.policy?.mercury_send_enabled ? 'green' : 'amber'}
        />
      </div>

      { }
      <div className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl p-6">
        <h3 className="text-sm font-semibold text-white mb-3">What the pipeline does</h3>
        <ul className="text-xs text-zinc-400 space-y-1.5 leading-relaxed">
          <li>• <span className="text-zinc-200 font-medium">Classifier</span> ({state.policy?.models.classifier ?? '—'}) — routes inbound chat / Discord / email messages to faq_reply, route_to_fix_loop, escalate_human, or hard_block.</li>
          <li>• <span className="text-zinc-200 font-medium">Safety filter</span> ({state.policy?.models.safety_filter ?? '—'}) — vets every generated reply before it goes out.</li>
          <li>• <span className="text-zinc-200 font-medium">FAQ replier</span> ({state.policy?.models.faq_replier ?? '—'}) — answers known questions on Discord/chat.</li>
          <li>• <span className="text-zinc-200 font-medium">Email autoreply</span> ({state.policy?.models.email_autoreply ?? '—'}) — replies to Gmail support threads.</li>
          <li>• <span className="text-zinc-200 font-medium">Bug-reply interpreter</span> ({state.policy?.models.bug_reply_interpreter ?? '—'}) — turns "still broken / fixed" replies into structured verify-loop state.</li>
          <li>• <span className="text-zinc-200 font-medium">Code-fix agent</span> ({state.policy?.models.code_fix_agent ?? '—'}) — drafts unified-diff PRs for incoming error_reports.</li>
          <li className="pt-2 text-zinc-500">Every call flows through <span className="font-mono">reserveBudget → Anthropic API → commitSpend</span>. The kill switch above short-circuits at <span className="font-mono">reserveBudget</span> — when killed, every component above skips its Anthropic call (callers already handle null reservations).</li>
        </ul>
      </div>

      { }
      {state.policy && (
        <div className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl p-6">
          <h3 className="text-sm font-semibold text-white mb-3">
            Config summary
            <span className="text-xs font-normal text-zinc-500 ml-2">(read-only — edit via <span className="font-mono">config/bot/*.yaml</span>)</span>
          </h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-8 gap-y-2 text-xs">
            <ConfigRow k="auto_fix_enabled" v={String(state.policy.auto_fix_enabled)} />
            <ConfigRow k="auto_merge_after_approval" v={String(state.policy.auto_merge_after_approval)} />
            <ConfigRow k="mercury_send_enabled" v={String(state.policy.mercury_send_enabled)} />
            <ConfigRow k="daily_usd_cap" v={`$${state.policy.daily_usd_cap}`} />
            <ConfigRow k="per_signature_cooldown_minutes" v={String(state.policy.per_signature_cooldown_minutes)} />
            <ConfigRow k="max_iterations_per_bug" v={String(state.policy.max_iterations_per_bug)} />
          </div>
        </div>
      )}

      { }
      <div className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl p-6">
        <h3 className="text-sm font-semibold text-white mb-3">Last 24h activity</h3>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-x-6 gap-y-2 text-xs">
          {Object.entries(state.last24h).map(([type, n]) => (
            <div key={type} className="flex items-center justify-between border-b border-zinc-800 py-1.5">
              <span className="text-zinc-400 font-mono">{type}</span>
              <span className={`font-bold tabular-nums ${n > 0 ? 'text-white' : 'text-zinc-600'}`}>{n}</span>
            </div>
          ))}
        </div>
      </div>

      { }
      <div className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl p-6">
        <div className="flex items-center justify-between mb-3 gap-3 flex-wrap">
          <h3 className="text-sm font-semibold text-white">Recent events <span className="text-zinc-500 font-normal">(last 50)</span></h3>
          <select
            value={eventFilter}
            onChange={e => setEventFilter(e.target.value)}
            className="px-3 py-1.5 bg-zinc-800 border border-zinc-700 rounded-md text-xs text-white focus:outline-none focus:border-red-500"
          >
            <option value="">All events</option>
            {eventTypes.map(t => <option key={t} value={t}>{t}</option>)}
          </select>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-zinc-500 border-b border-zinc-700/50">
                <th className="text-left px-2 py-2 font-medium">Time</th>
                <th className="text-left px-2 py-2 font-medium">Type</th>
                <th className="text-left px-2 py-2 font-medium">Surface</th>
                <th className="text-left px-2 py-2 font-medium">Model</th>
                <th className="text-right px-2 py-2 font-medium">Cost</th>
              </tr>
            </thead>
            <tbody>
              {filteredEvents.map(ev => (
                <React.Fragment key={ev.id}>
                  <tr
                    className="border-b border-zinc-800/60 hover:bg-zinc-800/40 cursor-pointer"
                    onClick={() => setExpandedEvent(expandedEvent === ev.id ? null : ev.id)}
                  >
                    <td className="px-2 py-1.5 text-zinc-400 font-mono whitespace-nowrap">
                      {new Date(ev.createdAt).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                    </td>
                    <td className="px-2 py-1.5 text-zinc-200 font-mono">{ev.type}</td>
                    <td className="px-2 py-1.5 text-zinc-400">{ev.surface || '—'}</td>
                    <td className="px-2 py-1.5 text-zinc-400 font-mono">{ev.model || '—'}</td>
                    <td className="px-2 py-1.5 text-right text-zinc-400 tabular-nums">
                      {ev.costCents != null ? `$${(ev.costCents / 100).toFixed(4)}` : '—'}
                    </td>
                  </tr>
                  {expandedEvent === ev.id && (
                    <tr className="bg-zinc-900/40">
                      <td colSpan={5} className="px-2 py-3">
                        <pre className="text-[11px] text-zinc-300 whitespace-pre-wrap font-mono leading-relaxed overflow-x-auto">
                          {JSON.stringify(ev.data, null, 2)}
                        </pre>
                      </td>
                    </tr>
                  )}
                </React.Fragment>
              ))}
              {filteredEvents.length === 0 && (
                <tr>
                  <td colSpan={5} className="px-2 py-6 text-center text-zinc-500">No events.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <div className="mt-3 text-[11px] text-zinc-500">
          For the full audit log, conversations, fix proposals and runbook tester, see{' '}
          <a href="/admin/ai" className="text-red-400 hover:text-red-300 underline">/admin/ai</a>.
        </div>
      </div>

      { }
      {confirmStep !== 'idle' && confirmAction && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
          <div className="bg-zinc-900 border border-zinc-700 rounded-xl max-w-lg w-full shadow-2xl p-6">
            {confirmStep === 'confirm1' && (
              <>
                <h2 className="text-base font-bold text-white mb-2">
                  {confirmAction === 'disable' ? 'Kill the entire AI pipeline?' : 'Re-enable the AI pipeline?'}
                </h2>
                <p className="text-xs text-zinc-400 leading-relaxed mb-4">
                  {confirmAction === 'disable' ? (
                    <>
                      This will block <span className="text-zinc-200 font-semibold">ALL Anthropic API calls</span> — classifier, safety filter, FAQ replies, email auto-replies, bug-reply interpreter, and code-fix agent.
                      Inbound messages still log; no AI-generated responses go out; no PRs get drafted or merged.
                      Persists in the database; re-enable from this same tab.
                    </>
                  ) : (
                    <>
                      This will resume <span className="text-zinc-200 font-semibold">all Anthropic API calls</span>. Classifier, FAQ replies, fix-agent etc. will start running again on the next inbound event.
                    </>
                  )}
                </p>
                <label className="block text-xs font-medium text-zinc-400 mb-1">Reason (logged to audit)</label>
                <textarea
                  value={reason}
                  onChange={e => setReason(e.target.value)}
                  rows={2}
                  placeholder="optional"
                  className="w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-md text-sm text-white placeholder-zinc-600 focus:outline-none focus:border-red-500 resize-none"
                />
                <div className="mt-5 flex justify-end gap-2">
                  <button onClick={closeModal} className="px-4 py-2 text-xs font-semibold rounded-md border border-zinc-600 text-zinc-300 hover:bg-zinc-800">Cancel</button>
                  <button
                    onClick={() => { setTypedToken(''); setConfirmStep('confirm2') }}
                    className={`px-4 py-2 text-xs font-bold rounded-md text-white ${confirmAction === 'disable' ? 'bg-red-600 hover:bg-red-700' : 'bg-emerald-600 hover:bg-emerald-700'}`}
                  >
                    Continue →
                  </button>
                </div>
              </>
            )}

            {(confirmStep === 'confirm2' || confirmStep === 'submitting') && (
              <>
                <h2 className="text-base font-bold text-white mb-2">
                  Type <span className="font-mono text-red-400">{expectedToken}</span> to confirm
                </h2>
                <p className="text-xs text-zinc-400 leading-relaxed mb-4">
                  {confirmAction === 'disable'
                    ? 'This is the final step. Once confirmed, every Anthropic call across the platform will be blocked at the budget reservation layer until you re-enable.'
                    : 'This is the final step. Once confirmed, Anthropic calls resume immediately.'}
                </p>
                <input
                  autoFocus
                  value={typedToken}
                  onChange={e => setTypedToken(e.target.value)}
                  placeholder={expectedToken}
                  disabled={confirmStep === 'submitting'}
                  className="w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-md text-sm font-mono text-white placeholder-zinc-600 focus:outline-none focus:border-red-500"
                />
                <div className="mt-5 flex justify-end gap-2">
                  <button
                    onClick={closeModal}
                    disabled={confirmStep === 'submitting'}
                    className="px-4 py-2 text-xs font-semibold rounded-md border border-zinc-600 text-zinc-300 hover:bg-zinc-800 disabled:opacity-40"
                  >
                    Cancel
                  </button>
                  <button
                    onClick={submitToggle}
                    disabled={typedToken !== expectedToken || confirmStep === 'submitting'}
                    className={`px-4 py-2 text-xs font-bold rounded-md text-white disabled:opacity-30 disabled:cursor-not-allowed ${confirmAction === 'disable' ? 'bg-red-600 hover:bg-red-700' : 'bg-emerald-600 hover:bg-emerald-700'}`}
                  >
                    {confirmStep === 'submitting'
                      ? (confirmAction === 'disable' ? 'Killing…' : 'Enabling…')
                      : (confirmAction === 'disable' ? 'KILL PIPELINE' : 'ENABLE PIPELINE')}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

function ConfigRow({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex items-center justify-between border-b border-zinc-800 py-1.5">
      <span className="text-zinc-400 font-mono">{k}</span>
      <span className="text-zinc-200 font-mono tabular-nums">{v}</span>
    </div>
  )
}
