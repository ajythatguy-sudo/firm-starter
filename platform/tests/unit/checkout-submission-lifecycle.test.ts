import { describe, expect, it, vi } from 'vitest'
import fs from 'fs'
import path from 'path'
import { createCheckoutSubmissionLifecycle } from '../../src/lib/checkout-submission-lifecycle'

describe('checkout submission lifecycle', () => {
  it('invalidates and aborts a captured submission on unmount', () => {
    const lifecycle = createCheckoutSubmissionLifecycle()
    const admission = lifecycle.begin()

    expect(admission.isActive()).toBe(true)
    expect(admission.signal.aborted).toBe(false)

    lifecycle.invalidate()

    expect(admission.isActive()).toBe(false)
    expect(admission.signal.aborted).toBe(true)
  })

  it('prevents a delayed tokenization result from reaching the charge call', async () => {
    const lifecycle = createCheckoutSubmissionLifecycle()
    const admission = lifecycle.begin()
    const charge = vi.fn()
    let releaseTokenization: (() => void) | undefined
    const tokenization = new Promise<void>((resolve) => {
      releaseTokenization = resolve
    })

    const submit = (async () => {
      await tokenization
      if (!admission.isActive()) return
      charge()
    })()

    lifecycle.invalidate()
    releaseTokenization?.()
    await submit

    expect(charge).not.toHaveBeenCalled()
  })

  it('invalidates an older attempt when a newer submission begins', () => {
    const lifecycle = createCheckoutSubmissionLifecycle()
    const first = lifecycle.begin()
    const second = lifecycle.begin()

    expect(first.isActive()).toBe(false)
    expect(first.signal.aborted).toBe(true)
    expect(second.isActive()).toBe(true)
  })

  it('wires modal unmount and every async charge boundary to the admission', () => {
    const source = fs.readFileSync(
      path.join(__dirname, '../../src/components/checkout-v4/PaymentModal.tsx'),
      'utf8',
    )

    expect(source).toContain('lifecycle.invalidate()')
    expect(source).toContain('const submission = submissionLifecycleRef.current?.begin()')
    expect(
      source.match(/if \(!submission\.isActive\(\)\) return/g)?.length,
    ).toBeGreaterThanOrEqual(6)
    expect(source).toContain('signal: submission.signal')
    expect(source).toContain(
      "if (!submission.isActive() || (err instanceof Error && err.name === 'AbortError')) return",
    )
  })
})
