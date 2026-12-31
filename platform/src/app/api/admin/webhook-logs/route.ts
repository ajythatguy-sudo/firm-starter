import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById } from '@/lib/db'
import { sql } from '@vercel/postgres'

export const dynamic = 'force-dynamic'

const CATEGORY_NAMES: Record<number, string> = {
  0: 'Account',
  1: 'Position',
  2: 'Subscription',
  3: 'Trade Report',
}

export async function GET(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) return NextResponse.json({ error: 'Admin access required' }, { status: 403 })

    const { searchParams } = new URL(request.url)
    const category = searchParams.get('category')
    const limit = Math.min(100, parseInt(searchParams.get('limit') || '50'))

    let result
    if (category !== null) {
      result = await sql.query(
        `SELECT id, source, category, event, entity_id, entity_type, status_before, status_after, processed, error_message, created_at,
         LEFT(payload::text, 500) as payload_preview
         FROM webhook_logs WHERE category = $1 ORDER BY created_at DESC LIMIT $2`,
        [parseInt(category), limit]
      )
    } else {
      result = await sql.query(
        `SELECT id, source, category, event, entity_id, entity_type, status_before, status_after, processed, error_message, created_at,
         LEFT(payload::text, 500) as payload_preview
         FROM webhook_logs ORDER BY created_at DESC LIMIT $1`,
        [limit]
      )
    }

    const logs = result.rows.map(row => ({
      id: row.id,
      source: row.source,
      category: row.category,
      categoryName: CATEGORY_NAMES[row.category] || `Cat ${row.category}`,
      event: row.event,
      entityId: row.entity_id,
      entityType: row.entity_type,
      statusBefore: row.status_before,
      statusAfter: row.status_after,
      processed: row.processed,
      errorMessage: row.error_message,
      payloadPreview: row.payload_preview,
      createdAt: row.created_at,
    }))

    const summary = {
      total: logs.length,
      byCategory: {} as Record<string, number>,
      errors: logs.filter(l => l.errorMessage).length,
      unprocessed: logs.filter(l => !l.processed).length,
    }

    for (const log of logs) {
      summary.byCategory[log.categoryName] = (summary.byCategory[log.categoryName] || 0) + 1
    }

    return NextResponse.json({ logs, summary })
  } catch (error: any) {
    console.error('[Admin Webhook Logs] Error:', error)
    return NextResponse.json({ error: 'Failed to fetch webhook logs' }, { status: 500 })
  }
}
