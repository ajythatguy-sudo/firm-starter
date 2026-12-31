import 'server-only'

import { createHmac } from 'node:crypto'

export function pseudonymizeTradeseaLaunchSessionId(
  sessionId: string,
  secret =
    process.env.TRADESEA_LAUNCH_HASH_SECRET
    || process.env.JWT_SECRET,
): string {
  if (!secret) {
    throw new Error('TradeSea launch analytics hash secret is not configured')
  }
  return createHmac('sha256', secret).update(sessionId, 'utf8').digest('hex')
}
