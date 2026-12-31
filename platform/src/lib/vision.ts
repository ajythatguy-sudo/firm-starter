import type Anthropic from '@anthropic-ai/sdk'
import { google } from 'googleapis'

export type VisionImage = Anthropic.ImageBlockParam

export const MAX_IMAGES_PER_CALL = 20

const SUPPORTED_MEDIA_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
])

const GMAIL_CLIENT_ID = process.env.GMAIL_CLIENT_ID
const GMAIL_CLIENT_SECRET = process.env.GMAIL_CLIENT_SECRET
const GMAIL_REFRESH_TOKEN = process.env.GMAIL_REFRESH_TOKEN

let _gmail: ReturnType<typeof google.gmail> | null = null
function gmail() {
  if (_gmail) return _gmail
  if (!GMAIL_CLIENT_ID || !GMAIL_CLIENT_SECRET || !GMAIL_REFRESH_TOKEN) {
    throw new Error('[vision] Gmail OAuth env not configured')
  }
  const oauth2 = new google.auth.OAuth2(GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET)
  oauth2.setCredentials({ refresh_token: GMAIL_REFRESH_TOKEN })
  _gmail = google.gmail({ version: 'v1', auth: oauth2 })
  return _gmail
}

export interface GmailImageRef {
  attachmentId: string
  mediaType: string
  filename: string | null

  size: number | null
}

export function collectGmailImageRefs(payload: any): GmailImageRef[] {
  const out: GmailImageRef[] = []
  function visit(part: any) {
    if (!part) return
    const mime = String(part.mimeType || '').toLowerCase()
    const attachmentId = part.body?.attachmentId
    if (mime.startsWith('image/') && SUPPORTED_MEDIA_TYPES.has(mime) && attachmentId) {
      out.push({
        attachmentId,
        mediaType: mime,
        filename: part.filename || null,
        size: part.body?.size ?? null,
      })
    }
    for (const child of part.parts || []) visit(child)
  }
  visit(payload)
  return out
}

export async function fetchGmailVisionImages(
  messageId: string,
  refs: GmailImageRef[],
): Promise<VisionImage[]> {
  if (refs.length === 0) return []
  const capped = refs.slice(0, MAX_IMAGES_PER_CALL)
  const blocks: Array<VisionImage | null> = await Promise.all(
    capped.map(async (ref): Promise<VisionImage | null> => {
      try {
        const res = await gmail().users.messages.attachments.get({
          userId: 'me',
          messageId,
          id: ref.attachmentId,
        })
        const data = res.data.data
        if (!data) return null

        const standardB64 = data.replace(/-/g, '+').replace(/_/g, '/')
        const block: VisionImage = {
          type: 'image',
          source: {
            type: 'base64',
            media_type: ref.mediaType as 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp',
            data: standardB64,
          },
        }
        return block
      } catch (err: any) {
        console.warn('[vision] gmail attachment fetch failed:', err?.message, ref.attachmentId)
        return null
      }
    }),
  )
  return blocks.filter((b): b is VisionImage => b !== null)
}

export function buildDiscordVisionImages(
  attachments: Array<{ url: string; contentType?: string | null }>,
): VisionImage[] {
  const filtered = attachments.filter(a =>
    a.contentType ? SUPPORTED_MEDIA_TYPES.has(a.contentType.toLowerCase()) : false,
  )
  return filtered.slice(0, MAX_IMAGES_PER_CALL).map(a => ({
    type: 'image',
    source: { type: 'url', url: a.url },
  }))
}
