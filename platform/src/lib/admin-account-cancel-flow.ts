export const ADMIN_ACCOUNT_CANCEL_MAX_SUBMISSIONS = 3

export type AdminAccountCancelForceGate =
  | 'trade_guard'
  | 'vendor_ambiguous'

export interface AdminAccountCancelResponseData {
  code?: string
  error?: string
  requiresForce?: boolean
  tradeCount?: number
  vendorAlreadyHandled?: boolean
  [key: string]: unknown
}

export interface AdminAccountCancelAttempt {
  ok: boolean
  data: AdminAccountCancelResponseData
}

export type AdminAccountCancelFlowResult =
  | {
      kind: 'response'
      response: AdminAccountCancelAttempt
      submissions: number
    }
  | {
      kind: 'aborted'
      gate: AdminAccountCancelForceGate
      response: AdminAccountCancelAttempt
      submissions: number
    }
  | {
      kind: 'blocked'
      reason:
        | 'unknown_force_gate'
        | 'repeated_force_gate'
        | 'submission_limit'
      response: AdminAccountCancelAttempt
      submissions: number
    }

interface RunAdminAccountCancelFlowInput {
  submit: (force: boolean) => Promise<AdminAccountCancelAttempt>
  confirmTradeGuard: (
    data: AdminAccountCancelResponseData,
  ) => boolean | Promise<boolean>
  confirmVendorAmbiguity: (
    data: AdminAccountCancelResponseData,
  ) => boolean | Promise<boolean>
}

function forceGateFor(
  data: AdminAccountCancelResponseData,
): AdminAccountCancelForceGate | null {
  if (data.code === 'admin_account_trade_guard_requires_force') {
    return 'trade_guard'
  }
  if (data.code === 'admin_account_vendor_disable_requires_force') {
    return 'vendor_ambiguous'
  }
  return null
}

export async function runAdminAccountCancelFlow(
  input: RunAdminAccountCancelFlowInput,
): Promise<AdminAccountCancelFlowResult> {
  const seenGates = new Set<AdminAccountCancelForceGate>()
  let force = false
  let lastResponse: AdminAccountCancelAttempt | null = null

  for (
    let submission = 1;
    submission <= ADMIN_ACCOUNT_CANCEL_MAX_SUBMISSIONS;
    submission += 1
  ) {
    const response = await input.submit(force)
    lastResponse = response
    if (response.ok || response.data.requiresForce !== true) {
      return { kind: 'response', response, submissions: submission }
    }

    const gate = forceGateFor(response.data)
    if (!gate) {
      return {
        kind: 'blocked',
        reason: 'unknown_force_gate',
        response,
        submissions: submission,
      }
    }
    if (seenGates.has(gate)) {
      return {
        kind: 'blocked',
        reason: 'repeated_force_gate',
        response,
        submissions: submission,
      }
    }
    if (submission === ADMIN_ACCOUNT_CANCEL_MAX_SUBMISSIONS) {
      return {
        kind: 'blocked',
        reason: 'submission_limit',
        response,
        submissions: submission,
      }
    }

    seenGates.add(gate)
    const confirmed = gate === 'trade_guard'
      ? await input.confirmTradeGuard(response.data)
      : await input.confirmVendorAmbiguity(response.data)
    if (!confirmed) {
      return {
        kind: 'aborted',
        gate,
        response,
        submissions: submission,
      }
    }
    force = true
  }

  return {
    kind: 'blocked',
    reason: 'submission_limit',
    response: lastResponse!,
    submissions: ADMIN_ACCOUNT_CANCEL_MAX_SUBMISSIONS,
  }
}
