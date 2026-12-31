import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById, type User } from '@/lib/db'

export type RequireAdminResult =
  | { user: User }
  | { response: NextResponse }

export async function requireAdmin(request: NextRequest): Promise<RequireAdminResult> {
  const token = request.cookies.get('token')?.value
  if (!token) {
    return { response: NextResponse.json({ error: 'Not authenticated' }, { status: 401 }) }
  }
  const payload = verifyToken(token)
  if (!payload) {
    return { response: NextResponse.json({ error: 'Invalid token' }, { status: 401 }) }
  }
  const user = await getUserById(payload.userId)
  if (!user?.isAdmin) {
    return { response: NextResponse.json({ error: 'Unauthorized' }, { status: 403 }) }
  }
  return { user }
}
