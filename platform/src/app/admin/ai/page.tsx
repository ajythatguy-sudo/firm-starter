'use client'

import { useEffect, useState } from 'react'

type Tab = 'overview' | 'conversations' | 'bugs' | 'proposals' | 'log' | 'runbook' | 'timeline'

interface Summary {
  spend: { todayCents: number; reservedCents: number; capCents: number; remainingCents: number }
  last24h: { classifierRuns: number; fixProposals: number; deploys: number }
  queue: { openBugs: number; pendingProposals: number }
  canary: { healthy: boolean; ageSeconds: number | null; lastPingAt: string | null; consecutiveFailures: number }
}

export default function AICenterPage() {
  const [tab, setTab] = useState<Tab>('overview')
  const [summary, setSummary] = useState<Summary | null>(null)

  useEffect(() => {
    fetch('/api/admin/ai/summary').then(r => r.json()).then(setSummary).catch(() => {})
  }, [])

  return (
    <div className="min-h-screen bg-slate-50 p-6">
      <div className="max-w-7xl mx-auto">
        <header className="mb-6">
          <h1 className="text-3xl font-black text-slate-900">AI Center</h1>
          <p className="text-slate-500 text-sm mt-1">
            Classifier conversations, bug reports, fix proposals, and the audit log.
          </p>
        </header>

        {summary && <SummaryTiles summary={summary} />}

        <div className="flex gap-1 mt-6 border-b border-slate-200">
          <TabButton current={tab} onClick={setTab} value="overview">Overview</TabButton>
          <TabButton current={tab} onClick={setTab} value="conversations">Conversations</TabButton>
          <TabButton current={tab} onClick={setTab} value="bugs">Bug Reports</TabButton>
          <TabButton current={tab} onClick={setTab} value="proposals">Fix Proposals</TabButton>
          <TabButton current={tab} onClick={setTab} value="log">Actions Log</TabButton>
          <TabButton current={tab} onClick={setTab} value="runbook">Runbook Tester</TabButton>
          <TabButton current={tab} onClick={setTab} value="timeline">User Timeline</TabButton>
        </div>

        <div className="mt-6">
          {tab === 'overview' && <OverviewTab />}
          {tab === 'conversations' && <ConversationsTab />}
          {tab === 'bugs' && <BugsTab />}
          {tab === 'proposals' && <ProposalsTab />}
          {tab === 'log' && <LogTab />}
          {tab === 'runbook' && <RunbookTab />}
          {tab === 'timeline' && <TimelineTab />}
        </div>
      </div>
    </div>
  )
}

function SummaryTiles({ summary }: { summary: Summary }) {
  const spendDollars = (summary.spend.todayCents / 100).toFixed(2)
  const capDollars = (summary.spend.capCents / 100).toFixed(0)
  const spendPercent = summary.spend.capCents > 0
    ? Math.round((summary.spend.todayCents / summary.spend.capCents) * 100)
    : 0

  return (
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
      <Tile
        label="Spend today"
        value={`$${spendDollars}`}
        sublabel={`${spendPercent}% of $${capDollars} cap`}
        accent={spendPercent > 80 ? 'amber' : spendPercent > 95 ? 'red' : 'slate'}
      />
      <Tile
        label="Last 24h"
        value={`${summary.last24h.classifierRuns}`}
        sublabel={`classifier · ${summary.last24h.fixProposals} drafted · ${summary.last24h.deploys} deployed`}
      />
      <Tile
        label="Queue"
        value={`${summary.queue.openBugs} bugs · ${summary.queue.pendingProposals} pending`}
        sublabel="Open bugs / pending fix proposals"
        accent={summary.queue.pendingProposals > 5 ? 'amber' : 'slate'}
      />
      <Tile
        label="Bot canary"
        value={summary.canary.healthy ? '✅ healthy' : '🚨 unhealthy'}
        sublabel={
          summary.canary.lastPingAt
            ? `last ping ${formatAge(summary.canary.ageSeconds)}`
            : 'never pinged'
        }
        accent={summary.canary.healthy ? 'emerald' : 'red'}
      />
    </div>
  )
}

function Tile({
  label, value, sublabel, accent = 'slate',
}: {
  label: string; value: string; sublabel?: string; accent?: 'slate' | 'emerald' | 'amber' | 'red'
}) {
  const valueClass =
    accent === 'emerald' ? 'text-emerald-600' :
    accent === 'amber'   ? 'text-amber-600' :
    accent === 'red'     ? 'text-red-600' :
    'text-slate-900'
  return (
    <div className="bg-white rounded-2xl border border-slate-100 shadow-sm px-4 py-3">
      <div className="text-[11px] uppercase tracking-wider text-slate-500 font-semibold">{label}</div>
      <div className={`mt-1 font-mono text-base font-bold tabular-nums ${valueClass}`}>{value}</div>
      {sublabel && <div className="text-[11px] text-slate-400 mt-0.5">{sublabel}</div>}
    </div>
  )
}

function TabButton({
  current, onClick, value, children,
}: {
  current: Tab; onClick: (t: Tab) => void; value: Tab; children: React.ReactNode
}) {
  const active = current === value
  return (
    <button
      onClick={() => onClick(value)}
      className={`px-4 py-2 text-sm font-medium transition-colors ${
        active
          ? 'text-slate-900 border-b-2 border-red-500'
          : 'text-slate-500 hover:text-slate-700 border-b-2 border-transparent'
      }`}
    >
      {children}
    </button>
  )
}

function OverviewTab() {
  return (
    <div className="bg-white rounded-2xl border border-slate-100 shadow-sm p-6 space-y-3 text-sm text-slate-700">
      <h2 className="text-lg font-bold text-slate-900">What this surface is for</h2>
      <p>
        The AI Center is the human-in-the-loop window onto the auto-fix pipeline. Every
        Anthropic call, every classifier match, every PR opened by the bot, every admin
        approval — they all leave an audit row. This page reads those rows.
      </p>
      <p>
        <strong>Tabs:</strong>
      </p>
      <ul className="list-disc list-inside space-y-1">
        <li><strong>Conversations</strong> — what the classifier saw and how it routed it.</li>
        <li><strong>Bug Reports</strong> — open user-reported bugs across Discord / chat / email.</li>
        <li><strong>Fix Proposals</strong> — every draft PR the bot has opened, with status + diff preview.</li>
        <li><strong>Actions Log</strong> — full claude_events firehose, paginated.</li>
        <li><strong>Runbook Tester</strong> — paste an error message, see if the known-fixes YAML matches it.</li>
      </ul>
      <p>
        Off-switches live in <code>config/bot/bot-policy.yaml</code> — see <code>auto_fix_enabled</code>{' '}
        and <code>auto_merge_after_approval</code>. Nothing on this page can break the live pipeline; this
        is read-only observability.
      </p>
    </div>
  )
}

function ConversationsTab() {
  const [items, setItems] = useState<any[]>([])
  const [surface, setSurface] = useState<string>('')
  useEffect(() => {
    const q = surface ? `?surface=${surface}` : ''
    fetch(`/api/admin/ai/conversations${q}`).then(r => r.json()).then(d => setItems(d.conversations ?? []))
  }, [surface])
  return (
    <div className="bg-white rounded-2xl border border-slate-100 shadow-sm overflow-hidden">
      <div className="px-4 py-3 border-b border-slate-100 flex items-center gap-3">
        <select value={surface} onChange={e => setSurface(e.target.value)} className="text-sm bg-slate-50 border border-slate-200 rounded px-2 py-1">
          <option value="">All surfaces</option>
          <option value="discord">Discord</option>
          <option value="chat">Dashboard chat</option>
          <option value="email">Email</option>
        </select>
        <span className="text-xs text-slate-500">{items.length} events</span>
      </div>
      <table className="w-full text-sm">
        <thead className="bg-slate-50 text-xs text-slate-500 uppercase">
          <tr>
            <th className="text-left px-3 py-2 font-semibold">When</th>
            <th className="text-left px-3 py-2 font-semibold">Type</th>
            <th className="text-left px-3 py-2 font-semibold">Surface</th>
            <th className="text-left px-3 py-2 font-semibold">Detail</th>
            <th className="text-right px-3 py-2 font-semibold">Cost</th>
          </tr>
        </thead>
        <tbody>
          {items.map(ev => (
            <tr key={ev.id} className="border-t border-slate-100 hover:bg-slate-50/50">
              <td className="px-3 py-2 text-xs text-slate-500 font-mono">{formatTime(ev.createdAt)}</td>
              <td className="px-3 py-2"><EventBadge type={ev.type} /></td>
              <td className="px-3 py-2 text-xs">{ev.surface || '—'}</td>
              <td className="px-3 py-2 text-xs font-mono text-slate-700 truncate max-w-md">
                {summarizeData(ev.data)}
              </td>
              <td className="px-3 py-2 text-right text-xs font-mono">{ev.costCents != null ? `$${(ev.costCents/100).toFixed(3)}` : '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {items.length === 0 && <div className="p-6 text-center text-slate-500 text-sm">No conversations yet.</div>}
    </div>
  )
}

function BugsTab() {
  const [items, setItems] = useState<any[]>([])
  const [status, setStatus] = useState<string>('open')
  useEffect(() => {
    fetch(`/api/admin/ai/bug-reports?status=${status}`).then(r => r.json()).then(d => setItems(d.bugReports ?? []))
  }, [status])
  return (
    <div className="bg-white rounded-2xl border border-slate-100 shadow-sm overflow-hidden">
      <div className="px-4 py-3 border-b border-slate-100 flex items-center gap-3">
        <select value={status} onChange={e => setStatus(e.target.value)} className="text-sm bg-slate-50 border border-slate-200 rounded px-2 py-1">
          <option value="open">Open</option>
          <option value="closed">Closed</option>
          <option value="all">All</option>
        </select>
        <span className="text-xs text-slate-500">{items.length} reports</span>
      </div>
      <div className="divide-y divide-slate-100">
        {items.map(b => (
          <div key={b.id} className="p-4">
            <div className="flex items-center gap-2 mb-1">
              <span className="text-xs font-mono text-slate-400">#{b.id}</span>
              <span className={`text-xs px-2 py-0.5 rounded font-semibold ${
                b.surface === 'discord' ? 'bg-indigo-100 text-indigo-700' :
                b.surface === 'email' ? 'bg-blue-100 text-blue-700' :
                'bg-emerald-100 text-emerald-700'
              }`}>{b.surface}</span>
              <span className="text-xs px-2 py-0.5 rounded bg-slate-100 text-slate-700 font-semibold">{b.status}</span>
              <span className="text-xs text-slate-400 ml-auto">{formatTime(b.createdAt)}</span>
            </div>
            <div className="text-sm text-slate-700 whitespace-pre-wrap">{b.symptomDescription}</div>
            {b.linkedError && (
              <div className="mt-2 text-xs bg-amber-50 border border-amber-200 rounded p-2 font-mono">
                Linked: <strong>{b.linkedError.errorClass}</strong> in <code>{b.linkedError.filePath}</code>
                {' · '}{b.linkedError.activeProposals} active proposal{b.linkedError.activeProposals === 1 ? '' : 's'}
                {' · '}seen {b.linkedError.count}×
              </div>
            )}
          </div>
        ))}
      </div>
      {items.length === 0 && <div className="p-6 text-center text-slate-500 text-sm">No bug reports.</div>}
    </div>
  )
}

function ProposalsTab() {
  const [items, setItems] = useState<any[]>([])
  const [status, setStatus] = useState<string>('all')
  useEffect(() => {
    fetch(`/api/admin/ai/fix-proposals?status=${status}`).then(r => r.json()).then(d => setItems(d.proposals ?? []))
  }, [status])
  return (
    <div className="bg-white rounded-2xl border border-slate-100 shadow-sm overflow-hidden">
      <div className="px-4 py-3 border-b border-slate-100 flex items-center gap-3">
        <select value={status} onChange={e => setStatus(e.target.value)} className="text-sm bg-slate-50 border border-slate-200 rounded px-2 py-1">
          <option value="all">All</option>
          <option value="pending">Pending</option>
          <option value="approved">Approved</option>
          <option value="merged">Merged</option>
          <option value="deployed">Deployed</option>
          <option value="rejected">Rejected</option>
          <option value="ci_failed">CI failed</option>
          <option value="ci_timeout">CI timeout</option>
          <option value="merge_failed">Merge failed</option>
          <option value="expired">Expired</option>
        </select>
        <span className="text-xs text-slate-500">{items.length} proposals</span>
      </div>
      <div className="divide-y divide-slate-100">
        {items.map(p => (
          <details key={p.id} className="group">
            <summary className="cursor-pointer p-4 hover:bg-slate-50/70 list-none">
              <div className="flex items-center gap-2 mb-1">
                <span className="text-xs font-mono text-slate-400">#{p.id}</span>
                <RiskBadge level={p.riskLevel} />
                <StatusBadge status={p.status} />
                <span className="text-xs text-slate-700">{p.error?.class ?? 'unknown'}</span>
                <code className="text-xs text-slate-500 ml-2">{p.targetFile}</code>
                <span className="text-xs text-slate-400 ml-auto">${Number(p.costUsd).toFixed(2)} · iter {p.iteration} · {formatTime(p.createdAt)}</span>
              </div>
              <div className="text-sm text-slate-700 truncate">{p.error?.message}</div>
              {p.approvalsReceived > 0 && (
                <div className="text-xs text-emerald-600 mt-1">✓ {p.approvalsReceived} approval{p.approvalsReceived === 1 ? '' : 's'}</div>
              )}
            </summary>
            <div className="px-4 pb-4 space-y-2">
              {p.prUrl && <a href={p.prUrl} target="_blank" rel="noreferrer" className="text-xs text-blue-600 hover:underline">View PR #{p.prNumber}</a>}
              {p.previousFailureReason && <div className="text-xs text-red-600">Previous failure: {p.previousFailureReason}</div>}
              <pre className="text-xs bg-slate-900 text-slate-100 p-3 rounded overflow-x-auto">{p.diffPreview}</pre>
              {p.diffFullLength > 8000 && <div className="text-xs text-slate-400">…truncated to 8000 chars (full diff: {p.diffFullLength})</div>}
            </div>
          </details>
        ))}
      </div>
      {items.length === 0 && <div className="p-6 text-center text-slate-500 text-sm">No proposals.</div>}
    </div>
  )
}

function LogTab() {
  const [items, setItems] = useState<any[]>([])
  const [type, setType] = useState<string>('')
  useEffect(() => {
    const q = type ? `?type=${type}` : ''
    fetch(`/api/admin/ai/actions-log${q}`).then(r => r.json()).then(d => setItems(d.events ?? []))
  }, [type])
  return (
    <div className="bg-white rounded-2xl border border-slate-100 shadow-sm overflow-hidden">
      <div className="px-4 py-3 border-b border-slate-100 flex items-center gap-3">
        <select value={type} onChange={e => setType(e.target.value)} className="text-sm bg-slate-50 border border-slate-200 rounded px-2 py-1">
          <option value="">All types</option>
          <option value="classifier_run">classifier_run</option>
          <option value="safety_filter_run">safety_filter_run</option>
          <option value="bug_intake">bug_intake</option>
          <option value="fix_proposal_drafted">fix_proposal_drafted</option>
          <option value="fix_proposal_rejected">fix_proposal_rejected</option>
          <option value="admin_dm_posted">admin_dm_posted</option>
          <option value="admin_approved">admin_approved</option>
          <option value="admin_rejected">admin_rejected</option>
          <option value="pr_merged">pr_merged</option>
          <option value="deploy_succeeded">deploy_succeeded</option>
          <option value="verify_loop_sent">verify_loop_sent</option>
          <option value="verify_loop_replied">verify_loop_replied</option>
          <option value="cap_blocked">cap_blocked</option>
          <option value="cooldown_blocked">cooldown_blocked</option>
          <option value="bot_canary">bot_canary</option>
        </select>
        <span className="text-xs text-slate-500">{items.length} events</span>
      </div>
      <table className="w-full text-sm">
        <thead className="bg-slate-50 text-xs text-slate-500 uppercase">
          <tr>
            <th className="text-left px-3 py-2 font-semibold">When</th>
            <th className="text-left px-3 py-2 font-semibold">Type</th>
            <th className="text-left px-3 py-2 font-semibold">Surface</th>
            <th className="text-left px-3 py-2 font-semibold">Detail</th>
            <th className="text-right px-3 py-2 font-semibold">$</th>
          </tr>
        </thead>
        <tbody>
          {items.map(ev => (
            <tr key={ev.id} className="border-t border-slate-100 hover:bg-slate-50/50">
              <td className="px-3 py-2 text-xs text-slate-500 font-mono">{formatTime(ev.createdAt)}</td>
              <td className="px-3 py-2"><EventBadge type={ev.type} /></td>
              <td className="px-3 py-2 text-xs">{ev.surface || '—'}</td>
              <td className="px-3 py-2 text-xs font-mono text-slate-700 truncate max-w-lg">{summarizeData(ev.data)}</td>
              <td className="px-3 py-2 text-right text-xs font-mono">{ev.costCents != null ? `$${(ev.costCents/100).toFixed(3)}` : '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {items.length === 0 && <div className="p-6 text-center text-slate-500 text-sm">Nothing logged.</div>}
    </div>
  )
}

function RunbookTab() {
  const [message, setMessage] = useState('')
  const [filePath, setFilePath] = useState('')
  const [result, setResult] = useState<any>(null)
  const [loading, setLoading] = useState(false)

  async function check() {
    setLoading(true)
    setResult(null)
    try {
      const res = await fetch('/api/admin/known-fix-check', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ message, filePath: filePath || undefined }),
      })
      setResult(await res.json())
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="space-y-4">
      <div className="bg-white rounded-2xl border border-slate-100 shadow-sm p-5 space-y-3">
        <h2 className="text-lg font-bold text-slate-900">Test the known-fixes runbook</h2>
        <p className="text-sm text-slate-600">
          Paste an error message — we&apos;ll tell you whether the bot already has a known fix for it.
          Reads <code>config/bot/known-fixes.yaml</code> live; no Claude calls.
        </p>
        <textarea
          value={message}
          onChange={e => setMessage(e.target.value)}
          rows={4}
          placeholder="TypeError: Cannot read property 'balance' of null&#10;at handler (src/lib/db.ts:3621:14)"
          className="w-full text-sm bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 font-mono"
        />
        <input
          type="text"
          value={filePath}
          onChange={e => setFilePath(e.target.value)}
          placeholder="Optional: file path (e.g. src/lib/db.ts)"
          className="w-full text-sm bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 font-mono"
        />
        <button
          onClick={check}
          disabled={loading || !message.trim()}
          className="px-4 py-2 bg-red-500 hover:bg-red-600 disabled:bg-slate-300 text-white rounded-lg text-sm font-semibold"
        >
          {loading ? 'Checking…' : 'Check'}
        </button>
      </div>

      {result && (
        <div className={`bg-white rounded-2xl border shadow-sm p-5 ${result.matched ? 'border-emerald-300' : 'border-slate-200'}`}>
          {result.matched ? (
            <>
              <div className="flex items-center gap-2 mb-2">
                <span className="text-2xl">📒</span>
                <h3 className="text-base font-bold text-slate-900">Known issue matched</h3>
              </div>
              <p className="text-sm font-semibold text-slate-900">{result.fix.name}</p>
              {result.fix.action.runbook_link && (
                <p className="text-xs text-slate-500 mt-1">Runbook: {result.fix.action.runbook_link}</p>
              )}
              <p className="text-sm text-slate-700 mt-2 whitespace-pre-wrap">{result.fix.description}</p>
              <div className="mt-3 text-xs text-slate-500">
                Action: <code className="bg-slate-100 px-1.5 py-0.5 rounded">{result.fix.action.type}</code>
                {result.fix.action.type === 'block' && (
                  <span className="ml-2 text-red-600">⛔ Agent will not auto-fix this — escalate to a human.</span>
                )}
              </div>
            </>
          ) : (
            <>
              <div className="flex items-center gap-2 mb-2">
                <span className="text-2xl">🤷</span>
                <h3 className="text-base font-bold text-slate-900">No known fix</h3>
              </div>
              <p className="text-sm text-slate-600">
                The runbook doesn&apos;t recognize this error. The fix-agent will go through Opus 4.7
                if triggered. To add this to the runbook, edit <code>config/bot/known-fixes.yaml</code>.
              </p>
            </>
          )}
        </div>
      )}
    </div>
  )
}

function TimelineTab() {
  const [email, setEmail] = useState('')
  const [sinceHours, setSinceHours] = useState(24 * 7)
  const [data, setData] = useState<any>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function load() {
    if (!email.trim()) return
    setLoading(true)
    setError(null)
    setData(null)
    try {
      const since = new Date(Date.now() - sinceHours * 3600 * 1000).toISOString()
      const res = await fetch(
        `/api/admin/users/timeline?email=${encodeURIComponent(email.trim())}&since=${encodeURIComponent(since)}`,
      )
      const json = await res.json()
      if (!res.ok) {
        setError(json.error || 'Lookup failed')
      } else {
        setData(json)
      }
    } catch (e: any) {
      setError(e?.message || 'Network error')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="space-y-4">
      <div className="bg-white rounded-2xl border border-slate-100 shadow-sm p-5 space-y-3">
        <h2 className="text-lg font-bold text-slate-900">User event timeline</h2>
        <p className="text-sm text-slate-600">
          Paste a trader&apos;s email — get a chronological merge of every account creation,
          payout transition, provisioning task, vendor webhook, and AI-pipeline event for them.
          Useful for &quot;what fired around the time admin clicked Approve and a funded account
          got auto-granted?&quot;
        </p>
        <div className="flex gap-2 flex-wrap">
          <input
            type="email"
            value={email}
            onChange={e => setEmail(e.target.value)}
            placeholder="trader@example.com"
            className="flex-1 min-w-64 text-sm bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 font-mono"
            onKeyDown={e => { if (e.key === 'Enter') load() }}
          />
          <select
            value={sinceHours}
            onChange={e => setSinceHours(Number(e.target.value))}
            className="text-sm bg-slate-50 border border-slate-200 rounded-lg px-3 py-2"
          >
            <option value={1}>Last 1h</option>
            <option value={6}>Last 6h</option>
            <option value={24}>Last 24h</option>
            <option value={24 * 3}>Last 3 days</option>
            <option value={24 * 7}>Last 7 days</option>
            <option value={24 * 30}>Last 30 days</option>
          </select>
          <button
            onClick={load}
            disabled={loading || !email.trim()}
            className="px-4 py-2 bg-red-500 hover:bg-red-600 disabled:bg-slate-300 text-white rounded-lg text-sm font-semibold"
          >
            {loading ? 'Loading…' : 'Load timeline'}
          </button>
        </div>
        {error && <div className="text-sm text-red-600">{error}</div>}
      </div>

      {data && (
        <>
          <div className="bg-white rounded-2xl border border-slate-100 shadow-sm p-4 text-sm">
            <div><strong>{data.user.name}</strong> · <code className="text-xs">{data.user.email}</code></div>
            <div className="text-xs text-slate-500 mt-1">
              userId: <code>{data.user.id}</code>
              {data.user.volumetricaUserId && <> · volUserId: <code>{data.user.volumetricaUserId}</code></>}
            </div>
            <div className="text-xs text-slate-400 mt-1">
              {data.eventCount} events from {new Date(data.window.since).toLocaleString()}
              {' '}to {new Date(data.window.until).toLocaleString()}
            </div>
          </div>

          <div className="bg-white rounded-2xl border border-slate-100 shadow-sm overflow-hidden">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 text-xs text-slate-500 uppercase">
                <tr>
                  <th className="text-left px-3 py-2 font-semibold w-44">When</th>
                  <th className="text-left px-3 py-2 font-semibold w-44">Kind</th>
                  <th className="text-left px-3 py-2 font-semibold">Summary</th>
                </tr>
              </thead>
              <tbody>
                {data.events.map((ev: any, idx: number) => (
                  <tr key={idx} className="border-t border-slate-100 hover:bg-slate-50/50">
                    <td className="px-3 py-2 text-xs text-slate-500 font-mono whitespace-nowrap">{formatTime(ev.ts)}</td>
                    <td className="px-3 py-2"><TimelineKindBadge kind={ev.kind} /></td>
                    <td className="px-3 py-2 text-xs text-slate-700">
                      <details>
                        <summary className="cursor-pointer">{ev.summary}</summary>
                        <pre className="mt-2 text-[11px] bg-slate-50 p-2 rounded overflow-x-auto">
                          {JSON.stringify(ev.details, null, 2)}
                        </pre>
                      </details>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {data.events.length === 0 && (
              <div className="p-6 text-center text-slate-500 text-sm">No events in this window.</div>
            )}
          </div>
        </>
      )}
    </div>
  )
}

function TimelineKindBadge({ kind }: { kind: string }) {
  const cls =
    kind.startsWith('account_')        ? 'bg-emerald-100 text-emerald-700' :
    kind.startsWith('payout_')         ? 'bg-blue-100 text-blue-700' :
    kind.startsWith('provisioning_')   ? 'bg-purple-100 text-purple-700' :
    kind.startsWith('webhook_volu')    ? 'bg-indigo-100 text-indigo-700' :
    kind.startsWith('webhook_authnet') ? 'bg-emerald-100 text-emerald-700' :
    kind.startsWith('webhook_')        ? 'bg-slate-100 text-slate-700' :
    kind.startsWith('claude_')         ? 'bg-amber-100 text-amber-700' :
    'bg-slate-100 text-slate-700'
  return <span className={`text-xs font-mono px-2 py-0.5 rounded ${cls}`}>{kind}</span>
}

function EventBadge({ type }: { type: string }) {
  const colors: Record<string, string> = {
    classifier_run: 'bg-blue-100 text-blue-700',
    safety_filter_run: 'bg-blue-100 text-blue-700',
    faq_reply_sent: 'bg-emerald-100 text-emerald-700',
    canned_reply_sent: 'bg-emerald-100 text-emerald-700',
    email_autoreply_sent: 'bg-emerald-100 text-emerald-700',
    bug_intake: 'bg-amber-100 text-amber-700',
    fix_proposal_drafted: 'bg-purple-100 text-purple-700',
    fix_proposal_rejected: 'bg-red-100 text-red-700',
    admin_dm_posted: 'bg-indigo-100 text-indigo-700',
    admin_approved: 'bg-emerald-100 text-emerald-700',
    admin_rejected: 'bg-red-100 text-red-700',
    pr_merged: 'bg-emerald-100 text-emerald-700',
    deploy_succeeded: 'bg-emerald-100 text-emerald-700',
    verify_loop_sent: 'bg-blue-100 text-blue-700',
    verify_loop_replied: 'bg-blue-100 text-blue-700',
    cap_blocked: 'bg-amber-100 text-amber-700',
    cooldown_blocked: 'bg-slate-100 text-slate-700',
    bot_canary: 'bg-slate-100 text-slate-600',
  }
  const cls = colors[type] || 'bg-slate-100 text-slate-700'
  return <span className={`text-xs font-mono px-2 py-0.5 rounded ${cls}`}>{type}</span>
}

function RiskBadge({ level }: { level: string }) {
  const cls =
    level === 'HIGH' ? 'bg-red-100 text-red-700' :
    level === 'MEDIUM' ? 'bg-amber-100 text-amber-700' :
    'bg-emerald-100 text-emerald-700'
  return <span className={`text-xs font-bold px-2 py-0.5 rounded ${cls}`}>{level}</span>
}

function StatusBadge({ status }: { status: string }) {
  const cls =
    status === 'pending'      ? 'bg-amber-100 text-amber-700' :
    status === 'approved'     ? 'bg-blue-100 text-blue-700' :
    status === 'merged'       ? 'bg-emerald-100 text-emerald-700' :
    status === 'deployed'     ? 'bg-emerald-100 text-emerald-700' :
    status === 'rejected'     ? 'bg-red-100 text-red-700' :
    status === 'expired'      ? 'bg-slate-100 text-slate-600' :
    status === 'ci_failed'    ? 'bg-red-100 text-red-700' :
    status === 'ci_timeout'   ? 'bg-amber-100 text-amber-700' :
    status === 'merge_failed' ? 'bg-red-100 text-red-700' :
    'bg-slate-100 text-slate-700'
  return <span className={`text-xs font-semibold px-2 py-0.5 rounded ${cls}`}>{status}</span>
}

function formatAge(seconds: number | null): string {
  if (seconds == null) return 'never'
  if (seconds < 60) return `${seconds}s ago`
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`
  return `${Math.floor(seconds / 86400)}d ago`
}

function formatTime(iso: string): string {
  if (!iso) return '—'
  const d = new Date(iso)
  return d.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

function summarizeData(data: unknown): string {
  if (data == null) return ''
  if (typeof data === 'string') return data.slice(0, 200)
  try {
    return JSON.stringify(data).slice(0, 200)
  } catch {
    return String(data).slice(0, 200)
  }
}
