import crypto from 'crypto'

const ACTIVATION_SECRET = (process.env.ACTIVATION_SECRET || process.env.JWT_SECRET) as string
if (!ACTIVATION_SECRET) throw new Error('ACTIVATION_SECRET or JWT_SECRET environment variable must be configured')

export function generateActivationToken(accountId: string, userId: string): string {
  const payload = `${accountId}:${userId}:${Date.now()}`
  const hmac = crypto.createHmac('sha256', ACTIVATION_SECRET)
  hmac.update(payload)
  const signature = hmac.digest('hex')
  return Buffer.from(`${payload}:${signature}`).toString('base64url')
}

export function verifyActivationToken(token: string): { accountId: string; evalAccountId: string; userId: string } | null {
  try {
    const decoded = Buffer.from(token, 'base64url').toString('utf-8')
    const parts = decoded.split(':')
    if (parts.length !== 4) return null

    const [accountId, userId, timestamp, signature] = parts

    const payload = `${accountId}:${userId}:${timestamp}`
    const hmac = crypto.createHmac('sha256', ACTIVATION_SECRET)
    hmac.update(payload)
    const expectedSignature = hmac.digest('hex')

    if (signature !== expectedSignature) return null

    const age = Date.now() - parseInt(timestamp)
    if (age > 30 * 24 * 60 * 60 * 1000) return null

    return { accountId, evalAccountId: accountId, userId }
  } catch {
    return null
  }
}
