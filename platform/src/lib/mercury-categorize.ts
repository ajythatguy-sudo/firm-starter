interface MercuryTxLite {
  amount: number
  counterpartyName?: string
  mercuryCategory?: string
  kind?: string
}

export type PilotCategory = 'ads' | 'volumetrica' | 'tradesea' | 'wealthcharts' | 'payouts' | 'other' | null

const AD_MERCHANT_PATTERNS = [
  /google\s*ads/i,
  /google\s*llc/i,
  /\bmeta\b/i,
  /facebook|\bfb,?\s*inc/i,
  /linkedin/i,
  /\bx\s*corp\b/i,
  /twitter/i,
  /tiktok/i,
  /reddit/i,
  /\bsnap\s*inc\b/i,
  /microsoft\s*advertising|bing\s*ads/i,
  /pinterest/i,
  /youtube\s*ads/i,
]

const VOLUMETRICA_PATTERNS = [
  /volumetrica/i,
  /devexperts/i,
]

const TRADESEA_PATTERNS = [
  /\btradium\b/i,
  /\btradesea\b/i,
]

const WEALTHCHARTS_PATTERNS = [
  /wealth\s*charts/i,
  /\bwealthcharts\b/i,
]

const MENTOM_PATTERN = /\bmentom\b/i

const SOFTWARE_VENDOR_PATTERNS = [
  /anthropic/i,
  /vercel/i,
  /\bresend\b/i,
  /fly\.io/i,
  /cloudflare/i,
  /\bidenfy\b/i,
  /\bpolygon\b/i,
  /embroker/i,
  /google\s*workspace/i,

  /authnet\s*gateway/i,
  /authorize\.?net/i,
]

const INTERNAL_MERCURY_PATTERN = /^mercury\s+(credit\b|checking|savings)/i

const WISE_PATTERN = /^wise( |$)/i

const BUSINESS_SUFFIX = /\b(llc|l\.l\.c\.?|inc\.?|incorporated|corp\.?|corporation|co\.?|company|ltd\.?|limited|llp|plc|gmbh|ag|sa|s\.a\.|holdings|services|technologies|tech|systems|software|solutions|networks|media|labs|partners|group|bank|trust|capital|ventures|studios|productions|enterprises)\b/i

export function categorizeTransaction(tx: MercuryTxLite): PilotCategory {
  const name = (tx.counterpartyName || '').toLowerCase()
  const cat = (tx.mercuryCategory || '').toLowerCase()

  if (MENTOM_PATTERN.test(name)) return 'other'

  if (tx.amount >= 0) return 'other'

  if (INTERNAL_MERCURY_PATTERN.test(name)) return 'other'

  for (const pat of SOFTWARE_VENDOR_PATTERNS) {
    if (pat.test(name)) return 'other'
  }

  if (cat.includes('marketing') || cat.includes('advertising')) return 'ads'

  for (const pat of AD_MERCHANT_PATTERNS) {
    if (pat.test(name)) return 'ads'
  }

  for (const pat of VOLUMETRICA_PATTERNS) {
    if (pat.test(name)) return 'volumetrica'
  }

  for (const pat of TRADESEA_PATTERNS) {
    if (pat.test(name)) return 'tradesea'
  }

  for (const pat of WEALTHCHARTS_PATTERNS) {
    if (pat.test(name)) return 'wealthcharts'
  }

  if (WISE_PATTERN.test(name)) return 'payouts'

  const hasName = !!name.trim()
  const looksLikeBusiness = BUSINESS_SUFFIX.test(name)
  if (tx.kind === 'externalTransfer') return 'payouts'
  if (hasName && !looksLikeBusiness) return 'payouts'

  return null
}
