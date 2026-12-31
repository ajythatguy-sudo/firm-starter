import { NextResponse } from 'next/server'
import { getActivePayoutInterviews } from '@/lib/db'
import { driveEmbedUrl } from '@/lib/drive'

export const dynamic = 'force-dynamic'

function shuffleInPlace<T>(arr: T[]): T[] {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[arr[i], arr[j]] = [arr[j], arr[i]]
  }
  return arr
}

export async function GET() {
  try {
    const rows = await getActivePayoutInterviews()
    const videos = rows.map(r => ({
      id: r.id,
      driveFileId: r.driveFileId,
      title: r.title,
      thumbnailUrl: r.thumbnailUrl,
      durationSeconds: r.durationSeconds,
      embedUrl: driveEmbedUrl(r.driveFileId),
    }))

    return NextResponse.json(
      { videos: shuffleInPlace(videos) },
      { headers: { 'cache-control': 'public, s-maxage=300, stale-while-revalidate=600' } },
    )
  } catch (err: any) {
    console.error('[payout-interviews GET] error:', err)
    return NextResponse.json({ videos: [] })
  }
}
