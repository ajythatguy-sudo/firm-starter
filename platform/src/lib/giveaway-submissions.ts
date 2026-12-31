import crypto from 'crypto'
import { sql } from '@vercel/postgres'
import { GIVEAWAY_START_ISO } from '@/config/giveaway'

export type SubmissionStatus = 'pending' | 'approved' | 'rejected'

export interface GiveawaySubmission {
  id: string
  giveawayId: string
  userId: string
  videoUrl: string
  title: string | null
  caption: string | null
  status: SubmissionStatus
  featured: boolean
  createdAt: string

  adminScore?: number | null
  adminNotes?: string | null
}

export function normalizeVideoUrl(raw: string): string | null {
  const url = String(raw || '').trim()
  if (!/^https:\/\//i.test(url)) return null
  let host = ''
  try { host = new URL(url).hostname.toLowerCase().replace(/^www\./, '') } catch { return null }
  const okHost =
    host === 'youtube.com' || host === 'youtu.be' || host === 'm.youtube.com' ||
    host === 'vimeo.com' || host === 'player.vimeo.com' ||
    host === 'streamable.com' || host.endsWith('.streamable.com') ||
    host === 'tiktok.com' || host.endsWith('.tiktok.com') ||
    host === 'instagram.com' || host.endsWith('.instagram.com') ||
    host === 'drive.google.com' ||
    /\.(mp4|mov|webm)(\?|$)/i.test(url)
  if (!okHost) return null
  if (url.length > 500) return null
  return url
}

export interface EligibilityResult {
  eligible: boolean
  reason?: 'blocked' | 'no_qualifying_account'
  message?: string
}

export async function checkSubmissionEligibility(userId: string): Promise<EligibilityResult> {
  const { rows: uRows } = await sql.query(
    `SELECT COALESCE(purchase_blocked, FALSE) AS blocked FROM users WHERE id = $1`,
    [userId],
  )
  if (uRows[0]?.blocked === true) {
    return { eligible: false, reason: 'blocked', message: 'This account is not eligible to enter.' }
  }
  const { rows: aRows } = await sql.query(
    `SELECT 1 FROM accounts
      WHERE user_id = $1 AND status = 'active' AND created_at >= $2
      LIMIT 1`,
    [userId, GIVEAWAY_START_ISO],
  )
  if (aRows.length === 0) {
    return {
      eligible: false,
      reason: 'no_qualifying_account',
      message: 'To enter, you need an active Pilot account opened during the giveaway period.',
    }
  }
  return { eligible: true }
}

function mapRow(r: any, includeAdmin = false): GiveawaySubmission {
  const base: GiveawaySubmission = {
    id: r.id,
    giveawayId: r.giveaway_id,
    userId: r.user_id,
    videoUrl: r.video_url,
    title: r.title ?? null,
    caption: r.caption ?? null,
    status: r.status,
    featured: r.featured === true,
    createdAt: typeof r.created_at === 'string' ? r.created_at : r.created_at?.toISOString?.() ?? '',
  }
  if (includeAdmin) {
    base.adminScore = r.admin_score != null ? Number(r.admin_score) : null
    base.adminNotes = r.admin_notes ?? null
  }
  return base
}

export async function upsertSubmission(input: {
  giveawayId: string
  userId: string
  videoUrl: string
  title?: string
  caption?: string
}): Promise<{ ok: true; submission: GiveawaySubmission } | { ok: false; error: string }> {
  const clean = normalizeVideoUrl(input.videoUrl)
  if (!clean) return { ok: false, error: 'Enter a valid YouTube, Vimeo, TikTok, Instagram, Streamable, Google Drive, or direct video link.' }

  const title = input.title?.trim().slice(0, 120) || null
  const caption = input.caption?.trim().slice(0, 2000) || null

  const { rows: existing } = await sql.query(
    `SELECT id, status FROM giveaway_submissions WHERE giveaway_id = $1 AND user_id = $2`,
    [input.giveawayId, input.userId],
  )
  if (existing.length > 0 && existing[0].status !== 'pending') {
    return { ok: false, error: 'Your submission has already been reviewed and can no longer be edited.' }
  }

  const id = existing[0]?.id ?? `gsub_${crypto.randomBytes(10).toString('hex')}`
  const { rows } = await sql.query(
    `INSERT INTO giveaway_submissions (id, giveaway_id, user_id, video_url, title, caption, status, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,'pending', NOW())
     ON CONFLICT (giveaway_id, user_id) DO UPDATE SET
       video_url = EXCLUDED.video_url,
       title = EXCLUDED.title,
       caption = EXCLUDED.caption,
       status = 'pending',
       updated_at = NOW()
     RETURNING *`,
    [id, input.giveawayId, input.userId, clean, title, caption],
  )
  return { ok: true, submission: mapRow(rows[0]) }
}

export async function getUserSubmission(giveawayId: string, userId: string): Promise<GiveawaySubmission | null> {
  const { rows } = await sql.query(
    `SELECT * FROM giveaway_submissions WHERE giveaway_id = $1 AND user_id = $2`,
    [giveawayId, userId],
  )
  return rows.length ? mapRow(rows[0]) : null
}

export async function getPublicGallery(giveawayId: string, limit = 60): Promise<Array<{
  id: string
  videoUrl: string
  title: string | null
  caption: string | null
  featured: boolean
  displayName: string
}>> {
  const { rows } = await sql.query(
    `SELECT s.id, s.video_url, s.title, s.caption, s.featured,
            u.name AS user_name, u.surname AS user_surname
       FROM giveaway_submissions s
       JOIN users u ON u.id = s.user_id
      WHERE s.giveaway_id = $1 AND s.status = 'approved'
      ORDER BY s.featured DESC, s.created_at DESC
      LIMIT $2`,
    [giveawayId, limit],
  )
  return rows.map((r: any) => ({
    id: r.id,
    videoUrl: r.video_url,
    title: r.title ?? null,
    caption: r.caption ?? null,
    featured: r.featured === true,

    displayName: `${r.user_name || 'Trader'}${r.user_surname ? ' ' + String(r.user_surname)[0] + '.' : ''}`.trim(),
  }))
}

export async function listSubmissionsForAdmin(giveawayId: string, status?: SubmissionStatus): Promise<Array<GiveawaySubmission & { email: string; name: string }>> {
  const clauses = ['s.giveaway_id = $1']
  const params: any[] = [giveawayId]
  if (status) { params.push(status); clauses.push(`s.status = $${params.length}`) }
  const { rows } = await sql.query(
    `SELECT s.*, u.email AS user_email, u.name AS user_name, u.surname AS user_surname
       FROM giveaway_submissions s
       JOIN users u ON u.id = s.user_id
      WHERE ${clauses.join(' AND ')}
      ORDER BY (s.status = 'pending') DESC, s.admin_score DESC NULLS LAST, s.created_at DESC`,
    params,
  )
  return rows.map((r: any) => ({
    ...mapRow(r, true),
    email: r.user_email,
    name: `${r.user_name || ''} ${r.user_surname || ''}`.trim(),
  }))
}

export async function moderateSubmission(input: {
  submissionId: string
  status?: SubmissionStatus
  score?: number | null
  featured?: boolean
  notes?: string | null
  moderatedBy: string
}): Promise<GiveawaySubmission | null> {
  const sets: string[] = []
  const params: any[] = []
  if (input.status) { params.push(input.status); sets.push(`status = $${params.length}`) }
  if (input.score !== undefined) {
    const s = input.score == null ? null : Math.max(0, Math.min(100, Math.round(input.score)))
    params.push(s); sets.push(`admin_score = $${params.length}`)
  }
  if (input.featured !== undefined) { params.push(input.featured); sets.push(`featured = $${params.length}`) }
  if (input.notes !== undefined) { params.push(input.notes); sets.push(`admin_notes = $${params.length}`) }
  params.push(input.moderatedBy); sets.push(`moderated_by = $${params.length}`)
  sets.push('moderated_at = NOW()', 'updated_at = NOW()')
  params.push(input.submissionId)
  const { rows } = await sql.query(
    `UPDATE giveaway_submissions SET ${sets.join(', ')} WHERE id = $${params.length} RETURNING *`,
    params,
  )
  return rows.length ? mapRow(rows[0], true) : null
}
