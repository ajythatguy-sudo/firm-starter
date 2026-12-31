export const FORBIDDEN_SUPPORT_RESPONSE_KEYS: readonly string[] = [

  'routing_number', 'routingNumber',
  'account_number', 'accountNumber',
  'accountNumberLast4', 'account_number_last4',
  'bankLast4', 'bank_last4',
  'accountHolderName', 'account_holder_name',

  'payment_details', 'paymentDetails',
  'paymentDetailsJson', 'payment_details_json',

  'mercuryRecipientId', 'mercury_recipient_id',
  'mercuryTransactionId', 'mercury_transaction_id',
  'mercuryRequestId', 'mercury_request_id',
  'mercuryExecutionAttemptId', 'mercury_execution_attempt_id',

  'wiseTransferId', 'wise_transfer_id',
  'wiseRecipientId', 'wise_recipient_id',
  'wiseQuoteId', 'wise_quote_id',
  'wiseExecutionAttemptId', 'wise_execution_attempt_id',
  'wiseRecipientEmail', 'wise_recipient_email',

  'fingerprint', 'bankFingerprint', 'bank_fingerprint',
  'maskedDest', 'masked_dest', 'payoutAddress', 'payout_address',
  'bankKey', 'bank_key',

  'cardLast4', 'card_last4', 'last4',
  'cardholderMasked', 'cardholder_masked',
  'docHash', 'doc_hash', 'kycDocHash', 'kyc_doc_hash',
  'kycDocumentUrl', 'kyc_document_url',
  'kycSelfieUrl', 'kyc_selfie_url',

  'receipt', 'receipts', 'attachments', 'dataBase64', 'data_base64',

  'passwordHash', 'password_hash', 'password',
  'volumetricaPassword', 'volumetrica_password',
  'rithmicPassword', 'rithmic_password',

  'tosAckSignature', 'tos_ack_signature', 'tosAckIp', 'tos_ack_ip',
]

function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[_-]/g, '')
}

const FORBIDDEN_NORMALIZED: ReadonlySet<string> = new Set(
  FORBIDDEN_SUPPORT_RESPONSE_KEYS.map(normalizeKey),
)

export function findForbiddenKeys(value: unknown, path = '$'): string[] {
  const hits: string[] = []
  const seen = new WeakSet<object>()

  const walk = (node: unknown, at: string): void => {
    if (node === null || typeof node !== 'object') return
    if (seen.has(node as object)) return
    seen.add(node as object)

    if (Array.isArray(node)) {
      node.forEach((item, i) => walk(item, `${at}[${i}]`))
      return
    }

    for (const [key, child] of Object.entries(node as Record<string, unknown>)) {
      const here = `${at}.${key}`
      if (FORBIDDEN_NORMALIZED.has(normalizeKey(key))) hits.push(here)
      walk(child, here)
    }
  }

  walk(value, path)
  return hits
}

function iso(value: unknown): string | null {
  if (value == null) return null
  if (value instanceof Date) return value.toISOString()
  return String(value)
}

function num(value: unknown): number {
  const n = Number(value)
  return Number.isFinite(n) ? n : 0
}

function str(value: unknown): string | null {
  if (value == null) return null
  const s = String(value)
  return s.length ? s : null
}

export interface SupportUserDto {
  userId: string
  email: string
  name: string | null
  surname: string | null
  createdAt: string | null
  emailVerified: boolean
  subscriptionStatus: string | null
  platform: number | null
  discordId: string | null

  volumetricaUserId: string | null
  rithmicUserId: string | null

  kycStatus: string | null
  kycProvider: string | null
  kycSubmittedAt: string | null
  kycApprovedAt: string | null
  kycRejectedReason: string | null

  purchaseBlocked: boolean
  caseFrozen: boolean
  staffRole: string | null
  isAdmin: boolean
}

export function toSupportUserDto(user: any): SupportUserDto {
  return {
    userId: String(user?.id ?? ''),
    email: String(user?.email ?? ''),
    name: str(user?.name),
    surname: str(user?.surname),
    createdAt: iso(user?.createdAt),
    emailVerified: user?.emailVerified === true,
    subscriptionStatus: str(user?.subscriptionStatus),
    platform: user?.platform == null ? null : Number(user.platform),
    discordId: str(user?.discordId),
    volumetricaUserId: str(user?.volumetricaUserId),
    rithmicUserId: str(user?.rithmicUserId),
    kycStatus: str(user?.kycStatus),
    kycProvider: str(user?.kycProvider),
    kycSubmittedAt: iso(user?.kycSubmittedAt),
    kycApprovedAt: iso(user?.kycApprovedAt),
    kycRejectedReason: str(user?.kycRejectedReason),
    purchaseBlocked: user?.purchaseBlocked === true,
    caseFrozen: user?.caseFrozenAt != null,
    staffRole: str(user?.staffRole),
    isAdmin: user?.isAdmin === true,
  }
}

export interface SupportAccountDto {
  accountId: string
  provider: string
  accountType: string | null
  accountSize: number
  accountStyle: string | null
  billingStyle: string | null
  status: string | null
  provisioningStatus: string
  provisioningError: string | null

  vendorAccountId: string | null
  volHeader: string | null
  externalAccountId: string | null
  tradingDaysOverride: number | null
  winningDaysOverride: number | null
  giveawayStatus: string | null
  createdAt: string | null
  updatedAt: string | null
}

export function toSupportAccountDto(account: any): SupportAccountDto {
  return {
    accountId: String(account?.id ?? ''),
    provider: str(account?.provider) ?? 'volumetrica',
    accountType: str(account?.accountType),
    accountSize: num(account?.accountSize),
    accountStyle: str(account?.accountStyle) ?? 'track',
    billingStyle: str(account?.billingStyle),
    status: str(account?.status),
    provisioningStatus: str(account?.provisioningStatus) ?? 'completed',
    provisioningError: str(account?.provisioningError),
    vendorAccountId: str(account?.volumetricaAccountId),
    volHeader: str(account?.volHeader),
    externalAccountId: str(account?.externalAccountId),
    tradingDaysOverride: account?.tradingDaysOverride ?? null,
    winningDaysOverride: account?.winningDaysOverride ?? null,
    giveawayStatus: str(account?.giveawayStatus),
    createdAt: iso(account?.createdAt),
    updatedAt: iso(account?.updatedAt),
  }
}

export interface SupportPayoutFlagDto {
  severity: string
  type: string
  detail: string
}

export interface SupportPayoutDto {
  payoutId: string
  displayId: string

  traderName: string | null
  traderEmail: string | null

  accountId: string | null
  vendorAccountId: string | null
  accountProvider: string | null
  accountType: string | null
  accountSize: number | null

  requestedAmount: number
  status: string | null
  createdAt: string | null
  updatedAt: string | null
  reviewedAt: string | null
  paidAt: string | null
  tradingDays: number
  winningDays: number

  complianceStatus: string | null
  complianceDecision: string | null
  complianceReasonCode: string | null
  complianceReasoning: string | null
  complianceTraderMessage: string | null
  complianceFlags: SupportPayoutFlagDto[]
  complianceEvaluatedAt: string | null
  reviewReason: string | null
  kycStatus: string | null
  purchaseBlocked: boolean

  sharedPayoutDestination: boolean
  sharedDestinationSeverity: string | null
  sharedBankCount: number
  sharedNameCount: number
  sharedAddressCount: number
}

const DESTINATION_DERIVED_FLAG_TYPES: Record<string, string> = {
  payment_name_mismatch:
    'The payout destination name does not match the trader name on file. Escalate to an admin to verify identity.',
}

export function redactSupportFreeText(value: unknown): string {
  if (value == null) return ''
  return String(value)
    .replace(/\b\d{7,}\b/g, '[redacted]')
    .replace(/\b(account[\s_-]?holder|recipient|payee|beneficiary)\b([^"]{0,20})"[^"]*"/gi, '$1$2"[redacted]"')
}

function toComplianceFlags(raw: unknown): SupportPayoutFlagDto[] {
  if (!Array.isArray(raw)) return []
  return raw
    .filter((f: any) => f && typeof f === 'object')
    .map((f: any) => {
      const type = String(f.type ?? '')
      const canned = DESTINATION_DERIVED_FLAG_TYPES[type]
      return {
        severity: String(f.severity ?? ''),
        type,
        detail: canned ?? redactSupportFreeText(f.detail),
      }
    })
}

function displayIdOf(payoutId: string): string {
  const tail = payoutId.replace(/^payout[_-]?/i, '').slice(-8).toUpperCase()
  return `RFP-${tail}`
}

export interface SupportOverlapShape {
  severity?: string | null
  sharedBank?: unknown[]
  sharedName?: unknown[]
  sharedAddress?: unknown[]
}

export function toSupportPayoutDto(row: any, overlap?: SupportOverlapShape | null): SupportPayoutDto {
  const payoutId = String(row?.id ?? '')
  const sharedBankCount = Array.isArray(overlap?.sharedBank) ? overlap!.sharedBank!.length : 0
  const sharedNameCount = Array.isArray(overlap?.sharedName) ? overlap!.sharedName!.length : 0
  const sharedAddressCount = Array.isArray(overlap?.sharedAddress) ? overlap!.sharedAddress!.length : 0

  return {
    payoutId,
    displayId: displayIdOf(payoutId),
    traderName: str(row?.userName),
    traderEmail: str(row?.userEmail),
    accountId: str(row?.accountId),
    vendorAccountId: str(row?.volHeader),
    accountProvider: str(row?.accountProvider),
    accountType: str(row?.accountType),
    accountSize: row?.accountSize == null ? null : num(row.accountSize),
    requestedAmount: num(row?.amount),
    status: str(row?.status),
    createdAt: iso(row?.createdAt),
    updatedAt: iso(row?.updatedAt),
    reviewedAt: iso(row?.reviewedAt),
    paidAt: iso(row?.paidAt),
    tradingDays: num(row?.tradingDays),
    winningDays: num(row?.winningDays),
    complianceStatus: str(row?.aiEvalStatus),
    complianceDecision: str(row?.aiEvalDecision),
    complianceReasonCode: str(row?.aiEvalReasonCode),

    complianceReasoning: row?.aiEvalReasoning == null ? null : redactSupportFreeText(row.aiEvalReasoning),
    complianceTraderMessage: row?.aiEvalMessage == null ? null : redactSupportFreeText(row.aiEvalMessage),
    complianceFlags: toComplianceFlags(row?.aiEvalFlags),
    complianceEvaluatedAt: iso(row?.aiEvalEvaluatedAt),
    reviewReason: str(row?.reviewReason),
    kycStatus: str(row?.kycStatus),
    purchaseBlocked: row?.purchaseBlocked === true,
    sharedPayoutDestination: sharedBankCount > 0,
    sharedDestinationSeverity: str(overlap?.severity),
    sharedBankCount,
    sharedNameCount,
    sharedAddressCount,
  }
}

export interface SupportEvalCheckDto {
  key: string
  passed: boolean

  verifiable: boolean

  detail: string
}

export interface SupportEvalReportDto {
  decision: string
  deterministicVerdict: string | null
  reviewReason: string | null
  reasonCode: string | null

  llmUnavailable: boolean
  payoutAmount: number
  accountGeneration: number | null
  accountStyle: string | null
  maeDenyPct: number | null
  checks: SupportEvalCheckDto[]
  holdsBanApplies: boolean
  overnightHoldCount: number
  weekendHoldCount: number
  gamblingFlags: SupportPayoutFlagDto[]
  reviewOnlyModelFlags: SupportPayoutFlagDto[]
  violationsSummary: string | null
  recommendedMessageToTrader: string | null
  coverageComplete: boolean | null

  coverageMissing: string[]
}

export interface SupportEvalMetaDto {
  model: string | null
  evaluatedAt: string | null
  tradeCount: number
  snapshotCapturedAt: string | null
  evalGeneration: number | null
}

function bool(value: unknown): boolean {
  return value === true
}

function evalCheckDetail(key: string, val: any): string {
  switch (key) {
    case 'min_trading_days':
    case 'min_winning_days':
      return `${num(val?.value)} / ${num(val?.required)}`
    case 'payout_cap':
      return val?.size_cap_usd != null
        ? `$${num(val.value).toLocaleString()} · size cap $${num(val.size_cap_usd).toLocaleString()}${num(val.value) > num(val.size_cap_usd) ? ' · OVER size cap' : ''}`
        : `$${num(val?.value).toLocaleString()}`
    case 'profit_share_limit':
      return `$${num(val?.requested_gross_usd).toLocaleString()} requested · ${val?.allowed_gross_usd == null ? '50% limit unavailable' : `$${num(val.allowed_gross_usd).toLocaleString()} allowed`}`
    case 'open_positions':
      return `${num(val?.count)} open`

    case 'contracted_holds':
      return `${num(val?.overnight_count)} overnight · ${num(val?.weekend_count)} weekend${bool(val?.applies) ? ' · signed ban applies' : ' · pre-ban agreement'}`
    case 'min_profit_per_win':
      return Array.isArray(val?.violations) && val.violations.length > 0
        ? `${val.violations.length} non-qualifying green day(s)`
        : ''
    default:
      return ''
  }
}

export function toSupportEvalReportDto(report: any): SupportEvalReportDto {
  const checks: SupportEvalCheckDto[] = Object.entries(report?.checks ?? {})
    .filter(([, val]) => val && typeof val === 'object')
    .map(([key, val]: [string, any]) => ({
      key,
      passed: bool(val.passed),
      verifiable: val.verifiable !== false,
      detail: evalCheckDetail(key, val),
    }))
  const coverage = report?.provider_data_coverage
  return {
    decision: String(report?.decision ?? 'REVIEW'),
    deterministicVerdict: str(report?.deterministic_verdict),
    reviewReason: str(report?.review_reason),
    reasonCode: str(report?.reason_code),
    llmUnavailable: bool(report?._llm_unavailable),
    payoutAmount: num(report?.payout_amount),
    accountGeneration: report?.account_generation == null ? null : num(report.account_generation),
    accountStyle: str(report?.account_style),
    maeDenyPct: report?.mae_deny_pct == null ? null : num(report.mae_deny_pct),
    checks,
    holdsBanApplies: bool(report?.informational?.holds_ban_applies),
    overnightHoldCount: num(report?.informational?.overnight_holds?.count),
    weekendHoldCount: num(report?.informational?.weekend_holds?.count),
    gamblingFlags: toComplianceFlags(report?.gambling_flags),
    reviewOnlyModelFlags: toComplianceFlags(report?.review_only_model_flags),
    violationsSummary: report?.violations_summary == null
      ? null
      : redactSupportFreeText(report.violations_summary),
    recommendedMessageToTrader: report?.recommended_message_to_trader == null
      ? null
      : redactSupportFreeText(report.recommended_message_to_trader),
    coverageComplete: coverage == null ? null : coverage.complete === true,
    coverageMissing: Array.isArray(coverage?.missing)
      ? coverage.missing.slice(0, 24).map((t: unknown) => redactSupportFreeText(t))
      : [],
  }
}

export function toSupportEvalMetaDto(meta: any): SupportEvalMetaDto {
  return {
    model: str(meta?.model),
    evaluatedAt: iso(meta?.evaluatedAt),
    tradeCount: num(meta?.tradeCount),
    snapshotCapturedAt: iso(meta?.snapshotCapturedAt),
    evalGeneration: meta?.evalGeneration == null ? null : num(meta.evalGeneration),
  }
}

export interface SupportDrawdownFrameDto {
  at: string
  riskValue: number
  floor: number
  buffer: number
}

export interface SupportDrawdownDto {
  account: SupportAccountDto

  verdict: string

  floorKind: string
  maxLoss: number | null
  currentFloor: number | null
  currentRiskValue: number | null
  currentBuffer: number | null
  worst: SupportDrawdownFrameDto | null
  framesChecked: number
  framesSkipped: number
  truncated: boolean
  source: string
  providerTerminalStatus: string | null

  limitation: string
  summary: string

  cycleStartedAt: string | null
}

function toDrawdownFrameDto(frame: any): SupportDrawdownFrameDto | null {
  if (!frame) return null
  return {
    at: iso(frame.at) ?? '',
    riskValue: num(frame.riskValue),
    floor: num(frame.floor),
    buffer: num(frame.buffer),
  }
}

export function toSupportDrawdownDto(
  account: any,
  assessment: any,
  cycleStartedAt: string | null,
): SupportDrawdownDto {
  return {
    account: toSupportAccountDto(account),
    verdict: String(assessment?.verdict ?? 'unverifiable'),
    floorKind: String(assessment?.floorKind ?? 'trailing_intraday'),
    maxLoss: assessment?.maxLoss == null ? null : num(assessment.maxLoss),
    currentFloor: assessment?.currentFloor == null ? null : num(assessment.currentFloor),
    currentRiskValue: assessment?.currentRiskValue == null ? null : num(assessment.currentRiskValue),
    currentBuffer: assessment?.currentBuffer == null ? null : num(assessment.currentBuffer),
    worst: toDrawdownFrameDto(assessment?.worst),
    framesChecked: num(assessment?.framesChecked),
    framesSkipped: num(assessment?.framesSkipped),
    truncated: assessment?.truncated === true,
    source: String(assessment?.source ?? 'unknown'),
    providerTerminalStatus: str(assessment?.providerTerminalStatus),
    limitation: redactSupportFreeText(assessment?.limitation),
    summary: redactSupportFreeText(assessment?.summary),
    cycleStartedAt: iso(cycleStartedAt),
  }
}

export interface SupportFailureRulesDto {
  style: string
  styleLabel: string
  accountType: string | null
  drawdownType: string
  profitTarget: number
  maxDrawdown: number
  minWinningDayPnl: number
  evalContracts: number
  fundedContracts: number
  dailyLossLimit: number | null
  evalConsistencyPct: number | null
  fundedConsistencyPct: number | null
}

export interface SupportFailureBalanceDto {
  startingBalance: number
  currentBalance: number | null
  peakBalance: number | null
  netPnl: number | null
  targetProgressPct: number | null
  targetRemaining: number | null
  givenBackFromPeak: number | null
}

export interface SupportFailureActivityDto {
  tradingDays: number | null
  winningDays: number | null
  tradeCount: number | null
  lastActivityAt: string | null
  daysSinceLastActivity: number | null
}

export interface SupportFailureLifecycleDto {
  status: string | null
  createdAt: string | null
  failedAt: string | null
  inactivityClosedAt: string | null
  refundedAt: string | null
  adminReactivatedAt: string | null
  resetCount: number | null
  resetEligibleUntil: string | null
  provisioningStatus: string | null
  provisioningError: string | null
  grantedBy: string | null
  grantReason: string | null
}

export interface SupportFailureDto {
  account: SupportAccountDto
  cause: string
  causeLabel: string
  confidence: string
  headline: string
  explanation: string

  limitation: string
  evidence: string[]
  rules: SupportFailureRulesDto
  balance: SupportFailureBalanceDto
  activity: SupportFailureActivityDto
  lifecycle: SupportFailureLifecycleDto

  drawdown: SupportDrawdownDto | null
}

function nullableNum(value: unknown): number | null {
  if (value == null) return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

export function toSupportFailureDto(
  account: any,
  report: any,
  causeLabel: string,
): SupportFailureDto {
  const accountDto = toSupportAccountDto(account)
  return {
    account: accountDto,
    cause: String(report?.cause ?? 'undetermined'),
    causeLabel,
    confidence: String(report?.confidence ?? 'none'),
    headline: redactSupportFreeText(report?.headline),
    explanation: redactSupportFreeText(report?.explanation),
    limitation: redactSupportFreeText(report?.limitation),
    evidence: Array.isArray(report?.evidence)
      ? report.evidence.slice(0, 20).map((line: unknown) => redactSupportFreeText(line))
      : [],
    rules: {
      style: String(report?.rules?.style ?? 'track'),
      styleLabel: String(report?.rules?.styleLabel ?? 'Gas'),
      accountType: str(report?.rules?.accountType),
      drawdownType: String(report?.rules?.drawdownType ?? 'trailing'),
      profitTarget: num(report?.rules?.profitTarget),
      maxDrawdown: num(report?.rules?.maxDrawdown),
      minWinningDayPnl: num(report?.rules?.minWinningDayPnl),
      evalContracts: num(report?.rules?.evalContracts),
      fundedContracts: num(report?.rules?.fundedContracts),
      dailyLossLimit: nullableNum(report?.rules?.dailyLossLimit),
      evalConsistencyPct: nullableNum(report?.rules?.evalConsistencyPct),
      fundedConsistencyPct: nullableNum(report?.rules?.fundedConsistencyPct),
    },
    balance: {
      startingBalance: num(report?.balance?.startingBalance),
      currentBalance: nullableNum(report?.balance?.currentBalance),
      peakBalance: nullableNum(report?.balance?.peakBalance),
      netPnl: nullableNum(report?.balance?.netPnl),
      targetProgressPct: nullableNum(report?.balance?.targetProgressPct),
      targetRemaining: nullableNum(report?.balance?.targetRemaining),
      givenBackFromPeak: nullableNum(report?.balance?.givenBackFromPeak),
    },
    activity: {
      tradingDays: nullableNum(report?.activity?.tradingDays),
      winningDays: nullableNum(report?.activity?.winningDays),
      tradeCount: nullableNum(report?.activity?.tradeCount),
      lastActivityAt: iso(report?.activity?.lastActivityAt),
      daysSinceLastActivity: nullableNum(report?.activity?.daysSinceLastActivity),
    },
    lifecycle: {
      status: str(report?.lifecycle?.status),
      createdAt: iso(report?.lifecycle?.createdAt),
      failedAt: iso(report?.lifecycle?.failedAt),
      inactivityClosedAt: iso(report?.lifecycle?.inactivityClosedAt),
      refundedAt: iso(report?.lifecycle?.refundedAt),
      adminReactivatedAt: iso(report?.lifecycle?.adminReactivatedAt),
      resetCount: nullableNum(report?.lifecycle?.resetCount),
      resetEligibleUntil: iso(report?.lifecycle?.resetEligibleUntil),
      provisioningStatus: str(report?.lifecycle?.provisioningStatus),
      provisioningError: redactSupportFreeText(report?.lifecycle?.provisioningError) || null,
      grantedBy: str(report?.lifecycle?.grantedBy),
      grantReason: redactSupportFreeText(report?.lifecycle?.grantReason) || null,
    },
    drawdown: report?.drawdown
      ? toSupportDrawdownDto(account, report.drawdown, null)
      : null,
  }
}

export type SupportRingType = 'payout_destination' | 'card' | 'kyc_document'

export interface SupportRingMemberDto {
  userId: string
  email: string
  name: string | null
  awarenessFlagged: boolean
  purchaseBlocked: boolean
  caseFrozen: boolean
  chargebackLinked: boolean
}

export interface SupportFraudRingDto {

  ringId: string
  ringType: SupportRingType

  reason: string
  connectedUserCount: number
  members: SupportRingMemberDto[]
  chargebackConnectionCount: number
  reviewStatus: string | null
}

export const SUPPORT_RING_REASONS: Record<SupportRingType, string> = {
  payout_destination: 'Shared payout destination',
  card: 'Shared card',
  kyc_document: 'Duplicate KYC document',
}

export function toSupportFraudRingDto(input: {
  ringId: string
  ringType: SupportRingType
  members: Array<{
    userId: string
    email: string
    name?: string | null
    awarenessFlagged?: boolean
    purchaseBlocked?: boolean
    caseFrozen?: boolean
    chargebackLinked?: boolean
  }>
  reviewStatus?: string | null
}): SupportFraudRingDto {
  const members: SupportRingMemberDto[] = input.members.map(m => ({
    userId: String(m.userId ?? ''),
    email: String(m.email ?? ''),
    name: str(m.name),
    awarenessFlagged: m.awarenessFlagged === true,
    purchaseBlocked: m.purchaseBlocked === true,
    caseFrozen: m.caseFrozen === true,
    chargebackLinked: m.chargebackLinked === true,
  }))
  return {
    ringId: input.ringId,
    ringType: input.ringType,
    reason: SUPPORT_RING_REASONS[input.ringType],
    connectedUserCount: members.length,
    members,
    chargebackConnectionCount: members.filter(m => m.chargebackLinked).length,
    reviewStatus: str(input.reviewStatus),
  }
}

export interface SupportChargebackDto {
  familyId: string
  caseNumber: string | null
  caseStatus: string | null
  caseType: string | null
  reasonCode: string | null
  reasonDesc: string | null
  transactionDate: string | null
  chargebackDate: string | null
  responseDueDate: string | null
  matchedEmail: string | null

  caseAmountUsd: number
}

export function toSupportChargebackDto(row: any): SupportChargebackDto {
  const cents = Math.abs(num(row?.originalAmountCents) || num(row?.amountCents))
  return {
    familyId: String(row?.familyId ?? ''),
    caseNumber: str(row?.caseNumber),
    caseStatus: str(row?.caseStatus),
    caseType: str(row?.caseType),
    reasonCode: str(row?.reasonCode),
    reasonDesc: str(row?.reasonDesc),
    transactionDate: str(row?.transactionDate),
    chargebackDate: str(row?.chargebackDate),
    responseDueDate: str(row?.responseDueDate),
    matchedEmail: str(row?.matchedEmail),
    caseAmountUsd: cents / 100,
  }
}
