export interface WealthchartsStreamPrefixInput {
  streamTailCursor: string
  groupDeliveredCursor: string
  pendingCount: number
}

export interface WealthchartsStreamPrefixAssessment {
  healthy: boolean
  verifiedCompleteCursor: string | null
  reason: 'invalid_stream_tail' | 'invalid_group_cursor' | 'invalid_pending_count' | 'consumer_group_behind' | 'pending_entries' | null
}

interface RedisStreamCursorParts {
  milliseconds: bigint
  sequence: bigint
}

function parseRedisStreamCursor(value: string): RedisStreamCursorParts | null {
  const match = /^(\d+)-(\d+)$/.exec(value)
  if (!match) return null
  try {
    return {
      milliseconds: BigInt(match[1]),
      sequence: BigInt(match[2]),
    }
  } catch {
    return null
  }
}

export function compareRedisStreamCursors(left: string, right: string): number | null {
  const a = parseRedisStreamCursor(left)
  const b = parseRedisStreamCursor(right)
  if (!a || !b) return null
  if (a.milliseconds !== b.milliseconds) return a.milliseconds < b.milliseconds ? -1 : 1
  if (a.sequence !== b.sequence) return a.sequence < b.sequence ? -1 : 1
  return 0
}

export function assessWealthchartsStreamPrefix(
  input: WealthchartsStreamPrefixInput,
): WealthchartsStreamPrefixAssessment {
  const tail = parseRedisStreamCursor(input.streamTailCursor)
  if (!tail) {
    return { healthy: false, verifiedCompleteCursor: null, reason: 'invalid_stream_tail' }
  }
  const delivered = parseRedisStreamCursor(input.groupDeliveredCursor)
  if (!delivered) {
    return { healthy: false, verifiedCompleteCursor: null, reason: 'invalid_group_cursor' }
  }
  if (!Number.isSafeInteger(input.pendingCount) || input.pendingCount < 0) {
    return { healthy: false, verifiedCompleteCursor: null, reason: 'invalid_pending_count' }
  }
  if (compareRedisStreamCursors(input.groupDeliveredCursor, input.streamTailCursor)! < 0) {
    return { healthy: false, verifiedCompleteCursor: null, reason: 'consumer_group_behind' }
  }
  if (input.pendingCount !== 0) {
    return { healthy: false, verifiedCompleteCursor: null, reason: 'pending_entries' }
  }
  return {
    healthy: true,
    verifiedCompleteCursor: input.streamTailCursor,
    reason: null,
  }
}
