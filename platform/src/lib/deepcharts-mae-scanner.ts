export type DeepchartsMaeIssueCode =
  | 'invalid_threshold'
  | 'invalid_record'
  | 'invalid_close_marker'
  | 'conflicting_close_markers'
  | 'missing_final_close_mae'
  | 'invalid_provider_mae'
  | 'conflicting_provider_mae'
  | 'missing_trade_id'
  | 'duplicate_final_mae'
  | 'conflicting_duplicate_final_mae'
  | 'legacy_unverifiable'

export interface DeepchartsMaeIssue {
  code: DeepchartsMaeIssueCode
  inputIndex: number | null
  tradeId: string | null
}

export type DeepchartsMaeRecordKind =
  | 'final_close'
  | 'partial_record'
  | 'legacy_completed'
  | 'legacy_unverifiable'
  | 'invalid_record'

export type DeepchartsMaeSource = 'provider_max_drawdown' | 'unavailable'

export interface DeepchartsTradeMaeEvidence {
  inputIndex: number
  tradeId: string

  providerTradeIdPresent: boolean
  kind: DeepchartsMaeRecordKind

  isCloseTrade: boolean | null
  completed: boolean
  exact: boolean
  source: DeepchartsMaeSource

  providerMaeField: string | null

  maeDollars: number | null
  thresholdBreached: boolean
  issues: DeepchartsMaeIssueCode[]
}

export type DeepchartsMaeConclusion = 'threshold_breached' | 'clean' | 'unknown'

export interface DeepchartsMaeScanResult {
  thresholdDollars: number | null
  conclusion: DeepchartsMaeConclusion
  conclusiveThresholdBreach: boolean
  canConcludeClean: boolean

  complete: boolean
  maxExactMaeDollars: number | null
  breachingTradeIds: string[]
  trades: DeepchartsTradeMaeEvidence[]
  coverage: {
    inputRecordCount: number
    finalCloseRecordCount: number
    partialRecordCount: number
    legacyCompletedRecordCount: number
    legacyUnverifiableRecordCount: number
    exactMaeRecordCount: number
    missingMaeRecordCount: number
    invalidMaeRecordCount: number
    missingTradeIdRecordCount: number
    duplicateFinalRecordCount: number
  }
  issues: DeepchartsMaeIssue[]
}

type UnknownRecord = Record<string, unknown>

interface CandidateContainer {
  value: UnknownRecord
  path: string
}

interface MetricCandidate {
  field: string
  value: unknown
}

interface MetricExtraction {
  status: 'finite' | 'missing' | 'invalid' | 'conflict'
  value: number | null
  field: string | null
}

interface MarkerExtraction {
  status: 'valid' | 'missing' | 'invalid' | 'conflict'
  value: boolean | null
}

function asRecord(value: unknown): UnknownRecord | null {
  return value != null && typeof value === 'object' && !Array.isArray(value)
    ? value as UnknownRecord
    : null
}

function own(record: UnknownRecord, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key)
}

function finiteNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value !== 'string' || value.trim() === '') return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

function normalizedTradeId(
  record: UnknownRecord | null,
  inputIndex: number,
): { tradeId: string; providerTradeIdPresent: boolean } {
  if (record) {
    for (const key of ['tradeId', 'TradeId', 'id', 'Id']) {
      const value = record[key]
      if ((typeof value === 'string' && value.trim()) || typeof value === 'number') {
        return { tradeId: String(value).trim(), providerTradeIdPresent: true }
      }
    }
  }
  return { tradeId: `input:${inputIndex}`, providerTradeIdPresent: false }
}

function candidateContainers(record: UnknownRecord): CandidateContainer[] {
  const result: CandidateContainer[] = [{ value: record, path: '' }]
  const appendEnvelope = (key: 'webhookPayload' | 'webhook_payload') => {
    const envelope = asRecord(record[key])
    if (!envelope) return
    result.push({ value: envelope, path: `${key}.` })
    const trade = asRecord(envelope.trade ?? envelope.Trade)
    if (trade) result.push({ value: trade, path: `${key}.trade.` })
    const data = asRecord(envelope.data ?? envelope.Data)
    if (!data) return
    result.push({ value: data, path: `${key}.data.` })
    const dataTrade = asRecord(data.trade ?? data.Trade)
    if (dataTrade) result.push({ value: dataTrade, path: `${key}.data.trade.` })
  }
  appendEnvelope('webhookPayload')
  appendEnvelope('webhook_payload')
  return result
}

function collectCandidates(
  containers: CandidateContainer[],
  keys: readonly string[],
): MetricCandidate[] {
  const candidates: MetricCandidate[] = []
  for (const container of containers) {
    for (const key of keys) {
      if (!own(container.value, key) || container.value[key] == null) continue
      candidates.push({ field: `${container.path}${key}`, value: container.value[key] })
    }
  }
  return candidates
}

function evaluateMetricCandidates(candidates: MetricCandidate[]): MetricExtraction {
  if (candidates.length === 0) return { status: 'missing', value: null, field: null }
  const parsed = candidates.map(candidate => ({
    field: candidate.field,
    value: finiteNumber(candidate.value),
  }))
  if (parsed.some(candidate => candidate.value == null)) {
    return { status: 'invalid', value: null, field: null }
  }
  const first = Math.abs(parsed[0].value as number)

  if (parsed.some(candidate => Math.abs(Math.abs(candidate.value as number) - first) > 0.005)) {
    return { status: 'conflict', value: null, field: null }
  }
  return { status: 'finite', value: first, field: parsed[0].field }
}

function extractProviderMae(record: UnknownRecord): MetricExtraction {
  const containers = candidateContainers(record)

  const provider = collectCandidates(containers, ['maxDrawdown', 'MaxDrawdown'])
  if (provider.length > 0) return evaluateMetricCandidates(provider)

  const normalized = collectCandidates(containers, [
    'maxAdverseExcursion',
    'MaxAdverseExcursion',
    'max_adverse_excursion',
  ])
  return evaluateMetricCandidates(normalized)
}

function extractCloseMarker(record: UnknownRecord): MarkerExtraction {
  const candidates = collectCandidates(candidateContainers(record), [
    'isCloseTrade',
    'IsCloseTrade',
  ])
  if (candidates.length === 0) return { status: 'missing', value: null }
  if (candidates.some(candidate => typeof candidate.value !== 'boolean')) {
    return { status: 'invalid', value: null }
  }
  const first = candidates[0].value as boolean
  if (candidates.some(candidate => candidate.value !== first)) {
    return { status: 'conflict', value: null }
  }
  return { status: 'valid', value: first }
}

function roundMoney(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100
}

function maxOrNull(values: Array<number | null>): number | null {
  const finite = values.filter((value): value is number => value != null && Number.isFinite(value))
  return finite.length > 0 ? Math.max(...finite) : null
}

export function scanDeepchartsTradeHistoryMae(input: {
  trades: readonly unknown[]
  thresholdDollars: number
}): DeepchartsMaeScanResult {
  const rows = Array.isArray(input.trades) ? input.trades : []
  const threshold = finiteNumber(input.thresholdDollars)
  const validThreshold = threshold != null && threshold > 0
  const issues: DeepchartsMaeIssue[] = []
  const trades: DeepchartsTradeMaeEvidence[] = []

  if (!validThreshold) {
    issues.push({ code: 'invalid_threshold', inputIndex: null, tradeId: null })
  }

  rows.forEach((row, inputIndex) => {
    const record = asRecord(row)
    const tradeIdEvidence = normalizedTradeId(record, inputIndex)
    const { tradeId, providerTradeIdPresent } = tradeIdEvidence
    const recordIssues: DeepchartsMaeIssueCode[] = []
    const addIssue = (code: DeepchartsMaeIssueCode) => {
      recordIssues.push(code)
      issues.push({ code, inputIndex, tradeId })
    }
    if (!providerTradeIdPresent) addIssue('missing_trade_id')

    if (!record) {
      addIssue('invalid_record')
      trades.push({
        inputIndex,
        tradeId,
        providerTradeIdPresent,
        kind: 'invalid_record',
        isCloseTrade: null,
        completed: false,
        exact: false,
        source: 'unavailable',
        providerMaeField: null,
        maeDollars: null,
        thresholdBreached: false,
        issues: recordIssues,
      })
      return
    }

    const marker = extractCloseMarker(record)
    const metric = extractProviderMae(record)
    if (marker.status === 'invalid') addIssue('invalid_close_marker')
    else if (marker.status === 'conflict') addIssue('conflicting_close_markers')
    if (metric.status === 'invalid') addIssue('invalid_provider_mae')
    else if (metric.status === 'conflict') addIssue('conflicting_provider_mae')

    let kind: DeepchartsMaeRecordKind
    let completed = false
    let exact = false

    if (marker.status === 'invalid' || marker.status === 'conflict') {
      kind = 'invalid_record'
    } else if (marker.status === 'valid' && marker.value === false) {
      kind = 'partial_record'
    } else if (marker.status === 'valid' && marker.value === true) {
      completed = true
      if (metric.status === 'finite') {
        kind = 'final_close'
        exact = true
      } else {
        kind = 'final_close'
        if (metric.status === 'missing') addIssue('missing_final_close_mae')
      }
    } else {

      kind = 'legacy_unverifiable'
      addIssue('legacy_unverifiable')
    }

    const maeDollars = exact && metric.value != null
      ? roundMoney(metric.value)
      : null
    const thresholdBreached = exact
      && validThreshold
      && maeDollars != null
      && maeDollars >= (threshold as number)

    trades.push({
      inputIndex,
      tradeId,
      providerTradeIdPresent,
      kind,
      isCloseTrade: marker.status === 'valid' ? marker.value : null,
      completed,
      exact,
      source: exact ? 'provider_max_drawdown' : 'unavailable',
      providerMaeField: exact ? metric.field : null,
      maeDollars,
      thresholdBreached,
      issues: recordIssues,
    })
  })

  const exactCompletedByTradeId = new Map<string, DeepchartsTradeMaeEvidence[]>()
  for (const trade of trades) {
    if (!trade.completed || !trade.exact || trade.maeDollars == null) continue
    const bucket = exactCompletedByTradeId.get(trade.tradeId) ?? []
    bucket.push(trade)
    exactCompletedByTradeId.set(trade.tradeId, bucket)
  }
  for (const [tradeId, duplicateFinals] of Array.from(exactCompletedByTradeId.entries())) {
    if (duplicateFinals.length < 2) continue
    for (const trade of duplicateFinals) {
      trade.issues.push('duplicate_final_mae')
      issues.push({
        code: 'duplicate_final_mae',
        inputIndex: trade.inputIndex,
        tradeId,
      })
    }
    const firstMae = duplicateFinals[0].maeDollars as number
    const conflicts = duplicateFinals.some(trade =>
      Math.abs((trade.maeDollars as number) - firstMae) > 0.005,
    )
    if (!conflicts) continue
    for (const trade of duplicateFinals) {
      trade.issues.push('conflicting_duplicate_final_mae')
      issues.push({
        code: 'conflicting_duplicate_final_mae',
        inputIndex: trade.inputIndex,
        tradeId,
      })
      trade.exact = false
      trade.source = 'unavailable'
      trade.providerMaeField = null
      trade.maeDollars = null
      trade.thresholdBreached = false
    }
  }

  const exactTrades = trades.filter(trade => trade.exact)
  const breachingTradeIds = exactTrades
    .filter(trade => trade.thresholdBreached)
    .map(trade => trade.tradeId)

  const complete = trades.length > 0 && exactTrades.length === trades.length
  const conclusiveThresholdBreach = validThreshold && breachingTradeIds.length > 0
  const canConcludeClean = validThreshold && complete && breachingTradeIds.length === 0

  return {
    thresholdDollars: validThreshold ? threshold : null,
    conclusion: conclusiveThresholdBreach
      ? 'threshold_breached'
      : canConcludeClean
        ? 'clean'
        : 'unknown',
    conclusiveThresholdBreach,
    canConcludeClean,
    complete,
    maxExactMaeDollars: maxOrNull(exactTrades.map(trade => trade.maeDollars)),
    breachingTradeIds,
    trades,
    coverage: {
      inputRecordCount: trades.length,
      finalCloseRecordCount: trades.filter(trade => trade.kind === 'final_close').length,
      partialRecordCount: trades.filter(trade => trade.kind === 'partial_record').length,
      legacyCompletedRecordCount: trades.filter(trade => trade.kind === 'legacy_completed').length,
      legacyUnverifiableRecordCount: trades.filter(trade => trade.kind === 'legacy_unverifiable').length,
      exactMaeRecordCount: exactTrades.length,
      missingMaeRecordCount: trades.filter(trade =>
        trade.issues.includes('missing_final_close_mae')
        || (
          trade.issues.includes('legacy_unverifiable')
          && !trade.issues.includes('invalid_provider_mae')
          && !trade.issues.includes('conflicting_provider_mae')
        )
      ).length,
      invalidMaeRecordCount: trades.filter(trade =>
        trade.issues.includes('invalid_provider_mae')
        || trade.issues.includes('conflicting_provider_mae')
        || trade.issues.includes('conflicting_duplicate_final_mae')
      ).length,
      missingTradeIdRecordCount: trades.filter(trade => !trade.providerTradeIdPresent).length,
      duplicateFinalRecordCount: trades.filter(trade =>
        trade.issues.includes('duplicate_final_mae')
      ).length,
    },
    issues,
  }
}

export type DeepchartsMaeMappingIssueCode =
  | 'logical_position_has_no_source_trade_id'
  | 'logical_source_trade_missing_from_scanner'
  | 'logical_source_trade_has_unverifiable_final'
  | 'logical_source_trade_has_duplicate_finals'
  | 'logical_position_has_no_exact_final_mae'
  | 'scanner_record_not_mapped_to_position'

export interface DeepchartsMaeLogicalPositionMapping {
  positionIndex: number
  complete: boolean
  maeDollars: number | null
  exactFinalTradeIds: string[]
  issues: DeepchartsMaeMappingIssueCode[]
}

export interface DeepchartsMaeMappingResult {
  complete: boolean
  positionsMissingMae: number
  unmatchedRecordCount: number
  positions: DeepchartsMaeLogicalPositionMapping[]
  issues: Array<{
    code: DeepchartsMaeMappingIssueCode
    positionIndex: number | null
    tradeId: string | null
    inputIndex: number | null
  }>
}

export function mapDeepchartsMaeToLogicalPositions(input: {
  scan: DeepchartsMaeScanResult
  logicalPositions: ReadonlyArray<{
    sourceTradeIds: ReadonlyArray<string | number | null>
  }>
}): DeepchartsMaeMappingResult {
  const issues: DeepchartsMaeMappingResult['issues'] = []
  const evidenceByTradeId = new Map<string, DeepchartsTradeMaeEvidence[]>()
  for (const evidence of input.scan.trades) {
    if (!evidence.providerTradeIdPresent) continue
    const bucket = evidenceByTradeId.get(evidence.tradeId) ?? []
    bucket.push(evidence)
    evidenceByTradeId.set(evidence.tradeId, bucket)
  }

  const matchedInputIndexes = new Set<number>()
  const positions = input.logicalPositions.map((position, positionIndex) => {
    const positionIssues: DeepchartsMaeMappingIssueCode[] = []
    const addIssue = (
      code: DeepchartsMaeMappingIssueCode,
      tradeId: string | null = null,
      inputIndex: number | null = null,
    ) => {
      positionIssues.push(code)
      issues.push({ code, positionIndex, tradeId, inputIndex })
    }
    const rawSourceIds = Array.isArray(position.sourceTradeIds)
      ? position.sourceTradeIds
      : []
    if (rawSourceIds.length === 0 || rawSourceIds.some(id => id == null || String(id).trim() === '')) {
      addIssue('logical_position_has_no_source_trade_id')
    }
    const sourceIds = Array.from(new Set(rawSourceIds
      .filter((id): id is string | number => id != null && String(id).trim() !== '')
      .map(id => String(id).trim())))
    const exactFinals: DeepchartsTradeMaeEvidence[] = []

    for (const tradeId of sourceIds) {
      const evidence = evidenceByTradeId.get(tradeId) ?? []
      if (evidence.length === 0) {
        addIssue('logical_source_trade_missing_from_scanner', tradeId)
        continue
      }
      for (const item of evidence) matchedInputIndexes.add(item.inputIndex)
      const finals = evidence.filter(item => item.completed)
      const unverifiableFinals = finals.filter(item => !item.exact || item.maeDollars == null)
      if (unverifiableFinals.length > 0) {
        addIssue(
          'logical_source_trade_has_unverifiable_final',
          tradeId,
          unverifiableFinals[0].inputIndex,
        )
      }
      const exact = finals.filter(item => item.exact && item.maeDollars != null)
      if (exact.length > 1) {
        addIssue('logical_source_trade_has_duplicate_finals', tradeId, exact[0].inputIndex)
      } else if (exact.length === 1) {
        exactFinals.push(exact[0])
      }

      const invalidNonFinal = evidence.find(item => !item.completed && item.kind !== 'partial_record')
      if (invalidNonFinal) {
        addIssue(
          'logical_source_trade_has_unverifiable_final',
          tradeId,
          invalidNonFinal.inputIndex,
        )
      }
    }

    if (exactFinals.length === 0) addIssue('logical_position_has_no_exact_final_mae')
    const complete = positionIssues.length === 0
    return {
      positionIndex,
      complete,
      maeDollars: complete
        ? Math.max(...exactFinals.map(item => item.maeDollars as number))
        : null,
      exactFinalTradeIds: exactFinals.map(item => item.tradeId),
      issues: Array.from(new Set(positionIssues)),
    }
  })

  for (const evidence of input.scan.trades) {
    if (matchedInputIndexes.has(evidence.inputIndex)) continue
    issues.push({
      code: 'scanner_record_not_mapped_to_position',
      positionIndex: null,
      tradeId: evidence.providerTradeIdPresent ? evidence.tradeId : null,
      inputIndex: evidence.inputIndex,
    })
  }

  const unmatchedRecordCount = input.scan.trades.length - matchedInputIndexes.size
  const positionsMissingMae = positions.filter(position => !position.complete).length
  return {
    complete: input.scan.trades.length > 0
      && positions.length > 0
      && positionsMissingMae === 0
      && unmatchedRecordCount === 0
      && issues.length === 0,
    positionsMissingMae: positionsMissingMae + unmatchedRecordCount,
    unmatchedRecordCount,
    positions,
    issues,
  }
}
