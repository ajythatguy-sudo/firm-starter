import { inspectWealthchartsThresholdFrame } from '@/lib/payout-provider-evidence'

export type DrawdownVerdict = 'breached' | 'no_breach_seen' | 'unverifiable'

export type DrawdownFloorKind =

  | 'trailing_intraday'

  | 'eod_trailing'

  | 'provider_reported'

export interface DrawdownFrame {

  at: string

  riskValue: number

  floor: number
}

export interface DrawdownFloorAssessment {
  verdict: DrawdownVerdict
  floorKind: DrawdownFloorKind

  maxLoss: number | null

  currentFloor: number | null

  currentRiskValue: number | null

  currentBuffer: number | null

  worst: (DrawdownFrame & { buffer: number }) | null

  framesChecked: number

  framesSkipped: number

  truncated: boolean

  source: string

  providerTerminalStatus: string | null

  limitation: string

  summary: string
}

const NOT_A_CLEAN_BILL =
  'A sample at or below the floor proves a breach; the absence of one does not prove the account stayed above it. '
  + 'Providers enforce against live equity between our samples, so an intraday dip that recovered before the next sample is invisible here.'

const TERMINAL_STATUS_TOKENS = new Set([
  'blownup',
  'blown',
  'challengefailed',
  'liquidated',

  'tradingrulemaxdd',
])

export function isTerminalProviderStatus(status: string | null | undefined): boolean {
  if (!status) return false
  return TERMINAL_STATUS_TOKENS.has(String(status).toLowerCase().replace(/[^a-z0-9]/g, ''))
}

function fin(value: unknown): number | null {
  if (value == null || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function usd(value: number | null): string {
  if (value == null) return 'n/a'
  return `${value < 0 ? '-' : ''}$${Math.abs(value).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`
}

function finish(
  partial: Omit<DrawdownFloorAssessment, 'limitation' | 'summary'>,
): DrawdownFloorAssessment {
  const { verdict, worst, framesChecked, providerTerminalStatus, truncated } = partial

  let limitation: string
  let summary: string

  if (providerTerminalStatus) {
    limitation = 'Conclusive: the provider reported this account as already liquidated. No inference was needed.'
    summary = `BREACHED — the provider reports this account as ${providerTerminalStatus}.`
  } else if (verdict === 'breached') {
    limitation = 'Conclusive: we hold a provider sample at or below the floor. '
      + 'The true breach may have happened EARLIER than the timestamp shown — that is the first sample that caught it, not necessarily the moment of the crossing.'
    summary = worst
      ? `BREACHED — on ${worst.at.slice(0, 10)} the account was at ${usd(worst.riskValue)} against a floor of ${usd(worst.floor)} (${usd(worst.buffer)} through the line).`
      : 'BREACHED — a provider sample fell at or below the floor.'
  } else if (verdict === 'unverifiable') {
    limitation = 'No usable floor/balance samples are held for this account, so NOTHING is established either way. '
      + 'Do not tell the trader the account is clean. Escalate to an admin if the answer matters.'
    summary = 'UNVERIFIABLE — no usable drawdown data held for this account.'
  } else {
    limitation = NOT_A_CLEAN_BILL
      + (truncated ? ' The walk also hit its row cap, so it covers only the most recent samples.' : '')
    summary = worst
      ? `No breach seen in ${framesChecked} sample(s). Closest approach: ${usd(worst.buffer)} above the floor on ${worst.at.slice(0, 10)}.`
      : `No breach seen in ${framesChecked} sample(s).`
  }

  return { ...partial, limitation, summary }
}

export interface WcThresholdFrameLike {
  observedAt: string
  balance: number | null
  equity: number | null
  liquidationThreshold: number | null
  providerPayloadPresent: boolean
}

export function assessWealthchartsFloor(input: {
  frames: WcThresholdFrameLike[]
  truncated: boolean
  maxLoss: number | null
  providerStatus: string | null
}): DrawdownFloorAssessment {
  const base = {
    floorKind: 'provider_reported' as DrawdownFloorKind,
    maxLoss: input.maxLoss,
    truncated: input.truncated,
    source: 'wealthcharts_liquidation_threshold',
  }

  if (isTerminalProviderStatus(input.providerStatus)) {
    return finish({
      ...base,
      verdict: 'breached',
      currentFloor: null,
      currentRiskValue: null,
      currentBuffer: null,
      worst: null,
      framesChecked: 0,
      framesSkipped: 0,
      providerTerminalStatus: input.providerStatus,
    })
  }

  let framesChecked = 0
  let framesSkipped = 0
  let breached = false
  let worst: (DrawdownFrame & { buffer: number }) | null = null
  let latest: { floor: number; riskValue: number } | null = null

  for (const frame of input.frames) {
    const evidence = inspectWealthchartsThresholdFrame({
      balance: frame.balance,
      equity: frame.equity,
      liquidationThreshold: frame.liquidationThreshold,
      providerPayloadPresent: frame.providerPayloadPresent,
    })
    if (evidence.status !== 'checked') {

      if (evidence.status === 'missing') framesSkipped++
      continue
    }
    framesChecked++
    if (evidence.breached) breached = true

    latest = { floor: evidence.threshold, riskValue: evidence.riskValue }
    if (worst == null || evidence.buffer < worst.buffer) {
      worst = {
        at: frame.observedAt,
        riskValue: evidence.riskValue,
        floor: evidence.threshold,
        buffer: evidence.buffer,
      }
    }
  }

  return finish({
    ...base,
    verdict: breached ? 'breached' : framesChecked > 0 ? 'no_breach_seen' : 'unverifiable',
    currentFloor: latest?.floor ?? null,
    currentRiskValue: latest?.riskValue ?? null,
    currentBuffer: latest ? latest.riskValue - latest.floor : null,
    worst,
    framesChecked,
    framesSkipped,
    providerTerminalStatus: null,
  })
}

export interface BalanceSampleLike {

  at: string

  balance: number | null

  equity?: number | null

  peakBalance?: number | null
}

export function assessTrailingFloor(input: {
  samples: BalanceSampleLike[]
  truncated: boolean
  maxLoss: number | null
  startingBalance: number
  floorKind: DrawdownFloorKind
  providerStatus: string | null
  source: string
}): DrawdownFloorAssessment {
  const base = {
    floorKind: input.floorKind,
    maxLoss: input.maxLoss,
    truncated: input.truncated,
    source: input.source,
  }

  if (isTerminalProviderStatus(input.providerStatus)) {
    return finish({
      ...base,
      verdict: 'breached',
      currentFloor: null,
      currentRiskValue: null,
      currentBuffer: null,
      worst: null,
      framesChecked: 0,
      framesSkipped: 0,
      providerTerminalStatus: input.providerStatus,
    })
  }

  const maxLoss = fin(input.maxLoss)
  if (maxLoss == null || maxLoss <= 0) {

    return finish({
      ...base,
      verdict: 'unverifiable',
      currentFloor: null,
      currentRiskValue: null,
      currentBuffer: null,
      worst: null,
      framesChecked: 0,
      framesSkipped: input.samples.length,
      providerTerminalStatus: null,
    })
  }

  let peak = fin(input.startingBalance) ?? 0
  let framesChecked = 0
  let framesSkipped = 0
  let breached = false
  let worst: (DrawdownFrame & { buffer: number }) | null = null
  let latest: { floor: number; riskValue: number } | null = null

  for (const sample of input.samples) {
    const balance = fin(sample.balance)
    if (balance == null) {
      framesSkipped++
      continue
    }

    const providerPeak = fin(sample.peakBalance)
    if (providerPeak != null && providerPeak > peak) peak = providerPeak
    if (balance > peak) peak = balance

    const equity = fin(sample.equity)
    const riskValue = equity != null ? equity : balance
    const floor = peak - maxLoss
    const buffer = riskValue - floor

    framesChecked++
    if (buffer <= 0) breached = true
    latest = { floor, riskValue }
    if (worst == null || buffer < worst.buffer) {
      worst = { at: sample.at, riskValue, floor, buffer }
    }
  }

  return finish({
    ...base,
    verdict: breached ? 'breached' : framesChecked > 0 ? 'no_breach_seen' : 'unverifiable',
    currentFloor: latest?.floor ?? null,
    currentRiskValue: latest?.riskValue ?? null,
    currentBuffer: latest ? latest.riskValue - latest.floor : null,
    worst,
    framesChecked,
    framesSkipped,
    providerTerminalStatus: null,
  })
}

export function assessVolumetricaLiveFloor(input: {

  observedAt: string
  balance: number | null
  equity: number | null

  stopDrawdownBalance: number | null
  maxLoss: number | null

  providerStatus: string | null
}): DrawdownFloorAssessment {
  const balance = fin(input.balance)
  const equity = fin(input.equity)
  const floor = fin(input.stopDrawdownBalance)
  const riskValue = equity != null ? equity : balance

  const base = {
    floorKind: 'provider_reported' as DrawdownFloorKind,
    maxLoss: input.maxLoss,
    truncated: false,
    source: 'volumetrica_live_account',
  }

  const complete = floor != null && riskValue != null
  const buffer = complete ? (riskValue as number) - (floor as number) : null
  const worst = complete
    ? { at: input.observedAt, riskValue: riskValue as number, floor: floor as number, buffer: buffer as number }
    : null

  if (isTerminalProviderStatus(input.providerStatus)) {
    return finish({
      ...base,
      verdict: 'breached',
      currentFloor: floor,
      currentRiskValue: riskValue,
      currentBuffer: buffer,
      worst,
      framesChecked: complete ? 1 : 0,
      framesSkipped: 0,
      providerTerminalStatus: input.providerStatus,
    })
  }

  if (!complete) {
    return finish({
      ...base,
      verdict: 'unverifiable',
      currentFloor: null,
      currentRiskValue: null,
      currentBuffer: null,
      worst: null,
      framesChecked: 0,
      framesSkipped: 1,
      providerTerminalStatus: null,
    })
  }

  return finish({
    ...base,
    verdict: (buffer as number) <= 0 ? 'breached' : 'no_breach_seen',
    currentFloor: floor,
    currentRiskValue: riskValue,
    currentBuffer: buffer,
    worst,
    framesChecked: 1,
    framesSkipped: 0,
    providerTerminalStatus: null,
  })
}

export function defaultMaxLossForSize(size: number): number {
  if (size >= 150_000) return 5_000
  if (size >= 100_000) return 3_500
  if (size >= 50_000) return 2_000
  return 1_000
}
