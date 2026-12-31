import {
  createHash,
  createHmac,
  timingSafeEqual,
} from 'node:crypto'
import type {
  TradeseaControlEvidencePurpose,
} from '@/lib/tradesea-control-evidence'

export const TRADESEA_CONTROL_PROBE_REQUEST_CONTRACT =
  'tradesea_control_probe_request_v1' as const
export const TRADESEA_CONTROL_PROBE_RESULT_CONTRACT =
  'tradesea_control_probe_result_v1' as const

export interface TradeseaControlProbeRequest {
  contract: typeof TRADESEA_CONTROL_PROBE_REQUEST_CONTRACT
  requestId: string
  requestedAt: string
  expiresAt: string
  purpose: TradeseaControlEvidencePurpose
  boundOperationId: string
  probeNonce: string
  targetAttestationSha256: string
  mutationTargetAttestationSha256: string
  environmentId: string
  sourceEndpointId: string
  ibId: string
  externalAccountId: string
  caseUserId: string
  localAccountId: string
  holdId: string
  holdVersion: number
  operationGeneration: number
}

export interface TradeseaControlProbeResult {
  requested: true
  requestId: string
  observationId: string | null
  envelopeSha256: string | null
}

export class TradeseaControlProbeUnavailableError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TradeseaControlProbeUnavailableError'
  }
}

function requiredText(value: unknown, name: string, max: number): string {
  const normalized = typeof value === 'string' ? value.trim() : ''
  if (!normalized) throw new Error(`${name} is required`)
  if (normalized.length > max) throw new Error(`${name} is too long`)
  return normalized
}

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

function canonicalRequestId(input: {
  purpose: TradeseaControlEvidencePurpose
  operationId: string
  probeNonce: string
}): string {
  return `tscpr_${sha256(
    `${input.purpose}\n${input.operationId}\n${input.probeNonce}`,
  ).slice(0, 48)}`
}

function endpointFromEnvironment(): URL {
  const raw = requiredText(
    process.env.RITHMIC_CONTROL_PROBE_URL,
    'RITHMIC_CONTROL_PROBE_URL',
    500,
  )
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new Error('RITHMIC_CONTROL_PROBE_URL must be an absolute URL')
  }
  if (
    url.protocol !== 'https:'
    || url.username
    || url.password
    || url.hash
    || url.search
  ) {
    throw new Error(
      'RITHMIC_CONTROL_PROBE_URL must be credential-free HTTPS without query or fragment',
    )
  }
  return url
}

function requestSecretFromEnvironment(): string {
  const secret = requiredText(
    process.env.RITHMIC_CONTROL_PROBE_REQUEST_SECRET,
    'RITHMIC_CONTROL_PROBE_REQUEST_SECRET',
    500,
  )
  if (Buffer.byteLength(secret, 'utf8') < 32) {
    throw new Error(
      'RITHMIC_CONTROL_PROBE_REQUEST_SECRET must be at least 32 bytes',
    )
  }
  return secret
}

export function isTradeseaControlProbeClientConfigured(): boolean {
  try {
    endpointFromEnvironment()
    requestSecretFromEnvironment()
    return true
  } catch {
    return false
  }
}

export function buildTradeseaControlProbeRequest(input: Omit<
  TradeseaControlProbeRequest,
  'contract' | 'requestId'
>): TradeseaControlProbeRequest {
  const operationId = requiredText(
    input.boundOperationId,
    'boundOperationId',
    80,
  )
  const probeNonce = requiredText(input.probeNonce, 'probeNonce', 128)
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(probeNonce)) {
    throw new Error('probeNonce must be 32-128 base64url characters')
  }
  const requestedAtMs = Date.parse(input.requestedAt)
  const expiresAtMs = Date.parse(input.expiresAt)
  if (
    !Number.isFinite(requestedAtMs)
    || !Number.isFinite(expiresAtMs)
    || expiresAtMs <= requestedAtMs
    || expiresAtMs - requestedAtMs > 3_600_000
  ) {
    throw new Error('control probe request has an invalid validity window')
  }
  return {
    ...input,
    contract: TRADESEA_CONTROL_PROBE_REQUEST_CONTRACT,
    requestId: canonicalRequestId({
      purpose: input.purpose,
      operationId,
      probeNonce,
    }),
    boundOperationId: operationId,
    probeNonce,
  }
}

function parseResult(
  value: unknown,
  expectedRequestId: string,
): TradeseaControlProbeResult {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('control probe returned an invalid response')
  }
  const result = value as Record<string, unknown>
  const allowedKeys = new Set([
    'contract',
    'ok',
    'status',
    'requestId',
    'observationId',
    'envelopeSha256',
  ])
  if (Object.keys(result).some((key) => !allowedKeys.has(key))) {
    throw new Error('control probe returned unexpected response fields')
  }
  if (
    result.contract !== TRADESEA_CONTROL_PROBE_RESULT_CONTRACT
    || result.ok !== true
    || !['accepted', 'completed'].includes(String(result.status))
    || result.requestId !== expectedRequestId
  ) {
    throw new Error('control probe response identity does not match request')
  }
  const observationId =
    result.observationId == null ? null : String(result.observationId)
  if (
    observationId != null
    && (!/^[1-9][0-9]{0,18}$/.test(observationId)
      || !Number.isSafeInteger(Number(observationId)))
  ) {
    throw new Error('control probe returned an invalid observationId')
  }
  const envelopeSha256 =
    result.envelopeSha256 == null ? null : String(result.envelopeSha256)
  if (
    envelopeSha256 != null
    && !/^[0-9a-f]{64}$/.test(envelopeSha256)
  ) {
    throw new Error('control probe returned an invalid envelope hash')
  }
  if (
    String(result.status) === 'completed'
    && (observationId == null || envelopeSha256 == null)
  ) {
    throw new Error('completed control probe response is missing evidence')
  }
  return {
    requested: true,
    requestId: expectedRequestId,
    observationId,
    envelopeSha256,
  }
}

export async function requestTradeseaControlProbe(
  request: TradeseaControlProbeRequest,
): Promise<TradeseaControlProbeResult> {
  const endpoint = endpointFromEnvironment()
  const secret = requestSecretFromEnvironment()
  const body = JSON.stringify(request)
  const bodySha256 = sha256(body)
  const signingInput = [
    'tradesea-control-probe-v1',
    request.requestId,
    request.requestedAt,
    bodySha256,
  ].join('\n')
  const signature = createHmac('sha256', secret)
    .update(signingInput, 'utf8')
    .digest('base64url')

  let response: Response
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(10_000),
      headers: {
        'content-type': 'application/json',
        'content-length': String(Buffer.byteLength(body, 'utf8')),
        'x-tradesea-probe-request-id': request.requestId,
        'x-tradesea-probe-requested-at': request.requestedAt,
        'x-tradesea-probe-body-sha256': bodySha256,
        'x-tradesea-probe-signature': signature,
      },
      body,
    })
  } catch (error: any) {
    throw new TradeseaControlProbeUnavailableError(
      `control probe request failed: ${error?.message || error}`,
    )
  }

  const raw = await response.text()
  if (Buffer.byteLength(raw, 'utf8') > 4 * 1024) {
    throw new Error('control probe response is too large')
  }
  if (response.status !== 200 && response.status !== 202) {
    throw new TradeseaControlProbeUnavailableError(
      `control probe is unavailable (status ${response.status})`,
    )
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error('control probe returned invalid JSON')
  }
  return parseResult(parsed, request.requestId)
}

export function verifyTradeseaControlProbeRequestSignature(input: {
  secret: string
  requestId: string
  requestedAt: string
  bodySha256: string
  signature: string
}): boolean {
  if (!/^[A-Za-z0-9_-]{43}$/.test(input.signature)) return false
  const expected = createHmac('sha256', input.secret)
    .update([
      'tradesea-control-probe-v1',
      input.requestId,
      input.requestedAt,
      input.bodySha256,
    ].join('\n'), 'utf8')
    .digest()
  let actual: Buffer
  try {
    actual = Buffer.from(input.signature, 'base64url')
  } catch {
    return false
  }
  return actual.length === expected.length
    && actual.toString('base64url') === input.signature
    && timingSafeEqual(actual, expected)
}
