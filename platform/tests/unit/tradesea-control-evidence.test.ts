import {
  generateKeyPairSync,
  sign,
} from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  canonicalizeTradeseaControlEvidenceEnvelope,
  computeTradeseaControlTargetAttestation,
  computeTradeseaMutationTargetAttestation,
  TRADESEA_CONTROL_EVIDENCE_PURPOSE,
  TRADESEA_CONTROL_POST_ACK_EVIDENCE_PURPOSE,
  TRADESEA_CONTROL_EVIDENCE_SCHEMA_VERSION,
  TRADESEA_CONTROL_SOURCE_KIND,
  verifyTradeseaControlEvidenceEnvelope,
  type TradeseaControlEvidenceEnvelopeV1,
  type TradeseaControlEvidenceVerificationConfig,
} from '@/lib/tradesea-control-evidence'
import {
  parseAccountsCsv,
  REPORT_ACCOUNTS_DOCUMENTED_COLUMN_COUNT,
  REPORT_ACCOUNTS_SUPPORTS_LIQUIDATING_ONLY,
} from '@/lib/rithmic/reports'
import {
  composeBatch,
  setLiqOnly,
} from '@/lib/rithmic/composer'

const NOW = new Date('2026-07-30T12:00:00.000Z')
const { publicKey, privateKey } = generateKeyPairSync('ed25519')
const publicKeyPem = publicKey
  .export({ type: 'spki', format: 'pem' })
  .toString()

const config: TradeseaControlEvidenceVerificationConfig = {
  publicKeyPem,
  producerKeyId: 'fly-key-2026-01',
  environmentId: 'rithmic-test',
  sourceEndpointId: 'rithmic-test-direct-account-state',
  ibId: 'Pilot-Test-IB',
  now: NOW,
}

function envelope(
  overrides: Partial<TradeseaControlEvidenceEnvelopeV1> = {},
): TradeseaControlEvidenceEnvelopeV1 {
  return {
    schemaVersion: TRADESEA_CONTROL_EVIDENCE_SCHEMA_VERSION,
    sourceKind: TRADESEA_CONTROL_SOURCE_KIND,
    purpose: TRADESEA_CONTROL_EVIDENCE_PURPOSE,
    producerKeyId: config.producerKeyId,
    environmentId: config.environmentId,
    sourceEndpointId: config.sourceEndpointId,
    ibId: config.ibId,
    externalAccountId: 'red00000123',
    boundOperationId: 'cvho_test_operation',
    probeNonce: 'probe_nonce_abcdefghijklmnopqrstuvwxyz012345',
    targetAttestationSha256: 'a'.repeat(64),
    sourceSessionId: 'session-1',
    sourceEventId: 'event-1',
    sourceCursor: 'cursor-1',
    sourceObservedAt: '2026-07-30T11:59:45.000Z',
    producerInstanceId: 'fly-machine-1',
    producerBuildSha: 'b'.repeat(40),
    sourcePayloadSha256: 'c'.repeat(64),
    fcmLiquidatingOnly: false,
    ibLiquidatingOnly: null,
    traderLiquidatingOnly: null,
    effectiveLiquidatingOnly: false,
    accountStatus: 'Active',
    ...overrides,
  }
}

function signatureFor(value: TradeseaControlEvidenceEnvelopeV1): string {
  return sign(
    null,
    Buffer.from(canonicalizeTradeseaControlEvidenceEnvelope(value), 'utf8'),
    privateKey,
  ).toString('base64')
}

describe('signed TradeSea control-evidence contract', () => {
  it('has a fixed canonical v1 envelope and verifies an Ed25519 signature', () => {
    const value = envelope()
    const canonical = canonicalizeTradeseaControlEvidenceEnvelope(value)
    expect(canonical).toBe(
      '{"schemaVersion":1,"sourceKind":"rithmic_protocol_current_state_v1","purpose":"case_hold_pre_dispatch","producerKeyId":"fly-key-2026-01","environmentId":"rithmic-test","sourceEndpointId":"rithmic-test-direct-account-state","ibId":"Pilot-Test-IB","externalAccountId":"red00000123","boundOperationId":"cvho_test_operation","probeNonce":"probe_nonce_abcdefghijklmnopqrstuvwxyz012345","targetAttestationSha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","sourceSessionId":"session-1","sourceEventId":"event-1","sourceCursor":"cursor-1","sourceObservedAt":"2026-07-30T11:59:45.000Z","producerInstanceId":"fly-machine-1","producerBuildSha":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","sourcePayloadSha256":"cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc","fcmLiquidatingOnly":false,"ibLiquidatingOnly":null,"traderLiquidatingOnly":null,"effectiveLiquidatingOnly":false,"accountStatus":"Active"}',
    )
    const verified = verifyTradeseaControlEvidenceEnvelope(
      value,
      signatureFor(value),
      config,
    )
    expect(verified.envelope).toEqual(value)
    expect(verified.envelopeSha256).toMatch(/^[0-9a-f]{64}$/)
  })

  it('accepts the exact post-ack purpose in the signed canonical envelope', () => {
    const value = envelope({
      purpose: TRADESEA_CONTROL_POST_ACK_EVIDENCE_PURPOSE,
    })
    const verified = verifyTradeseaControlEvidenceEnvelope(
      value,
      signatureFor(value),
      config,
    )
    expect(verified.envelope.purpose).toBe(
      TRADESEA_CONTROL_POST_ACK_EVIDENCE_PURPOSE,
    )
    expect(verified.canonicalEnvelope).toContain(
      '"purpose":"case_hold_post_ack"',
    )
  })

  it('rejects every purpose outside the exact control-evidence union', () => {
    const invalid = {
      ...envelope(),
      purpose: 'case_hold_report_accounts',
    } as unknown as TradeseaControlEvidenceEnvelopeV1
    expect(() =>
      verifyTradeseaControlEvidenceEnvelope(
        invalid,
        signatureFor(invalid),
        config,
      ),
    ).toThrow(/unsupported control evidence purpose/i)
  })

  it('rejects state tampering, another key, and identity drift', () => {
    const value = envelope()
    const signature = signatureFor(value)
    expect(() =>
      verifyTradeseaControlEvidenceEnvelope(
        { ...value, fcmLiquidatingOnly: true },
        signature,
        config,
      ),
    ).toThrow(/signature/i)

    const otherKeys = generateKeyPairSync('ed25519')
    const otherSignature = sign(
      null,
      Buffer.from(canonicalizeTradeseaControlEvidenceEnvelope(value), 'utf8'),
      otherKeys.privateKey,
    ).toString('base64')
    expect(() =>
      verifyTradeseaControlEvidenceEnvelope(value, otherSignature, config),
    ).toThrow(/signature/i)

    expect(() =>
      verifyTradeseaControlEvidenceEnvelope(
        { ...value, environmentId: 'production' },
        signatureFor({ ...value, environmentId: 'production' }),
        config,
      ),
    ).toThrow(/environmentId.*pinned/i)
    expect(() =>
      verifyTradeseaControlEvidenceEnvelope(
        { ...value, ibId: 'Other-IB' },
        signatureFor({ ...value, ibId: 'Other-IB' }),
        config,
      ),
    ).toThrow(/ibId.*pinned/i)
    expect(() =>
      verifyTradeseaControlEvidenceEnvelope(
        { ...value, sourceEndpointId: 'cached-sftp-report' },
        signatureFor({ ...value, sourceEndpointId: 'cached-sftp-report' }),
        config,
      ),
    ).toThrow(/sourceEndpointId.*pinned/i)
  })

  it('rejects missing/extra fields, non-boolean FCM state, and stale/future time', () => {
    const value = envelope()
    const withExtra = { ...value, reportStatus: 'Active' }
    expect(() =>
      verifyTradeseaControlEvidenceEnvelope(
        withExtra,
        signatureFor(value),
        config,
      ),
    ).toThrow(/keys do not match v1/i)

    const missing = { ...value } as Record<string, unknown>
    delete missing.sourceObservedAt
    expect(() =>
      verifyTradeseaControlEvidenceEnvelope(
        missing,
        signatureFor(value),
        config,
      ),
    ).toThrow(/missing=sourceObservedAt/i)

    expect(() =>
      verifyTradeseaControlEvidenceEnvelope(
        { ...value, fcmLiquidatingOnly: 'Disabled' },
        signatureFor(value),
        config,
      ),
    ).toThrow(/exact boolean/i)
    const stale = envelope({ sourceObservedAt: '2026-07-30T11:58:59.999Z' })
    expect(() =>
      verifyTradeseaControlEvidenceEnvelope(
        stale,
        signatureFor(stale),
        config,
      ),
    ).toThrow(/60 seconds old/i)
    const future = envelope({ sourceObservedAt: '2026-07-30T12:00:05.001Z' })
    expect(() =>
      verifyTradeseaControlEvidenceEnvelope(
        future,
        signatureFor(future),
        config,
      ),
    ).toThrow(/5 seconds ahead/i)
  })

  it('binds the target fingerprint to every case identity field', () => {
    const mutationTargetAttestationSha256 =
      computeTradeseaMutationTargetAttestation({
        targetEnvironment: 'test',
        sftpHost: 'rithmic-test.example.test',
        sftpPort: 22,
        sftpUser: 'rithmic-test-user',
        sftpHostKeySha256:
          `SHA256:${Buffer.alloc(32, 7).toString('base64')}`,
        ibId: 'Pilot-Test-IB',
        coperationsPath: 'RithmicTest/coperations',
      })
    const base = {
      environmentId: 'rithmic-test',
      ibId: 'Pilot-Test-IB',
      mutationTargetAttestationSha256,
      externalAccountId: 'red00000123',
      caseUserId: 'user-1',
      localAccountId: 'account-1',
      holdId: '10',
      holdVersion: '3',
      operationId: 'cvho_test_operation',
      operationGeneration: '7',
    }
    const first = computeTradeseaControlTargetAttestation(base)
    expect(first).toMatch(/^[0-9a-f]{64}$/)
    expect(computeTradeseaControlTargetAttestation(base)).toBe(first)
    for (const [key, changed] of [
      ['environmentId', 'production'],
      ['ibId', 'Other-IB'],
      ['mutationTargetAttestationSha256', 'f'.repeat(64)],
      ['externalAccountId', 'red99999999'],
      ['caseUserId', 'user-2'],
      ['localAccountId', 'account-2'],
      ['holdId', '11'],
      ['holdVersion', '4'],
      ['operationId', 'cvho_other'],
      ['operationGeneration', '8'],
    ] as const) {
      expect(
        computeTradeseaControlTargetAttestation({
          ...base,
          [key]: changed,
        }),
      ).not.toBe(first)
    }
  })

  it('binds the mutation target to host, user, host key, IB, environment, port, and path', () => {
    const base = {
      targetEnvironment: 'test' as const,
      sftpHost: 'rithmic-test.example.test',
      sftpPort: 22,
      sftpUser: 'rithmic-test-user',
      sftpHostKeySha256:
        `SHA256:${Buffer.alloc(32, 7).toString('base64')}`,
      ibId: 'Pilot-Test-IB',
      coperationsPath: 'RithmicTest/coperations',
    }
    const first = computeTradeseaMutationTargetAttestation(base)
    expect(first).toMatch(/^[0-9a-f]{64}$/)
    for (const changed of [
      { targetEnvironment: 'production' as const },
      { sftpHost: 'rithmic-production.example.test' },
      {
        sftpHostKeySha256:
          `SHA256:${Buffer.alloc(32, 8).toString('base64')}`,
      },
      { sftpPort: 2222 },
      { sftpUser: 'other-rithmic-user' },
      { ibId: 'Other-IB' },
      { coperationsPath: 'Production/coperations' },
    ]) {
      expect(
        computeTradeseaMutationTargetAttestation({
          ...base,
          ...changed,
        }),
      ).not.toBe(first)
    }
  })
})

describe('documented Rithmic SFTP boundary', () => {
  it('keeps the 135-column report_accounts format out of control evidence', () => {
    expect(REPORT_ACCOUNTS_DOCUMENTED_COLUMN_COUNT).toBe(135)
    expect(REPORT_ACCOUNTS_SUPPORTS_LIQUIDATING_ONLY).toBe(false)

    const cells = Array(REPORT_ACCOUNTS_DOCUMENTED_COLUMN_COUNT).fill('')
    cells[0] = 'Demo-IB'
    cells[1] = 'red00000123'
    cells[2] = 'Eval'
    cells[3] = 'USD'
    cells[4] = 'Customer Account (4)'
    cells[5] = 'Customer'
    cells[6] = 'Active'
    cells[7] = 'Allow All'
    cells[8] = 'Enabled'
    const parsed = parseAccountsCsv(cells.join(','))
    expect(parsed).toHaveLength(1)
    expect(parsed[0]).toMatchObject({
      accountId: 'red00000123',
      status: 'Active',
      rms: 'Enabled',
    })
    expect('liquidatingOnly' in parsed[0]).toBe(false)

    const undocumented = [...cells]
    undocumented.length = 302
    undocumented.fill('', REPORT_ACCOUNTS_DOCUMENTED_COLUMN_COUNT)
    undocumented[300] = 'Enabled'
    undocumented[301] = 'Disabled'
    const ignored = parseAccountsCsv(undocumented.join(','))[0] as any
    expect(ignored.liquidatingOnly).toBeUndefined()
  })

  it('emits the exact FCM-level set_liq_only wire rows', () => {
    expect(composeBatch([
      setLiqOnly('Demo-IB', 'red00000123', true),
    ]).csv).toBe('set_liq_only,Demo-IB,red00000123,Enabled')
    expect(composeBatch([
      setLiqOnly('Demo-IB', 'red00000123', false),
    ]).csv).toBe('set_liq_only,Demo-IB,red00000123,Disabled')
  })
})
