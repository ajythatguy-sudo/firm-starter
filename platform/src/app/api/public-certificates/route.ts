import { NextResponse } from 'next/server'
import { listPublicPayoutCertificates } from '@/lib/db'

export const dynamic = 'force-dynamic'

function maskTraderName(raw: string | null | undefined): string {
  const tokens = String(raw ?? '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
  if (tokens.length === 0) return 'Trader'
  if (tokens.length === 1) return tokens[0]
  const first = tokens[0]
  const lastInitial = tokens[tokens.length - 1].charAt(0).toUpperCase()
  return `${first} ${lastInitial}.`
}

const PUBLIC_CERT_LIMIT = 150

const CACHE_CONTROL = 'public, s-maxage=60, stale-while-revalidate=300'

export async function GET() {
  try {
    const certs = await listPublicPayoutCertificates(PUBLIC_CERT_LIMIT)
    const certificates = certs.map((c) => ({
      name: maskTraderName(c.traderName),
      amount: c.lifetimeAmount,
      issuedAt: c.issuedAt,
      token: c.verificationToken,
    }))
    return NextResponse.json({ certificates }, { headers: { 'Cache-Control': CACHE_CONTROL } })
  } catch (error) {
    console.error('[api/public-certificates] error:', error)
    return NextResponse.json({ certificates: [] })
  }
}
