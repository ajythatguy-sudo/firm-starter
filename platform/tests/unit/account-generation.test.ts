import { describe, it, expect } from 'vitest'
import {
  classifyGeneration,
  accountMaxPayoutGross,
  accountMaxPayoutNet,
  maeDenyPct,
  GEN2_FLAT_CAP_USD,
  GAS_MAE_30_EFFECTIVE_ISO,
} from '@/lib/accountRules'

const LEGACY = '2026-05-01T00:00:00Z'
const NEW = '2026-06-10T00:00:00Z'
const POST = '2026-07-01T00:00:00-07:00'

describe('classifyGeneration', () => {
  it('street style → Gen 3, regardless of tier/bonus', () => {
    expect(classifyGeneration({ accountStyle: 'street', splitBasisAt: LEGACY })).toBe(3)
    expect(classifyGeneration({ accountStyle: 'street', splitBasisAt: NEW, legacyMigrationBonus: true })).toBe(3)
  })

  it('legacy-tier Gas → Gen 1', () => {
    expect(classifyGeneration({ accountStyle: 'track', splitBasisAt: LEGACY })).toBe(1)
    expect(classifyGeneration({ accountStyle: null, splitBasisAt: LEGACY })).toBe(1)
  })

  it('locked-window Gas (basis 6/07..6/23) without the legacy bonus → Gen 2', () => {
    expect(classifyGeneration({ accountStyle: 'track', splitBasisAt: NEW })).toBe(2)
  })

  it('Gas with basis ON/AFTER 6/23 → Gen 3 (current contract, NOT the locked cohort)', () => {
    expect(classifyGeneration({ accountStyle: 'track', splitBasisAt: POST })).toBe(3)

    expect(classifyGeneration({ accountStyle: 'track', splitBasisAt: GAS_MAE_30_EFFECTIVE_ISO })).toBe(3)
    expect(classifyGeneration({ accountStyle: null, splitBasisAt: POST })).toBe(3)
  })

  it('UPGRADED Gen 1 (split_basis rewritten to new-tier BUT carries the legacy bonus) → still Gen 1', () => {
    expect(classifyGeneration({ accountStyle: 'track', splitBasisAt: NEW, legacyMigrationBonus: true })).toBe(1)
    expect(classifyGeneration({ accountStyle: 'track', splitBasisAt: POST, legacyMigrationBonus: true })).toBe(1)
  })
})

describe('maeDenyPct — per-generation deny line', () => {
  const FUNDED_LOCKED = '2026-06-15T00:00:00Z'
  const FUNDED_POST = '2026-07-01T00:00:00-07:00'

  it('street (Electric/Diesel) → 50 regardless of generation', () => {
    expect(maeDenyPct('street', 3, FUNDED_POST)).toBe(50)
    expect(maeDenyPct('street', undefined, null)).toBe(50)
  })

  it('Gen 1 (legacy Gas) → 30', () => {
    expect(maeDenyPct('track', 1, '2026-05-10T00:00:00Z')).toBe(30)
  })

  it('Gen 3 NEW GAS (track, basis ≥ 6/23) → 30 — the reclassification must not drag it to 50', () => {
    const gen = classifyGeneration({ accountStyle: 'track', splitBasisAt: POST })
    expect(gen).toBe(3)
    expect(maeDenyPct('track', gen, FUNDED_POST)).toBe(30)
  })

  it('Gen 3 with unknown style → 50 (pre-reclassification Gen 3 was street by definition)', () => {
    expect(maeDenyPct(null, 3, FUNDED_POST)).toBe(50)
    expect(maeDenyPct(undefined, 3, null)).toBe(50)
  })

  it('locked-cohort Gen 2 Gas funded BEFORE 6/23 → keeps its agreed 50', () => {
    const gen = classifyGeneration({ accountStyle: 'track', splitBasisAt: NEW })
    expect(gen).toBe(2)
    expect(maeDenyPct('track', gen, FUNDED_LOCKED)).toBe(50)

    expect(maeDenyPct('track', gen, null)).toBe(50)
  })

  it('Gen 2 basis (eval bought 6/07..6/23) but FUNDED on/after 6/23 → agreed the new 30 line', () => {
    expect(maeDenyPct('track', 2, FUNDED_POST)).toBe(30)
  })

  it('unknown generation falls back per-style (track 30 / street 50)', () => {
    expect(maeDenyPct('track', undefined, null)).toBe(30)
    expect(maeDenyPct('street', undefined, null)).toBe(50)
  })
})

describe('accountMaxPayoutGross / accountMaxPayoutNet — Gen-2 50k exemption', () => {
  const NEW = '2026-06-10T00:00:00Z'
  const LEGACY = '2026-05-01T00:00:00Z'

  it('Gen-2 50k → flat $2,000 gross (NOT the per-size $1,500)', () => {
    const gen2 = classifyGeneration({ accountStyle: 'track', splitBasisAt: NEW })
    expect(gen2).toBe(2)
    expect(accountMaxPayoutGross(50000, NEW, gen2)).toBe(GEN2_FLAT_CAP_USD)
    expect(accountMaxPayoutGross(50000, NEW, gen2)).toBe(2000)

    expect(accountMaxPayoutNet(50000, NEW, gen2)).toBe(1800)
  })

  it('Gen-1 UPGRADED 50k (legacy bonus) → per-size $1,500 gross', () => {
    const gen1 = classifyGeneration({ accountStyle: 'track', splitBasisAt: NEW, legacyMigrationBonus: true })
    expect(gen1).toBe(1)
    expect(accountMaxPayoutGross(50000, NEW, gen1)).toBe(1500)
  })

  it('Gen-1 legacy 50k → per-size $1,500 gross, $1,200 net (80/20)', () => {
    const gen1 = classifyGeneration({ accountStyle: 'track', splitBasisAt: LEGACY })
    expect(gen1).toBe(1)
    expect(accountMaxPayoutGross(50000, LEGACY, gen1)).toBe(1500)
    expect(accountMaxPayoutNet(50000, LEGACY, gen1)).toBe(1200)
  })

  it('Gen-3 Electric 50k → per-size $1,500 gross', () => {
    const gen3 = classifyGeneration({ accountStyle: 'street', splitBasisAt: NEW })
    expect(gen3).toBe(3)
    expect(accountMaxPayoutGross(50000, NEW, gen3)).toBe(1500)
  })

  it('Gen-2 LOCKED cohort (basis < 2026-06-23) = max(per-size, $2,000)', () => {

    const gen2 = classifyGeneration({ accountStyle: 'track', splitBasisAt: NEW })
    expect(gen2).toBe(2)
    expect(accountMaxPayoutGross(25000, NEW, gen2)).toBe(2000)
    expect(accountMaxPayoutGross(100000, NEW, gen2)).toBe(2000)
    expect(accountMaxPayoutGross(150000, NEW, gen2)).toBe(2500)
  })

  it('Gas AFTER the lock boundary = Gen 3, pure per-size — same dollars as the old post-boundary Gen 2 (owner directives 2026-07-04 + 2026-07-08)', () => {
    const BOUNDARY = '2026-06-23T00:00:00-07:00'
    const POST = '2026-07-01T00:00:00-07:00'
    const genBoundary = classifyGeneration({ accountStyle: 'track', splitBasisAt: BOUNDARY })
    const genPost = classifyGeneration({ accountStyle: 'track', splitBasisAt: POST })

    expect(genBoundary).toBe(3)
    expect(genPost).toBe(3)
    expect(accountMaxPayoutGross(25000, BOUNDARY, genBoundary)).toBe(1000)
    expect(accountMaxPayoutGross(25000, POST, genPost)).toBe(1000)
    expect(accountMaxPayoutGross(50000, POST, genPost)).toBe(1500)
    expect(accountMaxPayoutGross(150000, POST, genPost)).toBe(2500)

    expect(accountMaxPayoutGross(25000, undefined, 2)).toBe(1000)
    expect(accountMaxPayoutGross(25000, undefined, 3)).toBe(1000)

    expect(accountMaxPayoutGross(25000, POST, 2)).toBe(1000)
  })
})
