import { SignJWT } from 'jose'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'
import { NextRequest } from 'next/server'

import { middleware } from '../../src/middleware'

const originalJwtSecret = process.env.JWT_SECRET
const jwtSecret = 'tradesea-internal-page-auth-test-secret'

async function token(isAdmin: boolean): Promise<string> {
  return new SignJWT({
    userId: isAdmin ? 'admin-user' : 'customer-user',
    email: isAdmin ? 'admin@example.com' : 'customer@example.com',
    isAdmin,
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(new TextEncoder().encode(jwtSecret))
}

function request(pathname: string, authToken?: string): NextRequest {
  return new NextRequest(`https://pilot.test${pathname}`, {
    headers: {
      'user-agent': 'curl/8.0',
      ...(authToken ? { cookie: `token=${authToken}` } : {}),
    },
  })
}

beforeAll(() => {
  process.env.JWT_SECRET = jwtSecret
})

afterAll(() => {
  if (originalJwtSecret === undefined) delete process.env.JWT_SECRET
  else process.env.JWT_SECRET = originalJwtSecret
})

describe('internal TradeSea console page authorization', () => {
  test('anonymous visitors are sent to login', async () => {
    const response = await middleware(request('/tradesea'))

    expect(response.status).toBe(307)
    expect(response.headers.get('location')).toBe(
      'https://pilot.test/login?redirect=%2Ftradesea',
    )
  })

  test('authenticated non-admins are sent to the dashboard', async () => {
    const response = await middleware(request('/tradesea', await token(false)))

    expect(response.status).toBe(307)
    expect(response.headers.get('location')).toBe('https://pilot.test/dashboard')
  })

  test('authenticated admins may render the internal console', async () => {
    const response = await middleware(request('/tradesea', await token(true)))

    expect(response.status).toBe(200)
    expect(response.headers.get('location')).toBeNull()
  })

  test('the public Coming Soon product page stays public', async () => {
    const response = await middleware(request('/accounts/tradesea'))

    expect(response.status).toBe(200)
    expect(response.headers.get('location')).toBeNull()
  })
})
