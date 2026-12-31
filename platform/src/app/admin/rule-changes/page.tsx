import { BRAND } from '@/config/brand'
import type { Metadata } from 'next'
import { cookies } from 'next/headers'
import { notFound } from 'next/navigation'
import { verifyToken } from '@/lib/auth'
import { getUserById } from '@/lib/db'
import { TIMELINE_HTML } from './timeline-html'

export const metadata: Metadata = {
  title: 'Rule Changes · Admin',
  robots: { index: false, follow: false },
}

export const dynamic = 'force-dynamic'

export default async function AdminRuleChangesPage() {
  const token = cookies().get('token')?.value
  if (!token) notFound()
  const payload = verifyToken(token)
  if (!payload) notFound()
  const admin = await getUserById(payload.userId)
  if (!admin?.isAdmin) notFound()

  return (
    <div style={{ position: 'fixed', inset: 0, background: '#15100E' }}>
      <iframe
        title={`${BRAND.name} — rule-change timeline (admin only)`}
        srcDoc={TIMELINE_HTML}
        sandbox=""
        style={{ width: '100%', height: '100%', border: 0, display: 'block' }}
      />
    </div>
  )
}
