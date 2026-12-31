import { BRAND } from '@/config/brand'
import { Metadata } from 'next'
import { PRODUCTS } from '@/lib/stripe'

const siteUrl = process.env.NEXT_PUBLIC_APP_URL || BRAND.siteUrl

export const metadata: Metadata = {
  title: 'Funded Trading Accounts — $25K, $50K, $100K, $150K from $79',
  description: 'Compare $25K, $50K, $100K, $150K funded futures accounts. Gas (trailing drawdown), Electric (end-of-day drawdown, eval and funded), or Diesel instant-funded (trailing drawdown) — one-time pricing from $79. CME futures, dxFeed market data.',
  keywords: 'funded account, futures account, prop trading pricing, $25K account, $50K account, $100K account, $150K account, instant funded, diesel, gas, electric, evaluation account, futures funding pricing',
  alternates: { canonical: '/accounts' },
  openGraph: {
    title: 'Funded Trading Accounts — $25K, $50K, $100K, $150K from $79',
    description: 'Compare $25K, $50K, $100K, $150K funded futures accounts. Gas, Electric, or Diesel instant-funded — one-time pricing from $79.',
    url: `${siteUrl}/accounts`,
    type: 'website',
  },
}

function productOffer(
  slug: string,
  name: string,
  priceCents: number,
  size: number,
  type: 'evaluation' | 'funded',
  style: 'track' | 'street' = 'track',
) {
  const sizeK = `$${(size / 1000).toFixed(0)}K`
  let description: string
  if (type === 'funded') {

    description = `Diesel: skip the evaluation — get a ${sizeK} simulated funded futures account immediately with a trailing intraday drawdown (30% consistency on payouts, no daily loss limit, 90% profit split).`
  } else if (style === 'street') {
    description = `Electric style: pass the evaluation to fund a ${sizeK} simulated futures account. End-of-day trailing drawdown on the evaluation and once funded (the floor moves up only at session close, never intraday), no daily loss limit, plus a 30% consistency rule on funded payouts.`
  } else {
    description = `Gas style: pass the evaluation to fund a ${sizeK} simulated futures account. Trailing drawdown, no daily loss limit, no consistency rule, no overnight or weekend holds (flat by session close).`
  }
  return {
    '@type': 'Product',
    '@id': `${siteUrl}/accounts#${slug}`,
    name,
    description,
    brand: { '@type': 'Brand', name: BRAND.name },
    category: 'Financial Service / Proprietary Trading Evaluation',
    offers: {
      '@type': 'Offer',
      url: `${siteUrl}/accounts`,
      priceCurrency: 'USD',

      price: (priceCents / 100).toFixed(2),
      availability: 'https://schema.org/InStock',
      seller: { '@id': `${siteUrl}/#organization` },
    },
  }
}

const ACCOUNTS_JSON_LD = {
  '@context': 'https://schema.org',
  '@graph': [

    productOffer('standard-25k', '$25K Gas Standard Evaluation', PRODUCTS.STANDARD_25K.priceMonthly, 25000, 'evaluation'),
    productOffer('standard-50k', '$50K Gas Standard Evaluation', PRODUCTS.STANDARD_50K.priceMonthly, 50000, 'evaluation'),
    productOffer('standard-100k', '$100K Gas Standard Evaluation', PRODUCTS.STANDARD_100K.priceMonthly, 100000, 'evaluation'),
    productOffer('standard-150k', '$150K Gas Standard Evaluation', PRODUCTS.STANDARD_150K.priceMonthly, 150000, 'evaluation'),

    productOffer('activation-50k', '$50K Gas Activation Evaluation', PRODUCTS.ACTIVATION_50K.priceMonthly, 50000, 'evaluation'),
    productOffer('activation-100k', '$100K Gas Activation Evaluation', PRODUCTS.ACTIVATION_100K.priceMonthly, 100000, 'evaluation'),
    productOffer('activation-150k', '$150K Gas Activation Evaluation', PRODUCTS.ACTIVATION_150K.priceMonthly, 150000, 'evaluation'),

    productOffer('instant-25k', '$25K Diesel Instant Funded', PRODUCTS.INSTANT_FUNDED_25K.priceMonthly, 25000, 'funded'),
    productOffer('instant-50k', '$50K Diesel Instant Funded', PRODUCTS.INSTANT_FUNDED_50K.priceMonthly, 50000, 'funded'),
    productOffer('instant-100k', '$100K Diesel Instant Funded', PRODUCTS.INSTANT_FUNDED_100K.priceMonthly, 100000, 'funded'),
    productOffer('instant-150k', '$150K Diesel Instant Funded', PRODUCTS.INSTANT_FUNDED_150K.priceMonthly, 150000, 'funded'),

    productOffer('street-25k', '$25K Electric Evaluation', PRODUCTS.STREET_25K.priceMonthly, 25000, 'evaluation', 'street'),
    productOffer('street-50k', '$50K Electric Evaluation', PRODUCTS.STREET_50K.priceMonthly, 50000, 'evaluation', 'street'),
    productOffer('street-100k', '$100K Electric Evaluation', PRODUCTS.STREET_100K.priceMonthly, 100000, 'evaluation', 'street'),
    productOffer('street-150k', '$150K Electric Evaluation', PRODUCTS.STREET_150K.priceMonthly, 150000, 'evaluation', 'street'),
    {
      '@type': 'BreadcrumbList',
      '@id': `${siteUrl}/accounts#breadcrumb`,
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'Home', item: siteUrl },
        { '@type': 'ListItem', position: 2, name: 'Accounts', item: `${siteUrl}/accounts` },
      ],
    },
  ],
}

export default function AccountsLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(ACCOUNTS_JSON_LD) }}
      />
      {children}
    </>
  )
}
