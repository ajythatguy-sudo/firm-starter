import { describe, expect, it } from 'vitest'

import { payoutRailSendEnabledForPolicy } from '@/lib/payout-ai-pipeline'

describe('automatic payout rail policy', () => {
  it('requires a separate exact true opt-in for each rail', () => {
    expect(payoutRailSendEnabledForPolicy('ach', {})).toBe(false)
    expect(payoutRailSendEnabledForPolicy('wire', { mercury_send_enabled: 'true' })).toBe(false)
    expect(payoutRailSendEnabledForPolicy('wise', { wise_send_enabled: 1 })).toBe(false)
    expect(payoutRailSendEnabledForPolicy('ach', { mercury_send_enabled: true })).toBe(true)
    expect(payoutRailSendEnabledForPolicy('wise', { wise_send_enabled: true })).toBe(true)
  })

  it('never enables an unsupported/manual-only method', () => {
    expect(payoutRailSendEnabledForPolicy('bank', {
      mercury_send_enabled: true,
      wise_send_enabled: true,
    })).toBe(false)
  })
})
