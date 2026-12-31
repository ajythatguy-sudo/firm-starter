import { NextRequest, NextResponse } from 'next/server'
import { getAccountById, getAccountByVolumetricaId, getAccountByExternalAccountId, getUserById } from '@/lib/db'
import { verifyToken } from '@/lib/auth'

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

    const { searchParams } = new URL(request.url)
    const id = searchParams.get('id')

    if (!id) {
      return NextResponse.json({ error: 'Missing account ID' }, { status: 400 })
    }

    let account = await getAccountById(id)
    if (!account) {
      account = await getAccountByVolumetricaId(id)
    }
    if (!account) {
      account = await getAccountByExternalAccountId(id)
    }
    if (!account) {
      return NextResponse.json({ error: 'Account not found' }, { status: 404 })
    }

    if (account.userId !== payload.userId) {
      const requester = await getUserById(payload.userId)
      if (!requester?.isAdmin) {
        return NextResponse.json({ error: 'Access denied' }, { status: 403 })
      }
    }

    const eligible = ['funded', 'passed', 'upgraded'].includes(account.status) || account.accountType === 'funded'
    if (!eligible) {
      return NextResponse.json({ error: 'Certificate not available for this account' }, { status: 403 })
    }

    const user = await getUserById(account.userId)
    if (!user) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 })
    }

    const traderName = `${user.name} ${user.surname || ''}`.trim()
    const issuanceDate = new Date(account.createdAt || Date.now()).toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    })
    const certId = `KIT-${String(account.id).slice(-8).toUpperCase()}`

    return NextResponse.json({
      traderName,
      issuanceDate,
      certId,
      accountSize: account.accountSize,
      accountType: account.accountType,
    })
  } catch (error: any) {
    console.error('[Certificate API] Error:', error)
    return NextResponse.json({ error: 'Failed to load certificate data' }, { status: 500 })
  }
}
