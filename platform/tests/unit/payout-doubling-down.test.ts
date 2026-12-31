import { describe, it, expect } from 'vitest'
import {
  analyzeDoublingDown,
  type LogicalPosition,
} from '@/lib/payout-conduct-checks'

let seq = 0
function pos(opts: {
  symbol: string
  quantity: number
  netPnl: number

  openedAt: string

  closedAt?: string
}): LogicalPosition {
  const id = `pos_${seq++}`

  const open = `${opts.openedAt}:00-05:00`
  const close = opts.closedAt
    ? `${opts.closedAt}:00-05:00`
    : new Date(new Date(open).getTime() + 60_000).toISOString()
  return {
    positionId: id,
    symbol: opts.symbol,
    side: 'long',
    quantity: opts.quantity,
    openedAt: open,
    closedAt: close,
    grossPnl: opts.netPnl,
    netPnl: opts.netPnl,
    mae: 0,
    mfe: 0,
    holdSeconds: 60,
    sourceTradeIds: [id],
  }
}

describe('analyzeDoublingDown — same-instrument gate (2026-06-05 incident)', () => {
  it('counts a same-symbol size-up after a loss as a hard doubling', () => {
    const positions = [
      pos({ symbol: 'NQ', quantity: 1, netPnl: -300, openedAt: '2026-05-22T09:00' }),
      pos({ symbol: 'NQ', quantity: 2, netPnl: 150, openedAt: '2026-05-22T09:10' }),
    ]
    const r = analyzeDoublingDown(positions)
    expect(r.hardDoublings).toBe(1)
    expect(r.severity).toBe('warn')
  })

  it('does NOT count a cross-instrument switch (1 YM → 3 MNQ) as any doubling', () => {

    const positions = [
      pos({ symbol: 'YM', quantity: 1, netPnl: -200, openedAt: '2026-05-22T09:00' }),
      pos({ symbol: 'MNQ', quantity: 3, netPnl: 90, openedAt: '2026-05-22T09:10' }),
    ]
    const r = analyzeDoublingDown(positions)
    expect(r.hardDoublings).toBe(0)
    expect(r.sizeUpsAfterLoss).toBe(0)
    expect(r.severity).toBe('none')
  })

  it('does NOT count a mini→micro switch (1 NQ → 2 MNQ) as a doubling', () => {

    const positions = [
      pos({ symbol: 'NQ', quantity: 1, netPnl: -300, openedAt: '2026-05-26T09:00' }),
      pos({ symbol: 'MNQ', quantity: 2, netPnl: 40, openedAt: '2026-05-26T09:10' }),
    ]
    const r = analyzeDoublingDown(positions)
    expect(r.hardDoublings).toBe(0)
    expect(r.sizeUpsAfterLoss).toBe(0)
    expect(r.severity).toBe('none')
  })

  it('Pablo #0456: all-cross-instrument cluster collapses to a clean 0', () => {

    const positions: LogicalPosition[] = []
    const days = ['2026-05-19', '2026-05-20', '2026-05-21']
    const switches: Array<[string, string]> = [
      ['ES', 'NQ'], ['NQ', 'YM'], ['YM', 'CL'],
    ]
    for (const day of days) {
      let h = 9
      for (const [a, b] of switches) {
        positions.push(pos({ symbol: a, quantity: 1, netPnl: -250, openedAt: `${day}T${pad(h)}:00` }))
        positions.push(pos({ symbol: b, quantity: 3, netPnl: 80, openedAt: `${day}T${pad(h)}:20` }))
        h += 1
      }
    }
    const r = analyzeDoublingDown(positions)
    expect(r.hardDoublings).toBe(0)
    expect(r.severity).toBe('none')
  })

  it('Ismael: mixed cluster keeps only the 3 same-symbol doublings (7 → 3 → warn)', () => {

    const positions: LogicalPosition[] = [

      pos({ symbol: 'NQ', quantity: 1, netPnl: -300, openedAt: '2026-05-22T09:00' }),
      pos({ symbol: 'NQ', quantity: 2, netPnl: 120, openedAt: '2026-05-22T09:15' }),
      pos({ symbol: 'NQ', quantity: 1, netPnl: -280, openedAt: '2026-05-26T10:00' }),
      pos({ symbol: 'NQ', quantity: 2, netPnl: 130, openedAt: '2026-05-26T10:15' }),
      pos({ symbol: 'NQ', quantity: 1, netPnl: -310, openedAt: '2026-05-27T11:00' }),
      pos({ symbol: 'NQ', quantity: 2, netPnl: 140, openedAt: '2026-05-27T11:15' }),

      pos({ symbol: 'YM', quantity: 1, netPnl: -200, openedAt: '2026-05-19T09:00' }),
      pos({ symbol: 'MNQ', quantity: 2, netPnl: 60, openedAt: '2026-05-19T09:10' }),
      pos({ symbol: 'ES', quantity: 1, netPnl: -210, openedAt: '2026-05-28T09:00' }),
      pos({ symbol: 'NQ', quantity: 2, netPnl: 70, openedAt: '2026-05-28T09:10' }),
      pos({ symbol: 'YM', quantity: 1, netPnl: -220, openedAt: '2026-05-29T09:00' }),
      pos({ symbol: 'MNQ', quantity: 3, netPnl: 80, openedAt: '2026-05-29T09:10' }),
      pos({ symbol: 'CL', quantity: 1, netPnl: -190, openedAt: '2026-05-29T13:00' }),
      pos({ symbol: 'NQ', quantity: 2, netPnl: 90, openedAt: '2026-05-29T13:10' }),
    ]
    const r = analyzeDoublingDown(positions)
    expect(r.hardDoublings).toBe(3)
    expect(r.severity).toBe('warn')

    for (const s of r.samples) {
      if (s.type === 'doubling') expect(s.symbolChange).toBe(false)
    }
  })

  it('still terminates on 5+ GENUINE same-symbol doublings (fix is scoped)', () => {
    const positions: LogicalPosition[] = []
    const days = ['2026-05-19', '2026-05-20', '2026-05-21', '2026-05-22', '2026-05-23']
    for (const day of days) {
      positions.push(pos({ symbol: 'NQ', quantity: 1, netPnl: -300, openedAt: `${day}T09:00` }))
      positions.push(pos({ symbol: 'NQ', quantity: 2, netPnl: 120, openedAt: `${day}T09:15` }))
    }
    const r = analyzeDoublingDown(positions)
    expect(r.hardDoublings).toBe(5)
    expect(r.severity).toBe('terminate')
  })
})

function pad(n: number): string {
  return n < 10 ? `0${n}` : String(n)
}
