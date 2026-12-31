import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById } from '@/lib/db'
import * as volumetrica from '@/lib/volumetrica'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) return NextResponse.json({ error: 'Admin access required' }, { status: 403 })

    const { searchParams } = new URL(request.url)
    const tradingRuleId = searchParams.get('tradingRuleId')

    if (tradingRuleId) {
      const result = await volumetrica.getTradingRule(tradingRuleId)
      return NextResponse.json(result)
    }

    const skipStr = searchParams.get('skip')
    const takeStr = searchParams.get('take')
    const skip = skipStr !== null ? parseInt(skipStr, 10) : undefined
    const take = takeStr !== null ? parseInt(takeStr, 10) : undefined

    const result = await volumetrica.getTradingRuleList(skip, take)

    const inUseRuleIds = Object.values(volumetrica.ACCOUNT_CONFIGS).flatMap(c => [c.evalRuleId, c.fundedRuleId])

    return NextResponse.json({ ...result, inUseRuleIds })
  } catch (error: any) {
    console.error('[Admin Trading Rules] GET error:', error)
    return NextResponse.json({ error: 'Failed to fetch trading rule' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) return NextResponse.json({ error: 'Admin access required' }, { status: 403 })

    const body = await request.json()
    const { action, ...ruleParams } = body as { action: string; tradingRuleId?: string; [key: string]: any }

    if (action === 'validate') {
      const result = await volumetrica.validateTradingRule(ruleParams)
      return NextResponse.json(result)
    }

    if (action === 'create') {

      const validation = await volumetrica.validateTradingRule(ruleParams)
      if (!validation.success) {
        return NextResponse.json({
          success: false,
          error: 'Validation failed',
          details: validation.message || validation.details,
        }, { status: 400 })
      }

      const result = await volumetrica.createTradingRule(ruleParams)
      if (result.success) {
        console.log(`[Admin Trading Rules] Created rule: ${(result.data as any)?.tradingRuleId}`)
      }
      return NextResponse.json(result)
    }

    if (action === 'update') {
      if (!ruleParams.tradingRuleId) {
        return NextResponse.json({ error: 'tradingRuleId is required for update' }, { status: 400 })
      }

      const result = await volumetrica.updateTradingRule(ruleParams.tradingRuleId!, ruleParams)
      if (result.success) {
        console.log(`[Admin Trading Rules] Updated rule: ${ruleParams.tradingRuleId}`)
      }
      return NextResponse.json(result)
    }

    if (action === 'changeGroupUniverse') {
      if (!ruleParams.tradingRuleId || !ruleParams.groupUniverseId) {
        return NextResponse.json({ error: 'tradingRuleId and groupUniverseId required' }, { status: 400 })
      }
      const result = await volumetrica.changeGroupUniverse(ruleParams.tradingRuleId, ruleParams.groupUniverseId)
      return NextResponse.json(result)
    }

    return NextResponse.json({ error: 'Invalid action. Use: create, update, validate, changeGroupUniverse' }, { status: 400 })
  } catch (error: any) {
    console.error('[Admin Trading Rules] POST error:', error)
    return NextResponse.json({ error: 'Failed to process trading rule request' }, { status: 500 })
  }
}
