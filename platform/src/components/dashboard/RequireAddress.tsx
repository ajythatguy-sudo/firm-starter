'use client'

import { useState } from 'react'
import AddressRequiredBanner, {
  isAddressIncomplete,
  type AddressFields,
} from '@/components/dashboard/AddressRequiredBanner'

interface Props {
  user: AddressFields | null
  onReady: () => void
  onAddressSaved?: () => void
  children: (onClick: () => void, isReady: boolean) => React.ReactNode
}

export default function RequireAddress({
  user,
  onReady,
  onAddressSaved,
  children,
}: Props) {
  const [modalOpen, setModalOpen] = useState(false)
  const isReady = !!user && !isAddressIncomplete(user)

  const handleClick = () => {
    if (isReady) {
      onReady()
    } else {
      setModalOpen(true)
    }
  }

  return (
    <>
      {children(handleClick, isReady)}
      {modalOpen && user && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 overflow-y-auto"
          onClick={() => setModalOpen(false)}
        >
          <div
            className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl max-w-xl w-full my-auto"
            onClick={e => e.stopPropagation()}
          >
            <div className="px-5 sm:px-6 py-4 border-b border-slate-200 dark:border-slate-700 flex items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                  We need your address first
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Required for brokerage account setup. Takes about 30 seconds.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                aria-label="Close"
                className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 transition-colors"
              >
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
            <div className="px-5 sm:px-6 py-4 max-h-[75vh] overflow-y-auto">
              <AddressRequiredBanner
                user={user}
                autoOpen
                onSaved={() => {
                  setModalOpen(false)
                  onAddressSaved?.()

                  setTimeout(() => onReady(), 0)
                }}
              />
            </div>
          </div>
        </div>
      )}
    </>
  )
}
