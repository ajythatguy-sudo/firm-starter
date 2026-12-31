import { describe, expect, it } from 'vitest'
import { rejectUnsafePublicJsonRequest } from '../../src/lib/public-json-request'

function request(headers: Record<string, string>): Request {
  return new Request('https://pilot.test/api/public-write', {
    method: 'POST',
    headers,
    body: '{}',
  })
}

describe('anonymous public JSON request admission', () => {
  it('accepts same-origin browser JSON', () => {
    expect(rejectUnsafePublicJsonRequest(request({
      'content-type': 'application/json; charset=utf-8',
      origin: 'https://pilot.test',
      'sec-fetch-site': 'same-origin',
    }))).toBeNull()
  })

  it('accepts JSON from a server client without browser metadata', () => {
    expect(rejectUnsafePublicJsonRequest(request({
      'content-type': 'application/json',
    }))).toBeNull()
  })

  it.each([
    ['cross-site Fetch Metadata', {
      'content-type': 'application/json',
      'sec-fetch-site': 'cross-site',
    }, 403],
    ['same-site subdomain Fetch Metadata', {
      'content-type': 'application/json',
      'sec-fetch-site': 'same-site',
    }, 403],
    ['foreign Origin', {
      'content-type': 'application/json',
      origin: 'https://attacker.test',
    }, 403],
    ['opaque Origin', {
      'content-type': 'application/json',
      origin: 'null',
    }, 403],
    ['no-CORS text body', {
      'content-type': 'text/plain',
      'sec-fetch-site': 'cross-site',
    }, 415],
  ])('rejects %s', (_label, headers, status) => {
    expect(rejectUnsafePublicJsonRequest(request(headers))).toMatchObject({
      status,
    })
  })
})
