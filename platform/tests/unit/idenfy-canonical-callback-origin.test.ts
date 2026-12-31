import { describe, expect, it } from 'vitest'
import { canonicalCallbackOrigin } from '@/lib/idenfy'

describe('canonicalCallbackOrigin', () => {
  it('rewrites the bare production apex to www', () => {
    expect(canonicalCallbackOrigin('https://example.com')).toBe(
      'https://www.example.com',
    )
  })

  it('leaves the canonical www origin untouched', () => {
    expect(canonicalCallbackOrigin('https://www.example.com')).toBe(
      'https://www.example.com',
    )
  })

  it('leaves preview deploys alone — they must keep their OWN callback host', () => {

    const preview = 'https://preview.example.test'
    expect(canonicalCallbackOrigin(preview)).toBe(preview)
  })

  it('leaves localhost alone', () => {
    expect(canonicalCallbackOrigin('http://localhost:3000')).toBe('http://localhost:3000')
  })

  it('does not rewrite a lookalike host that merely ends with the domain', () => {

    for (const host of [
      'https://evil-example.com',
      'https://example.com.attacker.test',
      'https://staging.example.com',
    ]) {
      expect(canonicalCallbackOrigin(host)).toBe(host)
    }
  })

  it('preserves the scheme rather than forcing https', () => {
    expect(canonicalCallbackOrigin('http://example.com')).toBe(
      'http://www.example.com',
    )
  })

  it('returns an unparseable origin unchanged instead of inventing a host', () => {
    for (const junk of ['', 'not a url', '///']) {
      expect(canonicalCallbackOrigin(junk)).toBe(junk)
    }
  })

  it('produces a bare origin with no trailing slash, so the caller can append a path', () => {
    const out = canonicalCallbackOrigin('https://example.com/')
    expect(out.endsWith('/')).toBe(false)
    expect(`${out}/api/webhooks/idenfy`).toBe(
      'https://www.example.com/api/webhooks/idenfy',
    )
  })
})
