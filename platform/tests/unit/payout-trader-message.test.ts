import { describe, expect, it } from 'vitest'

import {
  buildServerOwnedPayoutDenialMessage,
  payoutRuleTraderLabel,
} from '@/lib/payout-trader-message'
import { PAYOUT_RULE_IDS } from '@/lib/payout-verdict-binding'

describe('server-owned payout denial message', () => {
  it('names the failed rule and its request-bound fact', () => {
    const message = buildServerOwnedPayoutDenialMessage({
      failedRules: [{ id: 'min_trading_days', detail: '5 of 8 required' }],
    })

    expect(message).toContain('minimum trading-day requirement')
    expect(message).toContain('5 of 8 required')
    expect(message).toContain('support@example.com')
  })

  it('never narrates the evidence contract at the trader', () => {

    const message = buildServerOwnedPayoutDenialMessage({
      failedRules: [{ id: 'min_trading_days', detail: '5 of 8 required' }],
    })
    expect(message).not.toMatch(
      /missing provider data|missing evidence|still collecting|will be retried|remains pending|under review|unverifiable/i,
    )
  })

  it('names the exact conduct category', () => {
    expect(
      buildServerOwnedPayoutDenialMessage({ failedRules: [{ id: 'cross_account_hedge' }] }),
    ).toContain('cross-account hedging rule')
    expect(
      buildServerOwnedPayoutDenialMessage({ failedRules: [{ id: 'doubling_down' }] }),
    ).toContain('doubling-down rule')
  })

  it('lists every failed rule so the trader is told everything at once', () => {
    const message = buildServerOwnedPayoutDenialMessage({
      failedRules: [
        { id: 'min_winning_days', detail: '5 of 6 required' },
        { id: 'doubling_down' },
      ],
    })
    expect(message).toContain('minimum winning-day requirement')
    expect(message).toContain('doubling-down rule')
  })

  it('accuses the trader of nothing beyond the rules it was given', () => {

    const message = buildServerOwnedPayoutDenialMessage({
      failedRules: [{ id: 'mae_limit' }],
    })
    expect(message).toContain('single-trade risk (MAE) limit')
    expect(message).not.toContain('accumulated-profit')
    expect(message).not.toContain('winning-day')
  })

  it('stays a denial even when handed no rules at all', () => {

    const message = buildServerOwnedPayoutDenialMessage({ failedRules: [] })
    expect(message).toContain('has been denied')
    expect(message).toContain('published payout rules')
  })

  it('has a trader-facing label for every canonical rule', () => {
    for (const id of PAYOUT_RULE_IDS) {
      const label = payoutRuleTraderLabel(id)
      expect(label, id).toBeTruthy()

      expect(label, id).not.toMatch(/_/)
    }
  })

  it('never denies ON drawdown — but may still say the word', () => {

    expect(Object.values(PAYOUT_RULE_IDS)).not.toContain('drawdown_limit')
    expect(Object.values(PAYOUT_RULE_IDS)).not.toContain('drawdown')

    const message = buildServerOwnedPayoutDenialMessage({
      failedRules: [{
        id: 'mae_limit',
        detail: 'Your worst trade went beyond the 30% limit on your $5,000 drawdown allowance; the worst reached 31.5% of it at its lowest point.',
      }],
    })
    expect(message).toContain('drawdown allowance')
    expect(message).not.toMatch(/drawdown (breach|floor|limit was|violation)/i)
    expect(message).not.toMatch(/breached your drawdown/i)
  })
})
