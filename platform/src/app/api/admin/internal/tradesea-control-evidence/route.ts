import { timingSafeEqual } from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import { ensureSchemaStrict } from '@/lib/db'
import { ingestTradeseaControlEvidence } from '@/lib/tradesea-control-evidence'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
export const maxDuration = 30

const MAX_ENVELOPE_BYTES = 16 * 1024

function configuredIngestSecret(): string | null {
  const secret =
    process.env.RITHMIC_CONTROL_INGEST_BEARER_SECRET?.trim() ?? ''
  return Buffer.byteLength(secret, 'utf8') >= 32 ? secret : null
}

function configured(): boolean {
  return !!(
    configuredIngestSecret()
    && process.env.RITHMIC_CONTROL_EVIDENCE_PUBLIC_KEY
    && process.env.RITHMIC_CONTROL_EVIDENCE_KEY_ID
    && process.env.RITHMIC_CONTROL_ENVIRONMENT_ID
    && process.env.RITHMIC_CONTROL_SOURCE_ENDPOINT_ID
    && process.env.RITHMIC_IB_ID
    && process.env.RITHMIC_TARGET_ENV
    && process.env.RITHMIC_SFTP_HOST
    && process.env.RITHMIC_SFTP_USER
    && process.env.RITHMIC_SFTP_HOST_KEY_SHA256
  )
}

function bearerAuthorized(request: NextRequest): boolean {
  const secret = configuredIngestSecret()
  if (!secret) return false
  const expected = Buffer.from(`Bearer ${secret}`)
  const actual = Buffer.from(request.headers.get('authorization') ?? '')
  return actual.length === expected.length
    && timingSafeEqual(actual, expected)
}

export async function POST(request: NextRequest) {
  if (!configured()) {
    return NextResponse.json(
      { ok: false, error: 'control evidence ingest is unconfigured' },
      { status: 503 },
    )
  }
  if (!bearerAuthorized(request)) {
    return NextResponse.json(
      { ok: false, error: 'unauthorized' },
      { status: 401 },
    )
  }

  const contentLength = Number(request.headers.get('content-length') ?? 0)
  if (Number.isFinite(contentLength) && contentLength > MAX_ENVELOPE_BYTES) {
    return NextResponse.json(
      { ok: false, error: 'envelope too large' },
      { status: 413 },
    )
  }
  const rawBody = await request.text()
  if (Buffer.byteLength(rawBody, 'utf8') > MAX_ENVELOPE_BYTES) {
    return NextResponse.json(
      { ok: false, error: 'envelope too large' },
      { status: 413 },
    )
  }
  let envelope: unknown
  try {
    envelope = JSON.parse(rawBody)
  } catch {
    return NextResponse.json(
      { ok: false, error: 'invalid json' },
      { status: 400 },
    )
  }
  const signature =
    request.headers.get('x-tradesea-control-signature') ?? ''

  try {
    await ensureSchemaStrict()
    const observation = await ingestTradeseaControlEvidence(
      envelope,
      signature,
    )
    return NextResponse.json({
      ok: true,
      observationId: observation.id,
      receivedAt: observation.receivedAt,
      envelopeSha256: observation.envelopeSha256,
    })
  } catch (error: any) {
    const message = String(error?.message ?? error ?? 'invalid evidence')
    const conflict = /idempotency conflict/i.test(message)
    const invalid = /signature|envelope|source|operation|probe|target|pinned|timestamp|state|schemaVersion|sourceKind|purpose|boolean|sha-?256|base64/i.test(message)
    if (!invalid && !conflict) {
      console.error(
        '[tradesea-control-evidence] ingest failed:',
        message.slice(0, 500),
      )
    }
    return NextResponse.json(
      {
        ok: false,
        error: conflict
          ? 'control evidence identity conflict'
          : invalid
            ? 'invalid control evidence'
            : 'control evidence ingest unavailable',
      },
      { status: conflict ? 409 : invalid ? 422 : 503 },
    )
  }
}
