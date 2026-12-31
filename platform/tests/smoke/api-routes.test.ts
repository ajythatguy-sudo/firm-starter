import { describe, it, expect } from 'vitest'
import fs from 'fs/promises'
import path from 'path'

async function findRouteFiles(): Promise<string[]> {
  const root = path.join(process.cwd(), 'src/app/api')
  const out: string[] = []

  async function walk(dir: string): Promise<void> {
    let entries
    try {
      entries = await fs.readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        await walk(full)
      } else if (entry.name === 'route.ts') {
        out.push(full)
      }
    }
  }

  await walk(root)
  return out
}

describe('API routes — cold-import smoke', async () => {
  const files = await findRouteFiles()

  it('found at least 50 route files (sanity)', () => {
    expect(files.length).toBeGreaterThan(50)
  })

  for (const file of files) {
    const rel = path.relative(process.cwd(), file)
    it(`imports cleanly: ${rel}`, async () => {

      const SKIP_PATHS: string[] = [

      ]
      if (SKIP_PATHS.some(p => rel.includes(p))) return

      await expect(import(  file)).resolves.toBeTruthy()
    })
  }
})
