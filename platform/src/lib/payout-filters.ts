export const IGNORED_PAYOUT_USER_EMAILS: readonly string[] = (process.env.IGNORED_PAYOUT_USER_EMAILS || '').split(',').map(x => x.trim().toLowerCase()).filter(Boolean)

export function ignoredPayoutUserSqlFilter(): string {
  if (IGNORED_PAYOUT_USER_EMAILS.length === 0) return ''
  const list = IGNORED_PAYOUT_USER_EMAILS
    .map(e => `'${e.toLowerCase().replace(/'/g, "''")}'`)
    .join(', ')
  return `AND user_id NOT IN (SELECT id FROM users WHERE LOWER(email) IN (${list}))`
}

export const IGNORED_AFFILIATE_CODES: readonly string[] = (process.env.EXCLUDED_AFFILIATE_CODES || '').split(',').map(x => x.trim().toUpperCase()).filter(Boolean)

export function ignoredAffiliateCodesSqlFilter(): string {
  if (IGNORED_AFFILIATE_CODES.length === 0) return ''
  const list = IGNORED_AFFILIATE_CODES
    .map(c => `'${c.toUpperCase().replace(/'/g, "''")}'`)
    .join(', ')
  return `AND UPPER(COALESCE(u.affiliate_code, '')) NOT IN (${list})`
}
