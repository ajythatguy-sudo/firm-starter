import { NextRequest, NextResponse } from 'next/server'
import { initDatabase } from '@/lib/db'
import { verifyBearerSecret } from '@/lib/cron-auth'

export const dynamic = 'force-dynamic'

function authorize(request: NextRequest): boolean {

  return verifyBearerSecret(request, process.env.DB_INIT_SECRET)
}

async function runInit() {
  console.log('[DB Init] Starting database initialization...')
  const result = await initDatabase()

  if (result.success) {
    return NextResponse.json({ success: true, message: 'Database tables created successfully' })
  } else {
    return NextResponse.json({
      success: false,
      error: 'Failed to create tables',
      details: result.error || 'Unknown error - check Vercel logs'
    }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  if (!authorize(request)) {
    return NextResponse.json({ error: 'Unauthorized — use Authorization: Bearer <DB_INIT_SECRET>' }, { status: 401 })
  }
  try {
    return await runInit()
  } catch (error: any) {
    console.error('[DB Init] Error:', error)
    return NextResponse.json({ success: false, error: error.message }, { status: 500 })
  }
}
