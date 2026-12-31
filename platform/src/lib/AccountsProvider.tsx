'use client'

import {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  useRef,
} from 'react'

export interface AccountsResponse {
  accounts: any[]
  fundedAccountCount: number
  evalAccountCount: number
  maxFundedAccounts: number | null
  canAddMoreFunded: boolean
}

interface AccountsContextValue {

  accounts: any[]
  fundedAccountCount: number
  evalAccountCount: number
  maxFundedAccounts: number | null
  canAddMoreFunded: boolean

  isLoading: boolean

  error: string | null

  refresh: () => Promise<AccountsResponse | null>

  hasLoaded: boolean
}

const EMPTY: AccountsResponse = {
  accounts: [],
  fundedAccountCount: 0,
  evalAccountCount: 0,
  maxFundedAccounts: null,
  canAddMoreFunded: true,
}

let cachedResponse: AccountsResponse | null = null

let inFlight: Promise<AccountsResponse> | null = null

async function fetchAccountsDeduped(): Promise<AccountsResponse> {
  if (inFlight) return inFlight
  inFlight = (async () => {
    try {
      const res = await fetch('/api/accounts')
      if (!res.ok) {

        const err: any = new Error(`accounts fetch failed: ${res.status}`)
        err.status = res.status
        throw err
      }
      const data = await res.json()
      const normalized: AccountsResponse = {
        accounts: Array.isArray(data.accounts) ? data.accounts : [],
        fundedAccountCount: data.fundedAccountCount ?? 0,
        evalAccountCount: data.evalAccountCount ?? 0,
        maxFundedAccounts: data.maxFundedAccounts ?? null,
        canAddMoreFunded: data.canAddMoreFunded ?? true,
      }
      cachedResponse = normalized
      return normalized
    } finally {
      inFlight = null
    }
  })()
  return inFlight
}

const AccountsContext = createContext<AccountsContextValue | null>(null)

export function AccountsProvider({ children }: { children: React.ReactNode }) {

  const [response, setResponse] = useState<AccountsResponse>(
    () => cachedResponse ?? EMPTY,
  )
  const [isLoading, setIsLoading] = useState(() => cachedResponse === null)
  const [hasLoaded, setHasLoaded] = useState(() => cachedResponse !== null)
  const [error, setError] = useState<string | null>(null)
  const mounted = useRef(true)

  const load = useCallback(async (): Promise<AccountsResponse | null> => {
    try {
      const data = await fetchAccountsDeduped()
      if (mounted.current) {
        setResponse(data)
        setError(null)
        setHasLoaded(true)
      }
      return data
    } catch (e: any) {
      if (mounted.current) setError(e?.message || 'Failed to load accounts')
      return null
    } finally {
      if (mounted.current) setIsLoading(false)
    }
  }, [])

  useEffect(() => {
    mounted.current = true

    load()
    return () => {
      mounted.current = false
    }
  }, [load])

  const value: AccountsContextValue = {
    accounts: response.accounts,
    fundedAccountCount: response.fundedAccountCount,
    evalAccountCount: response.evalAccountCount,
    maxFundedAccounts: response.maxFundedAccounts,
    canAddMoreFunded: response.canAddMoreFunded,
    isLoading,
    error,
    refresh: load,
    hasLoaded,
  }

  return (
    <AccountsContext.Provider value={value}>
      {children}
    </AccountsContext.Provider>
  )
}

export function useAccounts(): AccountsContextValue {
  const ctx = useContext(AccountsContext)
  if (!ctx) {
    throw new Error('useAccounts must be used within an AccountsProvider')
  }
  return ctx
}
