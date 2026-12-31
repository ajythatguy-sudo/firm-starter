import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { ensureSchema, getAccountsByUserId, getUserById } from '@/lib/db'
import { sql } from '@vercel/postgres'
import { safeRithmicErrorSummary } from '@/lib/rithmic/evidence-safety'
import {
  withSftpSession, listDir, isRithmicConfigured, SFTP_FOLDERS,
} from '@/lib/rithmic/sftp'
import {
  readLatestDump,
  parseAccountsCsv,
  parseAccountRiskCsv,
  findAccountById,
  findRiskById,
  type ReportAccountRow,
  type ReportAccountRiskRow,
  type ReportFileEntry,
} from '@/lib/rithmic/reports'
import { getTradeseaReleaseDecision } from '@/lib/tradesea-release-policy'
import { findCustomerAccessibleTradeseaAccount } from '@/lib/account-provider-attribution'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

type FileLocation = 'coperations' | 'archive' | 'errors' | 'unprocessed' | 'gone' | 'unknown'

const CUSTOMER_VENDOR_READ_DISABLED = Object.freeze({
  error: 'TradeSea account data is unavailable while the integration is in internal testing.',
  code: 'tradesea_customer_vendor_read_disabled',
})

export async function GET(request: NextRequest) {
  const t0 = Date.now()
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

    const user = await getUserById(payload.userId)
    if (!user) return NextResponse.json({ error: 'User not found' }, { status: 404 })

    const accounts = await getAccountsByUserId(user.id)
    const tradeseaAccount = findCustomerAccessibleTradeseaAccount(accounts)
    if (!tradeseaAccount) {
      return NextResponse.json({ error: 'Tradesea account not found' }, { status: 404 })
    }

    const decision = getTradeseaReleaseDecision('customer_vendor_read')
    if (!decision.allowed) {
      console.log(`[api/tradesea/my-account] blocked user=${user.id} account=${tradeseaAccount.id} reason=${decision.reason} ceiling=${decision.ceiling}`)
      return NextResponse.json(CUSTOMER_VENDOR_READ_DISABLED, { status: 503 })
    }

    await ensureSchema()

    const { rows: batchRows } = await sql.query(
      `SELECT * FROM rithmic_batch_queue
        WHERE user_id = $1 AND op_type = 'grant_account'
        ORDER BY created_at DESC
        LIMIT 1`,
      [user.id],
    )
    const batchRow = batchRows[0] || null

    if (!batchRow) {
      return NextResponse.json({
        success: true,
        notGranted: true,
        batch: null,
        fileLocation: 'unknown' as FileLocation,
        rithmicAccount: null,
        riskLimits: null,
        reportFile: null,
        riskReportFile: null,
        sftpReady: false,
        dataStatus: 'not_granted',
        fetchedAt: new Date().toISOString(),
      }, {
        headers: { 'Cache-Control': 'private, no-store' },
      })
    }

    const payloadJson = batchRow.payload_json || {}
    const externalAccountId = String(payloadJson.externalAccountId || '')
    const submittedFilename: string = batchRow.submitted_filename || ''

    let fileLocation: FileLocation = 'unknown'
    let archivedAs: string | null = null
    let errFilename: string | null = null
    let rithmicAccount: ReportAccountRow | null = null
    let riskLimits: ReportAccountRiskRow | null = null
    let reportFile: ReportFileEntry | null = null
    let riskReportFile: ReportFileEntry | null = null
    let sftpReady = false
    let sftpError: string | null = null

    if (isRithmicConfigured()) {
      try {
        await withSftpSession('customer_vendor_read', async (client) => {

          if (submittedFilename) {
            const [coperations, archive, errors, unprocessed] = await Promise.all([
              listDir(client, SFTP_FOLDERS.COPERATIONS),
              listDir(client, SFTP_FOLDERS.ARCHIVE),
              listDir(client, SFTP_FOLDERS.ERRORS),
              listDir(client, SFTP_FOLDERS.UNPROCESSED),
            ])
            const coperationsNames = new Set(coperations.filter(e => e.type === '-').map(e => e.name))
            const archiveNames = archive.filter(e => e.type === '-').map(e => e.name)
            const errorNames = new Set(errors.filter(e => e.type === '-').map(e => e.name))
            const unprocessedNames = new Set(unprocessed.filter(e => e.type === '-').map(e => e.name))

            if (unprocessedNames.has(submittedFilename)) fileLocation = 'unprocessed'
            else if (coperationsNames.has(submittedFilename)) fileLocation = 'coperations'
            else {
              const match = archiveNames.find(n => n.startsWith(`coperations_${submittedFilename}_`))
              if (match) { fileLocation = 'archive'; archivedAs = match }
              else fileLocation = 'gone'
            }
            const errFn = `${submittedFilename}.err`
            if (errorNames.has(errFn)) errFilename = errFn
          }

          if (externalAccountId) {
            const dump = await readLatestDump(client, SFTP_FOLDERS.REPORT_ACCOUNTS, parseAccountsCsv)
            reportFile = dump.entry
            if (dump.value) {
              rithmicAccount = findAccountById(dump.value, externalAccountId)
            }

            const riskDump = await readLatestDump(
              client,
              SFTP_FOLDERS.REPORT_ACCOUNT_CODE_RISK,
              parseAccountRiskCsv,
            )
            riskReportFile = riskDump.entry
            if (riskDump.value) {
              riskLimits = findRiskById(riskDump.value, externalAccountId)
            }
          }
        })
        sftpReady = true
      } catch (err: any) {
        sftpError = err?.message || String(err)
        console.error(`[api/tradesea/my-account] SFTP error user=${user.id}: ${sftpError}`)
      }
    } else {
      sftpError = 'Rithmic SFTP not configured (env vars missing)'
    }

    console.log(`[api/tradesea/my-account] OK user=${user.id} batch=${batchRow.id} fileLocation=${fileLocation} sftpReady=${sftpReady} totalMs=${Date.now() - t0}`)

    return NextResponse.json({
      success: true,
      notGranted: false,
      batch: {
        id: batchRow.id,
        status: batchRow.status,
        createdAt: batchRow.created_at,
        submittedAt: batchRow.submitted_at,
        submittedFilename,
        completedAt: batchRow.completed_at,
        failedAt: batchRow.failed_at,
        lastError: safeRithmicErrorSummary(batchRow.last_error),
        externalAccountId,
        accountSize: payloadJson.accountSize ?? null,
        accountType: payloadJson.accountType ?? null,
        billingStyle: payloadJson.billingStyle ?? null,
      },
      fileLocation,
      archivedAs,
      errFilename,
      rithmicAccount,
      riskLimits,
      reportFile,
      riskReportFile,
      sftpReady,
      dataStatus: sftpError ? 'temporarily_unavailable' : 'available',
      fetchedAt: new Date().toISOString(),
    }, {
      headers: { 'Cache-Control': 'private, no-store' },
    })
  } catch (err: any) {
    console.error(`[api/tradesea/my-account] FATAL totalMs=${Date.now() - t0}:`, err?.stack || err)
    return NextResponse.json(
      { error: 'Tradesea account state is temporarily unavailable' },
      { status: 500, headers: { 'Cache-Control': 'private, no-store' } },
    )
  }
}
