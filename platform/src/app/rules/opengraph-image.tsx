import { BRAND } from '@/config/brand'
import { ImageResponse } from 'next/og'

export const runtime = 'edge'
export const alt = `Prop Firm Trading Rules — Drawdown, Targets & Payouts | ${BRAND.name}`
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
            'linear-gradient(135deg, #111827 0%, #1F2937 50%, #0F172A 100%)',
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
            color: '#fca5a5',
          }}
        >
          {BRAND.name}
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
          <div style={{ fontSize: 72, fontWeight: 900, lineHeight: 1.05 }}>
            Prop Firm Trading Rules
          </div>
          <div style={{ fontSize: 36, fontWeight: 700, color: '#fca5a5' }}>
            Drawdown · Targets · Payouts
          </div>
          <div style={{ fontSize: 26, color: '#cbd5e1', maxWidth: 980 }}>
            Two styles — Gas (trailing drawdown, no daily loss limit) & Electric
            (end-of-day drawdown). Same eval. 8 trading days / 6 winning days for payouts.
          </div>
        </div>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            fontSize: 22,
            color: '#94a3b8',
          }}
        >
          <div>{BRAND.domain}/rules</div>
          <div style={{ color: '#fca5a5', fontWeight: 800 }}>
            90% profit split
          </div>
        </div>
      </div>
    ),
    size,
  )
}
