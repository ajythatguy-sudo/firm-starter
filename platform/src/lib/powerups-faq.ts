export interface PowerupFaq {
  q: string
  a: string
}

export const POWERUPS_FAQ: PowerupFaq[] = [
  {
    q: 'What are Powerups?',
    a: 'Optional paid add-ons for your account. Each one adjusts a specific rule to fit how you actually trade — activated per account, anytime. They are never required.',
  },
  {
    q: 'Which accounts can use Powerups?',
    a: 'Active evaluation and funded accounts. Instant-funded accounts are not eligible for Powerups.',
  },
  {
    q: 'What does a conduct waiver actually do?',
    a: 'It stands down one specific payout-conduct rule on your next payout, so that payout is not flagged for that behavior. Conduct waivers are single-use: once your next payout is evaluated the waiver is spent — whether or not that rule came up — and you buy it again to cover another payout. It does not waive your drawdown, profit target, or trading-day requirements, it only ever covers the one rule you bought, and it never excuses fraud or market manipulation.',
  },
  {
    q: 'How many payouts does a conduct waiver cover?',
    a: 'One. A conduct waiver covers a single payout. After that payout is evaluated the waiver is spent and the slot frees up, so you can buy the same waiver again to cover your next payout. (Balance Boost and Profit Bonus are different — Balance Boost is repeatable while in drawdown, and Profit Bonus stays active on the account.)',
  },
  {
    q: 'How much do Powerups cost?',
    a: 'Per purchase, per account, ranging from $300 to $1,000 depending on the waiver. Each conduct-waiver purchase covers one payout. Balance Boost is priced per $100 added; Profit Bonus pricing is announced at launch.',
  },
  {
    q: 'How do I buy a Powerup?',
    a: 'Go to your Dashboard, open Powerups, choose the account, and purchase. Your card is tokenized securely at our payment processor — we never store card details.',
  },
  {
    q: 'Are Powerups per account or account-wide?',
    a: 'Per account. You choose which account to activate each Powerup on, and it only affects that account.',
  },
  {
    q: 'Are Powerups refundable?',
    a: 'Powerups are non-refundable once activated on an account.',
  },
  {
    q: 'What are Balance Boost and Profit Bonus?',
    a: "Balance Boost lets you add real funds to your balance while in drawdown to climb back toward your starting line. Profit Bonus adds 10% of each winning trade's profit to your balance automatically. Both are coming soon.",
  },
]
