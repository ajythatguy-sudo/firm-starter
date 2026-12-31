import { describe, it, expect, vi, beforeEach } from 'vitest'

let store: Map<string, { count: number; firstAttempt: number; updatedAt: number }>

vi.mock('@vercel/postgres', () => ({
  sql: {

    query: vi.fn(async (text: string, params: any[] = []) => {
      const t = text.replace(/\s+/g, ' ').trim()

      if (t.startsWith('SELECT count, first_attempt FROM rate_limits WHERE key = $1')) {
        const [key] = params as [string]
        const row = store.get(key)
        if (!row) return { rows: [], rowCount: 0 }
        return {
          rows: [{ count: row.count, first_attempt: new Date(row.firstAttempt).toISOString() }],
          rowCount: 1,
        }
      }

      if (t.startsWith('INSERT INTO rate_limits')) {
        const [key, windowMs] = params as [string, number]
        const now = Date.now()
        const existing = store.get(key)
        if (!existing) {
          store.set(key, { count: 1, firstAttempt: now, updatedAt: now })
        } else {
          const windowExpired = now - existing.firstAttempt >= windowMs
          if (windowExpired) {
            store.set(key, { count: 1, firstAttempt: now, updatedAt: now })
          } else {
            existing.count += 1
            existing.updatedAt = now
            store.set(key, existing)
          }
        }
        return { rows: [], rowCount: 1 }
      }

      return { rows: [], rowCount: 0 }
    }),
  },
}))

import { checkRateLimit, recordRateLimit } from '@/lib/db'

const WINDOW = 60_000
const MAX = 3

describe('rate limiter — actually records and trips the 429 path', () => {
  beforeEach(() => {
    store = new Map()
  })

  it('records each request (the old INSERT-id bug wrote zero rows)', async () => {
    const key = 'POST:/api/test:1.2.3.4'
    expect(await checkRateLimit(key, WINDOW, MAX)).toBe(true)
    await recordRateLimit(key, WINDOW)

    expect(store.get(key)?.count).toBe(1)
  })

  it('blocks (429 path) once max is exceeded within the window', async () => {
    const key = 'POST:/api/login:1.2.3.4'

    for (let i = 0; i < MAX; i++) {
      expect(await checkRateLimit(key, WINDOW, MAX)).toBe(true)
      await recordRateLimit(key, WINDOW)
    }

    expect(store.get(key)?.count).toBe(MAX)
    expect(await checkRateLimit(key, WINDOW, MAX)).toBe(false)
  })

  it('resets the counter once the window has elapsed', async () => {
    const key = 'POST:/api/reset:1.2.3.4'
    await recordRateLimit(key, WINDOW)
    expect(store.get(key)?.count).toBe(1)

    const row = store.get(key)!
    row.firstAttempt = Date.now() - (WINDOW + 1)
    store.set(key, row)

    expect(await checkRateLimit(key, WINDOW, MAX)).toBe(true)

    await recordRateLimit(key, WINDOW)
    expect(store.get(key)?.count).toBe(1)
  })
})
