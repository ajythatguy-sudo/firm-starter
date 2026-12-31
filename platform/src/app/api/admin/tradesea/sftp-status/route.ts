import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById, ensureSchema } from '@/lib/db'
import {
  withSftpSession, isRithmicConfigured, SFTP_FOLDERS,
} from '@/lib/rithmic/sftp'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

interface FolderListing {
  folder: string
  exists: boolean
  fileCount: number
  files: Array<{ name: string; size: number; modifyTime: string | null }>
  error?: string
}

async function probeFolder(client: any, path: string): Promise<FolderListing> {
  try {
    const entries = await client.list(path)
    return {
      folder: path,
      exists: true,
      fileCount: entries.length,
      files: entries.slice(0, 50).map((e: any) => ({
        name: e.name + (e.type === 'd' ? '/' : ''),
        size: Number(e.size || 0),
        modifyTime: e.modifyTime ? new Date(e.modifyTime).toISOString() : null,
      })),
    }
  } catch (err: any) {
    const isMissing = err?.code === 2 || /no such file/i.test(err?.message || '')
    return {
      folder: path,
      exists: false,
      fileCount: 0,
      files: [],
      error: isMissing ? 'not found' : (err?.message || String(err)),
    }
  }
}

export async function GET(request: NextRequest) {
  const t0 = Date.now()
  console.log('[api/admin/tradesea/sftp-status] GET start')
  try {
    await ensureSchema()

    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })

    if (!isRithmicConfigured()) {
      return NextResponse.json({
        error: 'Rithmic SFTP not configured — set RITHMIC_SFTP_HOST / RITHMIC_SFTP_USER / RITHMIC_SFTP_PASSWORD',
      }, { status: 503 })
    }

    const folders: FolderListing[] = []
    const probes: FolderListing[] = []
    const ref: { homeDir: FolderListing | null } = {
      homeDir: null,
    }

    await withSftpSession('background_vendor_read', async (client) => {

      ref.homeDir = await probeFolder(client, '.')

      const known = [
        SFTP_FOLDERS.IN_FLIGHT,
        SFTP_FOLDERS.COPERATIONS,
        SFTP_FOLDERS.UNPROCESSED,
        SFTP_FOLDERS.AUDIT_TRAIL,
        SFTP_FOLDERS.REPORT_ACCOUNTS,
        SFTP_FOLDERS.REPORT_USERS,
        SFTP_FOLDERS.REPORT_RELATIONSHIPS,
        SFTP_FOLDERS.FILLS,
        SFTP_FOLDERS.PERFORMANCE_REPORTS,
        SFTP_FOLDERS.REPORT_ENTITLEMENTS,
      ]
      for (const folder of known) {
        folders.push(await probeFolder(client, folder))
      }

      let rithmicTestEntries: any[] = []
      try {
        rithmicTestEntries = await client.list('RithmicTest')
      } catch (err: any) {
        console.warn(`[sftp-status] could not list RithmicTest/: ${err?.message || err}`)
      }
      const rithmicTestSubdirs = rithmicTestEntries
        .filter((e: any) => e.type === 'd')
        .map((e: any) => e.name)

      const candidatePaths: string[] = Array.from(new Set<string>([
        'RithmicTest',
        ...rithmicTestSubdirs.map(name => `RithmicTest/${name}`),
        'audit_trail',
        'audit_trail_RithmicTest',
        'confirmations',
        'confirmations_RithmicTest',
        'confirms',
        'archive',
        'archive_RithmicTest',
        'archived',
        'processed',
        'processed_RithmicTest',
      ]))
      for (const path of candidatePaths) {
        probes.push(await probeFolder(client, path))
      }

    })

    console.log(`[api/admin/tradesea/sftp-status] OK home=${ref.homeDir?.fileCount ?? '?'} folders=${folders.length} probes=${probes.length} totalMs=${Date.now() - t0}`)
    return NextResponse.json({
      success: true,
      home: ref.homeDir,
      folders,
      probes,
      knownFolderNames: SFTP_FOLDERS,
    }, {
      headers: { 'Cache-Control': 'private, no-store' },
    })
  } catch (err: any) {
    console.error(`[api/admin/tradesea/sftp-status] FATAL totalMs=${Date.now() - t0}:`, err?.stack || err)
    return NextResponse.json({ error: 'SFTP status failed: ' + (err?.message || 'unknown') }, { status: 500 })
  }
}
