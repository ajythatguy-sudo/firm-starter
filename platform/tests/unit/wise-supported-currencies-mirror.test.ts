import { describe, expect, it, vi } from 'vitest'

vi.mock('pg', () => ({ Pool: class {} }))

import {
  WISE_SUPPORTED_CURRENCIES,
  WISE_SUPPORTED_CURRENCY_CODES,
  WISE_SUPPORTED_CURRENCY_OPTIONS,
} from '@/lib/wise-supported-currencies'
import { SUPPORTED_TARGET_CURRENCIES } from '../../services/discord-bot/src/wise'

describe('Wise supported-currency allowlist', () => {
  it('is mirrored exactly by the Discord bot', () => {
    const web = [...WISE_SUPPORTED_CURRENCIES].sort()
    const bot = [...SUPPORTED_TARGET_CURRENCIES].sort()
    expect(bot).toEqual(web)
  })

  it('exposes every code as a display option and vice versa', () => {
    expect(WISE_SUPPORTED_CURRENCY_OPTIONS.map(o => o.value)).toEqual(
      [...WISE_SUPPORTED_CURRENCY_CODES],
    )
    for (const option of WISE_SUPPORTED_CURRENCY_OPTIONS) {
      expect(option.label.startsWith(`${option.value} `)).toBe(true)
    }
  })

  it('holds only unique, uppercase ISO-4217 codes', () => {
    expect(WISE_SUPPORTED_CURRENCY_CODES.length).toBe(WISE_SUPPORTED_CURRENCIES.size)
    for (const code of WISE_SUPPORTED_CURRENCY_CODES) {
      expect(code).toMatch(/^[A-Z]{3}$/)
    }
  })

  it('still carries USD — losing it would strand every domestic Wise payout', () => {
    expect(WISE_SUPPORTED_CURRENCIES.has('USD')).toBe(true)
    expect(SUPPORTED_TARGET_CURRENCIES.has('USD')).toBe(true)
  })
})
