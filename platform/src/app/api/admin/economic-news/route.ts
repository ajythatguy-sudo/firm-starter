import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById } from '@/lib/db'
import { getEconomicNews, configureEconomicNewsInhibit } from '@/lib/volumetrica'

export const dynamic = 'force-dynamic'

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

    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) {
      return NextResponse.json({ error: 'Admin access required' }, { status: 403 })
    }

    const result = await getEconomicNews()

    if (!result.success) {
      return NextResponse.json({ error: 'Failed to fetch economic news: ' + (result.message || 'Unknown error') }, { status: 500 })
    }

    return NextResponse.json({ success: true, events: result.data })
  } catch (error: any) {
    console.error('[Admin Economic News] GET error:', error)
    return NextResponse.json({ error: 'Failed: ' + error.message }, { status: 500 })
  }
}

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

    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) {
      return NextResponse.json({ error: 'Admin access required' }, { status: 403 })
    }

    const config = await request.json()

    const result = await configureEconomicNewsInhibit(config)

    if (!result.success) {
      return NextResponse.json({ error: 'Failed to configure news inhibit: ' + (result.message || 'Unknown error') }, { status: 500 })
    }

    return NextResponse.json({ success: true, message: 'Economic news inhibit configuration updated' })
  } catch (error: any) {
    console.error('[Admin Economic News] POST error:', error)
    return NextResponse.json({ error: 'Failed: ' + error.message }, { status: 500 })
  }
}
