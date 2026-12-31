import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById, getPrograms, getProgramById, createProgram, updateProgram, deleteProgram } from '@/lib/db'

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
    const id = searchParams.get('id')
    const activeOnly = searchParams.get('activeOnly') === 'true'

    if (id) {
      const program = await getProgramById(id)
      if (!program) return NextResponse.json({ error: 'Program not found' }, { status: 404 })
      return NextResponse.json({ success: true, data: program })
    }

    const programs = await getPrograms(activeOnly)
    return NextResponse.json({ success: true, data: programs })
  } catch (error: any) {
    console.error('[Admin Programs] GET error:', error)
    return NextResponse.json({ error: 'Failed to fetch programs' }, { status: 500 })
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
    const { name, slug, accountType, accountSize, monthlyPrice, activationFee, billingStyle,
            evalRuleId, fundedRuleId, profitTarget, maxDrawdown, dailyLossLimit, minTradingDays,
            consistencyRule, maxContracts, overnightAllowed, overweekAllowed,
            expirationMode, expirationDays, description, isActive, sortOrder } = body

    if (!name?.trim()) return NextResponse.json({ error: 'Name is required' }, { status: 400 })
    if (!slug?.trim()) return NextResponse.json({ error: 'Slug is required' }, { status: 400 })
    if (!accountSize || accountSize < 1000) return NextResponse.json({ error: 'Account size must be at least $1,000' }, { status: 400 })

    const program = await createProgram({
      name: name.trim(),
      slug: slug.trim().toLowerCase().replace(/[^a-z0-9-]/g, '-'),
      accountType: accountType || 'evaluation',
      accountSize,
      monthlyPrice: monthlyPrice || 0,
      activationFee: activationFee || 0,
      billingStyle: billingStyle || 'standard',
      evalRuleId: evalRuleId || undefined,
      fundedRuleId: fundedRuleId || undefined,
      profitTarget: profitTarget || 0,
      maxDrawdown: maxDrawdown || 0,
      dailyLossLimit: dailyLossLimit || 0,
      minTradingDays: minTradingDays || 0,
      consistencyRule: consistencyRule || 0,
      maxContracts: maxContracts || 0,
      overnightAllowed: overnightAllowed ?? false,
      overweekAllowed: overweekAllowed ?? false,
      expirationMode: expirationMode || 0,
      expirationDays: expirationDays || 0,
      description: description || undefined,
      isActive: isActive ?? true,
      sortOrder: sortOrder || 0,
    })

    if (!program) return NextResponse.json({ error: 'Failed to create program' }, { status: 500 })

    console.log(`[Admin Programs] Created program: ${program.id} - ${program.name}`)
    return NextResponse.json({ success: true, data: program })
  } catch (error: any) {
    if (error.message?.includes('unique') || error.message?.includes('duplicate')) {
      return NextResponse.json({ error: 'A program with that slug already exists' }, { status: 409 })
    }
    console.error('[Admin Programs] POST error:', error)
    return NextResponse.json({ error: 'Failed to create program' }, { status: 500 })
  }
}

export async function PUT(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) return NextResponse.json({ error: 'Admin access required' }, { status: 403 })

    const body = await request.json()
    const { id, ...data } = body

    if (!id) return NextResponse.json({ error: 'Program ID is required' }, { status: 400 })

    if (data.slug) {
      data.slug = data.slug.trim().toLowerCase().replace(/[^a-z0-9-]/g, '-')
    }

    const program = await updateProgram(id, data)
    if (!program) return NextResponse.json({ error: 'Program not found' }, { status: 404 })

    console.log(`[Admin Programs] Updated program: ${program.id} - ${program.name}`)
    return NextResponse.json({ success: true, data: program })
  } catch (error: any) {
    console.error('[Admin Programs] PUT error:', error)
    return NextResponse.json({ error: 'Failed to update program' }, { status: 500 })
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) return NextResponse.json({ error: 'Admin access required' }, { status: 403 })

    const { searchParams } = new URL(request.url)
    const id = searchParams.get('id')
    if (!id) return NextResponse.json({ error: 'Program ID is required' }, { status: 400 })

    const success = await deleteProgram(id)
    if (!success) return NextResponse.json({ error: 'Failed to delete program' }, { status: 500 })

    console.log(`[Admin Programs] Deleted program: ${id}`)
    return NextResponse.json({ success: true })
  } catch (error: any) {
    console.error('[Admin Programs] DELETE error:', error)
    return NextResponse.json({ error: 'Failed to delete program' }, { status: 500 })
  }
}
