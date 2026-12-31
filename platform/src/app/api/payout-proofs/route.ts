import { NextRequest, NextResponse } from 'next/server'
import { getRecentPayoutProofs } from '@/lib/db'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const limitParam = request.nextUrl.searchParams.get('limit')
  const limit = limitParam ? Math.max(1, Math.min(50, parseInt(limitParam, 10) || 20)) : 20

  try {
    const proofs = await getRecentPayoutProofs(limit)
    const payload = {
      proofs: proofs.map(p => ({
        id: p.id,
        username: p.authorUsername,
        avatarUrl: p.authorAvatarUrl,
        imageUrl: p.imageUrl,
        contentSnippet: p.content ? p.content.slice(0, 140) : null,
        postedAt: p.postedAt,
      })),
    }
    return new NextResponse(JSON.stringify(payload), {
      status: 200,
      headers: {
        'content-type': 'application/json',

        'cache-control': 'public, s-maxage=60, stale-while-revalidate=300',
      },
    })
  } catch (err: any) {

    console.error('[GET /api/payout-proofs]', err)
    return NextResponse.json({ proofs: [] }, { status: 200 })
  }
}
