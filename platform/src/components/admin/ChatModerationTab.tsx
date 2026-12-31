'use client'

import { BRAND } from '@/config/brand'
import { Fragment, useCallback, useEffect, useState } from 'react'

type MatchMode = 'word' | 'substring' | 'regex'

interface RuleRow {
  id: number
  keyword: string
  match_mode: MatchMode
  notice_text: string | null
  enabled: boolean
  hit_count: number
  last_hit_at: string | null
  created_by: string | null
  created_at: string
}

interface HitRow {
  id: number
  rule_id: number
  keyword: string
  match_mode: MatchMode | null
  matched_text: string | null
  message_text: string
  discord_user_id: string | null
  discord_username: string | null
  channel_id: string | null
  channel_name: string | null
  message_id: string | null
  action: string | null
  deleted: boolean
  created_at: string
}

const HITS_PAGE_SIZE = 50

const ACTION_META: Record<string, { label: string; className: string }> = {
  notice_delivered: { label: 'removed + notified', className: 'bg-emerald-950 text-emerald-400' },
  notice_capped: { label: 'removed · notice capped', className: 'bg-amber-950 text-amber-400' },
  notice_failed: { label: 'removed · notice failed', className: 'bg-amber-950 text-amber-400' },
  delete_failed: { label: 'DELETE FAILED — still visible', className: 'bg-red-950 text-red-400' },
}

const MODE_LABELS: Record<MatchMode, string> = {
  word: 'Whole word/phrase',
  substring: 'Contains',
  regex: 'Regex (advanced)',
}

const DEFAULT_NOTICE_HINT =
  'Your message was removed because it matched our community guidelines. ' +
  `If you need help, email ${BRAND.support}.`

const EMPTY_FORM = {
  keyword: '',
  match_mode: 'word' as MatchMode,
  notice_text: '',
  enabled: true,
}

export function ChatModerationTab({
  showToast,
}: { showToast: (type: 'success' | 'error', text: string) => void }) {
  const [items, setItems] = useState<RuleRow[]>([])
  const [loading, setLoading] = useState(true)
  const [showForm, setShowForm] = useState(false)
  const [editingId, setEditingId] = useState<number | null>(null)
  const [form, setForm] = useState({ ...EMPTY_FORM })
  const [submitting, setSubmitting] = useState(false)
  const [expandedId, setExpandedId] = useState<number | null>(null)
  const [hits, setHits] = useState<Record<number, HitRow[]>>({})
  const [hitsLoading, setHitsLoading] = useState<number | null>(null)

  const fetchList = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/chat-moderation', { credentials: 'include' })
      if (!res.ok) {
        showToast('error', `Load failed (${res.status})`)
        return
      }
      const data = await res.json()
      setItems(data.rules || [])
    } catch (err: any) {
      showToast('error', err?.message || 'Network error')
    } finally {
      setLoading(false)
    }
  }, [showToast])

  useEffect(() => { fetchList() }, [fetchList])

  const toggleHits = useCallback(async (ruleId: number, force = false) => {
    if (expandedId === ruleId && !force) {
      setExpandedId(null)
      return
    }
    setExpandedId(ruleId)
    if (hits[ruleId] && !force) return
    setHitsLoading(ruleId)
    try {
      const res = await fetch(`/api/admin/chat-moderation?hits=${ruleId}`, { credentials: 'include' })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || `${res.status}`)
      setHits(prev => ({ ...prev, [ruleId]: data.hits || [] }))
    } catch (err: any) {
      showToast('error', err?.message || 'Could not load messages')
      setExpandedId(null)
    } finally {
      setHitsLoading(null)
    }
  }, [expandedId, hits, showToast])

  const resetForm = () => {
    setForm({ ...EMPTY_FORM })
    setEditingId(null)
    setShowForm(false)
  }

  const startEdit = (row: RuleRow) => {
    setForm({
      keyword: row.keyword,
      match_mode: row.match_mode,
      notice_text: row.notice_text ?? '',
      enabled: row.enabled,
    })
    setEditingId(row.id)
    setShowForm(true)
  }

  const handleSave = async () => {
    if (submitting) return
    if (!form.keyword.trim()) {
      showToast('error', 'Keyword is required')
      return
    }
    setSubmitting(true)
    try {
      const url = editingId
        ? `/api/admin/chat-moderation?id=${editingId}`
        : '/api/admin/chat-moderation'
      const res = await fetch(url, {
        method: editingId ? 'PATCH' : 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || `${res.status}`)
      showToast('success', editingId ? 'Rule updated' : 'Rule added — the bot picks it up within ~30s')
      resetForm()
      await fetchList()
    } catch (err: any) {
      showToast('error', err?.message || 'Save failed')
    } finally {
      setSubmitting(false)
    }
  }

  const handleToggle = async (row: RuleRow) => {
    try {
      const res = await fetch(`/api/admin/chat-moderation?id=${row.id}`, {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: !row.enabled }),
      })
      if (!res.ok) {
        const d = await res.json().catch(() => ({}))
        showToast('error', d.error || `Toggle failed (${res.status})`)
        return
      }
      await fetchList()
    } catch (err: any) {
      showToast('error', err?.message || 'Toggle failed')
    }
  }

  const handleDelete = async (row: RuleRow) => {
    if (!confirm(`Delete moderation rule "${row.keyword}"?`)) return
    try {
      const res = await fetch(`/api/admin/chat-moderation?id=${row.id}`, {
        method: 'DELETE',
        credentials: 'include',
      })
      if (!res.ok) {
        const d = await res.json().catch(() => ({}))
        showToast('error', d.error || `Delete failed (${res.status})`)
        return
      }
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
          <h2 className="text-2xl font-bold text-zinc-100">Chat Moderation</h2>
          <p className="text-sm text-zinc-500 mt-1 max-w-2xl">
            Keywords the bot auto-removes from the moderated public channels. When a
            message matches, the bot deletes it and privately notifies the author
            (DM first; if their DMs are closed it posts a short self-deleting @mention).
            Set <code className="text-zinc-400">MODERATED_CHANNEL_IDS</code> on the bot to
            choose which channels are watched — if it&apos;s unset, nothing is moderated.
          </p>
        </div>
        <button
          onClick={() => { if (showForm) { resetForm() } else { setShowForm(true) } }}
          className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold text-sm"
        >
          {showForm ? 'Cancel' : '+ New keyword'}
        </button>
      </div>

      {showForm && (
        <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5 space-y-4">
          <h3 className="font-bold text-zinc-100">{editingId ? 'Edit rule' : 'New keyword rule'}</h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <label className="block">
              <span className="text-xs text-zinc-400">Keyword or phrase</span>
              <input
                type="text"
                value={form.keyword}
                onChange={e => setForm({ ...form, keyword: e.target.value })}
                placeholder="e.g. competitorfirm.com"
                maxLength={200}
                className="w-full mt-1 px-3 py-2 rounded bg-zinc-950 border border-zinc-800 text-zinc-100 text-sm"
              />
            </label>
            <label className="block">
              <span className="text-xs text-zinc-400">Match mode</span>
              <select
                value={form.match_mode}
                onChange={e => setForm({ ...form, match_mode: e.target.value as MatchMode })}
                className="w-full mt-1 px-3 py-2 rounded bg-zinc-950 border border-zinc-800 text-zinc-100 text-sm"
              >
                <option value="word">Whole word/phrase (safest — matches “{form.keyword || 'word'}” as a standalone word)</option>
                <option value="substring">Contains (matches anywhere, incl. inside other words)</option>
                <option value="regex">Regex (advanced — case-insensitive)</option>
              </select>
            </label>
          </div>
          <label className="block">
            <span className="text-xs text-zinc-400">
              Private notice sent when a message matches this keyword
            </span>
            <textarea
              value={form.notice_text}
              onChange={e => setForm({ ...form, notice_text: e.target.value })}
              rows={3}
              placeholder={`Leave blank to use the default:\n“${DEFAULT_NOTICE_HINT}”`}
              className="w-full mt-1 px-3 py-2 rounded bg-zinc-950 border border-zinc-800 text-zinc-100 text-sm"
            />
            <span className="text-[10px] text-zinc-500 mt-1 block">
              Delivered privately to the person whose message was removed. If you don&apos;t
              already mention <code>{BRAND.support}</code>, the bot appends a
              line pointing them there. Max 1000 chars.
            </span>
          </label>
          <label className="flex items-center gap-2 text-sm text-zinc-300">
            <input
              type="checkbox"
              checked={form.enabled}
              onChange={e => setForm({ ...form, enabled: e.target.checked })}
            />
            Enabled
          </label>
          <div className="flex gap-2">
            <button
              onClick={handleSave}
              disabled={submitting}
              className="px-4 py-2 rounded bg-emerald-600 hover:bg-emerald-500 disabled:bg-zinc-700 text-white font-semibold text-sm"
            >
              {submitting ? 'Saving…' : editingId ? 'Save changes' : 'Add keyword'}
            </button>
            <button
              onClick={resetForm}
              className="px-4 py-2 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-300 text-sm"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      <div className="rounded-xl border border-zinc-800 bg-zinc-900/40 overflow-x-auto">
        <table className="w-full text-xs">
          <thead className="text-zinc-500 text-left bg-zinc-950">
            <tr>
              <th className="py-2 px-3">Keyword</th>
              <th>Mode</th>
              <th>Notice</th>
              <th>Hits</th>
              <th>Last hit</th>
              <th>State</th>
              <th></th>
            </tr>
          </thead>
          <tbody className="text-zinc-300">
            {items.length === 0 ? (
              <tr><td colSpan={7} className="py-6 px-3 text-center text-zinc-500">No moderation keywords yet.</td></tr>
            ) : items.map(row => {
              const isOpen = expandedId === row.id
              return (
              <Fragment key={row.id}>
              <tr className="border-t border-zinc-800/60 hover:bg-zinc-900/40 align-top">
                <td className="py-2 px-3 font-semibold text-zinc-100 break-all max-w-[200px]">
                  <button
                    onClick={() => toggleHits(row.id)}
                    title={row.hit_count > 0 ? 'Show the messages that matched' : 'No matches recorded yet'}
                    className="flex items-start gap-1.5 text-left hover:text-white"
                  >
                    <span className={`text-zinc-600 mt-px transition-transform ${isOpen ? 'rotate-90' : ''}`}>▶</span>
                    <span>{row.keyword}</span>
                  </button>
                </td>
                <td><code className="text-[10px] text-zinc-400">{MODE_LABELS[row.match_mode] ?? row.match_mode}</code></td>
                <td className="text-[10px] text-zinc-400 max-w-[260px]">
                  {row.notice_text
                    ? <span className="line-clamp-2" title={row.notice_text}>{row.notice_text}</span>
                    : <span className="italic text-zinc-600">default notice</span>}
                </td>
                <td>
                  <button
                    onClick={() => toggleHits(row.id)}
                    className={row.hit_count > 0 ? 'underline decoration-dotted underline-offset-2 hover:text-white' : ''}
                  >{row.hit_count}</button>
                </td>
                <td className="text-[10px] text-zinc-500">{row.last_hit_at ? new Date(row.last_hit_at).toLocaleString() : '—'}</td>
                <td>
                  {row.enabled
                    ? <span className="text-emerald-400 text-[10px]">● enabled</span>
                    : <span className="text-zinc-500 text-[10px]">○ disabled</span>}
                </td>
                <td className="text-right pr-3 whitespace-nowrap">
                  <button
                    onClick={() => startEdit(row)}
                    className="px-2 py-1 text-[10px] rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-300 mr-1"
                  >Edit</button>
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
              {isOpen && (
                <tr className="border-t border-zinc-800/60 bg-zinc-950/60">
                  <td colSpan={7} className="px-3 py-3">
                    <HitList
                      rows={hits[row.id]}
                      loading={hitsLoading === row.id}
                      onRefresh={() => toggleHits(row.id, true)}
                    />
                  </td>
                </tr>
              )}
              </Fragment>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function HighlightedMessage({ text, match }: { text: string; match: string | null }) {
  if (!match) return <>{text}</>
  const i = text.toLowerCase().indexOf(match.toLowerCase())
  if (i === -1) return <>{text}</>
  return (
    <>
      {text.slice(0, i)}
      <mark className="bg-red-500/25 text-red-200 rounded px-0.5">{text.slice(i, i + match.length)}</mark>
      {text.slice(i + match.length)}
    </>
  )
}

function HitList({
  rows,
  loading,
  onRefresh,
}: {
  rows: HitRow[] | undefined
  loading: boolean
  onRefresh: () => void
}) {
  if (loading || !rows) {
    return <div className="text-[11px] text-zinc-500 py-2">Loading messages…</div>
  }
  if (rows.length === 0) {
    return (
      <div className="text-[11px] text-zinc-500 py-2">
        No messages recorded for this keyword yet. Only matches from{' '}
        <span className="text-zinc-400">2026-07-19</span> onward are captured — earlier hits
        counted toward the total but the message text wasn&apos;t stored.
      </div>
    )
  }
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <span className="text-[10px] uppercase tracking-wide text-zinc-500">
          {rows.length} recorded message{rows.length === 1 ? '' : 's'}, newest first
          {rows.length >= HITS_PAGE_SIZE && ' — older ones not shown'}
        </span>
        <button
          onClick={onRefresh}
          className="text-[10px] text-zinc-500 hover:text-zinc-300 underline decoration-dotted"
        >Refresh</button>
      </div>
      {rows.map(h => {
        const meta = ACTION_META[h.action ?? ''] ?? { label: h.action ?? 'recorded', className: 'bg-zinc-800 text-zinc-400' }
        return (
          <div key={h.id} className="rounded-lg border border-zinc-800 bg-zinc-900/50 p-3">
            <div className="flex flex-wrap items-center gap-2 text-[10px] text-zinc-500 mb-1.5">
              <span className="text-zinc-300 font-semibold">
                {h.discord_username || 'unknown user'}
              </span>
              {h.discord_user_id && <code className="text-zinc-600">{h.discord_user_id}</code>}
              {h.channel_name && <span>#{h.channel_name}</span>}
              <span>{new Date(h.created_at).toLocaleString()}</span>
              <span className={`px-1.5 py-0.5 rounded ${meta.className}`}>{meta.label}</span>
            </div>
            <div className="text-xs text-zinc-200 whitespace-pre-wrap break-words">
              <HighlightedMessage text={h.message_text} match={h.matched_text} />
            </div>
          </div>
        )
      })}
    </div>
  )
}
