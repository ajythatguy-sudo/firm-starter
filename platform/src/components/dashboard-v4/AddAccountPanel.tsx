'use client'

import { Suspense, useEffect, useRef } from 'react'
import CheckoutV4 from '@/components/checkout-v4/CheckoutV4'
import { SALES_DISABLED } from '@/lib/sales-shutdown'

export default function AddAccountPanel({
  open,
  onClose,
}: {
  open: boolean
  onClose: () => void
}) {
  const cardRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!open) return
    closeRef.current?.focus()

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose()
        return
      }
      if (e.key === 'Tab' && cardRef.current) {
        const focusables = cardRef.current.querySelectorAll<HTMLElement>(
          'button, [href], select, input, [tabindex]:not([tabindex="-1"])',
        )
        if (focusables.length === 0) return
        const first = focusables[0]
        const last = focusables[focusables.length - 1]
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault()
          last.focus()
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault()
          first.focus()
        }
      }
    }
    document.addEventListener('keydown', onKey)

    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.removeEventListener('keydown', onKey)
      document.body.style.overflow = prevOverflow
    }
  }, [open, onClose])

  if (!open) return null

  return (
    <div
      className="pf-modal-root pf-modal-root--checkout"
      role="dialog"
      aria-modal="true"
      aria-label="Add a trading account"
    >
      <div className="pf-modal__scrim" onClick={onClose} />
      <div className="pf-modal pf-modal--checkout" ref={cardRef}>
        <div className="pf-modal__head pf-modal__head--checkout">
          <div>
            <div className="pf-v4__eyebrow">
              {SALES_DISABLED ? 'Account purchases' : 'New account'}
            </div>
            <h2 className="pf-modal__title">
              {SALES_DISABLED ? 'Purchases Closed' : 'Add a Trading Account'}
            </h2>
            <p className="pf-modal__sub">
              {SALES_DISABLED
                ? 'Purchases are disabled in this environment.'
                : 'Configure your account below, then continue to secure payment. Same checkout, right inside your dashboard.'}
            </p>
          </div>
          <button
            ref={closeRef}
            className="pf-modal__close"
            type="button"
            aria-label="Close"
            onClick={onClose}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        {
 }
        <div className="pf-modal__body pf-modal__body--checkout">
          {SALES_DISABLED ? (
            <div className="mx-auto max-w-xl px-5 py-16 text-center">
              <p className="text-xl font-bold text-slate-900 dark:text-white">
                New Purchases Unavailable
              </p>
              <p className="mt-3 text-sm leading-6 text-slate-600 dark:text-slate-300">
                Existing accounts remain available in your dashboard. No payment can be submitted here.
              </p>
              <button type="button" onClick={onClose} className="pf-btn pf-btn--primary mt-6">
                Return to Dashboard
              </button>
            </div>
          ) : (
            <Suspense fallback={null}>
              <CheckoutV4 embedded />
            </Suspense>
          )}
        </div>
      </div>
    </div>
  )
}
