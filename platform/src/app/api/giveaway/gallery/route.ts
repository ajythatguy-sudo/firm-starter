import { NextRequest, NextResponse } from 'next/server'
import { ensureSchema, getActiveGiveaway } from '@/lib/db'
import { getPublicGallery } from '@/lib/giveaway-submissions'

export const dynamic = 'force-dynamic'

export async function GET(_request: NextRequest) {
  await ensureSchema()
  const giveaway = await getActiveGiveaway()
  if (!giveaway) return NextResponse.json({ submissions: [] })
  const submissions = await getPublicGallery(giveaway.id)
  return NextResponse.json({ submissions })
}
