import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  send: vi.fn().mockResolvedValue({ data: { id: 'email-1' }, error: null }),
}))

vi.mock('resend', () => ({
  Resend: class {
    emails = { send: mocks.send }
  },
}))

let sendKycRejectedEmail: typeof import('@/lib/email').sendKycRejectedEmail

beforeAll(async () => {
  process.env.RESEND_API_KEY = 'test-key'
  ;({ sendKycRejectedEmail } = await import('@/lib/email'))
})

beforeEach(() => {
  mocks.send.mockClear()
  mocks.send.mockResolvedValue({ data: { id: 'email-1' }, error: null })
})

describe('KYC rejection email guidance', () => {
  it('turns duplicate-personal-data into a no-retry support escalation', async () => {
    await sendKycRejectedEmail(
      'trader@example.com',
      'Trader',
      'DUPLICATE_PERSONAL_DATA',
    )

    const message = mocks.send.mock.calls[0][0]
    expect(message.subject).toBe('Identity verification requires support review')
    expect(message.html).toContain('A previous verification appears to match the same identity details.')
    expect(message.html).toContain('Please do not submit another verification right now.')
    expect(message.html).toContain('Contact support')
    expect(message.html).not.toContain('DUPLICATE_PERSONAL_DATA')
    expect(message.html).not.toContain('all four corners')
    expect(message.html).not.toContain('Resubmit verification')
    expect(message.replyTo).toBe('support@example.com')
  })

  it('keeps photo advice and the retry action for a real capture failure', async () => {
    await sendKycRejectedEmail('trader@example.com', 'Trader', 'DOC_NOT_FOUND')

    const message = mocks.send.mock.calls[0][0]
    expect(message.subject).toBe('Identity verification needs another look')
    expect(message.html).toContain('could not be read clearly')
    expect(message.html).toContain('all four corners visible')
    expect(message.html).toContain('Resubmit verification')
    expect(message.html).not.toContain('DOC_NOT_FOUND')
  })

  it('does not print or invent photo advice for an unknown vendor enum', async () => {
    await sendKycRejectedEmail('trader@example.com', 'Trader', 'UNRECOGNIZED_VENDOR_TAG')

    const message = mocks.send.mock.calls[0][0]
    expect(message.html).toContain('verification provider could not complete this identity check')
    expect(message.html).toContain('Contact support')
    expect(message.html).not.toContain('UNRECOGNIZED_VENDOR_TAG')
    expect(message.html).not.toMatch(/sharp|four corners|resubmit/i)
  })

  it('preserves and escapes an admin-authored trader-safe reason without camera boilerplate', async () => {
    await sendKycRejectedEmail(
      'trader@example.com',
      'Trader',
      'Please use your updated legal name <script>alert(1)</script>.',
    )

    const message = mocks.send.mock.calls[0][0]
    expect(message.html).toContain('Please use your updated legal name &lt;script&gt;alert(1)&lt;/script&gt;.')
    expect(message.html).not.toContain('<script>alert(1)</script>')
    expect(message.html).not.toContain('all four corners')
  })
})
