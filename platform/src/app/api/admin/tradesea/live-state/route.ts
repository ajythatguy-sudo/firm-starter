import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import {
  ensureSchema, getUserById, listRithmicBatches,
} from '@/lib/db'
import { sql } from '@vercel/postgres'
import {
  withSftpSession, listDir, getFile, isRithmicConfigured, SFTP_FOLDERS,
} from '@/lib/rithmic/sftp'
import {
  safeRithmicErrorSummary,
  summarizeRithmicErrorEvidence,
} from '@/lib/rithmic/evidence-safety'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

type FileLocation = 'coperations' | 'archive' | 'errors' | 'unprocessed' | 'gone' | 'unknown'

interface LiveDispatch {
  id: string
  status: string
  createdAt: string
  submittedAt: string | null
  submittedFilename: string | null
  completedAt: string | null
  failedAt: string | null
  lastError: string | null
  attempts: number
  user: { id: string | null; email: string | null; name: string | null }
  externalUserId: string | null
  externalAccountId: string | null

  hasPassword: boolean
  accountSize: number | null
  accountType: string | null
  billingStyle: string | null

  fileLocation: FileLocation
  archivedAs: string | null
  errFilename: string | null
  errSummary: string | null
}

export async function GET(request: NextRequest) {
  const t0 = Date.now()
  try {
    await ensureSchema()

    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) {
      console.warn("[api/admin/tradesea/live-state] non-admin attempted: [live-state/route.ts:56]")
      return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })
    }

    const limit = Math.min(parseInt(request.nextUrl.searchParams.get('limit') || '100', 10) || 100, 500)

    const batches = await listRithmicBatches(limit)

    const userIds = Array.from(new Set(batches.map(b => b.userId).filter(Boolean) as string[]))
    const userMap = new Map<string, {
      id: string; email: string; name: string;
      rithmicUserId: string | null; hasPassword: boolean;
    }>()
    if (userIds.length > 0) {
      const { rows } = await sql.query(
        `SELECT id, email, name, surname, rithmic_user_id,
                (rithmic_password IS NOT NULL AND rithmic_password <> '') AS has_rithmic_password
           FROM users WHERE id = ANY($1::text[])`,
        [userIds],
      )
      for (const r of rows) {
        userMap.set(r.id, {
          id: r.id,
          email: r.email,
          name: `${r.name || ''} ${r.surname || ''}`.trim(),
          rithmicUserId: r.rithmic_user_id ?? null,
          hasPassword: r.has_rithmic_password === true,
        })
      }
    }

    let coperationsNames = new Set<string>()
    let archiveNames: string[] = []
    let errorNames = new Set<string>()
    let unprocessedNames = new Set<string>()
    const errSummaries = new Map<string, string>()
    let sftpReady = false
    let sftpError: string | null = null
    let sftpMs = 0

    if (isRithmicConfigured()) {
      const tSftp = Date.now()
      try {
        await withSftpSession('background_vendor_read', async (client) => {
          const [coperations, archive, errors, unprocessed] = await Promise.all([
            listDir(client, SFTP_FOLDERS.COPERATIONS),
            listDir(client, SFTP_FOLDERS.ARCHIVE),
            listDir(client, SFTP_FOLDERS.ERRORS),
            listDir(client, SFTP_FOLDERS.UNPROCESSED),
          ])
          coperationsNames = new Set(coperations.filter(e => e.type === '-').map(e => e.name))
          archiveNames = archive.filter(e => e.type === '-').map(e => e.name)
          errorNames = new Set(errors.filter(e => e.type === '-').map(e => e.name))
          unprocessedNames = new Set(unprocessed.filter(e => e.type === '-').map(e => e.name))

          const fetches: Promise<void>[] = []
          for (const batch of batches) {
            const fn = batch.submittedFilename
            if (!fn) continue
            const errFn = `${fn}.err`
            if (!errorNames.has(errFn)) continue
            fetches.push((async () => {
              try {
                const buf = await getFile(client, `${SFTP_FOLDERS.ERRORS}/${errFn}`)
                errSummaries.set(errFn, summarizeRithmicErrorEvidence(buf))
              } catch (err: any) {
                errSummaries.set(errFn, 'rithmic_row_error; unreadable=true')
              }
            })())
          }
          await Promise.all(fetches)
        })
        sftpReady = true
        sftpMs = Date.now() - tSftp
      } catch (err: any) {
        sftpError = err?.message || String(err)
        sftpMs = Date.now() - tSftp
        console.error(`[api/admin/tradesea/live-state] SFTP error after ${sftpMs}ms: ${sftpError}`)
      }
    } else {
      sftpError = 'Rithmic SFTP not configured (env vars missing)'
    }

    const dispatches: LiveDispatch[] = batches.map(batch => {
      const payload = (batch.payloadJson || {}) as any
      const user = batch.userId ? userMap.get(batch.userId) || null : null
      const fn = batch.submittedFilename || ''

      let fileLocation: FileLocation = 'unknown'
      let archivedAs: string | null = null
      let errFilename: string | null = null
      let errSummary: string | null = null

      if (sftpReady && fn) {
        if (unprocessedNames.has(fn)) fileLocation = 'unprocessed'
        else if (coperationsNames.has(fn)) fileLocation = 'coperations'
        else {
          const match = archiveNames.find(n => n.startsWith(`coperations_${fn}_`))
          if (match) { fileLocation = 'archive'; archivedAs = match }
          else fileLocation = 'gone'
        }
        const errFn = `${fn}.err`
        if (errorNames.has(errFn)) {
          errFilename = errFn
          errSummary = errSummaries.get(errFn) ?? null
        }
      }

      return {
        id: batch.id,
        status: batch.status,
        createdAt: batch.createdAt,
        submittedAt: batch.submittedAt,
        submittedFilename: batch.submittedFilename,
        completedAt: batch.completedAt,
        failedAt: batch.failedAt,
        lastError: safeRithmicErrorSummary(batch.lastError),
        attempts: batch.attempts,
        user: {
          id: batch.userId,
          email: user?.email ?? payload.email ?? null,
          name: user?.name ?? (`${payload.name || ''} ${payload.surname || ''}`.trim() || null),
        },

        externalUserId: user?.rithmicUserId ?? payload.externalUserId ?? null,
        externalAccountId: payload.externalAccountId ?? null,
        hasPassword:
          user?.hasPassword === true ||
          (typeof payload.encryptedPassword === 'string' &&
            payload.encryptedPassword.length > 0) ||
          (typeof payload.password === 'string' && payload.password.length > 0),
        accountSize: payload.accountSize ?? null,
        accountType: payload.accountType ?? null,
        billingStyle: payload.billingStyle ?? null,
        fileLocation,
        archivedAs,
        errFilename,
        errSummary,
      }
    })

    const summary = {
      total: dispatches.length,
      byStatus: countBy(dispatches, d => d.status),
      byLocation: countBy(dispatches, d => d.fileLocation),
      coperations: coperationsNames.size,
      archive: archiveNames.length,
      errors: errorNames.size,
      unprocessed: unprocessedNames.size,
      sftpMs,
      sftpReady,
      sftpError,
      folders: {
        IN_FLIGHT: SFTP_FOLDERS.IN_FLIGHT,
        COPERATIONS: SFTP_FOLDERS.COPERATIONS,
        ARCHIVE: SFTP_FOLDERS.ARCHIVE,
        ERRORS: SFTP_FOLDERS.ERRORS,
        UNPROCESSED: SFTP_FOLDERS.UNPROCESSED,
      },
    }

    console.log(`[api/admin/tradesea/live-state] OK total=${summary.total} sftpReady=${sftpReady} sftpMs=${sftpMs} totalMs=${Date.now() - t0}`)

    return NextResponse.json(
      { success: true, summary, dispatches, fetchedAt: new Date().toISOString() },
      { headers: { 'Cache-Control': 'private, no-store' } },
    )
  } catch (err: any) {
    console.error(`[api/admin/tradesea/live-state] FATAL totalMs=${Date.now() - t0}:`, err?.stack || err)
    return NextResponse.json(
      { error: 'Live state is temporarily unavailable' },
      { status: 500, headers: { 'Cache-Control': 'private, no-store' } },
    )
  }
}

function countBy<T>(items: T[], key: (item: T) => string): Record<string, number> {
  const out: Record<string, number> = {}
  for (const item of items) {
    const k = key(item)
    out[k] = (out[k] || 0) + 1
  }
  return out
}
