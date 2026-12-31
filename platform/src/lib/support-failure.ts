import type { DrawdownFloorAssessment } from '@/lib/support-drawdown'
import { getAccountRules, type AccountStyle, type AccountSizeRule } from '@/lib/accountRules'

export type FailureCause =

  | 'provider_liquidation'

  | 'drawdown_breach'

  | 'inactivity_forfeiture'

  | 'refunded'

  | 'admin_action'

  | 'undetermined'

  | 'not_failed'

export type FailureConfidence = 'proven' | 'recorded' | 'inferred' | 'none'

export const FAILURE_CAUSE_LABEL: Record<FailureCause, string> = {
  provider_liquidation: 'Liquidated by the platform',
  drawdown_breach: 'Max-loss floor breached',
  inactivity_forfeiture: 'Forfeited — 14-day inactivity',
  refunded: 'Refunded / voided',
  admin_action: 'Closed by an admin',
  undetermined: 'Marked failed — cause not established',
  not_failed: 'Not failed',
}

const DEAD_STATUSES: ReadonlySet<string> = new Set([
  'failed', 'blown', 'blownup', 'breached', 'liquidated',
  'cancelled', 'canceled', 'closed', 'disabled', 'expired', 'forfeited',
])

export function isDeadStatus(status: string | null | undefined): boolean {
  if (!status) return false
  return DEAD_STATUSES.has(String(status).toLowerCase().replace(/[^a-z]/g, ''))
}

export interface FailureRuleContext {
  style: AccountStyle

  styleLabel: string
  accountType: string | null

  drawdownType: 'trailing' | 'eod'
  profitTarget: number
  maxDrawdown: number
  minWinningDayPnl: number
  evalContracts: number
  fundedContracts: number

  dailyLossLimit: number | null
  evalConsistencyPct: number | null
  fundedConsistencyPct: number | null
}

export interface FailureBalanceContext {
  startingBalance: number

  currentBalance: number | null

  peakBalance: number | null

  netPnl: number | null

  targetProgressPct: number | null

  targetRemaining: number | null

  givenBackFromPeak: number | null
}

export interface FailureActivityContext {
  tradingDays: number | null
  winningDays: number | null
  tradeCount: number | null
  lastActivityAt: string | null
  daysSinceLastActivity: number | null
}

export interface FailureLifecycleContext {
  status: string | null
  createdAt: string | null
  failedAt: string | null
  inactivityClosedAt: string | null
  refundedAt: string | null
  adminReactivatedAt: string | null
  resetCount: number | null
  resetEligibleUntil: string | null
  provisioningStatus: string | null
  provisioningError: string | null
  grantedBy: string | null
  grantReason: string | null
}

export interface AccountFailureReport {
  cause: FailureCause
  confidence: FailureConfidence

  headline: string

  explanation: string

  limitation: string

  evidence: string[]
  rules: FailureRuleContext
  balance: FailureBalanceContext
  activity: FailureActivityContext
  lifecycle: FailureLifecycleContext

  drawdown: DrawdownFloorAssessment | null
}

function fin(value: unknown): number | null {
  if (value == null || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function usd(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return 'n/a'
  return `${value < 0 ? '-' : ''}$${Math.abs(value).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`
}

function day(iso: string | null | undefined): string {
  if (!iso) return 'an unknown date'
  return String(iso).slice(0, 10)
}

export function daysSince(iso: string | null | undefined, nowMs: number): number | null {
  if (!iso) return null
  const ms = new Date(iso).getTime()
  if (!Number.isFinite(ms)) return null
  return Math.floor((nowMs - ms) / 86_400_000)
}

export function productLabel(style: AccountStyle, billingStyle: string | null | undefined): string {
  if (style !== 'street') return 'Gas'
  return (billingStyle ?? '') === 'instant' ? 'Diesel' : 'Electric'
}

export function resolveRuleContext(input: {
  accountSize: number
  style: AccountStyle
  billingStyle: string | null | undefined
  accountType: string | null | undefined
  usesEodDrawdown: boolean
}): FailureRuleContext {
  const rule: AccountSizeRule = getAccountRules(input.accountSize, input.style)
  return {
    style: input.style,
    styleLabel: productLabel(input.style, input.billingStyle),
    accountType: input.accountType ?? null,
    drawdownType: input.usesEodDrawdown ? 'eod' : 'trailing',
    profitTarget: rule.profitTarget,
    maxDrawdown: rule.maxDrawdown,
    minWinningDayPnl: rule.minWinningDayPnl,
    evalContracts: rule.evalContracts,
    fundedContracts: rule.fundedContracts,
    dailyLossLimit: rule.dailyLossLimit,
    evalConsistencyPct: rule.evalConsistencyPct,
    fundedConsistencyPct: rule.fundedConsistencyPct,
  }
}

export function resolveBalanceContext(input: {
  startingBalance: number
  currentBalance: number | null
  peakBalance: number | null
  profitTarget: number
  isEvaluation: boolean
}): FailureBalanceContext {
  const start = fin(input.startingBalance) ?? 0
  const current = fin(input.currentBalance)
  const peak = fin(input.peakBalance)
  const netPnl = current != null ? current - start : null

  let targetProgressPct: number | null = null
  let targetRemaining: number | null = null
  if (input.isEvaluation && input.profitTarget > 0 && netPnl != null) {
    targetProgressPct = Math.round((netPnl / input.profitTarget) * 1000) / 10
    targetRemaining = netPnl >= input.profitTarget ? null : input.profitTarget - netPnl
  }

  return {
    startingBalance: start,
    currentBalance: current,
    peakBalance: peak,
    netPnl,
    targetProgressPct,
    targetRemaining,
    givenBackFromPeak: peak != null && current != null ? peak - current : null,
  }
}

const NOT_PROVEN_CLEAN =
  'A provider sample at or below the floor proves a breach; the absence of one does not prove the account stayed above it. '
  + 'Providers enforce against live equity between our samples, so an intraday dip that recovered is invisible here.'

export function classifyFailure(input: {
  lifecycle: FailureLifecycleContext
  drawdown: DrawdownFloorAssessment | null
  balance: FailureBalanceContext
  activity: FailureActivityContext
  rules: FailureRuleContext
}): Pick<AccountFailureReport, 'cause' | 'confidence' | 'headline' | 'explanation' | 'limitation' | 'evidence'> {
  const { lifecycle, drawdown, balance, rules } = input
  const evidence: string[] = []

  const dd = drawdown
  const worst = dd?.worst ?? null

  if (lifecycle.failedAt) evidence.push(`Lifecycle marked failed on ${day(lifecycle.failedAt)}.`)
  if (dd?.providerTerminalStatus) {
    evidence.push(`Provider reports this account as "${dd.providerTerminalStatus}".`)
  }
  if (worst) {
    evidence.push(
      worst.buffer <= 0
        ? `Worst sample: ${usd(worst.riskValue)} against a floor of ${usd(worst.floor)} on ${day(worst.at)} — ${usd(worst.buffer)} THROUGH the line.`
        : `Closest approach: ${usd(worst.riskValue)} against a floor of ${usd(worst.floor)} on ${day(worst.at)} — ${usd(worst.buffer)} of room left.`,
    )
  }
  if (dd) evidence.push(`${dd.framesChecked} provider sample(s) walked from ${dd.source}${dd.truncated ? ' (row cap hit — most recent only)' : ''}.`)
  if (balance.netPnl != null) evidence.push(`Net P&L ${usd(balance.netPnl)} against a ${usd(balance.startingBalance)} start.`)
  if (balance.givenBackFromPeak != null && balance.givenBackFromPeak > 0) {
    evidence.push(`Gave back ${usd(balance.givenBackFromPeak)} from a peak of ${usd(balance.peakBalance)}.`)
  }

  if (lifecycle.refundedAt) {
    return {
      cause: 'refunded',
      confidence: 'recorded',
      headline: `Refunded on ${day(lifecycle.refundedAt)} — the account was voided, not lost.`,
      explanation:
        'This account was closed because the purchase was refunded. It was not a trading failure and no drawdown rule was breached. '
        + 'If the trader is asking why they lost access, the answer is the refund, not their trading.',
      limitation: 'The refund is a recorded fact. Any drawdown figures below are informational only and did not cause the closure.',
      evidence,
    }
  }

  if (lifecycle.inactivityClosedAt) {

    const alsoBreached = dd?.verdict === 'breached' || !!dd?.providerTerminalStatus
    if (alsoBreached) {
      return {
        cause: 'inactivity_forfeiture',
        confidence: 'inferred',
        headline: `Forfeited for inactivity on ${day(lifecycle.inactivityClosedAt)} — but a floor breach is ALSO on record.`,
        explanation:
          'Two things are true at once here and they point different ways: the 14-day inactivity forfeiture stamped this '
          + 'account closed, AND we hold a provider sample at or below the max-loss floor. The forfeiture cron only closes '
          + 'accounts that were still live, so these should not normally co-exist. '
          + 'Do NOT pick one for the trader — escalate so an admin can say which came first.',
        limitation:
          'AMBIGUOUS. Both markers are real; their ORDER is what decides the answer, and we cannot establish it from what '
          + 'we hold. Quoting either cause on its own would be a guess.',
        evidence,
      }
    }
    return {
      cause: 'inactivity_forfeiture',
      confidence: 'recorded',
      headline: `Forfeited for inactivity on ${day(lifecycle.inactivityClosedAt)} — NOT a blown account.`,
      explanation:
        'This account was closed by the 14-day inactivity forfeiture, not by a drawdown breach. The trader did not blow it — '
        + 'they stopped trading long enough for the forfeiture rule to close it. Do NOT tell them they hit their max loss.',
      limitation:
        'The forfeiture is a recorded fact. The floor figures below describe where the account stood when it went idle — '
        + 'they are context, not the cause.',
      evidence,
    }
  }

  if (dd?.providerTerminalStatus) {
    return {
      cause: 'provider_liquidation',
      confidence: 'proven',
      headline: `Liquidated by the platform — provider status "${dd.providerTerminalStatus}".`,
      explanation:
        `The trading platform's own risk engine closed this account. On a ${rules.styleLabel} account the max loss is `
        + `${usd(rules.maxDrawdown)} measured as a ${rules.drawdownType === 'eod' ? 'end-of-day trailing' : 'trailing intraday'} floor, `
        + 'and the platform enforces that line against live equity. When equity touched the floor, the platform liquidated.',
      limitation:
        'Conclusive that the account was liquidated — the provider reported it directly. The exact moment of the crossing may '
        + 'pre-date the last sample we hold, so quote the date carefully.',
      evidence,
    }
  }

  if (dd?.verdict === 'breached') {
    return {
      cause: 'drawdown_breach',
      confidence: 'proven',
      headline: worst
        ? `Max-loss floor breached on ${day(worst.at)} — ${usd(worst.buffer)} through a floor of ${usd(worst.floor)}.`
        : 'Max-loss floor breached — a provider sample fell at or below the floor.',
      explanation:
        `This is a ${rules.styleLabel} account with a ${usd(rules.maxDrawdown)} max loss, measured as a `
        + `${rules.drawdownType === 'eod' ? 'END-OF-DAY trailing floor (the floor moves up only at session close, never intraday)' : 'TRAILING INTRADAY floor (the floor moves up with every new high-water mark)'}. `
        + `We hold a provider sample at or below that line, which is what a breach is. `
        + (dd.floorKind === 'provider_reported'
          ? 'The floor shown is the platform\'s own published liquidation line, not a figure we recomputed.'
          : 'The floor shown is derived as running peak minus max loss.'),
      limitation:
        'Conclusive: we hold a sample at or below the floor. The true crossing may have happened EARLIER than the timestamp '
        + 'shown — that is the first sample that caught it, not necessarily the moment it happened.',
      evidence,
    }
  }

  if (isDeadStatus(lifecycle.status)) {
    const looksAdministrative = !!lifecycle.grantedBy || !!lifecycle.grantReason
    if (looksAdministrative) {
      return {
        cause: 'admin_action',
        confidence: 'inferred',
        headline: `Marked "${lifecycle.status}" with no breach on record — likely closed administratively.`,
        explanation:
          'Nothing we hold shows a floor breach, a forfeiture, or a refund, and this account carries an admin grant marker. '
          + `That points to an admin closure${lifecycle.grantReason ? ` (grant reason on file: "${lifecycle.grantReason}")` : ''}, `
          + 'but it is an inference, not a recorded cause.',
        limitation:
          'INFERRED, not proven. Confirm with an admin before telling the trader anything definitive. '
          + NOT_PROVEN_CLEAN,
        evidence,
      }
    }
    return {
      cause: 'undetermined',
      confidence: 'none',
      headline: `Marked "${lifecycle.status}" — nothing we hold explains why.`,
      explanation:
        'The lifecycle says this account is closed, but there is no floor breach in our samples, no inactivity forfeiture, '
        + 'no refund, and no provider liquidation status. Common reasons this happens: the account was closed on the vendor '
        + 'side without a webhook reaching us, an admin force-failed it, or the provider data never synced. '
        + 'Do NOT guess at a cause with the trader — escalate to an admin.',
      limitation:
        'Nothing is established. Any figures below describe what we hold, which by definition does not include whatever '
        + 'actually closed the account. ' + NOT_PROVEN_CLEAN,
      evidence,
    }
  }

  const buffer = dd?.currentBuffer ?? null
  return {
    cause: 'not_failed',
    confidence: 'none',
    headline: buffer != null
      ? `Account is live — ${usd(buffer)} of room above the floor right now.`
      : `Account is live (status "${lifecycle.status ?? 'unknown'}").`,
    explanation:
      'This account has not failed. The figures below are the current standing: where the floor sits, how much room is left, '
      + 'and how the run has gone so far.',
    limitation: NOT_PROVEN_CLEAN,
    evidence,
  }
}
