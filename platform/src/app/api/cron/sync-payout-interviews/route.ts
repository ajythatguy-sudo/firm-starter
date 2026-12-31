import { NextRequest, NextResponse } from 'next/server'
import { verifyCronAuth } from '@/lib/cron-auth'
import { listFolderVideos, getAuthIdentity } from '@/lib/drive'
import { ensureSchema, upsertPayoutInterview } from '@/lib/db'

export const dynamic = 'force-dynamic'
export const maxDuration = 60



export async function GET(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const folderId = process.env.PAYOUT_INTERVIEWS_DRIVE_FOLDER_ID
  if (!folderId) return NextResponse.json({ error: 'PAYOUT_INTERVIEWS_DRIVE_FOLDER_ID is not configured' }, { status: 503 })

  try {
    await ensureSchema()

    const identity = await getAuthIdentity()
    const videos = await listFolderVideos(folderId)
    let upserted = 0
    for (const v of videos) {
      await upsertPayoutInterview({
        driveFileId: v.driveFileId,
        title: v.title,
        mimeType: v.mimeType,
        thumbnailUrl: v.thumbnailUrl,
        durationSeconds: v.durationSeconds,
        driveModifiedAt: v.modifiedAt,
      })
      upserted++
    }
    const hint = videos.length === 0
      ? identity.error
        ? `Drive API rejected auth: "${identity.error}". Likely cause: invalid/expired DRIVE_REFRESH_TOKEN, mismatched DRIVE_CLIENT_ID/SECRET, or Drive API not enabled on the GCP project.`
        : `0 videos found. Make sure the folder is shared with ${identity.email || '<unknown>'} (the OAuth account).`
      : undefined
    return NextResponse.json({
      ok: true,
      folderId,
      authIdentity: identity,
      found: videos.length,
      upserted,
      hint,
    })
  } catch (err: any) {
    console.error('[sync-payout-interviews] outer failure:', err?.message)
    return NextResponse.json({ ok: true, error: err?.message || 'unknown' })
  }
}
