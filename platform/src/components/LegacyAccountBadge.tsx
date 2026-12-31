'use client'

import { isLegacyAccount, type TierBasisAccount } from '@/lib/accountRules'

export const LEGACY_EXPLAINER =
  'Legacy account — keeps the 80/20 split and 100% profit requests it was funded under. Standard per-size payout caps apply.'

export default function LegacyAccountBadge({
  account,
  explainer = true,
  className,
}: {
  account: TierBasisAccount | null | undefined
  explainer?: boolean
  className?: string
}) {
  if (!account || !isLegacyAccount(account)) return null

  return (
    <span className={`inline-flex flex-col gap-1 ${className ?? ''}`}>
      <span
        className="inline-flex items-center gap-1.5 self-start rounded-full border border-[#DC143C]/40 bg-[#DC143C]/10 px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wide text-[#DC143C] dark:border-[#DC143C]/50 dark:bg-[#DC143C]/15 dark:text-rose-300"
        title={LEGACY_EXPLAINER}
      >
        <span className="h-1.5 w-1.5 rounded-full bg-[#DC143C]" />
        Legacy account
      </span>
      {explainer && (
        <span className="text-[11px] leading-snug text-amber-700 dark:text-amber-400">
          {LEGACY_EXPLAINER}
        </span>
      )}
    </span>
  )
}
