import 'server-only'

import {
  type ExactAdminAccountPowerupMutationInput,
  type ExactAdminAccountPowerupMutationResult,
  ensureSchemaStrict,
  getAccountByIdStrict,
  mutateExactAdminAccountPowerupStrict as mutateExactInDatabase,
} from '@/lib/db'
import {
  resolveStoredAccountProvider,
} from '@/lib/account-provider-attribution'
import {
  getTradeseaReleaseDecision,
  TRADESEA_INTERNAL_ACTION_DISABLED,
  type TradeseaReleaseDecisionReason,
} from '@/lib/tradesea-release-policy'

export interface AdminAccountPowerupMutationRequest {
  operation: 'grant' | 'revoke'
  accountId: string
  powerupType: string
  adminId: string
  adminEmail: string
  reason: string
  powerupLabel: string | null
  ruleKey: string | null
  noOp?: boolean
}

type AdminAccountPowerupMutationFailure = {
  ok: false
  status: 404 | 409 | 503
  body: {
    error: string
    code?: string
    provider?: string
    reason?: TradeseaReleaseDecisionReason
  }
}

type AdminAccountPowerupMutationSuccess = {
  ok: true
  result: ExactAdminAccountPowerupMutationResult
}

export type AdminAccountPowerupMutationOutcome =
  | AdminAccountPowerupMutationFailure
  | AdminAccountPowerupMutationSuccess

function nullable(value: string | null | undefined): string | null {
  return value ?? null
}

export async function mutateAdminAccountPowerupExact(
  input: AdminAccountPowerupMutationRequest,
): Promise<AdminAccountPowerupMutationOutcome> {
  const account = await getAccountByIdStrict(input.accountId)
  if (!account) {
    return {
      ok: false,
      status: 404,
      body: { error: `Account ${input.accountId} not found` },
    }
  }

  const resolution = resolveStoredAccountProvider(account)
  if (resolution.kind === 'invalid') {
    return {
      ok: false,
      status: 409,
      body: {
        error:
          'Admin power-up mutation refused because the account provider attribution is invalid',
        code: 'account_provider_attribution_invalid',
      },
    }
  }

  if (resolution.provider === 'tradesea') {
    const decision = getTradeseaReleaseDecision('admin_expansive_write')
    if (!decision.allowed) {
      return {
        ok: false,
        status: 503,
        body: {
          ...TRADESEA_INTERNAL_ACTION_DISABLED,
          provider: 'tradesea',
          reason: decision.reason,
        },
      }
    }
  }

  await ensureSchemaStrict()

  const exactInput: ExactAdminAccountPowerupMutationInput = {
    ...input,
    expectedUserId: account.userId,
    expectedProvider: nullable(account.provider),
    expectedVolumetricaAccountId:
      nullable(account.volumetricaAccountId),
    expectedExternalAccountId: nullable(account.externalAccountId),
    expectedExternalUserId: nullable(account.externalUserId),
    resolvedProvider: resolution.provider,
  }
  const result = await mutateExactInDatabase(exactInput)
  if (!result) {
    return {
      ok: false,
      status: 409,
      body: {
        error:
          'Account identity changed after provider admission; refresh and retry',
        code: 'account_provider_attribution_changed',
      },
    }
  }

  return { ok: true, result }
}
