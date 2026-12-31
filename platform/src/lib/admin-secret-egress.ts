import { safeRithmicErrorSummary } from '@/lib/rithmic/evidence-safety'

const ADMIN_USER_SECRET_FIELDS = [
  'passwordHash',
  'volumetricaPassword',
  'rithmicPassword',
] as const

type AdminUserSecretField = (typeof ADMIN_USER_SECRET_FIELDS)[number]

export function redactAdminUserSecrets<T extends Record<string, unknown>>(
  user: T,
): Omit<T, AdminUserSecretField> {
  const safe = { ...user }
  for (const field of ADMIN_USER_SECRET_FIELDS) {
    delete safe[field]
  }
  return safe as Omit<T, AdminUserSecretField>
}

interface TradeseaDispatchSource {
  id: string
  opType: string
  accountId: string | null
  userId: string | null
  payloadJson?: unknown
  status: string
  createdAt: string
  submittedAt: string | null
  submittedFilename: string | null
  completedAt: string | null
  failedAt: string | null
  lastError: string | null
  attempts: number
}

export interface AdminTradeseaDispatchDto {
  id: string
  opType: string
  accountId: string | null
  userId: string | null
  status: string
  createdAt: string
  submittedAt: string | null
  submittedFilename: string | null
  completedAt: string | null
  failedAt: string | null
  lastError: string | null
  attempts: number
  externalUserId: string | null
  externalAccountId: string | null
}

function stringField(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

export function toAdminTradeseaDispatchDto(
  batch: TradeseaDispatchSource,
): AdminTradeseaDispatchDto {
  const payload =
    batch.payloadJson && typeof batch.payloadJson === 'object' && !Array.isArray(batch.payloadJson)
      ? batch.payloadJson as Record<string, unknown>
      : {}

  return {
    id: batch.id,
    opType: batch.opType,
    accountId: batch.accountId,
    userId: batch.userId,
    status: batch.status,
    createdAt: batch.createdAt,
    submittedAt: batch.submittedAt,
    submittedFilename: batch.submittedFilename,
    completedAt: batch.completedAt,
    failedAt: batch.failedAt,
    lastError: safeRithmicErrorSummary(batch.lastError),
    attempts: batch.attempts,
    externalUserId: stringField(payload.externalUserId),
    externalAccountId: stringField(payload.externalAccountId),
  }
}
