import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { assignCommunityRole, syncDiscordRoleForUser, isDiscordConfigured } from '@/lib/discord'
import { cache } from '@/lib/cache'

export const dynamic = 'force-dynamic'

const DISCORD_API = 'https://discord.com/api/v10'
const APP_URL = process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000'

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url)
  const code = searchParams.get('code')
  const state = searchParams.get('state')
  const error = searchParams.get('error')

  const settingsUrl = `${APP_URL}/dashboard/settings`

  if (error) {
    return NextResponse.redirect(`${settingsUrl}?discord=cancelled`)
  }

  if (!code) {
    return NextResponse.redirect(`${settingsUrl}?discord=error&reason=no_code`)
  }

  if (!state) {
    return NextResponse.redirect(`${settingsUrl}?discord=error&reason=no_state`)
  }

  const nonceData = await cache.get<{ userId: string }>(`discord_oauth:${state}`)
  if (!nonceData?.userId) {
    return NextResponse.redirect(`${settingsUrl}?discord=error&reason=invalid_session`)
  }

  await cache.invalidate(`discord_oauth:${state}`)

  const userId = nonceData.userId

  const clientId = process.env.DISCORD_CLIENT_ID
  const clientSecret = process.env.DISCORD_CLIENT_SECRET

  if (!clientId || !clientSecret) {
    console.error('[Discord OAuth] DISCORD_CLIENT_ID or DISCORD_CLIENT_SECRET not configured')
    return NextResponse.redirect(`${settingsUrl}?discord=error&reason=not_configured`)
  }

  const redirectUri = `${APP_URL}/api/discord/callback`

  try {

    const tokenRes = await fetch(`${DISCORD_API}/oauth2/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri,
      }),
    })

    if (!tokenRes.ok) {
      const text = await tokenRes.text()
      console.error('[Discord OAuth] Token exchange failed:', text)
      return NextResponse.redirect(`${settingsUrl}?discord=error&reason=token_failed`)
    }

    const tokenData = await tokenRes.json()
    const accessToken = tokenData.access_token

    const userRes = await fetch(`${DISCORD_API}/users/@me`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    })

    if (!userRes.ok) {
      console.error('[Discord OAuth] Failed to fetch Discord user')
      return NextResponse.redirect(`${settingsUrl}?discord=error&reason=fetch_user_failed`)
    }

    const discordUser = await userRes.json()
    const discordUserId = discordUser.id

    if (!discordUserId) {
      return NextResponse.redirect(`${settingsUrl}?discord=error&reason=no_discord_id`)
    }

    const existing = await sql.query(
      'SELECT id FROM users WHERE discord_id = $1 AND id != $2',
      [discordUserId, userId]
    )
    if (existing.rows.length > 0) {
      return NextResponse.redirect(`${settingsUrl}?discord=error&reason=already_linked`)
    }

    await sql.query(
      'UPDATE users SET discord_id = $1, updated_at = NOW() WHERE id = $2',
      [discordUserId, userId]
    )

    if (isDiscordConfigured()) {
      await assignCommunityRole(discordUserId)
      await syncDiscordRoleForUser(userId)
    }

    return NextResponse.redirect(`${settingsUrl}?discord=linked`)
  } catch (err: any) {
    console.error('[Discord OAuth] Error:', err)
    return NextResponse.redirect(`${settingsUrl}?discord=error&reason=unknown`)
  }
}
