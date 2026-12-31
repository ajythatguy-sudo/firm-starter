import { readFileSync } from 'fs'
import { resolve } from 'path'
import { describe, expect, it } from 'vitest'

describe('copy-trade coverage policy conformance', () => {
  const route = readFileSync(
    resolve(process.cwd(), 'src/app/api/admin/payouts/evaluate/[payoutId]/route.ts'),
    'utf8',
  )
  const pipeline = readFileSync(
    resolve(process.cwd(), 'src/lib/payout-ai-pipeline.ts'),
    'utf8',
  )

  it('evaluate route uses the coverage-aware screen and surfaces the annotation', () => {
    expect(route).toContain('screenCopyTradePeers(payout.id, trades)')
    expect(route).toContain('informational.ring_screens.copy_trade_coverage')
  })

  it('evaluate route never promotes heuristic coverage collapse into unverifiable fraud', () => {
    const start = route.indexOf('screenCopyTradePeers(payout.id, trades)')
    const end = route.indexOf('} catch', start)
    expect(start).toBeGreaterThan(-1)
    expect(end).toBeGreaterThan(start)
    const tryBlock = route.slice(start, end)
    const flips = tryBlock.match(/fraudChecksUnverifiable = true/g) ?? []
    expect(flips).toHaveLength(0)
    const collapseIdx = tryBlock.indexOf('copyScreen.coverage.viable > 0 && copyScreen.coverage.resolved === 0')
    const annotationIdx = tryBlock.indexOf('informational.ring_screens.copy_trade_coverage')
    expect(collapseIdx).toBeGreaterThan(annotationIdx)
    expect(tryBlock).toContain('copyScreen.coverage.truncated')
    expect(tryBlock).toContain('recorded as audit context only')
  })

  it('evaluate route records a whole-screen throw without changing the verdict', () => {
    const start = route.indexOf('screenCopyTradePeers(payout.id, trades)')
    const catchStart = route.indexOf('} catch', start)
    const catchEnd = route.indexOf('// ── Account-standing fraud flag', catchStart)
    const catchBlock = route.slice(catchStart, catchEnd)
    expect(catchBlock).toContain('copy-trade similarity check failed')
    expect(catchBlock).not.toContain('integrityDataUnverifiable = true')
    expect(catchBlock).not.toContain('fraudChecksUnverifiable = true')
  })

  it('dispatch gate observes collapsed coverage without parking the payout', () => {
    expect(pipeline).toContain('screenCopyTradePeers(payout.id)')
    expect(pipeline).toContain('copyScreen.coverage.viable > 0 && copyScreen.coverage.resolved === 0')
    expect(pipeline).toContain('copyScreen.coverage.truncated')
    expect(pipeline).not.toContain('could not compare this payout against any peer')
    const start = pipeline.indexOf('screenCopyTradePeers(payout.id)')
    const end = pipeline.indexOf('return { outcome: \'pass\'', start)
    const copyBlock = pipeline.slice(start, end)
    expect(copyBlock).not.toContain("outcome: 'review'")
  })

  it('prompt instructs the LLM that copy_trade_coverage is annotation-only', () => {
    const prompt = readFileSync(
      resolve(process.cwd(), 'config/bot/prompts/payout-compliance-evaluator.md'),
      'utf8',
    )
    expect(prompt).toContain('copy_trade_coverage')
    expect(prompt).toMatch(/ANNOTATION ONLY for partial, collapsed, truncated/)
  })
})
