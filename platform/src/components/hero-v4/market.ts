export const CENTER_PRICE = 100

export const PRICE_MAX = CENTER_PRICE + 17
export const PRICE_MIN = CENTER_PRICE - 17

export const PRICE_CLAMP_MAX = CENTER_PRICE + 15.5
export const PRICE_CLAMP_MIN = CENTER_PRICE - 15.5

export const PRICE_SCALE = 0.085

export function priceToYFrac(price: number): number {
  return (PRICE_MAX - price) / (PRICE_MAX - PRICE_MIN)
}

export const ORTHO_HALF_HEIGHT = ((PRICE_MAX - PRICE_MIN) / 2) * PRICE_SCALE

export const CHART_GROUP_Y = 0

export function priceToWorldY(price: number): number {
  return (price - CENTER_PRICE) * PRICE_SCALE
}

export const TARGET_DIST = 6.5
export const STOP_DIST = 4.0

export const MAX_DIST = Math.max(TARGET_DIST, STOP_DIST)

export const TOP_INSET = 3
export const BOT_INSET = 97
const BAND = PRICE_MAX - PRICE_MIN

const PRICE_HI_VISIBLE = PRICE_MAX - (TOP_INSET / 100) * BAND
const PRICE_LO_VISIBLE = PRICE_MAX - (BOT_INSET / 100) * BAND

export const ENTRY_HI = PRICE_HI_VISIBLE - MAX_DIST
export const ENTRY_LO = PRICE_LO_VISIBLE + MAX_DIST

export interface TradePlan {
  dirSign: 1 | -1
  entry: number
  tgt: number
  stp: number
  plannedCloses: number[]

  step: number

  steps: number
}

export interface MarketState {

  price: number

  trend: number

  plan: TradePlan
}

export type MarketRef = { current: MarketState }

export function clampEntry(price: number): number {
  return Math.min(ENTRY_HI, Math.max(ENTRY_LO, price))
}

function clampPrice(p: number): number {
  return Math.max(PRICE_CLAMP_MIN, Math.min(PRICE_CLAMP_MAX, p))
}

const CONSOLIDATE_MIN = 1
const CONSOLIDATE_MAX = 3

const CONSOLIDATE_ADVERSE_FRAC = 0.22

const CONSOLIDATE_FAVOR_FRAC = 0.28

const IMPULSE_MIN = 3
const IMPULSE_MAX = 5

const MIN_BODY = 2.0

let rngSeed = 0xc0ffee

function rng(): number {

  rngSeed ^= rngSeed << 13
  rngSeed ^= rngSeed >>> 17
  rngSeed ^= rngSeed << 5

  return ((rngSeed >>> 0) % 100000) / 100000
}

export function buildTradePlan(dirSign: 1 | -1, openFrom: number): TradePlan {
  const dir = dirSign
  const entry = clampEntry(openFrom)

  const tgt = clampPrice(entry + dir * TARGET_DIST)
  const stp = clampPrice(entry - dir * STOP_DIST)

  const plannedCloses: number[] = []

  const tgtProfit = (tgt - entry) * dir

  const nConsolidate = CONSOLIDATE_MIN + Math.floor(rng() * (CONSOLIDATE_MAX - CONSOLIDATE_MIN + 1))
  const adverseCap = -CONSOLIDATE_ADVERSE_FRAC * STOP_DIST
  const favorCap = CONSOLIDATE_FAVOR_FRAC * TARGET_DIST
  let lastProfit = 0
  for (let i = 0; i < nConsolidate; i++) {

    const goFavor = i % 2 === 0
    const mag = MIN_BODY + rng() * 0.8
    let profit = goFavor ? lastProfit + mag : lastProfit - mag

    profit = Math.max(adverseCap, Math.min(favorCap, profit))

    if (Math.abs(profit - lastProfit) < MIN_BODY * 0.5) {
      profit = goFavor ? Math.min(favorCap, lastProfit + MIN_BODY) : Math.max(adverseCap, lastProfit - MIN_BODY)
    }
    lastProfit = profit
    plannedCloses.push(clampPrice(entry + dir * profit))
  }

  const fromProfit = lastProfit
  const remaining = Math.max(MIN_BODY, tgtProfit - fromProfit)

  const maxSteps = Math.max(1, Math.floor(remaining / MIN_BODY))
  const wantSteps = IMPULSE_MIN + Math.floor(rng() * (IMPULSE_MAX - IMPULSE_MIN + 1))
  const nImpulse = Math.min(wantSteps, maxSteps)

  for (let i = 1; i <= nImpulse; i++) {
    const profit = fromProfit + (remaining * i) / nImpulse
    plannedCloses.push(clampPrice(entry + dir * profit))
  }

  plannedCloses[plannedCloses.length - 1] = tgt

  return {
    dirSign: dir,
    entry,
    tgt,
    stp,
    plannedCloses,
    step: 0,
    steps: plannedCloses.length,
  }
}

export function stpGuard(plan: TradePlan, price: number): number {
  const gap = 0.6
  if (plan.dirSign > 0) return Math.max(price, plan.stp + gap)
  return Math.min(price, plan.stp - gap)
}
