export type FencedVolResetOutcome =
  | 'reset_confirmed'
  | 'not_claimed'
  | 'vendor_refused'
  | 'applied_unrecorded'
  | 'unknown_outcome'

export async function fireFencedVolReset(input: {
  payoutId: string
  volAccountId: string
  claim: (payoutId: string) => Promise<'claimed' | 'already_attempted' | 'error'>
  reset: (volAccountId: string) => Promise<{ success: boolean; message?: string }>
  commit: (payoutId: string, state: { status: 'verified' | 'vendor_refused' }) => Promise<boolean>
}): Promise<{ outcome: FencedVolResetOutcome; detail?: string }> {
  const claim = await input.claim(input.payoutId)
  if (claim !== 'claimed') {

    return { outcome: 'not_claimed', detail: claim }
  }

  let result: { success: boolean; message?: string }
  try {
    result = await input.reset(input.volAccountId)
  } catch (err: any) {

    return { outcome: 'unknown_outcome', detail: err?.message ?? 'exception' }
  }

  if (!result.success) {

    return { outcome: 'vendor_refused', detail: result.message }
  }

  const committed = await input.commit(input.payoutId, { status: 'verified' })
  if (!committed) {

    return { outcome: 'applied_unrecorded' }
  }
  return { outcome: 'reset_confirmed' }
}
