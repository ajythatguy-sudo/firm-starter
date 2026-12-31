import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById } from '@/lib/db'
import { sql } from '@vercel/postgres'
import { syncDiscordRoleForUser, isDiscordConfigured } from '@/lib/discord'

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

    const currentUser = await getUserById(payload.userId)
    if (!currentUser?.isAdmin) {
      return NextResponse.json({ error: 'Admin access required' }, { status: 403 })
    }

    if (!isDiscordConfigured()) {
      return NextResponse.json({ error: 'Discord integration not configured' }, { status: 503 })
    }

    const body = await request.json()
    const { userId } = body

    if (!userId) {
      return NextResponse.json({ error: 'userId is required' }, { status: 400 })
    }

    const user = await getUserById(userId)
    if (!user) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 })
    }

    const result = await syncDiscordRoleForUser(userId)
    if (!result.success && result.error === 'User has no linked Discord account') {
      return NextResponse.json({ error: result.error }, { status: 400 })
    }

    return NextResponse.json(result)
  } catch (error: any) {
    console.error('[Admin Discord] Error:', error)
    return NextResponse.json({ error: 'Failed to sync Discord role' }, { status: 500 })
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

    const currentUser = await getUserById(payload.userId)
    if (!currentUser?.isAdmin) {
      return NextResponse.json({ error: 'Admin access required' }, { status: 403 })
    }

    const result = await sql.query(
      `SELECT u.id, u.email, u.name, u.surname, u.discord_id,
              a.status as account_status
       FROM users u
       LEFT JOIN LATERAL (
         SELECT status FROM accounts WHERE user_id = u.id ORDER BY updated_at DESC LIMIT 1
       ) a ON true
       WHERE u.discord_id IS NOT NULL
       ORDER BY u.updated_at DESC`
    )

    return NextResponse.json({
      users: result.rows.map(row => ({
        id: row.id,
        email: row.email,
        name: row.name,
        surname: row.surname,
        discordId: row.discord_id,
        accountStatus: row.account_status || 'none',
      })),
      total: result.rows.length,
    })
  } catch (error: any) {
    console.error('[Admin Discord] Error:', error)
    return NextResponse.json({ error: 'Failed to get Discord users' }, { status: 500 })
  }
}
