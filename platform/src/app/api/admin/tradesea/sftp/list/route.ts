import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/admin-auth'
import { withSftpSession, SFTP_FOLDERS, listDir, isRithmicConfigured } from '@/lib/rithmic/sftp'

export const dynamic = 'force-dynamic'
export const maxDuration = 30

const FOLDER_MAP: Record<string, string> = {
  IN_FLIGHT: SFTP_FOLDERS.IN_FLIGHT,
  COPERATIONS: SFTP_FOLDERS.COPERATIONS,
  ARCHIVE: SFTP_FOLDERS.ARCHIVE,
  ERRORS: SFTP_FOLDERS.ERRORS,
  UNPROCESSED: SFTP_FOLDERS.UNPROCESSED,
  REPORT_ACCOUNTS: SFTP_FOLDERS.REPORT_ACCOUNTS,
  REPORT_USERS: SFTP_FOLDERS.REPORT_USERS,
  REPORT_ACCOUNT_CODE_RISK: SFTP_FOLDERS.REPORT_ACCOUNT_CODE_RISK,
  REPORT_PRODUCT_CODE_RISK: SFTP_FOLDERS.REPORT_PRODUCT_CODE_RISK,
  FILLS: SFTP_FOLDERS.FILLS,
  PERFORMANCE_REPORTS: SFTP_FOLDERS.PERFORMANCE_REPORTS,
}

export async function GET(request: NextRequest) {
  const gate = await requireAdmin(request)
  if ('response' in gate) return gate.response

  if (!isRithmicConfigured()) {
    return NextResponse.json({ ok: false, error: 'Rithmic SFTP not configured' }, { status: 503 })
  }

  const folderKey = request.nextUrl.searchParams.get('folder') || ''
  const folderPath = FOLDER_MAP[folderKey]
  if (!folderPath) {
    return NextResponse.json({
      ok: false,
      error: `Unknown folder key. Valid: ${Object.keys(FOLDER_MAP).join(', ')}`,
    }, { status: 400 })
  }

  try {
    const entries = await withSftpSession(
      'background_vendor_read',
      async (client) => listDir(client, folderPath),
    )
    return NextResponse.json({
      ok: true,
      folder: folderPath,
      folderKey,
      entries: entries
        .filter((e) => e.type === '-')
        .map((e) => ({
          name: e.name,
          size: Number(e.size) || 0,
          modifyTime: Number(e.modifyTime) || 0,
        }))
        .sort((a, b) => b.modifyTime - a.modifyTime),
    })
  } catch (err: any) {
    console.error(`[api/admin/tradesea/sftp/list] FAILED folder=${folderPath}:`, err)
    return NextResponse.json({ ok: false, error: err?.message || 'unknown' }, { status: 500 })
  }
}
