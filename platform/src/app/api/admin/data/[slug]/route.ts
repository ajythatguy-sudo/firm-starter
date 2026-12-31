import { NextRequest, NextResponse } from 'next/server'
import { verifyAdminBearer } from '@/lib/admin-bearer-auth'
import { REGISTRY } from '@/lib/admin-data-registry'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

export async function GET(
  request: NextRequest,
  { params }: { params: { slug: string } },
) {
  const auth = verifyAdminBearer(request)
  if (!auth.ok) return auth.response

  const slug = params.slug
  const def = REGISTRY[slug]
  if (!def) {
    return NextResponse.json(
      { error: `Unknown slug "${slug}". GET /api/admin/data for the catalog.` },
      { status: 404 },
    )
  }

  try {
    const data = await def.handler(request)
    return NextResponse.json({ slug, generatedAt: new Date().toISOString(), data })
  } catch (err: any) {
    console.error(`[admin/data/${slug}]`, err)
    return NextResponse.json(
      { error: err?.message || 'Handler failed', slug },
      { status: 500 },
    )
  }
}
