import { describe, expect, it } from 'vitest'

import {
  assessWealthchartsStreamPrefix,
  compareRedisStreamCursors,
} from '../../services/discord-bot/src/wc-stream-prefix'

describe('WealthCharts stream-prefix certification', () => {
  it('compares the millisecond and sequence components without Number precision loss', () => {
    expect(compareRedisStreamCursors('1784572043544-9', '1784572043544-10')).toBe(-1)
    expect(compareRedisStreamCursors('1784572043545-0', '1784572043544-999999999999999999')).toBe(1)
    expect(compareRedisStreamCursors('1784572043544-9007199254740993', '1784572043544-9007199254740992')).toBe(1)
    expect(compareRedisStreamCursors('not-a-cursor', '1784572043544-0')).toBeNull()
  })

  it('certifies the sampled stream tail only after the group delivered through it with no pending holes', () => {
    expect(assessWealthchartsStreamPrefix({
      streamTailCursor: '1784572043544-10',
      groupDeliveredCursor: '1784572043544-10',
      pendingCount: 0,
    })).toEqual({
      healthy: true,
      verifiedCompleteCursor: '1784572043544-10',
      reason: null,
    })
  })

  it('fails closed when the group is behind or any delivered entry remains pending', () => {
    expect(assessWealthchartsStreamPrefix({
      streamTailCursor: '1784572043544-10',
      groupDeliveredCursor: '1784572043544-9',
      pendingCount: 0,
    }).reason).toBe('consumer_group_behind')

    expect(assessWealthchartsStreamPrefix({
      streamTailCursor: '1784572043544-10',
      groupDeliveredCursor: '1784572043545-0',
      pendingCount: 1,
    }).reason).toBe('pending_entries')
  })

  it('rejects malformed cursors and impossible pending counts', () => {
    expect(assessWealthchartsStreamPrefix({
      streamTailCursor: 'bad',
      groupDeliveredCursor: '1784572043544-0',
      pendingCount: 0,
    }).healthy).toBe(false)
    expect(assessWealthchartsStreamPrefix({
      streamTailCursor: '1784572043544-0',
      groupDeliveredCursor: '1784572043544-0',
      pendingCount: -1,
    }).reason).toBe('invalid_pending_count')
  })
})
