import { describe, expect, it, vi } from 'vitest'

vi.mock('pg', () => ({ Pool: class {} }))

import {
  isPaidWiseStatus,
  isTerminalWiseStatus,
} from '../../services/discord-bot/src/wise'
import { derivePayoutStage } from '@/lib/payoutStages'

describe('Wise transfer lifecycle classification', () => {
  it.each([
    'bounced_back',
    'incoming_payment_waiting',
    'incoming_payment_initiated',
    'processing',
    'funds_converted',
    'unknown',
    'future_wise_status',
  ])('keeps %s pollable', status => {
    expect(isTerminalWiseStatus(status)).toBe(false)
  })

  it.each([
    'outgoing_payment_sent',
    'cancelled',
    'funds_refunded',
    'charged_back',
  ])('stops polling at conclusive status %s', status => {
    expect(isTerminalWiseStatus(status)).toBe(true)
  })

  it('marks only outgoing_payment_sent as paid', () => {
    expect(isPaidWiseStatus('outgoing_payment_sent')).toBe(true)
    expect(isPaidWiseStatus('bounced_back')).toBe(false)
  })

  it.each(['bounced_back', 'incoming_payment_initiated', 'unknown'])(
    'keeps approved trader UI at Processing while Wise reports %s',
    wiseSendStatus => {
      const stage = derivePayoutStage({ status: 'approved', wiseSendStatus })
      expect(stage.currentKey).toBe('processing')
      expect(stage.currentIndex).toBe(4)
    },
  )
})
