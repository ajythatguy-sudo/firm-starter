import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHmac } from 'node:crypto'
import {
  buildTradeseaControlProbeRequest,
  isTradeseaControlProbeClientConfigured,
  requestTradeseaControlProbe,
  TRADESEA_CONTROL_PROBE_RESULT_CONTRACT,
  verifyTradeseaControlProbeRequestSignature,
} from '@/lib/tradesea-control-probe-client'

const env = process.env as Record<string, string | undefined>
const ENV_KEYS = [
  'RITHMIC_CONTROL_PROBE_URL',
  'RITHMIC_CONTROL_PROBE_REQUEST_SECRET',
] as const
const original = Object.fromEntries(ENV_KEYS.map((key) => [key, env[key]]))

function request() {
  return buildTradeseaControlProbeRequest({
    requestedAt: '2026-07-30T12:00:00.000Z',
    expiresAt: '2026-07-30T12:10:00.000Z',
    purpose: 'case_hold_pre_dispatch',
    boundOperationId: 'cvho_test_operation',
    probeNonce: 'a'.repeat(43),
    targetAttestationSha256: 'b'.repeat(64),
    mutationTargetAttestationSha256: 'c'.repeat(64),
    environmentId: 'rithmic-test',
    sourceEndpointId: 'confirmed-endpoint',
    ibId: 'Demo-IB',
    externalAccountId: 'red00000123',
    caseUserId: 'user-1',
    localAccountId: 'account-1',
    holdId: '17',
    holdVersion: 4,
    operationGeneration: 9,
  })
}

beforeEach(() => {
  vi.restoreAllMocks()
  for (const key of ENV_KEYS) delete env[key]
})

afterAll(() => {
  for (const key of ENV_KEYS) {
    if (original[key] == null) delete env[key]
    else env[key] = original[key]
  }
})

describe('TradeSea control-probe client', () => {
  it('stays inert until both the pinned HTTPS endpoint and secret exist', () => {
    expect(isTradeseaControlProbeClientConfigured()).toBe(false)
    env.RITHMIC_CONTROL_PROBE_URL =
      'https://rithmic-control-probe.example.test/v1/control-probes'
    expect(isTradeseaControlProbeClientConfigured()).toBe(false)
    env.RITHMIC_CONTROL_PROBE_REQUEST_SECRET = 's'.repeat(32)
    expect(isTradeseaControlProbeClientConfigured()).toBe(true)
  })

  it('builds a stable idempotency identity from purpose, operation, and nonce', () => {
    expect(request()).toEqual(request())
    expect(request().requestId).toMatch(/^tscpr_[0-9a-f]{48}$/)
  })

  it('rejects insecure, credentialed, and query-bearing endpoints', async () => {
    env.RITHMIC_CONTROL_PROBE_REQUEST_SECRET = 's'.repeat(32)
    for (const url of [
      'http://probe.example.test/v1/control-probes',
      'https://user:password@probe.example.test/v1/control-probes',
      'https://probe.example.test/v1/control-probes?target=other',
    ]) {
      env.RITHMIC_CONTROL_PROBE_URL = url
      await expect(requestTradeseaControlProbe(request()))
        .rejects.toThrow(/credential-free HTTPS/i)
    }
  })

  it('authenticates the exact request body and accepts a durable async result', async () => {
    env.RITHMIC_CONTROL_PROBE_URL =
      'https://rithmic-control-probe.example.test/v1/control-probes'
    env.RITHMIC_CONTROL_PROBE_REQUEST_SECRET = 's'.repeat(32)
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(
      async (_url, init) => {
        const headers = new Headers(init?.headers)
        const body = String(init?.body)
        expect(headers.get('x-tradesea-probe-body-sha256'))
          .toMatch(/^[0-9a-f]{64}$/)
        expect(verifyTradeseaControlProbeRequestSignature({
          secret: env.RITHMIC_CONTROL_PROBE_REQUEST_SECRET!,
          requestId: headers.get('x-tradesea-probe-request-id')!,
          requestedAt: headers.get('x-tradesea-probe-requested-at')!,
          bodySha256: headers.get('x-tradesea-probe-body-sha256')!,
          signature: headers.get('x-tradesea-probe-signature')!,
        })).toBe(true)
        expect(JSON.parse(body)).toMatchObject({
          contract: 'tradesea_control_probe_request_v1',
          boundOperationId: 'cvho_test_operation',
          probeNonce: 'a'.repeat(43),
        })
        return new Response(JSON.stringify({
          contract: TRADESEA_CONTROL_PROBE_RESULT_CONTRACT,
          ok: true,
          status: 'accepted',
          requestId: request().requestId,
          observationId: null,
          envelopeSha256: null,
        }), { status: 202 })
      },
    )

    await expect(requestTradeseaControlProbe(request())).resolves.toEqual({
      requested: true,
      requestId: request().requestId,
      observationId: null,
      envelopeSha256: null,
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('does not trust a completed response for another request or without evidence', async () => {
    env.RITHMIC_CONTROL_PROBE_URL =
      'https://rithmic-control-probe.example.test/v1/control-probes'
    env.RITHMIC_CONTROL_PROBE_REQUEST_SECRET = 's'.repeat(32)
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      contract: TRADESEA_CONTROL_PROBE_RESULT_CONTRACT,
      ok: true,
      status: 'completed',
      requestId: 'tscpr_wrong',
    }), { status: 200 }))

    await expect(requestTradeseaControlProbe(request()))
      .rejects.toThrow(/identity does not match/i)
  })

  it('rejects a non-canonical signature even when its valid prefix decodes', () => {
    const bodySha256 = 'a'.repeat(64)
    const canonical = createHmac(
      'sha256',
      's'.repeat(32),
    ).update([
      'tradesea-control-probe-v1',
      request().requestId,
      request().requestedAt,
      bodySha256,
    ].join('\n'), 'utf8').digest('base64url')

    expect(verifyTradeseaControlProbeRequestSignature({
      secret: 's'.repeat(32),
      requestId: request().requestId,
      requestedAt: request().requestedAt,
      bodySha256,
      signature: `${canonical}!`,
    })).toBe(false)
  })
})
