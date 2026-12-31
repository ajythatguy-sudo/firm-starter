export const ABA_ROUTING_NUMBER_REGEX = /^\d{9}$/

export const ACH_ACCOUNT_NUMBER_REGEX = /^\d{4,17}$/

export function isValidAbaRoutingNumber(routingNumber: unknown): boolean {
  const s = String(routingNumber ?? '').trim()
  if (!ABA_ROUTING_NUMBER_REGEX.test(s)) return false

  if (/^0{9}$/.test(s)) return false
  const d = Array.from(s, (c) => c.charCodeAt(0) - 48)
  const sum =
    3 * (d[0] + d[3] + d[6]) +
    7 * (d[1] + d[4] + d[7]) +
    1 * (d[2] + d[5] + d[8])
  return sum % 10 === 0
}

export function isValidAchAccountNumber(accountNumber: unknown): boolean {
  return ACH_ACCOUNT_NUMBER_REGEX.test(String(accountNumber ?? '').trim())
}

export const ABA_ROUTING_CHECKSUM_ERROR =
  'That routing number fails its bank check digit — it is not a valid US routing number. '
  + 'Check it against a check or your bank’s website (a swapped pair of digits is the usual cause).'

export const ABA_ROUTING_SHAPE_ERROR = 'Routing number must be 9 digits'

export const ACH_ACCOUNT_NUMBER_ERROR =
  'Account number must be 4–17 digits, numbers only.'

export const ACH_ACCOUNT_NUMBER_CONFIRM_ERROR =
  'The two account numbers do not match. Re-enter your account number in both fields.'
