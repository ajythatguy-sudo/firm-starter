import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { cache } from '@/lib/cache'
import { randomUUID } from 'crypto'

export const dynamic = 'force-dynamic'

const APP_URL = process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000'

export async function GET(request: NextRequest) {
  const token = request.cookies.get('token')?.value
  if (!token) {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
  }

  const payload = verifyToken(token)
  if (!payload) {
    return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
  }

  const clientId = process.env.DISCORD_CLIENT_ID || process.env.NEXT_PUBLIC_DISCORD_CLIENT_ID
  if (!clientId) {
    return NextResponse.json({ error: 'Discord not configured' }, { status: 503 })
  }

  const nonce = randomUUID()
  await cache.set(`discord_oauth:${nonce}`, { userId: payload.userId }, 300_000)

  const redirectUri = encodeURIComponent(`${APP_URL}/api/discord/callback`)
  const state = encodeURIComponent(nonce)
  const url = `https://discord.com/oauth2/authorize?client_id=${clientId}&response_type=code&redirect_uri=${redirectUri}&scope=identify&state=${state}`

  return NextResponse.json({ url })
}
