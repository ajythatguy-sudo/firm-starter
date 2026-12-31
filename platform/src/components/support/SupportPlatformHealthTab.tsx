'use client'

import { useCallback, useEffect, useState } from 'react'
import { Card, SectionTitle, Badge, Button, Spinner, ErrorNote } from './SupportUI'

type FeedStatus = 'healthy' | 'degraded' | 'down' | 'idle_market_closed' | 'no_data' | 'unknown'

interface FeedReport {
  key: string
  label: string
  measures: string
  status: FeedStatus
  lastDataAt: string | null
  staleMs: number | null
  problemSince: string | null
  detail: string
}

interface HealthPayload {
  checkedAt: string
  marketOpen: boolean
  marketNote: string
  overall: FeedStatus
  feeds: FeedReport[]
  provisioning: { available: boolean; stuckPending: number; failed24h: number }
}

const STATUS_TONE: Record<FeedStatus, 'success' | 'warning' | 'error' | 'neutral' | 'info'> = {
  healthy: 'success',
  degraded: 'warning',
  down: 'error',
  idle_market_closed: 'neutral',
  no_data: 'info',
  unknown: 'warning',
}

const STATUS_LABEL: Record<FeedStatus, string> = {
  healthy: 'Healthy',
  degraded: 'Degraded',
  down: 'Down',
  idle_market_closed: 'Idle — market closed',
  no_data: 'No data',
  unknown: 'Unknown',
}

function fmtWhen(iso: string | null): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return d.toLocaleString('en-US', { timeZone: 'America/Chicago', dateStyle: 'medium', timeStyle: 'short' }) + ' CT'
}

export default function SupportPlatformHealthTab({
  showToast,
}: {
  showToast: (type: 'success' | 'error', text: string) => void
}) {
  const [data, setData] = useState<HealthPayload | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const res = await fetch('/api/support/platform-health', { cache: 'no-store' })
      const body = await res.json()
      if (!res.ok) throw new Error(body?.error || 'Health check failed')
      setData(body)
    } catch (err: any) {
      setError(err?.message || 'Health check failed')
      showToast('error', err?.message || 'Health check failed')
    } finally {
      setLoading(false)
    }
  }, [showToast])

  useEffect(() => { load() }, [load])

  return (
    <div className="grid gap-5">
      <Card>
        <div className="flex items-start justify-between gap-4 flex-wrap">
          <div>
            <SectionTitle>Platform health</SectionTitle>
            {data && (
              <div className="flex items-center gap-2 flex-wrap">
                <Badge tone={STATUS_TONE[data.overall]}>{STATUS_LABEL[data.overall]}</Badge>
                <span className="text-[11px] text-zinc-500">
                  checked {fmtWhen(data.checkedAt)}
                </span>
              </div>
            )}
          </div>
          <Button onClick={load} disabled={loading}>{loading ? 'Checking…' : 'Refresh'}</Button>
        </div>

        {data && (
          <div className={`mt-4 rounded-lg px-4 py-3 text-xs border ${
            data.marketOpen
              ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-200'
              : 'bg-zinc-800/60 border-zinc-700/60 text-zinc-300'
          }`}>
            <strong>{data.marketOpen ? 'Market open.' : 'Market closed.'}</strong>{' '}
            {data.marketNote}
            {!data.marketOpen && ' A quiet trade feed right now is normal and is not reported as an outage.'}
          </div>
        )}
      </Card>

      {error && <ErrorNote>{error}</ErrorNote>}

      {loading && !data && <Card><div className="flex justify-center py-8"><Spinner /></div></Card>}

      {data && (
        <>
          <Card>
            <SectionTitle>Feeds</SectionTitle>
            <div className="grid gap-3">
              {data.feeds.map(f => (
                <div
                  key={f.key}
                  className={`border rounded-lg p-4 ${
                    f.status === 'down'
                      ? 'border-red-500/40 bg-red-500/5'
                      : f.status === 'degraded' || f.status === 'unknown'
                        ? 'border-amber-500/30 bg-amber-500/5'
                        : 'border-zinc-700/60'
                  }`}
                >
                  <div className="flex items-center justify-between gap-3 flex-wrap">
                    <span className="text-sm font-semibold text-zinc-100">{f.label}</span>
                    <Badge tone={STATUS_TONE[f.status]}>{STATUS_LABEL[f.status]}</Badge>
                  </div>
                  <p className="text-xs text-zinc-300 mt-2 leading-relaxed">{f.detail}</p>
                  <div className="grid gap-x-6 gap-y-1 mt-3 sm:grid-cols-2">
                    <div className="text-[11px] text-zinc-500">
                      Last data: <span className="text-zinc-300">{fmtWhen(f.lastDataAt)}</span>
                    </div>
                    {

 }
                    {f.problemSince && (
                      <div className="text-[11px] text-zinc-500">
                        Issue since: <span className="text-amber-300">{fmtWhen(f.problemSince)}</span>
                      </div>
                    )}
                  </div>
                  <p className="text-[10px] text-zinc-600 mt-2">{f.measures}</p>
                </div>
              ))}
            </div>
          </Card>

          <Card>
            <SectionTitle>Provisioning queue</SectionTitle>
            {!data.provisioning.available ? (
              <p className="text-xs text-amber-300/80">Could not read the provisioning queue.</p>
            ) : (
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="border border-zinc-700/60 rounded-lg p-4">
                  <div className={`text-2xl font-semibold ${data.provisioning.stuckPending > 0 ? 'text-amber-300' : 'text-zinc-100'}`}>
                    {data.provisioning.stuckPending}
                  </div>
                  <div className="text-[11px] text-zinc-500 mt-1">
                    Accounts pending for more than 30 minutes. A non-zero number here is usually the
                    real cause of a “my account never showed up” ticket.
                  </div>
                </div>
                <div className="border border-zinc-700/60 rounded-lg p-4">
                  <div className={`text-2xl font-semibold ${data.provisioning.failed24h > 0 ? 'text-red-300' : 'text-zinc-100'}`}>
                    {data.provisioning.failed24h}
                  </div>
                  <div className="text-[11px] text-zinc-500 mt-1">
                    Provisioning failures in the last 24 hours.
                  </div>
                </div>
              </div>
            )}
          </Card>

          <p className="text-[11px] text-zinc-600">
            This board reads our own ingest tables and consumer heartbeats — it is not a vendor status
            page. A vendor can be up while our pipe from it is broken, and this is the side that shows
            that. Escalate anything red rather than acting from this tab.
          </p>
        </>
      )}
    </div>
  )
}
