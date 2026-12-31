import crypto from 'crypto'
import { redactPii } from './pii-redactor'

const RE_LINE_NUMBER = /:\d+(?::\d+)?(\b|$)/g
const RE_HEX_HASH = /\b[a-f0-9]{8,}\b/gi
const RE_NUMBER = /\b\d+\b/g
const RE_QUOTED = /(['"`])[^'"`]*?\1/g
const RE_UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi

export function fingerprintMessage(message: string, stack?: string): string {

  const stripped = `${message}\n${stack ?? ''}`
    .replace(RE_UUID, '<UUID>')
    .replace(RE_HEX_HASH, '<HASH>')
    .replace(RE_QUOTED, '<STR>')
    .replace(RE_LINE_NUMBER, ':<L>')
    .replace(RE_NUMBER, '<N>')
  const normalized = redactPii(stripped)
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 4000)
  return normalized
}

export function signatureForError(input: {
  errorClass?: string | null
  message: string
  stack?: string | null
  filePath?: string | null
  line?: number | null
}): string {
  const parts = [
    input.errorClass ?? '',
    input.filePath ?? '',
    input.line != null ? `L${input.line}` : '',
    fingerprintMessage(input.message, input.stack ?? undefined),
  ].join('||')
  return crypto.createHash('sha256').update(parts).digest('hex').slice(0, 64)
}

export function symptomSimilarity(a: string, b: string): number {
  const A = tokenize(a)
  const B = tokenize(b)
  if (A.size === 0 || B.size === 0) return 0
  let inter = 0

  A.forEach(t => { if (B.has(t)) inter++ })

  return inter / (A.size + B.size - inter)
}

const STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'but', 'by', 'for',
  'from', 'has', 'have', 'i', 'in', 'is', 'it', 'its', 'me',
  'my', 'no', 'not', 'of', 'on', 'or', 'so', 'the', 'this',
  'that', 'to', 'was', 'were', 'will', 'with', 'when', 'why',
  'now', 'just', 'cant', 'cannot',
])

function tokenize(s: string): Set<string> {
  return new Set(
    s.toLowerCase()
      .replace(/[^a-z0-9 ]/g, ' ')
      .split(/\s+/)
      .filter(t => t.length >= 3 && !STOPWORDS.has(t)),
  )
}

export const DEFAULT_LINK_THRESHOLD = 0.45

export interface LinkCandidate {
  errorReportId: number
  signature: string
  message: string
  stack?: string | null
  filePath?: string | null
  status: string
}

export interface LinkResult {
  matched: LinkCandidate | null
  confidence: number
}

export function pickBestLink(
  symptom: string,
  candidates: LinkCandidate[],
  threshold: number = DEFAULT_LINK_THRESHOLD,
): LinkResult {
  let bestScore = 0
  let best: LinkCandidate | null = null
  const symptomFingerprint = fingerprintMessage(symptom)
  for (const c of candidates) {
    const candidateFingerprint = fingerprintMessage(c.message, c.stack ?? undefined)
    const score = symptomSimilarity(symptomFingerprint, candidateFingerprint)
    if (score > bestScore) {
      bestScore = score
      best = c
    }
  }
  if (bestScore >= threshold) return { matched: best, confidence: bestScore }
  return { matched: null, confidence: bestScore }
}
