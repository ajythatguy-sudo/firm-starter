import crypto from 'node:crypto'

const AUTHNET_SIGNATURE_KEY_RE = /^[0-9a-fA-F]{128}$/
const AUTHNET_SIGNATURE_HEADER_RE = /^sha512=([0-9a-fA-F]{128})$/i

export function isValidAuthnetSignatureKey(
  signatureKey: string,
): boolean {
  return AUTHNET_SIGNATURE_KEY_RE.test(signatureKey)
}

export function verifyAuthnetWebhookSignature(input: {
  rawBody: string | Uint8Array
  signatureHeader: string
  signatureKey: string
}): boolean {
  if (!isValidAuthnetSignatureKey(input.signatureKey)) return false

  const header = AUTHNET_SIGNATURE_HEADER_RE.exec(
    input.signatureHeader,
  )
  if (!header) return false

  const body = typeof input.rawBody === 'string'
    ? Buffer.from(input.rawBody, 'utf8')
    : Buffer.from(input.rawBody)
  const received = Buffer.from(header[1], 'hex')

  const macWith = (key: Buffer | string) => crypto
    .createHmac('sha512', key)
    .update(body)
    .digest()

  const asText = macWith(input.signatureKey)
  const asBytes = macWith(Buffer.from(input.signatureKey, 'hex'))
  const textMatches = asText.length === received.length
    && crypto.timingSafeEqual(asText, received)
  const bytesMatch = asBytes.length === received.length
    && crypto.timingSafeEqual(asBytes, received)

  return textMatches || bytesMatch
}
