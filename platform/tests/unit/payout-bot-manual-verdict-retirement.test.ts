import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = process.cwd()
const botIndex = readFileSync(
  resolve(root, 'services/discord-bot/src/index.ts'),
  'utf8',
)
const telegram = readFileSync(
  resolve(root, 'services/discord-bot/src/telegram.ts'),
  'utf8',
)

describe('payout bot manual-verdict retirement', () => {
  it('exposes no Telegram endpoint or message asking a person to approve, deny, or review a payout', () => {
    expect(botIndex).not.toContain('/telegram/notify-manual-review')
    expect(botIndex).not.toContain('/telegram/notify-payout-approved')
    expect(botIndex).not.toContain('notifyManualReviewNeeded')
    expect(botIndex).not.toContain('notifyPayoutApproved')

    expect(telegram).not.toContain('notifyManualReviewNeeded')
    expect(telegram).not.toContain('notifyPayoutApproved')
    expect(telegram).not.toContain('Manual review required')
    expect(telegram).not.toContain('Open admin portal to approve / deny')
  })
})
