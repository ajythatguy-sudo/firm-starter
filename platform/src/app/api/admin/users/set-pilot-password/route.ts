import { NextRequest, NextResponse } from 'next/server'
import { verifyToken, hashPassword } from '@/lib/auth'
import { getUserById, updateUser } from '@/lib/db'

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })

    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })

    const { userId, newPassword } = await request.json()

    if (!userId || !newPassword) {
      return NextResponse.json({ error: 'User ID and new password required' }, { status: 400 })
    }

    if (newPassword.length < 8) {
      return NextResponse.json({ error: 'Password must be at least 8 characters' }, { status: 400 })
    }

    const user = await getUserById(userId)
    if (!user) return NextResponse.json({ error: 'User not found' }, { status: 404 })

    const passwordHash = await hashPassword(newPassword)
    await updateUser(userId, { passwordHash })

    console.log("[Admin] [set-pilot-password/route.ts:34]")

    return NextResponse.json({ success: true, message: `Login password updated for ${user.email}` })
  } catch (error: any) {
    console.error('[Admin SetPassword] Error:', error)
    return NextResponse.json({ error: 'Failed to set password' }, { status: 500 })
  }
}
