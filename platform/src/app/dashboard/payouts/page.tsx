'use client'

import { useEffect } from 'react'

export default function PayoutsRedirect() {
  useEffect(() => {
    const existing = window.location.search.replace(/^\?/, '')
    const merged = existing ? `tab=payouts&${existing}` : 'tab=payouts'
    window.location.replace(`/dashboard?${merged}`)
  }, [])

  return (
    <div
      style={{
        minHeight: '100vh',
        background: '#08070a',
        color: '#a9a7b0',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        fontSize: 14,
      }}
    >
      Loading your payouts...
    </div>
  )
}
