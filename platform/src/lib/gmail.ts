import { google, type gmail_v1 } from 'googleapis'
import { collectGmailImageRefs } from './vision'

const GMAIL_CLIENT_ID = process.env.GMAIL_CLIENT_ID
const GMAIL_CLIENT_SECRET = process.env.GMAIL_CLIENT_SECRET
const GMAIL_REFRESH_TOKEN = process.env.GMAIL_REFRESH_TOKEN
const GMAIL_SUPPORT_ADDRESS = process.env.GMAIL_SUPPORT_ADDRESS

let _gmail: gmail_v1.Gmail | null = null
function gmail(): gmail_v1.Gmail {
  if (_gmail) return _gmail
  if (!GMAIL_CLIENT_ID || !GMAIL_CLIENT_SECRET || !GMAIL_REFRESH_TOKEN) {
    throw new Error('[gmail] missing GMAIL_CLIENT_ID / GMAIL_CLIENT_SECRET / GMAIL_REFRESH_TOKEN')
  }
  const oauth2 = new google.auth.OAuth2(GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET)
  oauth2.setCredentials({ refresh_token: GMAIL_REFRESH_TOKEN })
  _gmail = google.gmail({ version: 'v1', auth: oauth2 })
  return _gmail
}

export interface InboundMessage {
  id: string
  threadId: string
  messageIdHeader: string | null
  references: string | null
  from: string
  fromName: string
  subject: string
  body: string
  receivedAt: Date

  labels: string[]

  imageRefs: Array<{
    attachmentId: string
    mediaType: string
    filename: string | null
    size: number | null
  }>
}

export async function listUnreadSupport(
  maxResults = 10,
  ignored?: { domains?: string[]; addresses?: string[] },
): Promise<InboundMessage[]> {
  if (!GMAIL_SUPPORT_ADDRESS) {
    throw new Error('[gmail] GMAIL_SUPPORT_ADDRESS not set')
  }
  const parts: string[] = [
    'is:unread',
    '-in:spam',
    '-label:claude-handled',
    '-label:claude-rate-limited',
    `to:${GMAIL_SUPPORT_ADDRESS}`,
  ]

  for (const domain of ignored?.domains ?? []) {
    const d = String(domain).trim().replace(/^@/, '')
    if (d) parts.push(`-from:${d}`)
  }
  for (const addr of ignored?.addresses ?? []) {
    const a = String(addr).trim()
    if (a) parts.push(`-from:${a}`)
  }
  const q = parts.join(' ')
  const list = await gmail().users.messages.list({
    userId: 'me',
    q,
    maxResults,
  })
  const ids = list.data.messages?.map(m => m.id!).filter(Boolean) ?? []
  if (ids.length === 0) return []

  const messages = await Promise.all(ids.map(id => getMessage(id)))
  return messages.filter((m): m is InboundMessage => m !== null)
}

export async function getMessage(id: string): Promise<InboundMessage | null> {
  try {
    const res = await gmail().users.messages.get({
      userId: 'me',
      id,
      format: 'full',
    })
    const msg = res.data
    const headers = msg.payload?.headers ?? []
    const get = (name: string) =>
      headers.find(h => h.name?.toLowerCase() === name.toLowerCase())?.value ?? null

    const from = get('From') ?? ''
    const subject = get('Subject') ?? '(no subject)'
    const messageIdHeader = get('Message-ID') ?? get('Message-Id')
    const references = get('References')
    const dateStr = get('Date')

    return {
      id: msg.id!,
      threadId: msg.threadId!,
      messageIdHeader,
      references,
      from,
      fromName: parseFromName(from),
      subject,
      body: extractPlainBody(msg.payload),
      receivedAt: dateStr ? new Date(dateStr) : new Date(Number(msg.internalDate) || Date.now()),
      labels: msg.labelIds ?? [],
      imageRefs: collectGmailImageRefs(msg.payload),
    }
  } catch (err: any) {
    console.error('[gmail] getMessage failed:', err?.message)
    return null
  }
}

export async function sendThreadReply(input: {
  threadId: string
  to: string
  subject: string
  body: string
  inReplyTo: string | null
  references?: string | null
}): Promise<{ id: string; threadId: string } | null> {
  if (!GMAIL_SUPPORT_ADDRESS) {
    throw new Error('[gmail] GMAIL_SUPPORT_ADDRESS not set')
  }
  const subject = /^Re:\s/i.test(input.subject) ? input.subject : `Re: ${input.subject}`
  const headers = [
    `From: ${GMAIL_SUPPORT_ADDRESS}`,
    `To: ${input.to}`,
    `Subject: ${subject}`,
    'Content-Type: text/plain; charset=utf-8',
    'MIME-Version: 1.0',
  ]
  if (input.inReplyTo) headers.push(`In-Reply-To: ${input.inReplyTo}`)

  const refs = [input.references, input.inReplyTo].filter(Boolean).join(' ')
  if (refs) headers.push(`References: ${refs}`)

  const raw = Buffer.from(headers.join('\r\n') + '\r\n\r\n' + input.body)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')

  try {
    const res = await gmail().users.messages.send({
      userId: 'me',
      requestBody: {
        threadId: input.threadId,
        raw,
      },
    })
    return { id: res.data.id ?? '', threadId: res.data.threadId ?? input.threadId }
  } catch (err: any) {
    console.error('[gmail] sendThreadReply failed:', err?.message)
    return null
  }
}

export async function markHandled(messageId: string, addLabels: string[] = ['claude-handled']): Promise<void> {
  try {
    const labelIds: string[] = []
    for (const name of addLabels) {
      const id = await ensureLabel(name)
      if (id) labelIds.push(id)
    }
    await gmail().users.messages.modify({
      userId: 'me',
      id: messageId,
      requestBody: {
        addLabelIds: labelIds,
        removeLabelIds: ['UNREAD'],
      },
    })
  } catch (err: any) {
    console.error('[gmail] markHandled failed:', err?.message)
  }
}

export async function ensureLabel(name: string): Promise<string | null> {
  try {
    const list = await gmail().users.labels.list({ userId: 'me' })
    const found = list.data.labels?.find(l => l.name === name)
    if (found?.id) return found.id
    const created = await gmail().users.labels.create({
      userId: 'me',
      requestBody: {
        name,
        labelListVisibility: 'labelHide',
        messageListVisibility: 'hide',
      },
    })
    return created.data.id ?? null
  } catch (err: any) {
    console.error('[gmail] ensureLabel failed:', err?.message)
    return null
  }
}

function parseFromName(from: string): string {
  const m = from.match(/^([^<]+?)\s*<[^>]+>$/)
  return m ? m[1].replace(/^["']|["']$/g, '') : ''
}

function extractPlainBody(payload: gmail_v1.Schema$MessagePart | undefined): string {
  if (!payload) return ''
  const found = findPart(payload, 'text/plain')
  if (found?.body?.data) return decodeBody(found.body.data)
  const html = findPart(payload, 'text/html')
  if (html?.body?.data) return stripHtml(decodeBody(html.body.data))
  if (payload.body?.data) return decodeBody(payload.body.data)
  return ''
}

function findPart(p: gmail_v1.Schema$MessagePart, mime: string): gmail_v1.Schema$MessagePart | null {
  if (p.mimeType === mime) return p
  for (const part of p.parts ?? []) {
    const f = findPart(part, mime)
    if (f) return f
  }
  return null
}

function decodeBody(b64url: string): string {
  return Buffer.from(b64url.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')
}

function stripHtml(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/\s+\n/g, '\n')
    .trim()
}
