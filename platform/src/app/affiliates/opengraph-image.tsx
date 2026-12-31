import { BRAND } from '@/config/brand'
import { ImageResponse } from 'next/og'

export const runtime = 'edge'
export const alt = `Affiliate Program — 10% Recurring Commission | ${BRAND.name}`
export const size = { width: 1200, height: 630 }
export const contentType = 'image/png'

export default async function OG() {
  return new ImageResponse(
    (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          padding: '72px 80px',
          background:
            'linear-gradient(135deg, #DC143C 0%, #B91C1C 50%, #7F1D1D 100%)',
          color: '#fff',
          fontFamily: 'system-ui, -apple-system, sans-serif',
        }}
      >
        <div
          style={{
            fontSize: 22,
            fontWeight: 800,
            letterSpacing: 2,
            textTransform: 'uppercase',
            color: '#fecaca',
          }}
        >
          {BRAND.name} · Affiliate Program
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
          <div style={{ fontSize: 84, fontWeight: 900, lineHeight: 1.0 }}>
            Earn 10%
          </div>
          <div style={{ fontSize: 56, fontWeight: 800 }}>
            Recurring Commission
          </div>
          <div style={{ fontSize: 28, color: '#fecaca', maxWidth: 980 }}>
            Your referrals get 10% off. Weekly payouts. No cap on earnings.
          </div>
        </div>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            fontSize: 22,
            color: '#fecaca',
          }}
        >
          <div>{BRAND.domain}/affiliates</div>
          <div style={{ fontWeight: 800 }}>Transparent dashboard</div>
        </div>
      </div>
    ),
    size,
  )
}
