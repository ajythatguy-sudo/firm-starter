import fs from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'
import {
  assertAdminOpCapabilityCompatibility,
  RithmicAdminOpCapabilityError,
} from '@/lib/rithmic/admin-ops'

const root = path.join(__dirname, '../..')
const read = (relative: string) => fs.readFileSync(path.join(root, relative), 'utf8')
const compact = (relative: string) => read(relative).replace(/\s+/g, ' ')

function sourceFiles(directory: string): string[] {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const absolute = path.join(directory, entry.name)
    if (entry.isDirectory()) return sourceFiles(absolute)
    return /\.(?:ts|tsx)$/.test(entry.name) ? [absolute] : []
  })
}

describe('TradeSea admin-operation release capabilities', () => {
  it('labels every shipAdminOp call before any operation data', () => {
    const missing: string[] = []
    let callCount = 0

    for (const file of sourceFiles(path.join(root, 'src'))) {
      const source = fs.readFileSync(file, 'utf8')
      for (const match of source.matchAll(/shipAdminOp\(\{/g)) {
        callCount += 1
        const callStart = match.index ?? 0
        const callPrefix = source.slice(callStart, callStart + 220)
        if (!/shipAdminOp\(\{\s*releaseCapability:/.test(callPrefix)) {
          missing.push(path.relative(root, file))
        }
      }
    }

    expect(callCount).toBeGreaterThan(0)
    expect(missing).toEqual([])
  })

  it('keeps customer-money and self-service operations on their own gates', () => {
    const reset = compact(
      'src/app/api/accounts/[accountId]/reset/start/route.ts',
    )
    expect(reset).toContain(
      "getTradeseaReleaseDecision('reset_purchase')",
    )
    expect(reset).toContain(
      'TradeSea reset release invariant violated; vendor dispatch suppressed',
    )
    expect(reset).not.toContain(
      "shipAdminOp({ releaseCapability: 'reset_purchase',",
    )
    expect(compact('src/app/api/dashboard/tradesea/reset-password/route.ts'))
      .toContain("shipAdminOp({ releaseCapability: 'customer_self_service_write',")
    expect(compact('src/lib/tradesea-payout-cycle-reset.ts'))
      .toContain("shipAdminOp({ releaseCapability: 'vendor_reconciliation',")
  })

  it('classifies direction-sensitive changes fail closed', () => {
    expect(compact('src/app/api/admin/tradesea/accounts/[id]/set-entitlement/route.ts'))
      .toContain("releaseCapability: status === 'Enabled' ? 'admin_expansive_write' : 'risk_containment_write'")
    expect(compact('src/app/api/admin/tradesea/accounts/[id]/set-liq-only/route.ts'))
      .toContain("code: 'tradesea_case_control_required'")
    expect(compact('src/app/api/admin/tradesea/accounts/[id]/modify-status/route.ts'))
      .toContain("releaseCapability: status === 'Active' ? 'admin_expansive_write' : 'risk_containment_write'")
    expect(compact('src/app/api/admin/tradesea/accounts/[id]/set-user-status/route.ts'))
      .toContain("releaseCapability: status === 'Enabled' ? 'admin_expansive_write' : 'risk_containment_write'")

    const caseFreeze = compact('src/lib/case-freeze.ts')
    expect(caseFreeze).toContain('reserveCaseVendorAuthority({')
    expect(caseFreeze).toContain('finalizeCaseVendorRelease({')
    expect(caseFreeze).not.toContain('shipAdminOp({')
    expect(compact('src/components/admin/TradeseaAdminPanel.tsx'))
      .not.toContain("doAction('set-liq-only'")
  })

  it('keeps FCM liquidate-only dispatch exclusive to the signed case worker', () => {
    const callers = sourceFiles(path.join(root, 'src'))
      .filter((file) => {
        const relative = path.relative(root, file)
        if (relative === 'src/lib/rithmic/composer.ts') return false
        return /\bsetLiqOnly\(/.test(fs.readFileSync(file, 'utf8'))
      })
      .map((file) => path.relative(root, file))

    expect(callers).toEqual([
      'src/lib/tradesea-case-control-worker.ts',
    ])
  })

  it('allows only monotonic safety actions through the containment gate', () => {
    for (const relative of [
      'src/lib/tradesea-refund.ts',
      'src/lib/chargeback-ban.ts',
      'src/app/api/cron/tradesea-eval-expiry/route.ts',
      'src/app/api/admin/tradesea/accounts/[id]/force-fail/route.ts',
    ]) {
      expect(compact(relative)).toContain(
        "shipAdminOp({ releaseCapability: 'risk_containment_write',",
      )
    }

    const refund = compact('src/lib/tradesea-refund.ts')
    expect(refund).toContain(
      "modifyAccountStatus(ibId, account.externalAccountId, 'Inactive')",
    )
    expect(refund).toContain('userDisabled = shipped.ok')

    const chargeback = compact('src/lib/chargeback-ban.ts')
    expect(chargeback).toContain('vendorDisabled = shipped.ok')
  })

  it('keeps general admin mutations behind the expansive-write gate', () => {
    for (const relative of [
      'src/app/api/admin/tradesea/accounts/[id]/full-reset/route.ts',
      'src/app/api/admin/tradesea/accounts/[id]/set-rms-account/route.ts',
      'src/app/api/admin/tradesea/accounts/[id]/set-rms-product/route.ts',
      'src/app/api/admin/tradesea/accounts/[id]/equity-run/route.ts',
      'src/app/api/admin/tradesea/accounts/[id]/reset-password/route.ts',
    ]) {
      expect(compact(relative)).toContain(
        "shipAdminOp({ releaseCapability: 'admin_expansive_write',",
      )
    }
  })

  it('cannot route grant_account through the generic admin dispatcher', () => {
    expect(() => assertAdminOpCapabilityCompatibility({
      releaseCapability: 'admin_expansive_write',
      opType: 'grant_account' as any,
      ops: [],
    })).toThrow(RithmicAdminOpCapabilityError)

    expect(() => assertAdminOpCapabilityCompatibility({
      releaseCapability: 'admin_expansive_write',
      opType: 'grant_account' as any,
      ops: [],
    })).toThrow(/owned exclusively by the case-authorized grant admission path/)
  })
})
