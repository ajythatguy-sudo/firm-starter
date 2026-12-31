import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

describe('Rithmic vendor-state schema contract', () => {
  const source = fs.readFileSync(
    path.join(process.cwd(), 'src/lib/db.ts'),
    'utf8',
  )

  it('creates and compatibility-migrates every uncertainty timestamp', () => {
    expect(source).toMatch(
      /CREATE TABLE IF NOT EXISTS rithmic_batch_queue[\s\S]*updated_at TIMESTAMPTZ DEFAULT NOW\(\)[\s\S]*unknown_at TIMESTAMPTZ[\s\S]*review_required_at TIMESTAMPTZ/,
    )
    expect(source).toContain(
      "safeAddCol('rithmic_batch_queue', 'updated_at', 'TIMESTAMPTZ DEFAULT NOW()')",
    )
    expect(source).toContain(
      "safeAddCol('rithmic_batch_queue', 'unknown_at', 'TIMESTAMPTZ')",
    )
    expect(source).toContain(
      "safeAddCol('rithmic_batch_queue', 'review_required_at', 'TIMESTAMPTZ')",
    )
    expect(source).toContain(
      "safeAddCol('rithmic_batch_queue', 'archive_observed_at', 'TIMESTAMPTZ')",
    )
    expect(source).toContain(
      "safeAddCol('rithmic_batch_queue', 'archive_observed_filename', 'VARCHAR(200)')",
    )
    expect(source).toContain(
      "safeAddCol('rithmic_batch_queue', 'archive_observed_mtime_ms', 'BIGINT')",
    )
    expect(source).toContain(
      "safeAddCol('rithmic_batch_queue', 'archive_observed_size_bytes', 'BIGINT')",
    )
    expect(source).toContain(
      "safeAddCol('rithmic_batch_queue', 'surveillance_polled_at', 'TIMESTAMPTZ')",
    )
  })

  it('keeps ambiguous actions open without making them automatically retryable', () => {
    expect(source).toContain("WHERE status IN ('submitted', 'unknown_outcome')")
    expect(source).toContain(
      "AND status IN ('pending', 'submitted', 'completing', 'unknown_outcome', 'needs_review')",
    )
    expect(source).toContain('safeIntendedRithmicFilename(r.submitted_filename)')
    expect(source).toContain('safeIntendedRithmicFilename(r.payload_json?.filename)')
  })
})
