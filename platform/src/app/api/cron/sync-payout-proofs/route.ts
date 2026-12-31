import { NextRequest, NextResponse } from 'next/server'
import { verifyCronAuth } from '@/lib/cron-auth'
import { put } from '@vercel/blob'
import { sql } from '@vercel/postgres'
import { fetchChannelPayouts } from '@/lib/discord-bot-client'
import { upsertPayoutProof } from '@/lib/db'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const PAYOUT_PROOF_CHANNEL_ID = process.env.DISCORD_PAYOUT_PROOF_CHANNEL_ID?.trim()
const FETCH_LIMIT = 50

export async function GET(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  }

  if (!PAYOUT_PROOF_CHANNEL_ID) return NextResponse.json({ error: 'DISCORD_PAYOUT_PROOF_CHANNEL_ID is not configured' }, { status: 503 })
  if (!process.env.BLOB_READ_WRITE_TOKEN) {

    return NextResponse.json(
      { ok: false, error: 'BLOB_READ_WRITE_TOKEN not configured — create a Vercel Blob store and add the token.' },
      { status: 200 },
    )
  }

  const force = request.nextUrl.searchParams.get('force') === '1'

  try {

    let after: string | undefined
    if (!force) {
      const latestRes = await sql.query(
        `SELECT id FROM discord_payout_proofs WHERE channel_id = $1 ORDER BY id DESC LIMIT 1`,
        [PAYOUT_PROOF_CHANNEL_ID],
      )
      after = latestRes.rows[0]?.id
    }

    const fetched = await fetchChannelPayouts({
      channelId: PAYOUT_PROOF_CHANNEL_ID,
      limit: FETCH_LIMIT,
      after,
    })
    if (!fetched.ok) {
      console.error('[cron/sync-payout-proofs] bot fetch failed:', fetched.error)
      return NextResponse.json({ ok: false, error: fetched.error }, { status: 200 })
    }

    let inserted = 0
    let skipped = 0
    let errors = 0
    const errorSamples: Array<{ messageId: string; error: string }> = []
    for (const msg of fetched.messages) {

      const att = msg.attachments[0]
      if (!att) { skipped++; continue }
      try {
        const bytes = Buffer.from(att.dataBase64, 'base64')
        const ext = (att.filename.match(/\.(png|jpe?g|webp|gif)$/i)?.[1] || 'png').toLowerCase()

        const blob = await put(
          `payout-proofs/${msg.id}.${ext}`,
          bytes,
          {
            access: 'public',
            contentType: att.contentType || `image/${ext}`,
            addRandomSuffix: false,
            allowOverwrite: true,
          },
        )
        const { inserted: didInsert } = await upsertPayoutProof({
          id: msg.id,
          channelId: msg.channelId,
          authorId: msg.authorId,
          authorUsername: msg.authorUsername,
          authorAvatarUrl: msg.authorAvatarUrl,
          content: msg.content,
          imageUrl: blob.url,
          discordAttachmentUrl: att.discordUrl,
          postedAt: msg.postedAt,
        })
        if (didInsert) inserted++
        else skipped++
      } catch (err: any) {
        const msgStr = err?.message || String(err)
        console.error('[cron/sync-payout-proofs] mirror failed for', msg.id, msgStr, err?.stack)
        errors++
        if (errorSamples.length < 5) errorSamples.push({ messageId: msg.id, error: msgStr })
      }
    }

    return NextResponse.json({
      ok: true,
      fetched: fetched.messages.length,
      inserted,
      skipped,
      errors,
      errorSamples,
      cursor: after ?? null,
    })
  } catch (err: any) {
    console.error('[cron/sync-payout-proofs]', err)

    return NextResponse.json({ ok: false, error: err?.message || 'unknown' }, { status: 200 })
  }
}
