import { BRAND } from '@/config/brand'

export default function LegalEntityFooter() {
  return (
    <div className="mt-10 pt-6 border-t border-slate-200 dark:border-slate-700 text-xs text-slate-500 dark:text-slate-400 space-y-1">
      <p className="font-semibold text-slate-700 dark:text-slate-300">{BRAND.name} · {BRAND.entity}</p>
      {BRAND.address && <p>{BRAND.address}</p>}
      <p><a href={`mailto:${BRAND.support}`} className="text-red-600 hover:underline">{BRAND.support}</a></p>
    </div>
  )
}
