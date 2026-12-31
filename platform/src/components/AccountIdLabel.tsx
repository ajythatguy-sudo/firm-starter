'use client'

import { useState } from 'react'

export default function AccountIdLabel({
  header,
  accountId,
  size,
  compact,
  className,
}: {
  header?: string | null
  accountId?: string | null

  size?: string | null
  compact?: boolean
  className?: string
}) {
  const [copied, setCopied] = useState(false)
  const id = accountId || ''
  const display = header || (id ? id.slice(0, 8) + '…' : '—')

  const handleCopy = async (e: React.MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    if (!id) return
    try {
      await navigator.clipboard.writeText(id)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {

    }
  }

  if (compact) {
    return (
      <span className={className}>
        <span className="font-semibold text-[#DC143C]">{display}</span>
        {size && <span className="text-slate-500"> · {size}</span>}
        {id && <span className="text-slate-400 font-mono text-[10px] ml-1">· {id.slice(0, 8)}…</span>}
      </span>
    )
  }

  return (
    <div className={`flex flex-col gap-0.5 ${className ?? ''}`}>
      <div className="flex items-center gap-2 flex-wrap">
        <span className="font-bold text-[#DC143C] text-base sm:text-lg tracking-wide">{display}</span>
        {size && <span className="text-xs text-slate-500 uppercase tracking-wider">{size}</span>}
      </div>
      {id && (
        <div className="flex items-center gap-2 text-[11px] text-slate-500">
          <span className="font-mono break-all">{id}</span>
          <button
            type="button"
            onClick={handleCopy}
            className="flex-shrink-0 px-3 py-1.5 min-h-[32px] min-w-[60px] rounded bg-slate-100 hover:bg-slate-200 active:bg-slate-300 text-slate-700 text-xs font-medium transition-colors"
            aria-label="Copy account ID"
          >
            {copied ? 'Copied' : 'Copy'}
          </button>
        </div>
      )}
    </div>
  )
}
