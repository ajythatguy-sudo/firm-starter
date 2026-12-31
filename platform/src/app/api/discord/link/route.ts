import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById } from '@/lib/db'
import { sql } from '@vercel/postgres'
import { assignCommunityRole, syncDiscordRoleForUser, isDiscordConfigured } from '@/lib/discord'

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) {
      return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    }

    const payload = verifyToken(token)
    if (!payload) {
      return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    }

    const user = await getUserById(payload.userId)
    if (!user?.isAdmin) {
      return NextResponse.json({ error: 'Discord linking must use the OAuth flow' }, { status: 403 })
    }

    const body = await request.json()
    const { discordUserId } = body

    if (!discordUserId || typeof discordUserId !== 'string') {
      return NextResponse.json({ error: 'discordUserId is required' }, { status: 400 })
    }

    if (!/^\d{17,20}$/.test(discordUserId)) {
      return NextResponse.json({ error: 'Invalid Discord user ID format' }, { status: 400 })
    }

    const existing = await sql.query(
      'SELECT id FROM users WHERE discord_id = $1 AND id != $2',
      [discordUserId, payload.userId]
    )
    if (existing.rows.length > 0) {
      return NextResponse.json({ error: 'This Discord account is already linked to another user' }, { status: 409 })
    }

    await sql.query(
      'UPDATE users SET discord_id = $1, updated_at = NOW() WHERE id = $2',
      [discordUserId, payload.userId]
    )

    if (isDiscordConfigured()) {
      await assignCommunityRole(discordUserId)
      await syncDiscordRoleForUser(payload.userId)
    }

    return NextResponse.json({ success: true, discordUserId })
  } catch (error: any) {
    console.error('[Discord Link] Error:', error)
    return NextResponse.json({ error: 'Failed to link Discord account' }, { status: 500 })
  }
}

export async function GET(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) {
      return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    }

    const payload = verifyToken(token)
    if (!payload) {
      return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    }

    const result = await sql.query(
      'SELECT discord_id FROM users WHERE id = $1',
      [payload.userId]
    )

    const discordId = result.rows[0]?.discord_id || null

    return NextResponse.json({ linked: !!discordId, discordUserId: discordId })
  } catch (error: any) {
    console.error('[Discord Link] Error:', error)
    return NextResponse.json({ error: 'Failed to get Discord link status' }, { status: 500 })
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) {
      return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    }

    const payload = verifyToken(token)
    if (!payload) {
      return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    }

    await sql.query(
      'UPDATE users SET discord_id = NULL, updated_at = NOW() WHERE id = $1',
      [payload.userId]
    )

    return NextResponse.json({ success: true })
  } catch (error: any) {
    console.error('[Discord Link] Error:', error)
    return NextResponse.json({ error: 'Failed to unlink Discord account' }, { status: 500 })
  }
}
