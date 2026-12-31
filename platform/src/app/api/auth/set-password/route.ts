import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import {
  consumeAuthToken,
  applyPasswordHash,
  getUserById,
  getPendingAccountGrant,
  clearPendingAccountGrant,
  reconcileQueuedRaffleWinForEmail,
  ensureSchema,
  logWebhook,
  setAccountMarketing,
} from '@/lib/db'
import { createToken, hashPassword, verifyToken, verifyPassword } from '@/lib/auth'
import { rateLimit, RateLimitPresets } from '@/lib/rate-limit'
import { provisionAccountForUser, GrantAccountError } from '@/lib/grant-account'
import { provisionWealthchartsAccount } from '@/lib/wealthcharts/grant'

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {

  await ensureSchema()

  const limited = await rateLimit(request, RateLimitPresets.AUTH_STRICT)
  if (limited) return limited

  let body: { token?: unknown; password?: unknown; currentPassword?: unknown; name?: unknown; surname?: unknown; phone?: unknown; country?: unknown }
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
  }

  const password = typeof body.password === 'string' ? body.password : ''
  if (!password || password.length < 8 || password.length > 128) {
    return NextResponse.json({ error: 'Password must be 8–128 characters' }, { status: 400 })
  }
  const phone = typeof body.phone === 'string' ? body.phone.trim().slice(0, 50) : ''
  const country = typeof body.country === 'string' ? body.country.trim().slice(0, 100) : ''
  const nameInput = typeof body.name === 'string' ? body.name.trim().slice(0, 100) : ''
  const surnameInput = typeof body.surname === 'string' ? body.surname.trim().slice(0, 100) : ''

  let userId: string | null = null
  let viaToken = false
  const bodyToken = typeof body.token === 'string' ? body.token : ''
  if (bodyToken) {
    const consumed = await consumeAuthToken(bodyToken)
    if (!consumed) {
      return NextResponse.json({ error: 'This link is expired or already used. Request a new one from /login.' }, { status: 400 })
    }
    userId = consumed.userId
    viaToken = true
  } else {
    const cookieToken = request.cookies.get('token')?.value
    const payload = cookieToken ? verifyToken(cookieToken) : null
    if (!payload) {
      return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    }
    userId = payload.userId
  }

  const user = await getUserById(userId)
  if (!user) {
    return NextResponse.json({ error: 'User not found' }, { status: 404 })
  }

  const hasExistingPassword = !!user.passwordHash
  if (!viaToken && hasExistingPassword) {
    const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : ''
    if (!currentPassword) {
      return NextResponse.json({ error: 'Current password is required to change your password.' }, { status: 400 })
    }
    const valid = await verifyPassword(currentPassword, user.passwordHash)
    if (!valid) {
      return NextResponse.json({ error: 'Current password is incorrect.' }, { status: 400 })
    }
  }

  if (!viaToken && !hasExistingPassword) {
    return NextResponse.json(
      { error: 'To set your password, use the link we emailed you (or request a new one from the login page).' },
      { status: 400 },
    )
  }

  const pendingGrant = await getPendingAccountGrant(user.id)
  if (pendingGrant) {
    const haveName = nameInput || user.name
    const haveSurname = surnameInput || user.surname
    if (!haveName || !haveSurname) {
      return NextResponse.json(
        { error: 'First and last name are required to activate your account.' },
        { status: 400 },
      )
    }
  }

  try {
    const hash = await hashPassword(password)

    await applyPasswordHash(user.id, hash, { markEmailVerified: viaToken })

    const sets: string[] = []
    const params: unknown[] = []
    if (nameInput)    { sets.push(`name = $${params.length + 1}`);    params.push(nameInput) }
    if (surnameInput) { sets.push(`surname = $${params.length + 1}`); params.push(surnameInput) }
    if (phone)        { sets.push(`phone = $${params.length + 1}`);   params.push(phone) }
    if (country)      { sets.push(`country = $${params.length + 1}`); params.push(country) }
    if (sets.length > 0) {
      params.push(user.id)
      await sql.query(
        `UPDATE users SET ${sets.join(', ')}, updated_at = NOW() WHERE id = $${params.length}`,
        params,
      )
    }

    if (pendingGrant) {
      try {

        const refreshedUser = await getUserById(user.id)
        if (refreshedUser) {

          let provisionedAccountId: string | undefined
          if (pendingGrant.provider === 'wealthcharts') {
            const wc = await provisionWealthchartsAccount(refreshedUser, {
              accountType: pendingGrant.accountType,
              accountSize: pendingGrant.accountSize,
              billingStyle: pendingGrant.billingStyle,
              accountStyle: pendingGrant.accountStyle,

              skipHoldingCap: true,
              requiresAgreement: true,

              giveawayStatus: 'confirmed',
            })
            provisionedAccountId = wc.account?.id
          } else {
            const provisioned = await provisionAccountForUser(refreshedUser, {
              accountType: pendingGrant.accountType,
              accountSize: pendingGrant.accountSize,
              billingStyle: pendingGrant.billingStyle,

              accountStyle: pendingGrant.accountStyle,
            })
            provisionedAccountId = provisioned.account?.id
          }

          if (pendingGrant.isMarketing && provisionedAccountId) {
            await setAccountMarketing(provisionedAccountId, true).catch(() => {})
          }

          await logWebhook({
            source: 'deferred-grant-drain',
            entityId: provisionedAccountId ?? user.id,
            entityType: provisionedAccountId ? 'account' : 'user',
            statusBefore: 'pending_account_grant',
            statusAfter: 'provisioned',
            payload: {
              userId: user.id,
              userEmail: user.email,
              provisionedAccountId,
              pendingGrant,
            },
            processed: true,
          }).catch(() => {})
          await clearPendingAccountGrant(user.id)

          await reconcileQueuedRaffleWinForEmail(refreshedUser.email, provisionedAccountId).catch(() => {})
          console.log('[set-password] Drained pending grant for', user.id, pendingGrant.provider || 'volumetrica', pendingGrant.accountType, pendingGrant.accountSize)
        }
      } catch (err: any) {
        const stage = err instanceof GrantAccountError ? err.stage : 'unknown'
        console.error(`[set-password] Pending-grant drain failed (stage=${stage}, kept queued):`, err?.message)
      }
    }

    const emailVerified = viaToken || !!user.emailVerified
    const jwt = createToken({
      userId: user.id,
      email: user.email,
      isAdmin: user.isAdmin,
      emailVerified,
    })
    const response = NextResponse.json({ success: true })
    response.cookies.set('token', jwt, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      maxAge: 60 * 60 * 24 * 7,
      path: '/',
    })
    return response
  } catch (err: any) {
    console.error('[set-password] failed:', err?.message)
    return NextResponse.json({ error: 'Failed to set password' }, { status: 500 })
  }
}
