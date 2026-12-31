import {
  withSftpSession,
  SFTP_FOLDERS,
} from './sftp'
import {
  listReportDumps,
  readLatestDump,
  parseAccountsCsv,
  parseAccountRiskCsv,
  parseFillsCsv,
  parsePerformanceReportCsv,
  findAccountById,
  findRiskById,
  filterFillsByAccount,
  findPerformanceById,
  type ReportAccountRow,
  type ReportAccountRiskRow,
  type ReportFillRow,
  type ReportPerformanceRow,
} from './reports'
import {
  listAccountsByProvider,
  upsertTradeseaSnapshot,
  upsertTradeseaFills,
  recordTradeseaFillsIngestWatermark,
  setAccountStatus,
  markAccountFailed,
  recordLifecycleEvent,
  getUserById,
  type Account,
} from '@/lib/db'
import {
  sendEvaluationFailedEmail,
  sendAutoLiquidateAlertEmail,
} from '@/lib/email'
import { classifyAccountGeneration, ACCOUNT_STATUS } from '@/lib/accountRules'
import {
  assertTradeseaVendorWriteCapability,
  getTradeseaReleaseDecision,
} from '@/lib/tradesea-release-policy'

export interface RithmicSyncResult {
  accounts: number
  snapshotsUpserted: number
  fillsInserted: number
  fillsUpdated: number
  statusFlips: number
  lifecycleEvents: Array<{
    accountId: string
    externalAccountId: string
    eventType: string
  }>
  errors: Array<{ accountId: string; error: string }>
}

const PROFIT_TARGETS_BY_SIZE: Record<number, number> = {
  25_000: 1_375,
  50_000: 2_750,
  100_000: 5_500,
  150_000: 8_250,
}

const ACTIVE_MIRROR_PROTECTED_LOCAL_STATUSES = new Set<string>([
  ACCOUNT_STATUS.FAILED,
  ACCOUNT_STATUS.CANCELLED,
  ACCOUNT_STATUS.DISABLED,
  ACCOUNT_STATUS.UPGRADED,
  ACCOUNT_STATUS.PROVISIONING_FAILED,
  ACCOUNT_STATUS.PASSED,
  ACCOUNT_STATUS.WAITING_SLOT,
  ACCOUNT_STATUS.AWAITING_AGREEMENT,
  ACCOUNT_STATUS.AWAITING_ACTIVATION,
  ACCOUNT_STATUS.PENDING_ACTIVATION,
  ACCOUNT_STATUS.PROVISIONING,

  'initialized',
  'repairing',
  'refunded',
  'breached',
  'failed_terminal',
])

export function isRithmicActiveMirrorProtectedStatus(localStatus: string): boolean {
  return ACTIVE_MIRROR_PROTECTED_LOCAL_STATUSES.has(
    String(localStatus || '').trim().toLowerCase(),
  )
}

function mapRithmicStatusToLocal(rithmicStatus: string): string | null {
  const s = rithmicStatus.trim().toLowerCase()
  if (s === 'active') return 'active'
  if (s === 'done for day' || s === 'done_for_day') return 'failed'
  if (s === 'inactive') return 'disabled'
  if (s === 'admin only' || s === 'admin_only') return null
  return null
}

export async function runRithmicSync(): Promise<RithmicSyncResult> {
  const result: RithmicSyncResult = {
    accounts: 0,
    snapshotsUpserted: 0,
    fillsInserted: 0,
    fillsUpdated: 0,
    statusFlips: 0,
    lifecycleEvents: [],
    errors: [],
  }
  const lifecycleDecision = getTradeseaReleaseDecision('eval_auto_transition')
  if (!lifecycleDecision.allowed) {
    console.log(
      `[rithmic-sync] automatic lifecycle mutations disabled (${lifecycleDecision.reason}); continuing read-only cache ingest`,
    )
  }

  try {

    assertTradeseaVendorWriteCapability('background_vendor_read')
  } catch (err: any) {
    result.errors.push({
      accountId: '-',
      error: `Rithmic target attestation failed: ${err?.message || err}`,
    })
    return result
  }

  const accounts = await listAccountsByProvider('tradesea')
  result.accounts = accounts.length
  if (accounts.length === 0) {
    console.log('[rithmic-sync] no tradesea-backed accounts to sync')
    return result
  }

  const byExternal = new Map<string, Account>()
  for (const a of accounts) {
    if (a.externalAccountId) byExternal.set(a.externalAccountId, a)
  }

  await withSftpSession('background_vendor_read', async (client) => {

    let accountsDump: { entry: { name: string; modifyTime: number } | null; value: ReportAccountRow[] | null } = { entry: null, value: null }
    let riskDump: { entry: { name: string; modifyTime: number } | null; value: ReportAccountRiskRow[] | null } = { entry: null, value: null }
    let perfDump: { entry: { name: string; modifyTime: number } | null; value: ReportPerformanceRow[] | null } = { entry: null, value: null }
    let fillsDump: { entry: { name: string; modifyTime: number } | null; value: ReportFillRow[] | null } = { entry: null, value: null }

    try {
      accountsDump = await readLatestDump(client, SFTP_FOLDERS.REPORT_ACCOUNTS, parseAccountsCsv) as any
    } catch (err: any) {
      console.warn(`[rithmic-sync] report_accounts dump read failed: ${err?.message}`)
    }
    try {
      riskDump = await readLatestDump(client, SFTP_FOLDERS.REPORT_ACCOUNT_CODE_RISK, parseAccountRiskCsv) as any
    } catch (err: any) {
      console.warn(`[rithmic-sync] report_account_code_risk dump read failed: ${err?.message}`)
    }
    try {
      perfDump = await readLatestDump(client, SFTP_FOLDERS.PERFORMANCE_REPORTS, parsePerformanceReportCsv) as any
    } catch (err: any) {
      console.warn(`[rithmic-sync] performance_reports dump read failed: ${err?.message}`)
    }
    try {
      fillsDump = await readLatestDump(client, SFTP_FOLDERS.FILLS, parseFillsCsv) as any
    } catch (err: any) {
      console.warn(`[rithmic-sync] fills dump read failed: ${err?.message}`)
    }

    const accountRows = accountsDump.value ?? []
    const riskRows = riskDump.value ?? []
    const perfRows = perfDump.value ?? []
    const fillRows = fillsDump.value ?? []
    console.log(`[rithmic-sync] dumps loaded: accounts=${accountRows.length} risk=${riskRows.length} perf=${perfRows.length} fills=${fillRows.length}`)

    let fillsUpsertErrorCount = 0
    if (fillRows.length > 0 && fillsDump.entry) {
      const sourceFilename = fillsDump.entry.name
      const byAccountFills = new Map<string, ReportFillRow[]>()
      for (const f of fillRows) {
        const list = byAccountFills.get(f.accountId) ?? []
        list.push(f)
        byAccountFills.set(f.accountId, list)
      }

      for (const [externalId, fillsForAccount] of Array.from(byAccountFills.entries())) {
        if (!byExternal.has(externalId)) continue
        try {
          const upsertRes = await upsertTradeseaFills(
            fillsForAccount.map((f: ReportFillRow) => ({
              externalAccountId: externalId,
              fillId: f.fillId,
              fillTime: f.fillTime,
              symbol: f.symbol,
              exchange: f.exchange,
              side: f.side,
              quantity: f.quantity,
              price: f.price,
              grossPnl: f.grossPnl,
              netPnl: f.netPnl,
              commission: f.commission,
              isClosing: f.isClosing,
              sourceFilename,
              rawRow: f.raw,
            })),
          )
          result.fillsInserted += upsertRes.inserted
          result.fillsUpdated += upsertRes.updated
        } catch (err: any) {
          fillsUpsertErrorCount += 1
          result.errors.push({ accountId: byExternal.get(externalId)!.id, error: `fills upsert: ${err?.message}` })
        }
      }
    }

    if (fillsDump.entry) {
      if (fillsUpsertErrorCount === 0) {
        try {
          await recordTradeseaFillsIngestWatermark({
            sourceFilename: fillsDump.entry.name,
            dumpMtimeIso: new Date(fillsDump.entry.modifyTime).toISOString(),
            fillRowCount: fillRows.length,
          })
        } catch (err: any) {
          console.warn(`[rithmic-sync] fills watermark record failed: ${err?.message}`)
        }
      } else {
        console.warn(`[rithmic-sync] fills watermark NOT recorded — ${fillsUpsertErrorCount} upsert error(s)`)
      }
    }

    for (const [externalId, account] of Array.from(byExternal.entries())) {
      try {
        const acctRow = findAccountById(accountRows, externalId)
        const riskRow = findRiskById(riskRows, externalId)
        const perfRow = findPerformanceById(perfRows, externalId)

        if (acctRow) {
          const newLocalStatus = mapRithmicStatusToLocal(acctRow.status)
          if (
            newLocalStatus === 'active'
            && isRithmicActiveMirrorProtectedStatus(account.status)
          ) {

            console.warn(`[TRADESEA-SYNC] refusing to overwrite locally-authoritative status on account=${account.id} (${externalId}): local=${account.status} rithmic=${acctRow.status}`)
          } else if (
            newLocalStatus
            && newLocalStatus !== account.status
            && !lifecycleDecision.allowed
          ) {

            console.log(
              `[rithmic-sync] shadow status ${externalId}: ${account.status} → ${newLocalStatus} (blocked: ${lifecycleDecision.reason})`,
            )
          } else if (newLocalStatus && newLocalStatus !== account.status) {
            console.log(`[rithmic-sync] status flip ${externalId}: ${account.status} → ${newLocalStatus}`)
            if (newLocalStatus === 'failed') {
              await markAccountFailed(account.id)

              try {
                const owner = await (await import('@/lib/db')).getUserById(account.userId)
                if (owner) {
                  const sizeLabel = account.accountSize % 1000 === 0
                    ? `$${Math.round(account.accountSize / 1000)}K`
                    : `$${account.accountSize.toLocaleString()}`
                  const label = `${sizeLabel} ${account.accountType}`
                  await sendAutoLiquidateAlertEmail({
                    to: owner.email,
                    name: owner.name,
                    accountLabel: label,
                    accountType: account.accountType,
                    accountSize: account.accountSize,

                    splitBasisAt: account.splitBasisAt ?? null,
                    createdAt: account.createdAt,
                    detectedAtIso: new Date().toISOString(),
                    externalAccountId: externalId,
                  })
                }
              } catch (err: any) {
                console.error("[rithmic-sync] auto-liquidate alert email failed [rithmic/sync.ts:277]")
              }
            } else {
              await setAccountStatus(account.id, newLocalStatus)
            }
            result.statusFlips++
          }
        }

        const sourceEntry = perfDump.entry ?? accountsDump.entry ?? riskDump.entry
        if (sourceEntry && (acctRow || riskRow || perfRow)) {
          const dumpObservedAt = new Date(sourceEntry.modifyTime || Date.now()).toISOString()
          await upsertTradeseaSnapshot({
            externalAccountId: externalId,
            dumpFilename: sourceEntry.name,
            dumpObservedAt,
            rithmicStatus: acctRow?.status ?? null,
            balance: perfRow?.endingBalance ?? null,
            equity: perfRow?.endingBalance ?? null,
            peakBalance: perfRow?.peakBalance ?? null,
            dailyPnl: perfRow?.netPnl ?? null,
            openPositionCount: null,
            lossLimit: riskRow?.lossLimit ?? null,
            minAccountBalance: riskRow?.minAccountBalance ?? null,
            maxMinAccountBalance: null,
          })
          result.snapshotsUpserted++
        }

        if (lifecycleDecision.allowed) {
          await detectAndFireLifecycle({
            account,
            acctRow,
            perfRow,
            onEventFired: (eventType) => result.lifecycleEvents.push({
              accountId: account.id,
              externalAccountId: externalId,
              eventType,
            }),
          })
        }
      } catch (err: any) {
        console.error(`[rithmic-sync] per-account ${externalId} FAILED: ${err?.message || err}`)
        result.errors.push({ accountId: account.id, error: err?.message || String(err) })
      }
    }
  })

  return result
}

interface LifecycleInput {
  account: Account
  acctRow: ReportAccountRow | null
  perfRow: ReportPerformanceRow | null
  onEventFired: (eventType: string) => void
}

async function detectAndFireLifecycle(input: LifecycleInput): Promise<void> {
  const { account, acctRow, perfRow, onEventFired } = input

  if (account.accountType === 'evaluation') {
    const profitTarget = PROFIT_TARGETS_BY_SIZE[account.accountSize]
    const balance = perfRow?.endingBalance ?? null
    const freshPass =
      account.status === 'active'
      && profitTarget != null && balance != null
      && balance >= account.accountSize + profitTarget

    const stuckPassed = account.status === 'passed'
    if (freshPass || stuckPassed) {
      try {
        const { handleEvaluationPassed } = await import('@/lib/auto-activate')
        const r = await handleEvaluationPassed(account.id)
        if (r.success && !r.warning) {
          onEventFired('eval_passed')
          console.log(`[rithmic-sync] LIFECYCLE eval_passed account=${account.id} balance=${balance} target=${profitTarget != null ? account.accountSize + profitTarget : 'n/a'} funded=${r.fundedAccountId ?? 'pending'}`)
        } else if (r.retryable) {
          console.warn(
            `[rithmic-sync] eval-pass grant deferred account=${account.id}: ${r.error}`,
          )
        } else if (!r.success) {
          console.error(`[rithmic-sync] eval-pass handler failed account=${account.id}: ${r.error}`)
        }
      } catch (err: any) {
        console.error(`[rithmic-sync] eval-pass handler threw account=${account.id}: ${err?.message || err}`)
      }
    }
  }

  if (acctRow && acctRow.status.trim().toLowerCase() === 'done for day') {
    const eventType = account.accountType === 'funded' ? 'funded_breached' : 'eval_failed'
    const { fired } = await recordLifecycleEvent({
      accountId: account.id,
      eventType: eventType as any,
      provider: 'tradesea',
      payload: { rithmicStatus: acctRow.status, accountSize: account.accountSize },
    })
    if (fired) {
      onEventFired(eventType)
      console.log(`[rithmic-sync] LIFECYCLE ${eventType} account=${account.id} rithmic=${acctRow.status}`)
      if (account.accountType === 'funded') {

        const { sendFundedBreachEmail } = await import('@/lib/auto-activate')
        await sendFundedBreachEmail(
          account.id,
          'Drawdown breach (Rithmic flagged Done For Day on your funded account).',
        ).catch((err: any) => console.error("[rithmic-sync] funded_breached email failed [rithmic/sync.ts:384]"))
      } else {
        const owner = await getUserById(account.userId)
        if (owner) {

          const offer = {
            accountLocalId: account.id,
            accountSize: account.accountSize,
            billingStyle: account.billingStyle || 'standard',
            resetEligibleUntil: new Date(Date.now() + 72 * 60 * 60 * 1000).toISOString(),
            accountStyle: account.accountStyle ?? null,
            accountType: account.accountType ?? null,

            splitBasisAt: account.splitBasisAt ?? null,
            createdAt: account.createdAt ?? null,
          }
          await sendEvaluationFailedEmail(
            owner.email,
            owner.name,
            account.externalAccountId || account.id,
            'Drawdown breach (Rithmic flagged Done For Day on your evaluation account).',
            offer,
            'tradesea',
          ).catch((err) => console.error("[rithmic-sync] eval_failed email failed [rithmic/sync.ts:407]"))
        }
      }
    }
  }
}
