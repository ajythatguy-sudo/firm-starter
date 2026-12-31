import fs from 'node:fs'
import path from 'node:path'

import { describe, expect, it, vi } from 'vitest'

vi.mock('@vercel/postgres', () => ({
  sql: {
    connect: vi.fn(),
  },
}))

vi.mock('@/lib/db', () => ({
  ensureSchemaStrict: vi.fn(),
}))

import {
  classifyAdminAccountVendorError,
  classifyAdminAccountVendorResult,
} from '@/lib/admin-account-destructive-operations'

const root = process.cwd()
const operationSource = fs.readFileSync(
  path.join(root, 'src/lib/admin-account-destructive-operations.ts'),
  'utf8',
)
const dbSource = fs.readFileSync(
  path.join(root, 'src/lib/db.ts'),
  'utf8',
)
const cancelRouteSource = fs.readFileSync(
  path.join(root, 'src/app/api/admin/accounts/cancel/route.ts'),
  'utf8',
)
const deleteRouteSource = fs.readFileSync(
  path.join(root, 'src/app/api/admin/accounts/delete/route.ts'),
  'utf8',
)
const adminUiSource = fs.readFileSync(
  path.join(root, 'src/components/admin/LegacyAdminPage.tsx'),
  'utf8',
)
const cancelFlowSource = fs.readFileSync(
  path.join(root, 'src/lib/admin-account-cancel-flow.ts'),
  'utf8',
)

function exportedAsyncFunction(name: string): string {
  const start = operationSource.indexOf(`export async function ${name}`)
  if (start === -1) throw new Error(`missing exported function ${name}`)
  const next = operationSource.indexOf(
    '\nexport async function ',
    start + 1,
  )
  return operationSource.slice(
    start,
    next === -1 ? operationSource.length : next,
  )
}

function compact(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

describe('admin destructive-operation vendor classification', () => {
  it.each(['cancel', 'delete'] as const)(
    'treats an explicit successful %s response as conclusive success',
    operation => {
      expect(classifyAdminAccountVendorResult(operation, {
        success: true,
        statusCode: 200,
        message: '  applied  ',
      })).toEqual({
        outcome: 'succeeded',
        statusCode: 200,
        message: 'applied',
      })
    },
  )

  it('treats a delete 404 as a conclusive already-absent target', () => {
    expect(classifyAdminAccountVendorResult('delete', {
      success: false,
      statusCode: 404,
      message: 'not found',
    })).toEqual({
      outcome: 'already_absent',
      statusCode: 404,
      message: 'not found',
    })
  })

  it('does not reinterpret a cancel 404 as a successful disable', () => {
    expect(classifyAdminAccountVendorResult('cancel', {
      success: false,
      statusCode: 404,
      message: 'not found',
    })).toEqual({
      outcome: 'failed',
      statusCode: 404,
      message: 'not found',
    })
  })

  it('classifies a clean non-404 4xx as a conclusive rejection', () => {
    expect(classifyAdminAccountVendorResult('delete', {
      success: false,
      statusCode: 409,
      message: 'account is active',
    })).toEqual({
      outcome: 'failed',
      statusCode: 409,
      message: 'account is active',
    })
  })

  it('classifies an HTTP 408 as ambiguous rather than retry-safe', () => {
    expect(classifyAdminAccountVendorResult('cancel', {
      success: false,
      statusCode: 408,
      message: 'request timeout after upstream dispatch',
    })).toEqual({
      outcome: 'ambiguous',
      statusCode: 408,
      message: 'request timeout after upstream dispatch',
    })
  })

  it('classifies a 5xx as ambiguous because the vendor may have applied it', () => {
    expect(classifyAdminAccountVendorResult('delete', {
      success: false,
      statusCode: 503,
      message: 'upstream unavailable',
    })).toEqual({
      outcome: 'ambiguous',
      statusCode: 503,
      message: 'upstream unavailable',
    })
  })

  it('classifies a failure without an HTTP status as ambiguous', () => {
    expect(classifyAdminAccountVendorResult('cancel', {
      success: false,
      message: 'connection ended before a response',
    })).toEqual({
      outcome: 'ambiguous',
      statusCode: null,
      message: 'connection ended before a response',
    })
  })

  it('classifies a thrown vendor error as ambiguous without inventing a status', () => {
    expect(classifyAdminAccountVendorError(
      new Error('socket closed after request write'),
    )).toEqual({
      outcome: 'ambiguous',
      statusCode: null,
      message: 'socket closed after request write',
    })
  })
})

describe('admin destructive-operation source and schema contract', () => {
  const finalize = exportedAsyncFunction(
    'finalizeExactAdminAccountOperationStrict',
  )
  const finalizeCompact = compact(finalize)
  const schemaStart = dbSource.indexOf(
    'CREATE TABLE IF NOT EXISTS admin_account_destructive_operations',
  )
  const schemaEnd = dbSource.indexOf(
    "await safeExec('idx_admin_account_destructive_account'",
    schemaStart,
  )
  const operationSchema = dbSource.slice(schemaStart, schemaEnd)

  it('removes the fail-soft generic mutation and audit helpers from both routes', () => {
    for (const routeSource of [cancelRouteSource, deleteRouteSource]) {
      expect(routeSource).toContain(
        "import { getUserById } from '@/lib/db'",
      )
      expect(routeSource).not.toMatch(
        /\b(?:updateAccount|deleteAccount|logWebhook)\s*\(/,
      )
      expect(routeSource).toContain(
        'prepareExactAdminAccountOperationStrict',
      )
      expect(routeSource).toContain(
        'finalizeExactAdminAccountOperationStrict',
      )
    }
    expect(operationSource).not.toMatch(
      /\b(?:updateAccount|deleteAccount|logWebhook)\s*\(/,
    )
  })

  it('retires delete requests as a cancelled tombstone instead of deleting authority', () => {
    expect(deleteRouteSource).toContain(
      'local account is retained as a cancelled tombstone',
    )
    expect(deleteRouteSource).toContain(
      'tombstone with all evidence retained',
    )
    expect(finalizeCompact).toContain(
      "UPDATE accounts AS candidate SET status = 'cancelled'",
    )
    expect(operationSource).not.toMatch(/\bDELETE\s+FROM\s+accounts\b/i)
    expect(deleteRouteSource).not.toMatch(/\bDELETE\s+FROM\s+accounts\b/i)
  })

  it('uses one operation ID for lifetime authority, webhook projection, and responses', () => {
    expect(operationSource.match(/crypto\.randomUUID\(\)/g)).toHaveLength(1)
    expect(cancelRouteSource).not.toContain('randomUUID(')
    expect(deleteRouteSource).not.toContain('randomUUID(')

    const tombstoneIndex = finalize.indexOf('UPDATE accounts AS candidate')
    const lifetimeIndex = finalize.indexOf(
      'UPDATE admin_account_destructive_operations',
      tombstoneIndex,
    )
    const payloadIndex = finalize.indexOf(
      'const webhookPayload = {',
      lifetimeIndex,
    )
    const webhookIndex = finalize.indexOf(
      'INSERT INTO webhook_logs',
      payloadIndex,
    )
    const commitIndex = finalize.indexOf(
      "await client.query('COMMIT')",
      webhookIndex,
    )

    expect(tombstoneIndex).toBeGreaterThan(-1)
    expect(lifetimeIndex).toBeGreaterThan(tombstoneIndex)
    expect(payloadIndex).toBeGreaterThan(lifetimeIndex)
    expect(webhookIndex).toBeGreaterThan(payloadIndex)
    expect(commitIndex).toBeGreaterThan(webhookIndex)
    expect(finalize.slice(payloadIndex, webhookIndex)).toContain(
      'operationId,',
    )
    expect(finalize.slice(webhookIndex, commitIndex)).toContain(
      "VALUES (\n         $1, $2, $3, 'account'",
    )
    expect(finalize.slice(webhookIndex, commitIndex)).toContain(
      '[\n        operationId,',
    )
    expect(cancelRouteSource).toContain(
      'operationId: finalized.operationId',
    )
    expect(deleteRouteSource).toContain(
      'operationId: finalized.operationId',
    )
  })

  it('keeps a lifetime ledger with constrained monotonic outcomes and open claims', () => {
    expect(schemaStart).toBeGreaterThan(-1)
    expect(schemaEnd).toBeGreaterThan(schemaStart)
    expect(operationSchema).toContain('id VARCHAR(50) PRIMARY KEY')
    expect(operationSchema).toContain('account_state_before JSONB NOT NULL')
    expect(operationSchema).toContain('account_state_after JSONB')
    expect(operationSchema).toContain(
      "operation IN ('cancel', 'delete')",
    )
    for (const outcome of [
      "'pending'",
      "'not_requested'",
      "'succeeded'",
      "'already_absent'",
      "'failed'",
      "'ambiguous'",
      "'applied'",
      "'rejected'",
      "'needs_review'",
      "'conflict_after_vendor'",
    ]) {
      expect(operationSchema).toContain(outcome)
    }
    expect(operationSchema).not.toContain('REFERENCES accounts')
    expect(dbSource).toContain(
      'CREATE UNIQUE INDEX IF NOT EXISTS uq_admin_account_destructive_open',
    )
    expect(dbSource).toContain(
      'uq_admin_account_destructive_open_target',
    )
  })

  it('records the vendor outcome before the exact local tombstone transaction', () => {
    for (const routeSource of [cancelRouteSource, deleteRouteSource]) {
      const recordIndex = routeSource.indexOf(
        'recordAdminAccountVendorOutcomeStrict({',
      )
      const finalizeIndex = routeSource.indexOf(
        'finalizeExactAdminAccountOperationStrict(',
      )
      expect(recordIndex).toBeGreaterThan(-1)
      expect(finalizeIndex).toBeGreaterThan(recordIndex)
    }
    expect(finalize).toContain("await client.query('BEGIN')")
    expect(finalize).toContain(
      'discardClient = await rollbackQuietly(client)',
    )
    expect(operationSource).toContain("await client.query('ROLLBACK')")
    expect(finalize).toContain('client.release(discardClient)')
  })

  it('requires explicit vendor-state verification before an ambiguous cancel override', () => {
    expect(cancelRouteSource).toContain(
      'admin_account_vendor_disable_requires_force',
    )
    expect(cancelRouteSource).toContain(
      'await volumetrica.disableAccountOnce(',
    )
    expect(cancelFlowSource).toContain(
      "data.code === 'admin_account_vendor_disable_requires_force'",
    )
    expect(adminUiSource).toContain(
      'runAdminAccountCancelFlow({',
    )
    expect(adminUiSource).toContain(
      'Check account ${id} directly in Volumetrica before continuing',
    )
    expect(adminUiSource).toContain(
      'return typed?.trim() === id',
    )
    expect(adminUiSource).toContain(
      'it will NOT send another disable request',
    )
  })
})
