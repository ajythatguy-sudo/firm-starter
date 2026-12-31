#!/usr/bin/env tsx

import * as fs from 'node:fs'
import * as path from 'node:path'
import {
  composeBatch, addUser, addAccount, assignAccountToUser, equityRun,
  setRmsAccount, setPeakAccountBalance, resetAutoLiquidateThresholdValue,
  modifyAccountStatus,
} from '../../src/lib/rithmic/composer'

function loadEnvLocal() {
  const envPath = path.resolve(__dirname, '../../.env.local')
  if (!fs.existsSync(envPath)) {
    console.warn(`[conformance] no .env.local at ${envPath} — relying on shell env`)
    return
  }
  const lines = fs.readFileSync(envPath, 'utf8').split('\n')
  for (const raw of lines) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const m = line.match(/^([A-Z0-9_]+)\s*=\s*(.*)$/)
    if (!m) continue
    const [, k, vRaw] = m
    if (process.env[k]) continue
    let v = vRaw
    if (v.startsWith('"') && v.endsWith('"')) v = v.slice(1, -1)
    if (v.startsWith("'") && v.endsWith("'")) v = v.slice(1, -1)
    process.env[k] = v
  }
}
loadEnvLocal()

type SftpModule = typeof import('../../src/lib/rithmic/sftp')
let sftpModule: SftpModule

function makeBatchFilename(tag: number | string): string {
  if (!sftpModule) throw new Error('Rithmic SFTP module has not been initialized')
  return sftpModule.makeBatchFilename(tag)
}

const IB_ID = process.env.RITHMIC_IB_ID || 'DemoIB'

function tag(): string {

  const t = Date.now().toString(36).slice(-6)
  const r = Math.random().toString(36).slice(2, 4)
  return (t + r).replace(/[^a-z0-9]/gi, 'x')
}

const RUN_TAG = tag()
function userId(n: number): string { return `PFMu${RUN_TAG}${n}` }
function accountId(userN: number, slot: number): string { return `PFMa${RUN_TAG}u${userN}s${slot}` }

const RULE_TEMPLATES = {
  '25k':  { size: 25000,  profitTarget: 1375, maxDrawdown: 1000 },
  '50k':  { size: 50000,  profitTarget: 2750, maxDrawdown: 2000 },
  '100k': { size: 100000, profitTarget: 5500, maxDrawdown: 3500 },
  '150k': { size: 150000, profitTarget: 8250, maxDrawdown: 5000 },
} as const

function evalRmsTemplate(accountId: string, sizeKey: keyof typeof RULE_TEMPLATES) {
  const t = RULE_TEMPLATES[sizeKey]
  return setRmsAccount({
    ibId: IB_ID,
    accountId,
    lossLimit: t.maxDrawdown,
    useAccountLossLimit: 'Enabled',
    autoLiquidate: 'Enabled',
    autoLiquidateCriteria: 'Limited Trailing Minimum Account Balance',
    autoLiquidateThreshold: t.maxDrawdown,
    autoLiquidateMaxMinAccountBalance: t.size + t.profitTarget,
    ignoreOpenPnLWhenTrailing: 'Enabled',
    liquidateOnlyOnAutoLiquidate: 'Enabled',
    fcmAutoLiquidateFlagLock: 'Enabled',

  })
}

interface CaseResult {
  filename: string
  csv: string
  description: string
  expect: string
}

const CASES: Record<number, () => CaseResult> = {

  1: () => {
    const uid = userId(1)
    const aid = accountId(1, 0)
    const t = RULE_TEMPLATES['50k']
    const { csv } = composeBatch([
      addUser({
        ibId: IB_ID, userId: uid, firstName: 'Demo', lastName: 'Trader',
        password: `Dx${RUN_TAG}9!`, email: 'demo@example.com',
        country: 'USA', state: 'NY', city: 'New York', postalCode: '10003',
      }),
      addAccount({ ibId: IB_ID, accountId: aid, accountName: `Demo $${t.size / 1000}K Eval` }),
      assignAccountToUser({ ibId: IB_ID, userId: uid, accountId: aid, permission: 'Read-Write' }),
      equityRun({ operation: 'set', ibId: IB_ID, accountId: aid, amount: t.size }),
      evalRmsTemplate(aid, '50k'),
    ])
    return {
      filename: makeBatchFilename(1),
      csv, description: 'Standard $50K evaluation account',
      expect: `User ${uid} + account ${aid} appear in report_accounts dump within 1 poll cycle`,
    }
  },

  2: () => {
    const uid = userId(2)
    const aid = accountId(2, 0)
    const t = RULE_TEMPLATES['100k']
    const { csv } = composeBatch([
      addUser({
        ibId: IB_ID, userId: uid, firstName: 'Demo', lastName: 'Blackout',
        password: `Dx${RUN_TAG}9!`, email: 'demo2@example.com',
        country: 'USA', state: 'NY', city: 'New York', postalCode: '10003',
      }),
      addAccount({ ibId: IB_ID, accountId: aid, accountName: `Demo $${t.size / 1000}K Eval Blackout` }),
      assignAccountToUser({ ibId: IB_ID, userId: uid, accountId: aid }),
      equityRun({ operation: 'set', ibId: IB_ID, accountId: aid, amount: t.size }),
      setRmsAccount({
        ibId: IB_ID, accountId: aid,
        lossLimit: t.maxDrawdown,
        useAccountLossLimit: 'Enabled',
        autoLiquidate: 'Enabled',
        autoLiquidateCriteria: 'Limited Trailing Minimum Account Balance',
        autoLiquidateThreshold: t.maxDrawdown,
        autoLiquidateMaxMinAccountBalance: t.size + t.profitTarget,
        ignoreOpenPnLWhenTrailing: 'Enabled',
        liquidateOnlyOnAutoLiquidate: 'Enabled',
        fcmAutoLiquidateFlagLock: 'Enabled',

        noTradingFromUtc: '21:00:00',
        noTradingToUtc: '23:00:00',
        autoLiquidateAtUtc: '20:55:00',
      }),
    ])
    return {
      filename: makeBatchFilename(2),
      csv, description: '$100K eval with daily blackout + auto-liq at 20:55 UTC',
      expect: 'Same as case 1, plus the UTC blackout window present in report_account_code_risk dump',
    }
  },

  3: () => {
    const uid = userId(3)
    const aid = accountId(3, 0)

    const badAddUser = {
      op: 'add_user' as const,
      fields: new Array(88).fill('').map((_, i) => {
        switch (i) {
          case 0: return 'Trader'
          case 1: return IB_ID
          case 2: return uid
          case 3: return 'Bad'
          case 4: return 'Session'
          case 5: return `Dx${RUN_TAG}9!`
          case 6: return 'bad@example.com'
          case 7: return 1
          case 10: return 'Enabled'
          case 12: return uid
          case 34: return 'New York'
          case 35: return 'USA'
          case 36: return 'NY'
          case 37: return '10003'
          case 49: return 'Enabled'
          case 80: return 5
          case 81: return 5
          default: return ''
        }
      }),
    }
    const { csv } = composeBatch([badAddUser])
    return {
      filename: makeBatchFilename(3),
      csv, description: 'Intentionally bad add_user — Max Session Count > 2 (should fail with error 6)',
      expect: 'File rejected by Rithmic; appears in unprocessed_files/ folder with error annotation',
    }
  },

  4: () => {
    const uid = userId(1)
    const aid = accountId(4, 0)
    const t = RULE_TEMPLATES['25k']
    const { csv } = composeBatch([
      addUser({
        ibId: IB_ID, userId: uid, firstName: 'Demo', lastName: 'Trader',
        password: `Dx${RUN_TAG}9!`, email: 'demo@example.com',
        country: 'USA', state: 'NY', city: 'New York', postalCode: '10003',
      }),
      addAccount({ ibId: IB_ID, accountId: aid, accountName: `Demo $${t.size / 1000}K Eval (dupe user run)` }),
      assignAccountToUser({ ibId: IB_ID, userId: uid, accountId: aid }),
      equityRun({ operation: 'set', ibId: IB_ID, accountId: aid, amount: t.size }),
      evalRmsTemplate(aid, '25k'),
    ])
    return {
      filename: makeBatchFilename(4),
      csv, description: 'Re-upload case 1\'s user_id (should error 8 on add_user, others should still process)',
      expect: 'add_user row gets error 8; remaining rows succeed; new account ${aid} appears in report_accounts',
    }
  },

  5: () => {
    const uid = userId(5)
    const aids = [0, 1, 2, 3, 4].map(i => accountId(5, i))
    const t = RULE_TEMPLATES['50k']
    const ops = [
      addUser({
        ibId: IB_ID, userId: uid, firstName: 'Demo', lastName: 'Cart5',
        password: `Dx${RUN_TAG}9!`, email: 'demo5@example.com',
        country: 'USA', state: 'NY', city: 'New York', postalCode: '10003',
      }),
    ]
    for (const aid of aids) {
      ops.push(addAccount({ ibId: IB_ID, accountId: aid, accountName: `Demo Cart Slot $${t.size / 1000}K` }))
      ops.push(assignAccountToUser({ ibId: IB_ID, userId: uid, accountId: aid }))
      ops.push(equityRun({ operation: 'set', ibId: IB_ID, accountId: aid, amount: t.size }))
      ops.push(evalRmsTemplate(aid, '50k'))
    }
    const { csv, rowCount } = composeBatch(ops)
    return {
      filename: makeBatchFilename(5),
      csv, description: `Multi-cart: 1 user + 5 accounts in one composite file (${rowCount} rows)`,
      expect: 'All 5 accounts visible in report_accounts dump after 1 poll cycle',
    }
  },

  6: () => {
    const aid = accountId(1, 0)
    const t = RULE_TEMPLATES['50k']
    const { csv } = composeBatch([
      equityRun({ operation: 'set', ibId: IB_ID, accountId: aid, amount: t.size }),
      setPeakAccountBalance(IB_ID, aid, t.size),
      resetAutoLiquidateThresholdValue(IB_ID, aid, t.maxDrawdown),
      modifyAccountStatus(IB_ID, aid, 'Active'),
    ])
    return {
      filename: makeBatchFilename(6),
      csv, description: 'Eval reset composite (against case 1\'s account)',
      expect: `Account ${aid} balance back to ${t.size}, status=Active, trailing DD reset`,
    }
  },

  7: () => {
    return {
      filename: 'CASE-7-DEFERRED.txt',
      csv: '# Case 7 deferred — Profit Limit auto-liq requires set_fcm_multiple_liquidation_criteria\n# helper, which isn\'t built yet. Needs Rithmic Ops confirmation on format.\n',
      description: 'Pass-detection via Profit Limit (deferred — needs more spec time)',
      expect: 'NOT UPLOADED — placeholder only',
    }
  },

  8: () => {
    const aid = accountId(1, 0)
    const { csv } = composeBatch([
      modifyAccountStatus(IB_ID, aid, 'Inactive'),
    ])
    return {
      filename: makeBatchFilename(8),
      csv, description: 'Disable account (subscription lapse / admin disable)',
      expect: `Account ${aid} appears with status=Inactive in next report_accounts dump`,
    }
  },
}

async function runOne(caseNum: number, dryRun: boolean) {
  const builder = CASES[caseNum]
  if (!builder) {
    console.error(`[conformance] case ${caseNum} not defined`)
    process.exit(2)
  }
  const result = builder()
  const outDir = path.resolve(__dirname, 'output')
  if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true })
  const localPath = path.join(outDir, `case${caseNum}.${result.filename}`)
  fs.writeFileSync(localPath, result.csv, 'utf8')

  console.log(`\n=== CASE ${caseNum}: ${result.description} ===`)
  console.log(`  Filename:    ${result.filename}`)
  console.log(`  Rows:        ${result.csv.split('\n').filter(l => l && !l.startsWith('#')).length}`)
  console.log(`  Saved local: ${localPath}`)
  console.log(`  Expect:      ${result.expect}`)

  if (dryRun) {
    console.log(`  [dry-run] SFTP skipped.`)
    return
  }
  if (caseNum === 7) {
    console.log(`  [skip] case 7 deferred — not uploading.`)
    return
  }

  console.log(`  [sftp] connecting to ${process.env.RITHMIC_SFTP_HOST}…`)
  const { withSftpSession, putAndRename } = sftpModule
  await withSftpSession('test_conformance_write', async (client) => {
    const { inFlightPath, finalPath } = await putAndRename(
      client,
      result.filename,
      result.csv,
      'test_conformance_write',
    )
    console.log(`  [sftp] put → ${inFlightPath}`)
    console.log(`  [sftp] rename → ${finalPath}`)
  })
  console.log(`  [sftp] ✓ uploaded`)
}

async function pollReport(folder: string, since: Date) {
  console.log(`\n=== Polling ${folder} for files since ${since.toISOString()} ===`)
  const {
    withSftpSession,
    requestReport,
    listDir,
    getFile,
  } = sftpModule
  await withSftpSession('background_vendor_read', async (client) => {
    await requestReport(
      client,
      folder,
      'background_vendor_read',
      `marker.${Date.now()}.txt`,
    )
    console.log(`  [sftp] marker dropped — waiting 90s for Rithmic poller…`)
    await new Promise(r => setTimeout(r, 90_000))
    const entries = await listDir(client, folder)
    const recent = entries.filter(e => (e.modifyTime ?? 0) > since.getTime())
    console.log(`  [sftp] ${recent.length} new file(s) in ${folder}:`)
    for (const e of recent) {
      console.log(`    - ${e.name} (${e.size} bytes, ${new Date(e.modifyTime).toISOString()})`)
      if (e.type === '-' && e.size < 200_000) {
        const buf = await getFile(client, `${folder}/${e.name}`)
        const sample = buf.toString('utf8').slice(0, 500)
        console.log(`      sample:\n${sample.split('\n').map(l => `      | ${l}`).join('\n')}`)
      }
    }
  })
}

async function main() {
  sftpModule = await import('../../src/lib/rithmic/sftp')
  const args = process.argv.slice(2)
  const caseArg = args.indexOf('--case')
  const dryRun = args.includes('--dry')
  const poll = args.includes('--poll')
  const smoke = args.includes('--smoke')

  if (smoke) {
    const result = CASES[1]()
    if (!result.csv.startsWith('add_account,')) {
      throw new Error('Rithmic conformance smoke composition failed')
    }
    console.log('[conformance] smoke ok — imports and composition succeeded; no files or network touched')
  } else if (caseArg !== -1) {
    const n = parseInt(args[caseArg + 1], 10)
    await runOne(n, dryRun)
  } else if (poll) {
    await pollReport(
      sftpModule.SFTP_FOLDERS.REPORT_ACCOUNTS,
      new Date(Date.now() - 3600_000),
    )
  } else {
    const start = new Date()
    for (const n of [1, 2, 5, 6, 8]) {
      await runOne(n, dryRun)
    }
    if (!dryRun) {
      console.log(`\nWaiting 90s for Rithmic poller, then dumping report_accounts…`)
      await pollReport(sftpModule.SFTP_FOLDERS.REPORT_ACCOUNTS, start)
    }
  }
}

main().catch(err => {
  console.error('[conformance] FATAL:', err)
  process.exit(1)
})
