import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import {
  encryptRithmicPassword,
  encryptRithmicPasswordRequired,
  decryptRithmicPassword,
  isEncryptedRithmicPassword,
  encryptionConfigured,
  _resetKeyCacheForTests,
} from '../../src/lib/rithmic-password-crypto'

const KEY_A = 'a'.repeat(64)
const KEY_B = 'b'.repeat(64)

function setKey(hex: string | undefined) {
  if (hex === undefined) delete process.env.RITHMIC_PASSWORD_ENCRYPTION_KEY
  else process.env.RITHMIC_PASSWORD_ENCRYPTION_KEY = hex
  _resetKeyCacheForTests()
}

describe('rithmic-password-crypto', () => {
  const originalKey = process.env.RITHMIC_PASSWORD_ENCRYPTION_KEY
  beforeEach(() => setKey(KEY_A))
  afterEach(() => setKey(originalKey))

  it('round-trips plaintext through encrypt → decrypt', () => {
    const plain = 'C0rrect-Horse-Battery-Staple!'
    const enc = encryptRithmicPassword(plain)
    expect(enc).not.toBeNull()
    expect(enc).not.toBe(plain)
    expect(enc!.startsWith('enc:v1:')).toBe(true)
    expect(decryptRithmicPassword(enc)).toBe(plain)
  })

  it('produces distinct ciphertexts for the same plaintext (fresh IV per call)', () => {
    const plain = 'samesame'
    const a = encryptRithmicPassword(plain)
    const b = encryptRithmicPassword(plain)
    expect(a).not.toBe(b)

    expect(decryptRithmicPassword(a)).toBe(plain)
    expect(decryptRithmicPassword(b)).toBe(plain)
  })

  it('isEncryptedRithmicPassword detects the v1 prefix', () => {
    expect(isEncryptedRithmicPassword(null)).toBe(false)
    expect(isEncryptedRithmicPassword('')).toBe(false)
    expect(isEncryptedRithmicPassword('plaintext')).toBe(false)
    expect(isEncryptedRithmicPassword('enc:v1:abc:def')).toBe(true)
  })

  it('encrypt is idempotent — re-encrypting ciphertext returns it unchanged', () => {
    const plain = 'idempotent-check'
    const enc = encryptRithmicPassword(plain)
    const reEnc = encryptRithmicPassword(enc)
    expect(reEnc).toBe(enc)
  })

  it('decrypt passes legacy plaintext through unchanged', () => {

    expect(decryptRithmicPassword('legacy-plain-password')).toBe('legacy-plain-password')
  })

  it('decrypt returns null on missing values', () => {
    expect(decryptRithmicPassword(null)).toBeNull()
    expect(decryptRithmicPassword(undefined)).toBeNull()
    expect(decryptRithmicPassword('')).toBeNull()
  })

  it('decrypt returns null on tampered ciphertext (GCM auth tag mismatch)', () => {
    const enc = encryptRithmicPassword('original')
    expect(enc).not.toBeNull()

    const idx = enc!.lastIndexOf(':') + 1
    const flip = enc![idx] === 'X' ? 'Y' : 'X'
    const flipped = enc!.slice(0, idx) + flip + enc!.slice(idx + 1)
    expect(decryptRithmicPassword(flipped)).toBeNull()
  })

  it('decrypt returns null when the key changes (cross-key)', () => {
    const enc = encryptRithmicPassword('original')

    setKey(KEY_B)
    expect(decryptRithmicPassword(enc)).toBeNull()
  })

  it('decrypt returns null when ciphertext is malformed (missing separator)', () => {
    expect(decryptRithmicPassword('enc:v1:bogus-no-separator')).toBeNull()
  })

  it('passes through plaintext when no key is configured (rollout window)', () => {
    setKey(undefined)
    expect(encryptionConfigured()).toBe(false)
    const plain = 'no-key-yet'
    expect(encryptRithmicPassword(plain)).toBe(plain)
  })

  it('never permits plaintext for a durable action intent', () => {
    const encrypted = encryptRithmicPasswordRequired('durable-secret')
    expect(isEncryptedRithmicPassword(encrypted)).toBe(true)
    expect(decryptRithmicPassword(encrypted)).toBe('durable-secret')

    setKey(undefined)
    expect(() => encryptRithmicPasswordRequired('must-not-persist'))
      .toThrow(/required before dispatching/)
  })

  it('returns null when stored value is encrypted but key is missing', () => {
    const enc = encryptRithmicPassword('something')
    setKey(undefined)
    expect(decryptRithmicPassword(enc)).toBeNull()
  })

  it('rejects key of wrong byte length', () => {

    setKey('a'.repeat(62))
    expect(encryptionConfigured()).toBe(false)

    expect(encryptRithmicPassword('plain')).toBe('plain')
  })

  it('returns null for empty / null input on encrypt', () => {
    expect(encryptRithmicPassword(null)).toBeNull()
    expect(encryptRithmicPassword(undefined)).toBeNull()
    expect(encryptRithmicPassword('')).toBeNull()
  })

  it('round-trips multi-byte UTF-8 (just in case Rithmic ever permits it)', () => {

    const plain = 'pässwörd-✓'
    const enc = encryptRithmicPassword(plain)
    expect(decryptRithmicPassword(enc)).toBe(plain)
  })
})
