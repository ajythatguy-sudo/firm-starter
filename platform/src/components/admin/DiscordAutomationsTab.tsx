'use client'

import { useCallback, useEffect, useState } from 'react'

type MessageType = 'deal_card' | 'static_text' | 'promo_announcement' | 'trading_schedule'

const DOW_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

interface AutomationRow {
  id: number
  name: string
  message_type: MessageType
  channel_id: string
  body: string | null
  params: any
  interval_minutes: number
  enabled: boolean
  next_due_at: string | null
  last_posted_at: string | null
  last_error: string | null
  daily_local_time: string | null
  daily_local_tz: string | null
  weekly_dow: number | null
  created_by: string | null
  created_at: string
}

const INTERVAL_PRESETS = [
  { label: 'Every 15 min', value: 15 },
  { label: 'Every hour', value: 60 },
  { label: 'Every 6 hours', value: 360 },
  { label: 'Daily', value: 1440 },
  { label: 'Every 3 days', value: 4320 },
  { label: 'Weekly', value: 10080 },
]

export function DiscordAutomationsTab({
  showToast,
}: { showToast: (type: 'success' | 'error', text: string) => void }) {
  const [items, setItems] = useState<AutomationRow[]>([])
  const [loading, setLoading] = useState(true)
  const [showForm, setShowForm] = useState(false)
  const [form, setForm] = useState({
    name: '',
    message_type: 'deal_card' as MessageType,
    channel_id: '',
    body: '',
    interval_minutes: 1440,
    daily_local_time: '',
    weekly_dow: '',
    enabled: true,
  })
  const [submitting, setSubmitting] = useState(false)

  const fetchList = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/discord-automations', { credentials: 'include' })
      if (!res.ok) {
        showToast('error', `Load failed (${res.status})`)
        return
      }
      const data = await res.json()
      setItems(data.automations || [])
    } catch (err: any) {
      showToast('error', err?.message || 'Network error')
    } finally {
      setLoading(false)
    }
  }, [showToast])

  useEffect(() => { fetchList() }, [fetchList])

  const handleCreate = async () => {
    if (submitting) return
    if (!form.name.trim() || !form.channel_id.trim()) {
      showToast('error', 'Name + channel ID required')
      return
    }
    if (form.message_type === 'static_text' && !form.body.trim()) {
      showToast('error', 'Body required for static_text')
      return
    }
    setSubmitting(true)
    try {
      const res = await fetch('/api/admin/discord-automations', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || `${res.status}`)
      showToast('success', form.daily_local_time.trim()
        ? `Created — ${form.weekly_dow !== '' ? DOW_LABELS[Number(form.weekly_dow)] + 's' : 'daily'} at ${form.daily_local_time.trim()} Pacific`
        : `Created — will post first message on next cron tick`)
      setShowForm(false)
      setForm({ ...form, name: '', body: '', channel_id: '', daily_local_time: '', weekly_dow: '' })
      await fetchList()
    } catch (err: any) {
      showToast('error', err?.message || 'Create failed')
    } finally {
      setSubmitting(false)
    }
  }

  const handleToggle = async (row: AutomationRow) => {
    try {
      await fetch(`/api/admin/discord-automations?id=${row.id}`, {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: !row.enabled }),
      })
      await fetchList()
    } catch (err: any) {
      showToast('error', err?.message || 'Toggle failed')
    }
  }

  const handleSendNow = async (row: AutomationRow) => {
    try {
      const res = await fetch(`/api/admin/discord-automations/send-now?id=${row.id}`, {
        method: 'POST',
        credentials: 'include',
      })
      const data = await res.json().catch(() => ({}))
      if (data?.ok) {
        showToast('success', `Posted to channel ${row.channel_id}`)
      } else {
        showToast('error', data?.error || `Send failed (HTTP ${res.status})`)
      }
      await fetchList()
    } catch (err: any) {
      showToast('error', err?.message || 'Send-now failed')
    }
  }

  const handleDelete = async (row: AutomationRow) => {
    if (!confirm(`Delete automation "${row.name}"?`)) return
    try {
      await fetch(`/api/admin/discord-automations?id=${row.id}`, {
        method: 'DELETE',
        credentials: 'include',
      })
      await fetchList()
    } catch (err: any) {
      showToast('error', err?.message || 'Delete failed')
    }
  }

  if (loading) return <div className="text-zinc-500 p-6">Loading…</div>

  return (
    <div className="space-y-6 p-2 sm:p-4">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-zinc-100">Discord Automations</h2>
          <p className="text-sm text-zinc-500 mt-1">
            Scheduled recurring messages the bot posts to Discord channels.
            Cron runs every 15 min — fastest cadence supported.
          </p>
        </div>
        <button
          onClick={() => setShowForm(s => !s)}
          className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold text-sm"
        >
          {showForm ? 'Cancel' : '+ New automation'}
        </button>
      </div>

      {showForm && (
        <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5 space-y-4">
          <h3 className="font-bold text-zinc-100">New automation</h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <label className="block">
              <span className="text-xs text-zinc-400">Name</span>
              <input
                type="text"
                value={form.name}
                onChange={e => setForm({ ...form, name: e.target.value })}
                placeholder="Daily deal post"
                className="w-full mt-1 px-3 py-2 rounded bg-zinc-950 border border-zinc-800 text-zinc-100 text-sm"
              />
            </label>
            <label className="block">
              <span className="text-xs text-zinc-400">Discord channel ID</span>
              <input
                type="text"
                value={form.channel_id}
                onChange={e => setForm({ ...form, channel_id: e.target.value })}
                placeholder="CHANNEL_ID"
                className="w-full mt-1 px-3 py-2 rounded bg-zinc-950 border border-zinc-800 text-zinc-100 text-sm font-mono"
              />
            </label>
            <label className="block">
              <span className="text-xs text-zinc-400">Message type</span>
              <select
                value={form.message_type}
                onChange={e => setForm({ ...form, message_type: e.target.value as any })}
                className="w-full mt-1 px-3 py-2 rounded bg-zinc-950 border border-zinc-800 text-zinc-100 text-sm"
              >
                <option value="deal_card">Deal card (sitewide banner promo + pricing)</option>
                <option value="static_text">Static text (you write it)</option>
                <option value="promo_announcement">Promo announcement (@everyone + live deal card)</option>
                <option value="trading_schedule">Trading schedule (@everyone + session times across zones)</option>
              </select>
              {(form.message_type === 'promo_announcement' || form.message_type === 'trading_schedule') && (
                <span className="text-[10px] text-amber-400/80 mt-1 block">
                  ⚠ Pings @everyone in the channel. The bot role needs “Mention @everyone” there.
                </span>
              )}
            </label>
            <label className="block">
              <span className="text-xs text-zinc-400">Schedule</span>
              <div className="flex gap-2 mt-1">
                <select
                  value={form.interval_minutes}
                  onChange={e => setForm({ ...form, interval_minutes: Number(e.target.value) })}
                  disabled={!!form.daily_local_time.trim()}
                  className="flex-1 px-3 py-2 rounded bg-zinc-950 border border-zinc-800 text-zinc-100 text-sm disabled:opacity-40"
                >
                  {INTERVAL_PRESETS.map(p => (
                    <option key={p.value} value={p.value}>{p.label}</option>
                  ))}
                </select>
                <input
                  type="text"
                  value={form.daily_local_time}
                  onChange={e => setForm({ ...form, daily_local_time: e.target.value })}
                  placeholder="06:30 PT"
                  className="w-24 px-3 py-2 rounded bg-zinc-950 border border-zinc-800 text-zinc-100 text-sm font-mono"
                />
                <select
                  value={form.weekly_dow}
                  onChange={e => setForm({ ...form, weekly_dow: e.target.value })}
                  disabled={!form.daily_local_time.trim()}
                  title="Every day, or once a week on this weekday"
                  className="px-2 py-2 rounded bg-zinc-950 border border-zinc-800 text-zinc-100 text-sm disabled:opacity-40"
                >
                  <option value="">Every day</option>
                  {DOW_LABELS.map((d, i) => <option key={i} value={i}>{d} only</option>)}
                </select>
              </div>
              <span className="text-[10px] text-zinc-500 mt-1 block">
                Set a daily <code>HH:MM</code> (24h, Pacific), then choose “Every day” or a
                weekday for a weekly post — this overrides the interval. Times auto-adjust
                for daylight saving. Leave the time blank to use the interval instead.
              </span>
            </label>
          </div>
          {(form.message_type === 'static_text' || form.message_type === 'promo_announcement' || form.message_type === 'trading_schedule') && (
            <label className="block">
              <span className="text-xs text-zinc-400">
                {form.message_type === 'static_text' ? 'Message body' : 'Intro text (optional — overrides the default @everyone intro)'}
              </span>
              <textarea
                value={form.body}
                onChange={e => setForm({ ...form, body: e.target.value })}
                rows={4}
                placeholder={form.message_type === 'promo_announcement' ? 'Leave blank to use the default intro. The live deal card is always attached below it.'
                  : form.message_type === 'trading_schedule' ? 'Leave blank to use the default intro. The session-times card is always attached below it.'
                  : 'Daily reminder text…'}
                className="w-full mt-1 px-3 py-2 rounded bg-zinc-950 border border-zinc-800 text-zinc-100 text-sm"
              />
              <span className="text-[10px] text-zinc-500 mt-1 block">Max 2000 chars (Discord limit).</span>
            </label>
          )}
          <div className="flex gap-2">
            <button
              onClick={handleCreate}
              disabled={submitting}
              className="px-4 py-2 rounded bg-emerald-600 hover:bg-emerald-500 disabled:bg-zinc-700 text-white font-semibold text-sm"
            >
              {submitting ? 'Creating…' : 'Create + send first immediately'}
            </button>
            <button
              onClick={() => setShowForm(false)}
              className="px-4 py-2 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-300 text-sm"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      <div className="rounded-xl border border-zinc-800 bg-zinc-900/40 overflow-hidden">
        <table className="w-full text-xs">
          <thead className="text-zinc-500 text-left bg-zinc-950">
            <tr>
              <th className="py-2 px-3">Name</th>
              <th>Type</th>
              <th>Channel</th>
              <th>Every</th>
              <th>Next due</th>
              <th>Last posted</th>
              <th>State</th>
              <th></th>
            </tr>
          </thead>
          <tbody className="text-zinc-300">
            {items.length === 0 ? (
              <tr><td colSpan={8} className="py-6 px-3 text-center text-zinc-500">No automations yet.</td></tr>
            ) : items.map(row => (
              <tr key={row.id} className="border-t border-zinc-800/60 hover:bg-zinc-900/40">
                <td className="py-2 px-3 font-semibold text-zinc-100">{row.name}</td>
                <td><code className="text-[10px] text-zinc-400">{row.message_type}</code></td>
                <td><code className="text-[10px] text-zinc-400">{row.channel_id}</code></td>
                <td>{row.daily_local_time
                  ? <span className="text-sky-300">{row.weekly_dow != null ? DOW_LABELS[row.weekly_dow] : 'Daily'} {row.daily_local_time.slice(0, 5)} PT</span>
                  : (row.interval_minutes >= 60 ? `${Math.round(row.interval_minutes / 60)}h` : `${row.interval_minutes}m`)}</td>
                <td className="text-[10px] text-zinc-500">{row.next_due_at ? new Date(row.next_due_at).toLocaleString() : '—'}</td>
                <td className="text-[10px] text-zinc-500">{row.last_posted_at ? new Date(row.last_posted_at).toLocaleString() : '—'}</td>
                <td>
                  {row.enabled ? (
                    <span className="text-emerald-400 text-[10px]">● enabled</span>
                  ) : (
                    <span className="text-zinc-500 text-[10px]">○ disabled</span>
                  )}
                  {row.last_error && (
                    <div className="text-[10px] text-red-400 mt-0.5 max-w-[200px] truncate" title={row.last_error}>
                      ⚠ {row.last_error.slice(0, 40)}
                    </div>
                  )}
                </td>
                <td className="text-right pr-3">
                  <button
                    onClick={() => handleSendNow(row)}
                    className="px-2 py-1 text-[10px] rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-300 mr-1"
                  >Send now</button>
                  <button
                    onClick={() => handleToggle(row)}
                    className="px-2 py-1 text-[10px] rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-300 mr-1"
                  >{row.enabled ? 'Disable' : 'Enable'}</button>
                  <button
                    onClick={() => handleDelete(row)}
                    className="px-2 py-1 text-[10px] rounded bg-red-900/50 hover:bg-red-900 text-red-300"
                  >Delete</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
