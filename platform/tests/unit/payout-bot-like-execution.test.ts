import { describe, expect, it } from 'vitest'
import {
  analyzeBotLikeExecution,
  type LogicalPosition,
} from '@/lib/payout-conduct-checks'

function position(index: number, holdSeconds: number, netPnl: number): LogicalPosition {
  return {
    positionId: `position-${index}`,
    symbol: 'MESU6',
    side: 'BUY',
    quantity: 1,
    openedAt: `2026-07-10T14:00:${String(index % 60).padStart(2, '0')}.000Z`,
    closedAt: `2026-07-10T14:00:${String(index % 60).padStart(2, '0')}.000Z`,
    grossPnl: netPnl,
    netPnl,
    mae: 0,
    maeAvailable: false,
    mfe: 0,
    mfeAvailable: false,
    holdSeconds,
    sourceTradeIds: [`trade-${index}`],
  }
}

describe('bot-like execution evidence', () => {
  it('surfaces repeated rapid round trips without inventing a published-rule violation', () => {
    const positions = Array.from({ length: 23 }, (_, index) =>
      position(index, 0, index === 22 ? 100.02 : 25),
    )

    expect(analyzeBotLikeExecution(positions)).toMatchObject({
      rapidRoundTrips: 23,
      instantBigWins: 0,
      severity: 'none',
      samples: [],
    })
  })

  it('qualifies a rapid round trip only when net profit reaches the published $200 floor', () => {
    expect(analyzeBotLikeExecution([
      position(1, 1, 199.99),
      position(2, 1, 200),
      position(3, 2, 500),
    ])).toMatchObject({
      rapidRoundTrips: 2,
      instantBigWins: 1,
      severity: 'warn',
    })
  })
})
