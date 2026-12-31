import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById, getUserByEmail, updateUser, createAccount, getAccountsByUserId } from '@/lib/db'
import * as volumetrica from '@/lib/volumetrica'

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
  console.log('[Admin Sync] === REQUEST START ===')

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
      return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })
    }

    const body = await request.json()
    const { email, volumetricaUserId, volumetricaAccountId, accountType, accountSize } = body

    if (!email) {
      return NextResponse.json({ error: 'Email is required' }, { status: 400 })
    }

    const user = await getUserByEmail(email)
    if (!user) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 })
    }

    console.log('[Admin Sync] Found user:', user.id, 'current volId:', user.volumetricaUserId)

    const updates: any = {}
    const results: string[] = []

    if (volumetricaUserId && volumetricaUserId !== user.volumetricaUserId) {
      updates.volumetricaUserId = volumetricaUserId
      results.push(`Set volumetricaUserId to ${volumetricaUserId}`)
    }

    const volUserId = volumetricaUserId || user.volumetricaUserId
    if (volUserId) {

      try {
        const volResult = await volumetrica.getAccountsByUserId(volUserId)
        console.log('[Admin Sync] Volumetrica accounts result:', volResult)

        if (volResult.success && volResult.data) {
          const volAccounts = Array.isArray(volResult.data) ? volResult.data : [volResult.data]

          const localAccounts = await getAccountsByUserId(user.id)
          const localAccountIds = new Set(localAccounts.map(a => a.volumetricaAccountId))

          for (const vol of volAccounts) {
            if (!localAccountIds.has(vol.accountId)) {

              let type = 'evaluation'
              const size = vol.initialBalance ?? 50000

              const isFunded = Object.values(volumetrica.ACCOUNT_CONFIGS)
                .some(cfg => volumetrica.accountMatchesRuleId(vol, cfg.fundedRuleId))
              if (isFunded) {
                type = 'funded'
              }

              await createAccount({
                userId: user.id,
                volumetricaAccountId: vol.accountId,
                accountType: type,
                accountSize: size,
                status: volumetrica.getStatusLabel(vol.status),
                skipHoldingCap: true,
              })
              results.push(`Synced account ${vol.accountId} (${type}, $${size})`)
            }
          }
        }
      } catch (err) {
        console.error('[Admin Sync] Error fetching Volumetrica accounts:', err)
        results.push('Warning: Could not fetch accounts from Volumetrica')
      }
    }

    if (volumetricaAccountId && accountType && accountSize) {
      const localAccounts = await getAccountsByUserId(user.id)
      const exists = localAccounts.some(a => a.volumetricaAccountId === volumetricaAccountId)

      if (!exists) {
        await createAccount({
          userId: user.id,
          volumetricaAccountId,
          accountType,
          accountSize,
          status: 'active',
          skipHoldingCap: true,
        })
        results.push(`Added account ${volumetricaAccountId} manually`)
      } else {
        results.push(`Account ${volumetricaAccountId} already exists`)
      }
    }

    if (Object.keys(updates).length > 0) {
      await updateUser(user.id, updates)
    }

    if (results.length === 0) {
      results.push('No changes made')
    }

    console.log('[Admin Sync] Results:', results)

    return NextResponse.json({
      success: true,
      userId: user.id,
      results
    })
  } catch (error: any) {
    console.error('[Admin Sync] Error:', error)
    return NextResponse.json({ error: error.message }, { status: 500 })
  }
}
