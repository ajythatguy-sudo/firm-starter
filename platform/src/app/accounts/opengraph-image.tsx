import { BRAND } from '@/config/brand'
import { ImageResponse } from 'next/og'

export const runtime = 'edge'
export const alt = `Funded Trading Accounts — $25K, $50K, $100K, $150K from $47 | ${BRAND.name}`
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
            'linear-gradient(135deg, #0F172A 0%, #1E293B 55%, #DC143C 100%)',
          color: '#fff',
          fontFamily: 'system-ui, -apple-system, sans-serif',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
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
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
          <div style={{ fontSize: 72, fontWeight: 900, lineHeight: 1.05 }}>
            Funded Trading Accounts
          </div>
          <div
            style={{
              fontSize: 38,
              fontWeight: 700,
              color: '#fca5a5',
            }}
          >
            $25K · $50K · $100K · $150K — from $47
          </div>
          <div style={{ fontSize: 26, color: '#cbd5e1', maxWidth: 980 }}>
            Two styles — Gas & Electric. Standard · Activation Fee · Diesel
            (instant-funded), one-time pricing. CME futures, dxFeed data, 90% profit split.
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
          <div>{BRAND.domain}/accounts</div>
          <div style={{ color: '#fca5a5', fontWeight: 800 }}>
            No daily loss limit
          </div>
        </div>
      </div>
    ),
    size,
  )
}
