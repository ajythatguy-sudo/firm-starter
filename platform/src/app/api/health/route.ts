import { NextRequest, NextResponse } from 'next/server'
import { healthCheck } from '@/lib/db'
import { verifyToken } from '@/lib/auth'
import { getUserById } from '@/lib/db'
import { rateLimit, RateLimitPresets } from '@/lib/rate-limit'

export const dynamic = 'force-dynamic'
export const revalidate = 0

export async function GET(request: NextRequest) {

  const rateLimitResult = await rateLimit(request, RateLimitPresets.API_GENERAL)
  if (rateLimitResult) return rateLimitResult

  const startTime = Date.now()

  try {

    const dbHealth = await healthCheck()

    const responseTime = Date.now() - startTime

    let status: 'ok' | 'degraded' | 'error' = 'ok'

    if (!dbHealth.ok) {
      status = 'error'
    } else if (!dbHealth.kvAvailable) {
      status = 'degraded'
    }

    let isAdmin = false
    const token = request.cookies.get('token')?.value
    if (token) {
      try {
        const payload = verifyToken(token)
        if (payload) {
          const user = await getUserById(payload.userId)
          isAdmin = !!user?.isAdmin
        }
      } catch {

      }
    }

    const response: Record<string, any> = {
      status,
      timestamp: new Date().toISOString(),
      responseTime: `${responseTime}ms`,
    }

    if (isAdmin) {
      response.services = {
        database: {
          status: dbHealth.ok ? 'ok' : 'error',
          kvAvailable: dbHealth.kvAvailable,
          error: dbHealth.error,
        },
        email: {
          status: process.env.RESEND_API_KEY ? 'ok' : 'not_configured',
        },
        stripe: {
          status: process.env.STRIPE_SECRET_KEY ? 'ok' : 'not_configured',
        },
        whop: {
          status: process.env.WHOP_API_KEY ? 'ok' : 'not_configured',
        },
        volumetrica: {
          status: process.env.VOLUMETRICA_API_KEY ? 'ok' : 'not_configured',
        },
      }
      response.version = '1.0.0'
    }

    return NextResponse.json(response, {
      status: status === 'error' ? 503 : 200,
    })
  } catch (error) {
    return NextResponse.json({
      status: 'error',
      timestamp: new Date().toISOString(),
    }, { status: 503 })
  }
}
