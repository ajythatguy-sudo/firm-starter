'use client'

import { useEffect } from 'react'

export default function AccountsRedirect() {
  useEffect(() => {
    const existing = window.location.search.replace(/^\?/, '')
    const merged = existing ? `tab=accounts&${existing}` : 'tab=accounts'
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
      Loading your accounts...
    </div>
  )
}
