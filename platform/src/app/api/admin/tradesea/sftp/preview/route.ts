import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/admin-auth'
import { withSftpSession, SFTP_FOLDERS, getFile, isRithmicConfigured } from '@/lib/rithmic/sftp'
import { isSafeFilename } from '@/lib/rithmic/composer'
import { summarizeRithmicFileEvidence } from '@/lib/rithmic/evidence-safety'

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
  const filename = (request.nextUrl.searchParams.get('file') || '').trim()
  const folderPath = FOLDER_MAP[folderKey]
  if (!folderPath || !filename) {
    return NextResponse.json({ ok: false, error: 'folder + file required' }, { status: 400 })
  }

  if (filename.includes('/') || filename.includes('..') || !isSafeFilename(filename.replace(/\.err$/, '')) && !isSafeFilename(filename)) {
    return NextResponse.json({ ok: false, error: 'Unsafe filename' }, { status: 400 })
  }

  try {
    const buf = await withSftpSession(
      'background_vendor_read',
      async (client) => getFile(client, `${folderPath}/${filename}`),
    )
    return NextResponse.json({
      ok: true,
      folder: folderPath,
      evidence: summarizeRithmicFileEvidence(filename, buf),
    }, {
      headers: { 'Cache-Control': 'private, no-store' },
    })
  } catch (err: any) {
    console.error(`[api/admin/tradesea/sftp/preview] FAILED ${folderPath}/${filename}:`, err)
    return NextResponse.json(
      { ok: false, error: 'SFTP evidence lookup failed' },
      { status: 500 },
    )
  }
}
