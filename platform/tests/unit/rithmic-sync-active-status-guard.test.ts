import { describe, expect, it } from 'vitest'

import { isRithmicActiveMirrorProtectedStatus } from '@/lib/rithmic/sync'

describe('Rithmic Active mirror status guard', () => {
  it.each([
    'awaiting_agreement',
    'awaiting_activation',
    'pending_activation',
    'provisioning',
    'initialized',
    'repairing',
    'passed',
    'waiting_slot',
    'upgraded',
    'failed',
    'cancelled',
    'disabled',
    'provisioning_failed',
    'refunded',
    'breached',
    'failed_terminal',
  ])('keeps locally-authoritative status %s from being promoted', (status) => {
    expect(isRithmicActiveMirrorProtectedStatus(status)).toBe(true)
  })

  it('does not treat an already-active row as a blocked promotion', () => {
    expect(isRithmicActiveMirrorProtectedStatus('active')).toBe(false)
  })

  it('normalizes legacy status casing and whitespace', () => {
    expect(isRithmicActiveMirrorProtectedStatus(' Awaiting_Agreement ')).toBe(true)
  })
})
