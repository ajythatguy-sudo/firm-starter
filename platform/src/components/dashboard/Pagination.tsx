'use client'

import { useEffect, useMemo, useState } from 'react'

export function usePagination<T>(items: T[], pageSize = 10, resetKey?: string | number | null) {
  const [page, setPage] = useState(1)
  const total = items.length
  const totalPages = Math.max(1, Math.ceil(total / pageSize))

  useEffect(() => {
    setPage(1)
  }, [total, resetKey, pageSize])

  useEffect(() => {
    if (page > totalPages) setPage(totalPages)
  }, [page, totalPages])

  const pageItems = useMemo(() => {
    const begin = (page - 1) * pageSize
    return items.slice(begin, begin + pageSize)
  }, [items, page, pageSize])

  const start = total === 0 ? 0 : (page - 1) * pageSize + 1
  const end = Math.min(page * pageSize, total)

  return { page, setPage, totalPages, total, start, end, pageItems, pageSize }
}

export interface PaginationProps {
  page: number
  totalPages: number
  total: number
  start: number
  end: number
  onPageChange: (page: number) => void

  itemLabel?: string
  className?: string
}

export default function Pagination({
  page,
  totalPages,
  total,
  start,
  end,
  onPageChange,
  itemLabel = 'items',
  className = '',
}: PaginationProps) {
  if (total === 0) return null

  const prevDisabled = page <= 1
  const nextDisabled = page >= totalPages

  const noun = total === 1 ? itemLabel.replace(/s$/, '') : itemLabel

  const btn =
    'inline-flex items-center gap-1 px-3 py-1.5 text-sm font-medium rounded-lg border transition-colors ' +
    'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 ' +
    'bg-white/60 dark:bg-slate-800/40 backdrop-blur ' +
    'hover:bg-[#DC143C] hover:text-white hover:border-[#DC143C] ' +
    'focus:outline-none focus-visible:ring-2 focus-visible:ring-[#DC143C] focus-visible:ring-offset-1 ' +
    'disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-white/60 dark:disabled:hover:bg-slate-800/40 ' +
    'disabled:hover:text-slate-700 dark:disabled:hover:text-slate-200 disabled:hover:border-slate-200 dark:disabled:hover:border-slate-700'

  return (
    <nav
      aria-label="Pagination"
      className={`mt-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 ${className}`}
    >
      <p className="text-xs text-slate-500 dark:text-slate-400" aria-live="polite">
        Showing <span className="font-semibold text-slate-700 dark:text-slate-200">{start}</span>
        {'-'}
        <span className="font-semibold text-slate-700 dark:text-slate-200">{end}</span> of{' '}
        <span className="font-semibold text-slate-700 dark:text-slate-200">{total}</span> {noun}
      </p>

      {totalPages > 1 && (
        <div className="flex items-center gap-2">
          <button
            type="button"
            className={btn}
            onClick={() => onPageChange(Math.max(1, page - 1))}
            disabled={prevDisabled}
            aria-label="Previous page"
          >
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
            </svg>
            Prev
          </button>

          <span
            className="px-2 text-sm font-medium text-slate-600 dark:text-slate-300 whitespace-nowrap tabular-nums"
            aria-current="page"
          >
            Page <span className="text-[#DC143C] font-semibold">{page}</span> of {totalPages}
          </span>

          <button
            type="button"
            className={btn}
            onClick={() => onPageChange(Math.min(totalPages, page + 1))}
            disabled={nextDisabled}
            aria-label="Next page"
          >
            Next
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
            </svg>
          </button>
        </div>
      )}
    </nav>
  )
}
