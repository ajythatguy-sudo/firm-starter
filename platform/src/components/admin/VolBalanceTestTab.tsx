'use client'

import { useState } from 'react'

interface Props {
  showToast: (type: 'success' | 'error', text: string) => void
}

interface VerifyResult {
  ok?: boolean
  phase?: string
  volAccountId?: string
  value?: number
  action?: number
  actionName?: string
  before?: number
  after?: number | null
  delta?: number | null
  updateSuccess?: boolean
  updateStatusCode?: number | null
  updateMessage?: string | null
  readStatusCode?: number | null
  readMessage?: string | null
  interpretation?: string
  error?: string
}

const ACTIONS = [
  { v: 0, label: '0 — Add (default / try first)' },
  { v: 4, label: '4 — Deposit (try if Add does not move balance)' },
  { v: 2, label: '2 — Set' },
  { v: 1, label: '1 — Subtract' },
  { v: 3, label: '3 — Withdraw' },
  { v: 5, label: '5 — InternalUpdate' },
]

export default function VolBalanceTestTab({ showToast }: Props) {
  const [volAccountId, setVolAccountId] = useState('')
  const [value, setValue] = useState('1')
  const [action, setAction] = useState(0)
  const [running, setRunning] = useState(false)
  const [result, setResult] = useState<VerifyResult | null>(null)

  async function run() {
    const id = volAccountId.trim()
    if (!id) { showToast('error', 'Enter a Volumetrica account id'); return }
    const v = Number(value)
    if (!Number.isFinite(v) || v <= 0 || v > 100) { showToast('error', 'Value must be 0 < v ≤ 100'); return }
    if (!window.confirm(`This moves REAL balance: ${ACTIONS.find(a => a.v === action)?.label.split(' ')[0]} $${v} on Volumetrica account ${id}. There is no idempotency key — each run re-applies. Continue?`)) return

    setRunning(true)
    setResult(null)
    try {
      const res = await fetch('/api/admin/volumetrica/verify-balance', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ volAccountId: id, value: v, action }),
      })
      const data: VerifyResult = await res.json().catch(() => ({}))
      if (!res.ok) {
        showToast('error', data.error || `Request failed (HTTP ${res.status})`)
        setResult(data)
        return
      }
      setResult(data)
      if (data.interpretation?.startsWith('✅')) showToast('success', 'Verified — see result below')
      else showToast('error', 'Did not cleanly verify — see result below')
    } catch (e: any) {
      showToast('error', e?.message || 'Request failed')
    } finally {
      setRunning(false)
    }
  }

  const verdictColor = (s?: string) =>
    s?.startsWith('✅') ? 'text-emerald-300 bg-emerald-500/10 border-emerald-500/30'
      : s?.startsWith('⚠️') ? 'text-amber-300 bg-amber-500/10 border-amber-500/30'
        : 'text-rose-300 bg-rose-500/10 border-rose-500/30'

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-semibold text-white">Vol Balance Test</h2>
        <p className="text-xs text-zinc-500 mt-0.5 max-w-2xl">
          Staging check for Volumetrica <span className="font-mono">/TradingAccount/UpdateBalance</span> — the write
          behind the real-money powerups (<span className="font-mono">balance_boost</span>,{' '}
          <span className="font-mono">profit_bonus</span>). Runs <span className="font-mono">read → apply once → read</span>{' '}
          server-side with the production key, and confirms (1) the key is authorized and (2) which action moves the
          tradeable balance — <span className="font-mono">0=Add</span> vs <span className="font-mono">4=Deposit</span> —
          before you flip the kill-switches on.
        </p>
      </div>

      <div className="text-[11px] text-rose-300 bg-rose-500/10 border border-rose-500/30 rounded-lg px-3 py-2 max-w-2xl">
        ⚠️ This moves <b>REAL balance</b> on a live Volumetrica account. There is <b>no idempotency key</b> — every run
        re-applies the amount. Use a <b>test account</b> only. Capped at $100/call; single attempt; audited.
      </div>

      <div className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl p-5 space-y-4 max-w-2xl">
        <div>
          <label className="block text-[11px] font-medium text-zinc-400 uppercase tracking-wider mb-1">
            Volumetrica account id
          </label>
          <input
            value={volAccountId}
            onChange={e => setVolAccountId(e.target.value)}
            placeholder="volumetrica_account_id (NOT our internal accounts.id)…"
            className="w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-sm text-white placeholder:text-zinc-500 focus:outline-none focus:border-red-500 font-mono"
          />
          <p className="text-[10px] text-zinc-500 mt-1">
            Grab it from the Accounts tab (the dxFeed/Volumetrica id), or the powerups holders table.
          </p>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="block text-[11px] font-medium text-zinc-400 uppercase tracking-wider mb-1">Value (USD, ≤ 100)</label>
            <input
              type="number" min="0.01" max="100" step="1"
              value={value}
              onChange={e => setValue(e.target.value)}
              className="w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-sm text-white focus:outline-none focus:border-red-500"
            />
          </div>
          <div>
            <label className="block text-[11px] font-medium text-zinc-400 uppercase tracking-wider mb-1">Action</label>
            <select
              value={action}
              onChange={e => setAction(Number(e.target.value))}
              className="w-full px-3 py-2 bg-zinc-800 border border-zinc-700 rounded-lg text-sm text-white focus:outline-none focus:border-red-500"
            >
              {ACTIONS.map(a => <option key={a.v} value={a.v}>{a.label}</option>)}
            </select>
          </div>
        </div>
        <button
          onClick={run}
          disabled={running}
          className="px-4 py-2 bg-red-600 hover:bg-red-500 disabled:opacity-50 disabled:cursor-not-allowed rounded-lg text-sm font-semibold text-white transition-colors"
        >
          {running ? 'Running…' : 'Run balance test'}
        </button>
      </div>

      {result && (
        <div className="bg-zinc-800/30 border border-zinc-700/50 rounded-xl p-5 space-y-3 max-w-2xl">
          <h3 className="text-sm font-semibold text-zinc-200 uppercase tracking-wider">Result</h3>
          {result.error && (
            <div className="text-[12px] text-rose-300 bg-rose-500/10 border border-rose-500/30 rounded-lg px-3 py-2">
              {result.error}
            </div>
          )}
          {result.interpretation && (
            <div className={`text-[12px] border rounded-lg px-3 py-2 ${verdictColor(result.interpretation)}`}>
              {result.interpretation}
            </div>
          )}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-sm">
            <Stat label="Before" value={fmt(result.before)} />
            <Stat label="After" value={result.after == null ? '—' : fmt(result.after)} />
            <Stat label="Delta" value={result.delta == null ? '—' : fmt(result.delta)} />
            <Stat label="Action" value={result.actionName ?? '—'} />
          </div>
          <div className="text-[11px] text-zinc-500 font-mono break-all">
            updateSuccess={String(result.updateSuccess)} · status={String(result.updateStatusCode ?? result.readStatusCode ?? '—')}
            {result.updateMessage ? ` · msg=${result.updateMessage}` : ''}
            {result.readMessage ? ` · readMsg=${result.readMessage}` : ''}
          </div>
        </div>
      )}
    </div>
  )
}

function fmt(n: number | null | undefined): string {
  if (typeof n !== 'number') return '—'
  return '$' + n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="bg-zinc-800/50 border border-zinc-700/50 rounded-lg px-3 py-2">
      <div className="text-[10px] text-zinc-500 uppercase tracking-wider">{label}</div>
      <div className="text-zinc-100 font-mono text-sm mt-0.5">{value}</div>
    </div>
  )
}
