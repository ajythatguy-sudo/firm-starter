export const INSTASETTLE_LINKS = {

  instant: {
    '150k': process.env.INSTASETTLE_LINK_INSTANT_150K || '',
    '100k': process.env.INSTASETTLE_LINK_INSTANT_100K || '',
    '50k':  process.env.INSTASETTLE_LINK_INSTANT_50K || '',
  },

  activation: {
    '150k': process.env.INSTASETTLE_LINK_ACTIVATION_150K || '',
    '100k': process.env.INSTASETTLE_LINK_ACTIVATION_100K || '',
    '50k':  process.env.INSTASETTLE_LINK_ACTIVATION_50K || '',
  },

  standard: {
    '150k': process.env.INSTASETTLE_LINK_STANDARD_150K || '',
    '100k': process.env.INSTASETTLE_LINK_STANDARD_100K || '',
    '50k':  process.env.INSTASETTLE_LINK_STANDARD_50K || '',
  },
} as const

export const INSTASETTLE_ACTIVATION_FEE_LINK = process.env.INSTASETTLE_LINK_ACTIVATION_FEE || ''

export function getInstasettlePaymentLink(
  billingStyle: 'standard' | 'activation' | 'instant',
  accountSize: string
): string {
  const links = INSTASETTLE_LINKS[billingStyle]
  if (!links) {
    throw new Error(`No InstaSettle links for billing style: ${billingStyle}`)
  }
  const link = links[accountSize as keyof typeof links]
  if (!link) {
    throw new Error(`No InstaSettle payment link for ${billingStyle}_${accountSize}`)
  }
  return link
}
