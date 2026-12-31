import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const root = path.join(__dirname, '../..')
const read = (relativePath: string) =>
  fs.readFileSync(path.join(root, relativePath), 'utf8')

describe('TradeSea waitlist admin export', () => {
  it('paginates the admin API instead of silently truncating at 2,000', () => {
    const route = read('src/app/api/admin/notify-me/route.ts')
    const db = read('src/lib/db.ts')

    expect(route).toContain("searchParams.get('limit')")
    expect(route).toContain("searchParams.get('offset')")
    expect(route).toContain('hasMore:')
    expect(route).not.toContain('limit: 2000')
    expect(db).toContain('LIMIT $2 OFFSET $3')
  })

  it('loads every page and verifies the count before Copy all succeeds', () => {
    const tab = read('src/components/admin/WaitlistTab.tsx')

    expect(tab).toContain('while (true)')
    expect(tab).toContain('limit=500&offset=${offset}')
    expect(tab).toContain('if (!body?.pagination?.hasMore) break')
    expect(tab).toContain('if (allRows.length !== expectedTotal)')
    expect(tab).toContain('Copy all emails loads every page')
  })
})
