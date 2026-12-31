import crypto from 'crypto'

function getSecret(): string {
  const s = process.env.JWT_SECRET
  if (!s) throw new Error('JWT_SECRET not configured')
  return s
}

function hmacHex(userId: string): string {
  return crypto.createHmac('sha256', getSecret()).update(`daily-wire:${userId}`).digest('hex')
}

export function signDailyWireToken(userId: string): string {
  if (!userId) throw new Error('userId required')
  return `${userId}.${hmacHex(userId)}`
}

export function verifyDailyWireToken(token: string): string | null {
  if (!token || typeof token !== 'string') return null
  const idx = token.lastIndexOf('.')
  if (idx <= 0 || idx === token.length - 1) return null
  const userId = token.slice(0, idx)
  const sig = token.slice(idx + 1)
  let expected: string
  try {
    expected = hmacHex(userId)
  } catch {
    return null
  }
  if (sig.length !== expected.length) return null
  try {
    const a = Buffer.from(sig, 'hex')
    const b = Buffer.from(expected, 'hex')
    if (a.length !== b.length) return null
    return crypto.timingSafeEqual(a, b) ? userId : null
  } catch {
    return null
  }
}
