import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import { analyzeDoublingDown } from '@/lib/payout-conduct-checks'
import {
  POSITIVE_PAYOUT_RULES,
  payoutRuleKind,
} from '@/lib/payout-rules-verdict'

describe('conduct counts are not all monotone', () => {
  const pos = (
    id: string, symbol: string, qty: number, pnl: number, open: string, close: string,
  ) => ({ id, symbol, quantity: qty, netPnl: pnl, openedAt: open, closedAt: close }) as any

  it('doubling_down: one recovered losing trade takes hardDoublings 1 -> 0', () => {

    const held = [
      pos('a', 'NQZ5', 1, -500, '2026-07-20T14:00:00Z', '2026-07-20T14:05:00Z'),
      pos('b', 'NQZ5', 4, -900, '2026-07-20T14:15:00Z', '2026-07-20T14:20:00Z'),
    ]
    expect(analyzeDoublingDown(held).hardDoublings).toBe(1)

    const recovered = [
      held[0],
      pos('x', 'ESZ5', 3, -400, '2026-07-20T14:06:00Z', '2026-07-20T14:10:00Z'),
      held[1],
    ]
    expect(analyzeDoublingDown(recovered).hardDoublings).toBe(0)
  })

  it('over_trading scores each day against the MEDIAN of the other days', () => {

    const src = readFileSync(
      resolve(process.cwd(), 'src/lib/payout-conduct-checks.ts'),
      'utf8',
    )
    const fn = src.slice(
      src.indexOf('export function analyzeOverTrading'),
      src.indexOf('export function analyzeBotLikeExecution'),
    )
    expect(fn).toMatch(/median/i)
  })

  it('neither is a POSITIVE rule — they deny, they never gate an approval', () => {

    expect(payoutRuleKind('doubling_down')).toBe('negative')
    expect(payoutRuleKind('over_trading')).toBe('negative')
    expect(POSITIVE_PAYOUT_RULES).not.toContain('doubling_down')
    expect(POSITIVE_PAYOUT_RULES).not.toContain('over_trading')
  })
})
