import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  process.env.BOT_DATABASE_URL = 'postgres://test:test@localhost/test'
  return { query: vi.fn() }
})

vi.mock('pg', () => ({
  Pool: class {
    query = mocks.query
  },
}))

import {
  getPayoutsToPoll,
  getWisePayoutsToPoll,
} from '../../services/discord-bot/src/db'

describe('provider polling fairness', () => {
  beforeEach(() => {
    mocks.query.mockReset()
    mocks.query.mockResolvedValue({ rows: [] })
  })

  it('claims Mercury rows by least-recent poll time before the bounded LIMIT', async () => {
    await getPayoutsToPoll(25)

    const [statement, params] = mocks.query.mock.calls[0]
    expect(statement).toContain('ORDER BY pr.mercury_last_polled_at ASC NULLS FIRST')
    expect(statement).toContain('FOR UPDATE SKIP LOCKED')
    expect(statement).toContain('SET mercury_last_polled_at = NOW()')
    expect(statement).toContain('LEFT JOIN payout_action_commands command')
    expect(statement).toContain(
      'command.execution_attempt_id = pr.mercury_execution_attempt_id',
    )
    expect(statement).toContain(
      'command.net_amount_cents AS command_net_amount_cents',
    )
    expect(params).toEqual([25])
  })

  it('claims Wise rows by least-recent poll time before the bounded LIMIT', async () => {
    await getWisePayoutsToPoll(25)

    const [statement, params] = mocks.query.mock.calls[0]
    expect(statement).toContain('ORDER BY pr.wise_last_polled_at ASC NULLS FIRST')
    expect(statement).toContain('FOR UPDATE SKIP LOCKED')
    expect(statement).toContain('SET wise_last_polled_at = NOW()')
    expect(statement).toContain("COALESCE(pr.wise_send_status, '') NOT IN")
    expect(statement).toContain("('outgoing_payment_sent', 'cancelled', 'funds_refunded'")
    expect(statement).toContain("pr.wise_send_status IN ('bounced_back', 'failed')")
    expect(statement).toContain("WHEN pr.wise_send_status IN ('bounced_back', 'failed') THEN NULL")
    expect(statement).not.toMatch(/NOT IN\s*\([^)]*bounced_back/s)
    expect(statement).not.toMatch(/NOT IN\s*\([^)]*failed/s)
    expect(params).toEqual([25])
  })
})
