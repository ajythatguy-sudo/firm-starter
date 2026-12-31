import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  ensureSchemaStrict: vi.fn(),
  ingest: vi.fn(),
}))

vi.mock('@/lib/db', () => ({
  ensureSchemaStrict: mocks.ensureSchemaStrict,
}))
vi.mock('@/lib/tradesea-control-evidence', () => ({
  ingestTradeseaControlEvidence: mocks.ingest,
}))

import { POST } from '@/app/api/admin/internal/tradesea-control-evidence/route'

const SECRET = 's'.repeat(32)

function configure(secret = SECRET) {
  vi.stubEnv('RITHMIC_CONTROL_INGEST_BEARER_SECRET', secret)
  vi.stubEnv('RITHMIC_CONTROL_EVIDENCE_PUBLIC_KEY', 'test-public-key')
  vi.stubEnv('RITHMIC_CONTROL_EVIDENCE_KEY_ID', 'test-key-id')
  vi.stubEnv('RITHMIC_CONTROL_ENVIRONMENT_ID', 'test-environment')
  vi.stubEnv(
    'RITHMIC_CONTROL_SOURCE_ENDPOINT_ID',
    'test-source-endpoint',
  )
  vi.stubEnv('RITHMIC_IB_ID', 'test-ib')
  vi.stubEnv('RITHMIC_TARGET_ENV', 'test')
  vi.stubEnv('RITHMIC_SFTP_HOST', 'sftp.example.test')
  vi.stubEnv('RITHMIC_SFTP_USER', 'test-user')
  vi.stubEnv(
    'RITHMIC_SFTP_HOST_KEY_SHA256',
    `SHA256:${Buffer.alloc(32).toString('base64')}`,
  )
}

function request(secret = SECRET) {
  return new Request(
    'https://pilot.test/api/admin/internal/tradesea-control-evidence',
    {
      method: 'POST',
      headers: {
        authorization: `Bearer ${secret}`,
        'content-type': 'application/json',
        'x-tradesea-control-signature': 'test-signature',
      },
      body: JSON.stringify({ schemaVersion: 1 }),
    },
  ) as any
}

describe('TradeSea signed control-evidence ingress', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    configure()
    mocks.ensureSchemaStrict.mockResolvedValue(undefined)
    mocks.ingest.mockResolvedValue({
      id: '41',
      receivedAt: '2026-07-30T00:00:00.000Z',
      envelopeSha256: 'a'.repeat(64),
    })
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('stays unconfigured when the transport bearer is under 32 bytes', async () => {
    configure('too-short')

    const response = await POST(request('too-short'))

    expect(response.status).toBe(503)
    expect(mocks.ensureSchemaStrict).not.toHaveBeenCalled()
    expect(mocks.ingest).not.toHaveBeenCalled()
  })

  it('stays unconfigured when the transport bearer is only whitespace', async () => {
    configure(' '.repeat(40))

    const response = await POST(request(' '.repeat(40)))

    expect(response.status).toBe(503)
    expect(mocks.ensureSchemaStrict).not.toHaveBeenCalled()
    expect(mocks.ingest).not.toHaveBeenCalled()
  })

  it('rejects a wrong bearer before schema or signature work', async () => {
    const response = await POST(request('x'.repeat(32)))

    expect(response.status).toBe(401)
    expect(mocks.ensureSchemaStrict).not.toHaveBeenCalled()
    expect(mocks.ingest).not.toHaveBeenCalled()
  })

  it('admits an exactly 32-byte bearer to the signed evidence verifier', async () => {
    const response = await POST(request())

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      ok: true,
      observationId: '41',
    })
    expect(mocks.ensureSchemaStrict).toHaveBeenCalledTimes(1)
    expect(mocks.ingest).toHaveBeenCalledWith(
      { schemaVersion: 1 },
      'test-signature',
    )
  })
})
