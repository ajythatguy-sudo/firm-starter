import { NextResponse } from 'next/server'
import { listCatalog } from '@/lib/admin-data-registry'

export const dynamic = 'force-dynamic'

export async function GET() {
  const slugs = listCatalog()
  return NextResponse.json({
    api: 'Pilot Admin Data API',
    version: 1,
    auth: 'Authorization: Bearer $ADMIN_API_KEY',
    base: '/api/admin/data',
    formats: ['json (default)', 'csv (via ?format=csv on slugs that support it)'],
    notes: 'All slugs are GET. Money-touching tables are read-only here — no writes via this surface.',
    slugs,
    example: {
      summary: 'curl -H "Authorization: Bearer $KEY" https://example.com/api/admin/data/summary',
      checkoutFunnel: 'curl -H "Authorization: Bearer $KEY" "https://example.com/api/admin/data/checkout-funnel?days=90"',
    },
  })
}
