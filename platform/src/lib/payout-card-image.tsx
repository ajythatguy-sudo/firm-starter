import * as React from 'react'
import { ImageResponse } from 'next/og'

export async function renderPayoutCardPng(input: {
  firstName: string
  amount: number
  payoutId: string
  verifyHost?: string
}): Promise<Buffer | null> {
  try {
    const amountStr = `$${(Number(input.amount) || 0).toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`
    const host = input.verifyHost || 'example.com'
    const firstName = input.firstName || 'Funded Trader'

    const image = new ImageResponse(
      (
        <div
          style={{
            width: '100%',
            height: '100%',
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between',
            padding: '60px 80px',
            color: '#ffffff',
            fontFamily: 'system-ui, -apple-system, sans-serif',
            background: 'linear-gradient(120deg, #0a0a0a 0%, #14090d 55%, #3a0f1c 100%)',
          }}
        >
          { }
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <div style={{ display: 'flex', alignItems: 'center' }}>
              <span style={{ fontSize: 28, fontWeight: 800, letterSpacing: 6, color: '#ffffff' }}>PILOT&nbsp;</span>
              <span style={{ fontSize: 28, fontWeight: 800, letterSpacing: 6, color: '#DC143C' }}>FUTURES FUNDING</span>
            </div>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                padding: '9px 20px',
                border: '1px solid rgba(220,20,60,0.55)',
                borderRadius: 999,
                fontSize: 19,
                letterSpacing: 3,
                color: '#DC143C',
                fontWeight: 700,
              }}
            >
              VERIFIED PAYOUT
            </div>
          </div>

          { }
          <div style={{ display: 'flex', flexDirection: 'column' }}>
            <span style={{ fontSize: 26, letterSpacing: 8, color: '#b8b8b8', fontWeight: 700, textTransform: 'uppercase' }}>
              Certified Payout
            </span>
            <span style={{ fontSize: 158, fontWeight: 900, color: '#ffffff', lineHeight: 1, marginTop: 10 }}>{amountStr}</span>
            <span style={{ fontSize: 42, fontWeight: 700, color: '#DC143C', marginTop: 14 }}>Paid to {firstName}</span>
          </div>

          { }
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              fontSize: 22,
              color: '#8a8a8a',
              borderTop: '1px solid rgba(255,255,255,0.09)',
              paddingTop: 24,
            }}
          >
            <span>{input.payoutId}</span>
            <span>Verify at {host}</span>
          </div>
        </div>
      ),
      { width: 1200, height: 675 },
    )
    const ab = await image.arrayBuffer()
    return Buffer.from(ab)
  } catch (err: any) {
    console.error('[payout-card-image] render failed:', err?.message)
    return null
  }
}
