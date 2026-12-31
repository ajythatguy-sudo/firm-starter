import { cookies } from 'next/headers'
import { notFound } from 'next/navigation'
import { verifyToken } from '@/lib/auth'
import { ensureSchema, getUserById } from '@/lib/db'
import { resolveSupportRole } from '@/lib/support-auth'
import SupportPortal from '@/components/support/SupportPortal'

export const dynamic = 'force-dynamic'

export default async function SupportPage() {
  const token = cookies().get('token')?.value
  if (!token) notFound()

  const payload = verifyToken(token)
  if (!payload) notFound()

  await ensureSchema()

  const user = await getUserById(payload.userId)
  const role = resolveSupportRole(user)
  if (!user || !role) notFound()

  return (
    <SupportPortal
      role={role}
      actorName={[user.name, user.surname].filter(Boolean).join(' ').trim() || user.email}
      actorEmail={user.email}
    />
  )
}
