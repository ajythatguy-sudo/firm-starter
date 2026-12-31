export function isUniqueViolation(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const err = error as { code?: unknown; message?: unknown }
  if (err.code === '23505') return true
  if (typeof err.message === 'string' && /duplicate key|unique constraint/i.test(err.message)) {
    return true
  }
  return false
}
