import { describe, test, expect } from 'vitest'
import fs from 'fs'
import path from 'path'
import { Z_LAYERS } from '../../src/components/dashboard-v4/z-layers'
import { OVERLAY_PRIORITY } from '../../src/components/dashboard-v4/overlay-coordinator'

const root = path.join(__dirname, '../../src/components')
const OVERLAYS = {
  TERMS_UPDATE: 'dashboard-v4/TermsUpdateModal.tsx',
  PAYOUT_TOS: 'dashboard-v4/PayoutTosModal.tsx',
  ACCOUNT_AGREEMENT: 'dashboard/AccountAgreementModal.tsx',
  ACTIVATION: 'ActivationModal.tsx',
} as const
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8')

describe('stacking scale', () => {
  test('every layer value is unique — two overlays must never tie', () => {
    const values = Object.values(Z_LAYERS)
    expect(new Set(values).size).toBe(values.length)
  })

  test('covers every full-screen overlay a trader can hit', () => {
    for (const name of Object.keys(OVERLAYS)) {
      expect(Z_LAYERS).toHaveProperty(name)
    }
  })
})

describe('single-overlay coordinator', () => {
  test('every overlay has a priority', () => {
    for (const name of Object.keys(OVERLAYS)) {
      expect(OVERLAY_PRIORITY).toHaveProperty(name)
    }
  })

  test('priorities are unique — the winner must never be ambiguous', () => {
    const values = Object.values(OVERLAY_PRIORITY)
    expect(new Set(values).size).toBe(values.length)
  })

  test('forced legal gates outrank user-initiated flows', () => {

    expect(OVERLAY_PRIORITY.TERMS_UPDATE).toBeGreaterThan(OVERLAY_PRIORITY.ACCOUNT_AGREEMENT)
    expect(OVERLAY_PRIORITY.ACCOUNT_AGREEMENT).toBeGreaterThan(OVERLAY_PRIORITY.ACTIVATION)
    expect(OVERLAY_PRIORITY.ACCOUNT_AGREEMENT).toBeGreaterThan(OVERLAY_PRIORITY.PAYOUT_TOS)
  })
})

describe('each overlay is wired to the coordinator and the shared scale', () => {
  for (const [name, rel] of Object.entries(OVERLAYS)) {
    test(`${rel} participates in the single-overlay policy`, () => {
      const src = read(rel)
      expect(src).toContain(`useOverlaySlot('${name}'`)
      expect(src).toContain('if (!mayRender) return null')
    })

    test(`${rel} takes stacking from Z_LAYERS, never a hardcoded z-index`, () => {
      const src = read(rel)
      expect(src).toContain(`Z_LAYERS.${name}`)

      expect(src).not.toMatch(/zIndex:\s*\d+/)
      expect(src).not.toMatch(/\bfixed inset-0 z-\d+/)
    })
  }
})

describe('PayoutTosModal cannot clip its own signature controls', () => {
  const src = read(OVERLAYS.PAYOUT_TOS)

  test('header and footer are flexShrink: 0', () => {

    const occurrences = src.match(/flexShrink:\s*0/g) || []
    expect(occurrences.length).toBeGreaterThanOrEqual(2)
  })

  test('only the scrollable agreement body absorbs the squeeze', () => {
    expect(src).toMatch(/overflowY:\s*'auto'/)
    expect(src).toMatch(/flex:\s*1/)
  })

  test('sizes against dvh so mobile browser chrome cannot hide the button', () => {
    expect(src).toContain('90dvh')
    expect(src).not.toContain("maxHeight: '90vh'")
  })

  test('locks body scroll so the dashboard behind cannot scroll instead', () => {
    expect(src).toContain('document.body.style.overflow')
  })
})
