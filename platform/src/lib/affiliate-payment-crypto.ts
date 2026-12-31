import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

const ALGO = 'aes-256-gcm'
const IV_BYTES = 12
const KEY_BYTES = 32
const PREFIX = 'enc:v1:'

let keyCache: Buffer | null | undefined = undefined

function loadKey(): Buffer | null {
  if (keyCache !== undefined) return keyCache
  const raw = process.env.AFFILIATE_PAYMENT_ENCRYPTION_KEY || ''
  if (!raw) {
    console.warn('[affiliate-crypto] AFFILIATE_PAYMENT_ENCRYPTION_KEY not set — account fields stored plaintext until set')
    keyCache = null
    return null
  }
  const buf = Buffer.from(raw.replace(/\s+/g, ''), 'hex')
  if (buf.length !== KEY_BYTES) {
    console.error(`[affiliate-crypto] AFFILIATE_PAYMENT_ENCRYPTION_KEY is ${buf.length}b after hex-decode; need ${KEY_BYTES}b (64 hex chars). Encryption disabled.`)
    keyCache = null
    return null
  }
  keyCache = buf
  return buf
}

export function _resetAffiliateKeyCacheForTests(): void {
  keyCache = undefined
}

export function isEncryptedAffiliateField(stored: string | null | undefined): boolean {
  return typeof stored === 'string' && stored.startsWith(PREFIX)
}

export function encryptAffiliateField(plain: string | null | undefined): string | null {
  if (plain == null || plain === '') return null
  if (isEncryptedAffiliateField(plain)) return plain
  const key = loadKey()
  if (!key) return plain
  const iv = randomBytes(IV_BYTES)
  const cipher = createCipheriv(ALGO, key, iv)
  const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  const payload = Buffer.concat([ct, tag])
  return `${PREFIX}${iv.toString('base64')}:${payload.toString('base64')}`
}

export function decryptAffiliateField(stored: string | null | undefined): string | null {
  if (stored == null || stored === '') return null
  if (!isEncryptedAffiliateField(stored)) return stored
  const body = stored.slice(PREFIX.length)
  const sep = body.indexOf(':')
  if (sep < 0) {
    console.error('[affiliate-crypto] malformed ciphertext (missing iv separator)')
    return null
  }
  const ivB64 = body.slice(0, sep)
  const payloadB64 = body.slice(sep + 1)
  const key = loadKey()
  if (!key) {
    console.error('[affiliate-crypto] stored value is encrypted but no key configured — returning null')
    return null
  }
  try {
    const iv = Buffer.from(ivB64, 'base64')
    const payload = Buffer.from(payloadB64, 'base64')
    if (payload.length < 17) {
      console.error('[affiliate-crypto] ciphertext payload too short')
      return null
    }
    const tag = payload.slice(payload.length - 16)
    const ct = payload.slice(0, payload.length - 16)
    const decipher = createDecipheriv(ALGO, key, iv)
    decipher.setAuthTag(tag)
    const plain = Buffer.concat([decipher.update(ct), decipher.final()])
    return plain.toString('utf8')
  } catch (err: any) {
    console.error(`[affiliate-crypto] decrypt failed: ${err?.message || err}`)
    return null
  }
}

export function maskTail4(plainOrEnc: string | null | undefined): string | null {
  const plain = decryptAffiliateField(plainOrEnc)
  if (!plain) return null
  const digits = plain.replace(/\s+/g, '')
  if (digits.length <= 4) return digits
  return `••••${digits.slice(-4)}`
}
