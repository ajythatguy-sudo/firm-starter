import { reserveBudget, commitSpend, releaseBudget, centsForUsage } from './cost-tracker'

export type WithBudgetResult<T> =
  | { outcome: 'ok'; result: T; centsSpent: number }
  | { outcome: 'cap_blocked' }
  | { outcome: 'api_error'; error: unknown }

interface AnthropicLikeUsage {
  input_tokens: number
  output_tokens: number
}

interface AnthropicLikeMessage {
  usage: AnthropicLikeUsage
}

export async function withBudget<T extends AnthropicLikeMessage>(
  opts: {
    estimateCents: number

    model: string
  },
  fn: () => Promise<T>,
): Promise<WithBudgetResult<T>> {
  if (opts.estimateCents <= 0) {
    throw new Error('withBudget requires positive estimateCents')
  }
  const reservation = await reserveBudget(opts.estimateCents)
  if (!reservation) {
    return { outcome: 'cap_blocked' }
  }
  try {
    const result = await fn()
    const cents = centsForUsage(opts.model, result.usage.input_tokens, result.usage.output_tokens)
    await commitSpend(reservation.id, cents)
    return { outcome: 'ok', result, centsSpent: cents }
  } catch (error) {
    await releaseBudget(reservation.id)
    return { outcome: 'api_error', error }
  }
}
