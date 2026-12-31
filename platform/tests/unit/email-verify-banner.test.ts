import { describe, it, expect } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import React from 'react'
import EmailVerifyBanner from '@/components/dashboard-v4/EmailVerifyBanner'

function render(props: { email?: string } = {}) {
  return renderToStaticMarkup(
    React.createElement(EmailVerifyBanner, { email: props.email, onVerified: () => {} }),
  )
}

describe('EmailVerifyBanner — the v4 spot to enter a verification code', () => {
  it('renders exactly six single-digit code inputs', () => {
    const html = render({ email: 'trader@example.com' })
    const inputs = html.match(/<input[^>]*maxlength="1"/gi) || []
    expect(inputs).toHaveLength(6)
  })

  it('offers both actions — verify and request a fresh code', () => {
    const html = render({ email: 'trader@example.com' })
    expect(html).toContain('Verify email')
    expect(html).toContain('Send a new code')
  })

  it('masks the mailbox instead of printing it in full', () => {
    const html = render({ email: 'trader@example.com' })
    expect(html).not.toContain('trader@example.com')
    expect(html).toContain('tr****@example.com')
  })

  it('still renders a usable form when /api/auth/me returned no email', () => {
    const html = render({})
    expect(html).toContain('your email')
    expect((html.match(/<input[^>]*maxlength="1"/gi) || [])).toHaveLength(6)
  })

  it('marks the first box as the one-time-code target for OS autofill', () => {
    const html = render({ email: 'a@b.com' })

    expect(html).toMatch(/autocomplete="one-time-code"/i)
  })
})

describe('DashboardV4Live wiring', () => {
  it('renders the banner from the live wrapper, gated on emailVerified === false', async () => {
    const src = await import('node:fs').then((fs) =>
      fs.readFileSync(
        new URL('../../src/components/dashboard-v4/DashboardV4Live.tsx', import.meta.url),
        'utf8',
      ),
    )
    expect(src).toContain('EmailVerifyBanner')

    expect(src).toContain('fullUser.emailVerified === false')
  })
})
