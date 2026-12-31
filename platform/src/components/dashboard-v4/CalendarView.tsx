'use client'

import { useMemo, useState, useCallback, useEffect } from 'react'
import { useV4Calendar, useV4DayTrades } from './live/hooks'
import { saveCalendarNote } from './live/fetchers'
import { fmtMoney, maskVolId, currentMonth, type V4Account } from './demo'

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
]

function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split('-').map(Number)
  const d = new Date(Date.UTC(y, m - 1 + delta, 1))
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`
}

function monthTitle(month: string): string {
  const [y, m] = month.split('-').map(Number)
  return `${MONTH_NAMES[m - 1]} ${y}`
}

function fmtMoneyAbbr(n: number, sign = true): string {
  const s = sign && n > 0 ? '+' : n < 0 ? '-' : ''
  const abs = Math.abs(n)
  if (abs >= 1000) {
    const k = abs / 1000
    return `${s}$${k >= 10 ? Math.round(k) : k.toFixed(1)}k`
  }
  return `${s}$${Math.round(abs)}`
}

function fmtDur(s: number): string {
  if (s < 0) return '—'
  if (s < 60) return `${s}s`
  const m = Math.round(s / 60)
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  return `${h}h ${m % 60}m`
}

function fmtTime(iso: string): string {
  if (!iso) return '—'
  return new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
}

interface SessionNote {
  date: string
  note: string
  tags: string[]
}

const JOURNAL_TAGS = ['Disciplined', 'Overtraded', 'Revenge trade', 'Chased', 'Patient', 'FOMO'] as const

const NOTE_KEY = (accountId: string, date: string) => `pf-v4-journal:${accountId}:${date}`

const INDEX_KEY = (accountId: string) => `pf-v4-journal-index:${accountId}`

function readNote(accountId: string, date: string): SessionNote | null {
  if (typeof window === 'undefined') return null
  try {
    const raw = window.localStorage.getItem(NOTE_KEY(accountId, date))
    if (!raw) return null
    const parsed = JSON.parse(raw)
    return {
      date,
      note: typeof parsed.note === 'string' ? parsed.note : '',
      tags: Array.isArray(parsed.tags) ? parsed.tags.filter((t: unknown) => typeof t === 'string') : [],
    }
  } catch {
    return null
  }
}

function readAllNotes(accountId: string): Record<string, SessionNote> {
  if (typeof window === 'undefined') return {}
  const out: Record<string, SessionNote> = {}
  try {
    const idxRaw = window.localStorage.getItem(INDEX_KEY(accountId))
    const dates: string[] = idxRaw ? JSON.parse(idxRaw) : []
    for (const d of dates) {
      const n = readNote(accountId, d)
      if (n && (n.note.trim() || n.tags.length)) out[d] = n
    }
  } catch {

  }
  return out
}

function writeNote(accountId: string, date: string, note: SessionNote | null): void {
  if (typeof window === 'undefined') return
  try {
    const key = NOTE_KEY(accountId, date)
    const idxKey = INDEX_KEY(accountId)
    const idxRaw = window.localStorage.getItem(idxKey)
    const dates: string[] = idxRaw ? JSON.parse(idxRaw) : []
    const empty = !note || (!note.note.trim() && !note.tags.length)
    if (empty) {
      window.localStorage.removeItem(key)
      const next = dates.filter((d) => d !== date)
      window.localStorage.setItem(idxKey, JSON.stringify(next))
    } else {
      window.localStorage.setItem(key, JSON.stringify({ note: note.note, tags: note.tags }))
      if (!dates.includes(date)) window.localStorage.setItem(idxKey, JSON.stringify([...dates, date]))
    }
  } catch {

  }
}

export default function CalendarView({ account }: { account: V4Account }) {
  const [month, setMonth] = useState<string>(currentMonth())
  const [selectedDate, setSelectedDate] = useState<string | null>(null)

  const { data: cal, loading } = useV4Calendar(account, month)
  const { data: dayTrades } = useV4DayTrades(account, selectedDate)

  const [sessionNotes, setSessionNotes] = useState<Record<string, SessionNote>>({})

  const [draftNote, setDraftNote] = useState('')
  const [draftTags, setDraftTags] = useState<string[]>([])
  const [saving, setSaving] = useState(false)
  const [saveErr, setSaveErr] = useState<string | null>(null)

  useEffect(() => {
    setSessionNotes(readAllNotes(account.volId))
  }, [account.volId])

  const todayStr = new Date().toISOString().slice(0, 10)
  const selectedDay = selectedDate ? cal?.days.find((d) => d.date === selectedDate) ?? null : null

  const openDay = useCallback(
    (date: string) => {
      setSelectedDate((s) => {
        const next = s === date ? null : date
        if (next) {
          setDraftNote(sessionNotes[next]?.note ?? '')
          setDraftTags(sessionNotes[next]?.tags ?? [])
          setSaveErr(null)
        }
        return next
      })
    },
    [sessionNotes],
  )

  const toggleTag = useCallback((tag: string) => {
    setDraftTags((prev) => (prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag]))
  }, [])

  const closeDay = useCallback(() => setSelectedDate(null), [])

  const changeMonth = useCallback((delta: number) => {
    setMonth((m) => shiftMonth(m, delta))
    setSelectedDate(null)
  }, [])

  const saveNote = useCallback(async () => {
    if (!selectedDate) return
    const text = draftNote
    const tags = draftTags
    setSaving(true)
    setSaveErr(null)
    const entry: SessionNote = { date: selectedDate, note: text, tags }
    const empty = !text.trim() && !tags.length

    writeNote(account.volId, selectedDate, empty ? null : entry)
    setSessionNotes((prev) => {
      const next = { ...prev }
      if (empty) delete next[selectedDate]
      else next[selectedDate] = entry
      return next
    })
    try {
      await saveCalendarNote(account.volId, selectedDate, text)
    } catch {

    } finally {
      setSaving(false)
    }
  }, [account.volId, selectedDate, draftNote, draftTags])

  const hasNote = useCallback(
    (date: string): boolean => {
      const fromCal = !!cal?.days.find((d) => d.date === date)?.hasNote
      const local = sessionNotes[date]
      return fromCal || !!local?.note.trim() || !!local?.tags.length
    },
    [cal, sessionNotes],
  )

  const entries = useMemo(
    () =>
      Object.values(sessionNotes)
        .filter((e) => e.note.trim() || e.tags.length)
        .sort((a, b) => (a.date < b.date ? 1 : -1)),
    [sessionNotes],
  )

  const trades = dayTrades ?? []

  return (
    <>
      <div className="pf-v4__section-head">
        <div>
          <div className="pf-v4__eyebrow">Journal</div>
          <h2>Trading Journal</h2>
          <p>
            Your {account.styleLabel} {account.accountSize / 1000}K account, day by day. Green days are
            positive, red days are negative. Click any day to review the trades you took and write down
            what happened, e.g. &ldquo;overtraded the open&rdquo; or &ldquo;great, disciplined day&rdquo;.
          </p>
        </div>
      </div>

      <div className="pf-card">
        {cal === null && loading ? (
          <div className="pf-cal">
            <div className="pf-empty">
              <div className="pf-empty__title">Loading…</div>
            </div>
          </div>
        ) : cal === null ? (
          <div className="pf-cal">
            <div className="pf-empty">
              <div className="pf-empty__title">No calendar data</div>
              <p className="pf-empty__sub">We couldn&rsquo;t load this month right now. Try again shortly.</p>
            </div>
          </div>
        ) : (
          <div className="pf-cal">
            <div className="pf-cal__head">
              <div className="pf-cal__title-wrap">
                <span className="pf-cal__title">{monthTitle(month)}</span>
                <span className={`pf-cal__total mono ${cal.totals.totalPnl >= 0 ? 'pos' : 'neg'}`}>
                  {fmtMoney(cal.totals.totalPnl, { sign: true })}
                </span>
              </div>
              <div className="pf-cal__nav">
                <button type="button" aria-label="Previous month" onClick={() => changeMonth(-1)}>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.4} d="M15 19l-7-7 7-7" />
                  </svg>
                </button>
                <button type="button" aria-label="Next month" onClick={() => changeMonth(1)}>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.4} d="M9 5l7 7-7 7" />
                  </svg>
                </button>
              </div>
            </div>

            { }
            <div className={`pf-cal__body ${selectedDay ? 'pf-cal__body--split' : ''}`}>
              <div className="pf-cal__cal">
                <div className="pf-cal__dow">
                  {WEEKDAYS.map((d) => (
                    <span key={d}>{d}</span>
                  ))}
                </div>

                <div className="pf-cal__grid">
                  {cal.days.map((day) => {
                    const traded = day.tradeCount > 0
                    const tone = !traded ? 'flat' : day.pnl >= 0 ? 'pos' : 'neg'
                    const tappable = day.inMonth
                    const noted = hasNote(day.date)
                    return (
                      <button
                        type="button"
                        key={day.date}
                        disabled={!tappable}
                        aria-label={
                          tappable
                            ? `${day.date}: ${traded ? fmtMoney(day.pnl, { sign: true }) + ', ' + day.tradeCount + ' trades' : 'no trades'}${noted ? ', journaled' : ''}`
                            : undefined
                        }
                        onClick={() => tappable && openDay(day.date)}
                        className={`pf-cal__cell ${day.inMonth ? '' : 'out'} ${tone} ${day.date === todayStr ? 'today' : ''} ${selectedDate === day.date ? 'sel' : ''} ${tappable ? 'tappable' : ''}`}
                      >
                        <span className="pf-cal__date-row">
                          <span className="pf-cal__date">{Number(day.date.slice(-2))}</span>
                          {noted && <span className="pf-cal__note-dot" aria-hidden title="Journaled" />}
                        </span>
                        {traded && (
                          <>
                            <span className={`pf-cal__pnl pf-cal__pnl--full mono ${tone}`}>
                              {fmtMoney(day.pnl, { sign: true })}
                            </span>
                            <span className={`pf-cal__pnl pf-cal__pnl--abbr mono ${tone}`}>
                              {fmtMoneyAbbr(day.pnl)}
                            </span>
                            <span className="pf-cal__trades">{day.tradeCount} trade{day.tradeCount === 1 ? '' : 's'}</span>
                          </>
                        )}
                      </button>
                    )
                  })}
                </div>
              </div>

              { }
              {selectedDay && (
                <div className="pf-cal__detail">
                  <div className="pf-cal__detail-head">
                    <div className="pf-cal__detail-titles">
                      <span className="pf-cal__detail-date">
                        {new Date(selectedDay.date + 'T00:00:00Z').toLocaleDateString('en-US', {
                          weekday: 'long', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC',
                        })}
                      </span>
                      <span className="pf-cal__detail-acct mono">{maskVolId(account.volId)}</span>
                    </div>
                    <button type="button" className="pf-cal__detail-close" aria-label="Close day" onClick={closeDay}>
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                      </svg>
                    </button>
                  </div>

                  <div className="pf-cal__detail-stats">
                    <div className="pf-cal__detail-stat">
                      <span className="lbl">Net P&amp;L</span>
                      <span className={`val mono ${selectedDay.pnl >= 0 ? 'pos' : 'neg'}`}>
                        {fmtMoney(selectedDay.pnl, { sign: true })}
                      </span>
                    </div>
                    <div className="pf-cal__detail-stat">
                      <span className="lbl">Trades</span>
                      <span className="val mono">{selectedDay.tradeCount}</span>
                    </div>
                  </div>

                  { }
                  <div className="pf-cal__detail-section">
                    <div className="pf-cal__detail-label">Trades taken</div>
                    {trades.length > 0 ? (
                      <div className="pf-cal__trades-list">
                        {trades.map((t) => (
                          <div className="pf-cal__trade" key={t.id}>
                            <div className="pf-cal__trade-main">
                              <span className="pf-cal__trade-sym">{t.symbol}</span>
                              <span className={`pf-cal__trade-side pf-cal__trade-side--${t.side.toLowerCase()}`}>{t.side === 'Buy' ? 'Long' : 'Short'}</span>
                              <span className="pf-cal__trade-meta mono">{t.quantity}x · {fmtDur(t.durationSeconds)} · {fmtTime(t.closedAt)}</span>
                            </div>
                            <span className={`pf-cal__trade-pnl mono ${t.netPnl >= 0 ? 'pos' : 'neg'}`}>
                              {fmtMoney(t.netPnl, { sign: true })}
                              {t.boostCredit && (
                                <span
                                  className="pf-boost-badge"
                                  title={t.boostCredit.status === 'accrued_wc' ? 'Session Profit Boost - accrued to your ledger' : 'Session Profit Boost - credited to your balance'}
                                >
                                  PowerUp +${t.boostCredit.creditUsd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                                </span>
                              )}
                            </span>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="pf-cal__detail-empty">No trades recorded on this day.</p>
                    )}
                  </div>

                  { }
                  <div className="pf-cal__detail-section">
                    <div className="pf-cal__detail-label">Journal</div>
                    {
 }
                    <div className="pf-cal__tags">
                      {JOURNAL_TAGS.map((tag) => {
                        const on = draftTags.includes(tag)
                        return (
                          <button
                            type="button"
                            key={tag}
                            className={`pf-cal__tag ${on ? 'on' : ''}`}
                            aria-pressed={on}
                            onClick={() => toggleTag(tag)}
                          >
                            {tag}
                          </button>
                        )
                      })}
                    </div>
                    <textarea
                      className="pf-cal__notes"
                      placeholder="What happened today? e.g. Overtraded the open, chased a runner. Stuck to the plan after lunch."
                      value={draftNote}
                      onChange={(e) => setDraftNote(e.target.value)}
                    />
                    <div className="pf-cal__detail-stats">
                      <button
                        type="button"
                        className="pf-cal__tag pf-cal__tag--pos on"
                        disabled={saving}
                        onClick={saveNote}
                      >
                        {saving ? 'Saving…' : 'Save note'}
                      </button>
                    </div>
                    <p className="pf-cal__notes-hint">
                      {saveErr
                        ? saveErr
                        : 'Notes save to this day. Journaled days show a dot on the calendar.'}
                    </p>
                  </div>
                </div>
              )}
            </div>

            <div className="pf-cal__foot">
              <div className="pf-cal__foot-item">
                <span className="lbl">Trading days</span>
                <span className="val mono">{cal.totals.tradingDays}</span>
              </div>
              <div className="pf-cal__foot-item">
                <span className="lbl">Winning days</span>
                <span className="val mono">{cal.totals.winningDays}</span>
              </div>
              <div className="pf-cal__foot-item">
                <span className="lbl">Trades</span>
                <span className="val mono">{cal.totals.tradeCount}</span>
              </div>
              <div className="pf-cal__foot-item">
                <span className="lbl">Net P&amp;L</span>
                <span className={`val mono ${cal.totals.totalPnl >= 0 ? 'pos' : 'neg'}`}>
                  {fmtMoney(cal.totals.totalPnl, { sign: true })}
                </span>
              </div>
            </div>
          </div>
        )}
      </div>

      {
 }
      <div className="pf-card">
        <div className="pf-card__head">
          <div className="pf-card__title">Recent journal entries</div>
          <div className="pf-card__label">{entries.length} {entries.length === 1 ? 'entry' : 'entries'}</div>
        </div>

        {entries.length > 0 ? (
          <div className="pf-journal-list">
            {entries.map((e) => (
              <div className="pf-journal-entry" key={e.date}>
                <div className="pf-journal-entry__date mono">
                  {new Date(e.date + 'T00:00:00Z').toLocaleDateString('en-US', {
                    month: 'short', day: 'numeric', timeZone: 'UTC',
                  })}
                </div>
                <div className="pf-journal-entry__body">
                  {e.tags.length > 0 && (
                    <div className="pf-cal__tags pf-journal-entry__tags">
                      {e.tags.map((t) => (
                        <span className="pf-cal__tag on" key={t}>{t}</span>
                      ))}
                    </div>
                  )}
                  {e.note.trim() && <p className="pf-journal-entry__note">{e.note}</p>}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="pf-empty">
            <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
            </svg>
            <div className="pf-empty__title">No journal entries yet</div>
            <p className="pf-empty__sub">
              Click a day on the calendar above to review that day&rsquo;s trades and write your reflection.
              Your notes will collect here.
            </p>
          </div>
        )}
      </div>
    </>
  )
}
