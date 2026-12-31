import { createHash } from 'node:crypto'

function digest(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 16)
}

function operationNames(text: string): string[] {
  const names = new Set<string>()
  for (const line of text.split(/\r?\n/)) {
    const first = line.split(',', 1)[0]?.trim().toLowerCase() || ''
    if (/^[a-z][a-z0-9_]{1,60}$/.test(first)) names.add(first)
    if (names.size >= 8) break
  }
  return Array.from(names)
}

function errorCodes(text: string): string[] {
  const codes = new Set<string>()
  const matcher = /\b(?:error(?:\s*code)?|code)\s*[:=#-]?\s*(-?\d{1,6})\b/gi
  let match: RegExpExecArray | null
  while ((match = matcher.exec(text)) !== null) {
    codes.add(match[1])
    if (codes.size >= 8) break
  }
  return Array.from(codes)
}

export function summarizeRithmicErrorEvidence(raw: string | Buffer): string {
  const buffer = Buffer.isBuffer(raw) ? raw : Buffer.from(raw, 'utf8')
  const text = buffer.toString('utf8')
  const lineCount = text.split(/\r?\n/).filter(Boolean).length
  const ops = operationNames(text)
  const codes = errorCodes(text)
  return [
    'rithmic_row_error',
    `lines=${lineCount}`,
    `bytes=${buffer.length}`,
    `ops=${ops.length > 0 ? ops.join('|') : 'unknown'}`,
    `codes=${codes.length > 0 ? codes.join('|') : 'unknown'}`,
    `sha256=${digest(buffer)}`,
  ].join('; ')
}

export function summarizeRithmicFileEvidence(
  filename: string,
  raw: string | Buffer,
): {
  filename: string
  bytes: number
  lines: number
  operations: string[]
  sha256: string
} {
  const buffer = Buffer.isBuffer(raw) ? raw : Buffer.from(raw, 'utf8')
  const text = buffer.toString('utf8')
  return {
    filename,
    bytes: buffer.length,
    lines: text.split(/\r?\n/).filter(Boolean).length,
    operations: operationNames(text),
    sha256: digest(buffer),
  }
}

export function safeRithmicErrorSummary(
  value: unknown,
): string | null {
  if (typeof value !== 'string' || value.length === 0) return null
  const normalized = value.toLowerCase()
  const category =
    normalized.includes('row error') || normalized.includes('.err')
      ? 'vendor_row_error'
      : normalized.includes('unknown')
        ? 'unknown_outcome'
        : normalized.includes('not dispatch') || normalized.includes('before rename')
          ? 'not_dispatched'
          : normalized.includes('unprocessed') || normalized.includes('rejected')
            ? 'vendor_rejected'
            : normalized.includes('stale')
              ? 'stale_action'
              : normalized.includes('manual')
                ? 'manual_resolution'
                : normalized.includes('credential')
                  ? 'credential_error'
                  : 'internal_error'
  return `${category}; evidence=${digest(value)}`
}
