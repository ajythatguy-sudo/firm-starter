const RE_HTTP_CODE = /(?:^|[^0-9])(500|501|502|503|504|401|403|408|429)(?:[^0-9]|$)/

const RE_ERROR_PHRASE = new RegExp([

  'internal\\s+server\\s+error',
  'server\\s+error',
  'bad\\s+gateway',
  'gateway\\s+timeout',

  'api\\s+(?:error|failed|failing|down|crash|unreachable|broken)',

  'something\\s+went\\s+wrong',

  'error\\s+code',

  'failed\\s+to\\s+fetch',

  'unhandled\\s+(?:promise|exception|rejection)',

  'stack\\s+trace',
].join('|'), 'i')

const RE_BROKEN_PAIRED = new RegExp([

  '\\b(?:the\\s+)?(?:page|site|website|dashboard|login|sign[ -]?in|sign[ -]?up|checkout|app|platform|portal)\\s+',
  '(?:is|isn\'?t|won\'?t|will\\s+not|not|wont|isnt|doesn\'?t|does\\s+not|doesnt)\\s+',
  '(?:working|loading|loading\\s+up|opening|responding|coming\\s+up|up|live)\\b',
].join(''), 'i')

const RE_VENDOR_DOWN = /\b(?:volumetrica|deepcharts|deepdom|dxfeed)\b.*\b(?:down|outage|broken|not\s+(?:working|loading|opening|up)|won'?t\s+load|isn'?t\s+(?:working|loading)|crashed|timing\s+out|times\s+out|throws?\s+(?:a\s+)?(?:500|error))/i

const RE_PAGE_CRASH = /\b(?:white\s+screen|blank\s+page|page\s+crashed?|page\s+(?:keeps\s+)?(?:crashing|loading\s+forever)|infinite\s+(?:loading|spinner)|stuck\s+(?:on\s+loading|loading))\b/i

export interface ErrorKeywordHit {
  hit: true

  pattern: 'http_code' | 'error_phrase' | 'broken_paired' | 'vendor_down' | 'page_crash'

  match: string
}

export interface ErrorKeywordMiss {
  hit: false
}

export type ErrorKeywordResult = ErrorKeywordHit | ErrorKeywordMiss

export function detectErrorComplaint(message: string): ErrorKeywordResult {
  if (!message || typeof message !== 'string') return { hit: false }
  const m1 = message.match(RE_ERROR_PHRASE)
  if (m1) return { hit: true, pattern: 'error_phrase', match: m1[0].slice(0, 80) }
  const m2 = message.match(RE_HTTP_CODE)
  if (m2) return { hit: true, pattern: 'http_code', match: m2[0].slice(0, 80) }
  const m3 = message.match(RE_VENDOR_DOWN)
  if (m3) return { hit: true, pattern: 'vendor_down', match: m3[0].slice(0, 80) }
  const m4 = message.match(RE_PAGE_CRASH)
  if (m4) return { hit: true, pattern: 'page_crash', match: m4[0].slice(0, 80) }
  const m5 = message.match(RE_BROKEN_PAIRED)
  if (m5) return { hit: true, pattern: 'broken_paired', match: m5[0].slice(0, 80) }
  return { hit: false }
}
