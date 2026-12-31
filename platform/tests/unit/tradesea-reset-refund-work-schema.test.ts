import fs from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

const root = path.join(__dirname, '../..')
const read = (relative: string) =>
  fs.readFileSync(path.join(root, relative), 'utf8')
const compact = (relative: string) =>
  read(relative).replace(/\s+/g, ' ')

describe('TradeSea Stage 4B-B3B2a dormant worker schema', () => {
  it('installs versioned pre-money ownership after the B3A prerequisite', () => {
    const db = compact('src/lib/db.ts')
    const b3a = db.indexOf(
      "'tradesea_reset_void_no_effect_stage4b_b3a_v1'",
    )
    const b3b2a = db.indexOf(
      "'tradesea_reset_refund_work_stage4b_b3b2a_v1'",
    )

    expect(db).toContain(
      "'2026-07-31-tradesea-reset-refund-work-b3b2a-v1'",
    )
    expect(b3a).toBeGreaterThan(-1)
    expect(b3b2a).toBeGreaterThan(b3a)
    expect(db).toContain(
      'TRADESEA_RESET_VOID_NO_EFFECT_CATALOG_ASSERTIONS_SQL',
    )
    expect(db).toContain(
      'TRADESEA_RESET_REFUND_WORK_B3B2A_SCHEMA_SQL',
    )
    expect(db).toContain(
      'TRADESEA_RESET_REFUND_WORK_B3B2A_CATALOG_ASSERTIONS_SQL',
    )
  })

  it('pins capture environment and one active planned attempt per intent', () => {
    const schema = compact(
      'src/lib/tradesea-reset-refund-work-schema.ts',
    )
    for (const token of [
      'ADD COLUMN IF NOT EXISTS authnet_environment VARCHAR(10)',
      'Do not infer or backfill processor environment',
      "state NOT IN ('reserved', 'cancelled')",
      'ck_tradesea_reset_intent_authnet_environment',
      'CREATE TABLE IF NOT EXISTS tradesea_reset_refund_work_items',
      "id ~ '^tsrw_[0-9a-f]{32}$'",
      "planned_attempt_id ~ '^tsrr[0-9a-f]{16}$'",
      'expected_intent_row_version',
      'uq_trs_refund_work_planned_attempt',
      'uq_trs_refund_work_active_intent',
      "WHERE state IN ('pending', 'claimed', 'needs_review')",
      'idx_trs_refund_work_claim',
      'admit_trs_refund_work_item',
      'guard_trs_refund_work_history',
      'validate_trs_refund_work_supersession',
      'trg_trs_refund_work_admission',
      'trg_trs_refund_work_history',
      'trg_trs_refund_work_supersession_commit',
      'trg_trs_refund_work_reject_truncate',
      'search_path = pg_catalog, public, pg_temp',
      'ENABLE ALWAYS TRIGGER',
      'MD5(PG_GET_CONSTRAINTDEF(installed.oid, TRUE))',
      'MD5(installed.prosrc)',
      'PG_GET_INDEXDEF(installed.indexrelid)',
    ]) {
      expect(schema).toContain(token)
    }
  })

  it('keeps the authority pre-money and outside every route and cron', () => {
    const worker = read('src/lib/tradesea-reset-refund-work.ts')
    expect(worker).not.toContain(
      "from '@/lib/tradesea-reset-authnet-adapter'",
    )
    expect(worker).not.toContain('prepareTradeseaResetAuthnetReversal')
    expect(worker).not.toContain('beginTradeseaResetRefundRequest')
    expect(worker).not.toContain('fetch(')
    expect(worker).not.toContain(
      'INSERT INTO tradesea_reset_refund_attempts',
    )

    const apiRoot = path.join(root, 'src/app/api')
    const routes: string[] = []
    const visit = (directory: string) => {
      for (const entry of fs.readdirSync(directory, {
        withFileTypes: true,
      })) {
        const absolute = path.join(directory, entry.name)
        if (entry.isDirectory()) visit(absolute)
        else if (entry.name.endsWith('.ts')) {
          routes.push(fs.readFileSync(absolute, 'utf8'))
        }
      }
    }
    visit(apiRoot)
    expect(routes.join('\n')).not.toContain(
      "from '@/lib/tradesea-reset-refund-work'",
    )
    expect(read('vercel.json')).not.toContain(
      'tradesea-reset-refund-work',
    )
  })
})
