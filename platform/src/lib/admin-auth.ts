import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById, type User } from '@/lib/db'

export type AdminAuthGate =
  | { user: User }
  | { response: NextResponse }

export async function requireAdmin(request: NextRequest): Promise<AdminAuthGate> {
  const token = request.cookies.get('token')?.value
  if (!token) {
    return { response: NextResponse.json({ error: 'Not authenticated' }, { status: 401 }) }
  }
  const payload = verifyToken(token)
  if (!payload) {
    return { response: NextResponse.json({ error: 'Invalid token' }, { status: 401 }) }
  }
  const admin = await getUserById(payload.userId)
  if (!admin?.isAdmin) {
    return { response: NextResponse.json({ error: 'Unauthorized' }, { status: 403 }) }
  }
  return { user: admin }
}
