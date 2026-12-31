const SITE_URL =
  process.env.NEXT_PUBLIC_APP_URL || 'https://www.example.com'

export function jsonLdScript(obj: object): { __html: string } {
  return { __html: JSON.stringify(obj).replace(/</g, '\\u003c') }
}

export function abs(path: string): string {
  if (path.startsWith('http')) return path
  return `${SITE_URL}${path.startsWith('/') ? path : `/${path}`}`
}

export function breadcrumbJsonLd(
  items: Array<{ name: string; url: string }>,
): object {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: items.map((item, idx) => ({
      '@type': 'ListItem',
      position: idx + 1,
      name: item.name,
      item: abs(item.url),
    })),
  }
}

export function faqJsonLd(qa: Array<{ q: string; a: string }>): object {
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: qa.map(({ q, a }) => ({
      '@type': 'Question',
      name: q,
      acceptedAnswer: {
        '@type': 'Answer',
        text: a,
      },
    })),
  }
}

export function howToJsonLd(
  name: string,
  steps: Array<{ name: string; text: string; url?: string }>,
  opts: { description?: string; totalTimeISO?: string } = {},
): object {
  return {
    '@context': 'https://schema.org',
    '@type': 'HowTo',
    name,
    ...(opts.description ? { description: opts.description } : {}),
    ...(opts.totalTimeISO ? { totalTime: opts.totalTimeISO } : {}),
    step: steps.map((s, idx) => ({
      '@type': 'HowToStep',
      position: idx + 1,
      name: s.name,
      text: s.text,
      ...(s.url ? { url: abs(s.url) } : {}),
    })),
  }
}

export function eventJsonLd(args: {
  name: string
  url: string
  startDate?: string
  endDate: string
  description?: string
  image?: string
  prizeLabel?: string | null
  organizerName?: string
}): object {
  return {
    '@context': 'https://schema.org',
    '@type': 'Event',
    name: args.name,
    ...(args.description ? { description: args.description } : {}),
    ...(args.image ? { image: args.image } : {}),
    eventAttendanceMode: 'https://schema.org/OnlineEventAttendanceMode',
    eventStatus: 'https://schema.org/EventScheduled',
    ...(args.startDate ? { startDate: args.startDate } : {}),
    endDate: args.endDate,
    location: {
      '@type': 'VirtualLocation',
      url: abs(args.url),
    },
    organizer: {
      '@type': 'Organization',
      name: args.organizerName || 'Pilot Firm',
      url: SITE_URL,
    },
    offers: {
      '@type': 'Offer',
      url: abs(args.url),
      price: '0',
      priceCurrency: 'USD',
      availability: 'https://schema.org/InStock',
      validFrom: args.startDate || new Date().toISOString(),
    },
    ...(args.prizeLabel
      ? {
          about: {
            '@type': 'Thing',
            name: args.prizeLabel,
          },
        }
      : {}),
  }
}
