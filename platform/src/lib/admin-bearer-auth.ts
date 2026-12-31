import { NextRequest, NextResponse } from 'next/server'
import { timingSafeEqual } from 'crypto'

export interface BearerAuthOk {
  ok: true
}
export interface BearerAuthFail {
  ok: false
  response: NextResponse
}
export type BearerAuthResult = BearerAuthOk | BearerAuthFail

export function verifyAdminBearer(request: NextRequest): BearerAuthResult {
  const expected = process.env.ADMIN_API_KEY
  if (!expected || expected.length < 16) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'ADMIN_API_KEY is not configured on this deployment. Set the env var to enable partner API access.' },
        { status: 503 },
      ),
    }
  }
  const header = request.headers.get('authorization') || ''
  const match = header.match(/^Bearer\s+(.+)$/i)
  if (!match) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'Missing Authorization: Bearer <key> header.' },
        { status: 401 },
      ),
    }
  }
  const supplied = match[1].trim()

  const a = Buffer.from(supplied)
  const b = Buffer.from(expected)
  const len = Math.max(a.length, b.length)
  const ap = Buffer.concat([a, Buffer.alloc(len - a.length)])
  const bp = Buffer.concat([b, Buffer.alloc(len - b.length)])
  const equal = a.length === b.length && timingSafeEqual(ap, bp)
  if (!equal) {
    return {
      ok: false,
      response: NextResponse.json({ error: 'Invalid bearer token.' }, { status: 401 }),
    }
  }
  return { ok: true }
}
