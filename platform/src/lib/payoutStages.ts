export type PayoutStageKey = 'requested' | 'under_review' | 'approved' | 'processing' | 'paid'
export type PayoutNodeState = 'complete' | 'current' | 'upcoming'

export interface PayoutStageDef {
  key: PayoutStageKey

  index: number
  label: string

  blurb: string
}

export const PAYOUT_STAGES: PayoutStageDef[] = [
  { key: 'requested', index: 1, label: 'Requested', blurb: 'We received your payout request.' },
  { key: 'under_review', index: 2, label: 'Automated checks', blurb: 'Evidence and identity checks are processing automatically.' },

  { key: 'approved', index: 3, label: 'Approved', blurb: 'Approved for payment. Queued for the next payment run.' },
  { key: 'processing', index: 4, label: 'Processing', blurb: 'Your transfer is being sent to your bank.' },
  { key: 'paid', index: 5, label: 'Paid', blurb: 'Your payout has been sent.' },
]

export interface PayoutStageNode extends PayoutStageDef {
  state: PayoutNodeState
}

export interface DerivedPayoutStage {

  rejected: boolean

  currentKey: PayoutStageKey | 'rejected'

  currentIndex: number

  needsKyc: boolean

  substatus: string | null

  nodes: PayoutStageNode[]
}

const lc = (v: unknown): string => String(v ?? '').trim().toLowerCase()

const MERCURY_ACTIVE = new Set(['proposing', 'proposing_v2', 'executing', 'pendingapproval', 'filed', 'approved'])

const WISE_ACTIVE = new Set([
  'proposing', 'proposing_v2', 'executing', 'incoming_payment_waiting',
  'incoming_payment_initiated', 'processing', 'funds_converted',
  'bounced_back', 'unknown', 'outgoing_payment_sent',
])

function railSubstatus(mss: string, wss: string): string | null {
  if (mss === 'pendingapproval' || mss === 'filed') return 'Filed with our bank — final approval in progress.'
  if (mss === 'approved') return 'Approved by our bank — sending now.'
  if (mss === 'proposing' || mss === 'proposing_v2' || mss === 'executing') return 'Preparing your transfer.'
  if (wss === 'outgoing_payment_sent') return 'Sent to your bank.'
  if (wss === 'funds_converted' || wss === 'processing') return 'Converting and routing your funds.'
  if (wss === 'bounced_back') return 'Wise is reconciling a returned transfer; delivery may still complete.'
  if (wss === 'unknown') return 'Wise is reconciling your transfer status.'
  if (wss === 'incoming_payment_waiting' || wss === 'incoming_payment_initiated' || wss === 'proposing' || wss === 'proposing_v2' || wss === 'executing') return 'Preparing your international transfer.'
  return null
}

export interface PayoutLike {
  status?: string | null
  mercurySendStatus?: string | null
  wiseSendStatus?: string | null
}

export function derivePayoutStage(p: PayoutLike): DerivedPayoutStage {
  const status = lc(p.status)
  const mss = lc(p.mercurySendStatus)
  const wss = lc(p.wiseSendStatus)

  if (status === 'rejected') {
    return {
      rejected: true,
      currentKey: 'rejected',
      currentIndex: -1,
      needsKyc: false,
      substatus: null,

      nodes: PAYOUT_STAGES.map((s) => ({ ...s, state: 'upcoming' as PayoutNodeState })),
    }
  }

  let currentIndex: number
  let substatus: string | null = null
  const needsKyc = status === 'awaiting_kyc'

  if (status === 'paid' || status === 'completed') {
    currentIndex = 5
  } else if (status === 'processing') {
    currentIndex = 4
    substatus = railSubstatus(mss, wss)
  } else if (status === 'approved') {
    const railActive = MERCURY_ACTIVE.has(mss) || WISE_ACTIVE.has(wss)
    currentIndex = railActive ? 4 : 3
    if (railActive) substatus = railSubstatus(mss, wss)
  } else {

    currentIndex = 2
  }

  const nodes: PayoutStageNode[] = PAYOUT_STAGES.map((s) => ({
    ...s,
    state: s.index < currentIndex ? 'complete' : s.index === currentIndex ? 'current' : 'upcoming',
  }))

  if (currentIndex >= 5) nodes[nodes.length - 1].state = 'complete'

  const currentKey = (PAYOUT_STAGES.find((s) => s.index === currentIndex)?.key ?? 'under_review') as PayoutStageKey
  return { rejected: false, currentKey, currentIndex, needsKyc, substatus, nodes }
}

export function payoutStageLabel(d: DerivedPayoutStage): string {
  if (d.rejected) return 'Not approved'
  return PAYOUT_STAGES.find((s) => s.index === d.currentIndex)?.label ?? 'Automated checks'
}
