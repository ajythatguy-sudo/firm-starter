import { NextRequest, NextResponse } from 'next/server'
import { verifyCronAuth } from '@/lib/cron-auth'
import { purgeOldKycPayloads } from '@/lib/db'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    const scrubbed = await purgeOldKycPayloads(90)
    console.log("[cron/purge-kyc-payloads] scrubbed [purge-kyc-payloads/route.ts:14]")
    return NextResponse.json({ ok: true, scrubbed })
  } catch (err: any) {
    console.error("[cron/purge-kyc-payloads] failed [purge-kyc-payloads/route.ts:17]")
    return NextResponse.json({ ok: true, error: err?.message }, { status: 200 })
  }
}
