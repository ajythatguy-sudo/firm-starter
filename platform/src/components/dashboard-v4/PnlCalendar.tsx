'use client'

import { useState } from 'react'
import {
  fmtMoney,
  currentMonth,
  maskVolId,
  type V4Account,
} from './demo'
import { useV4Calendar, useV4DayTrades } from './live/hooks'

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
]

export const JOURNAL_TAGS = [
  { id: 'good', label: 'Good trade', tone: 'pos' as const },
  { id: 'mistake', label: 'Mistake', tone: 'neg' as const },
  { id: 'overtraded', label: 'Overtraded', tone: 'neg' as const },
  { id: 'disciplined', label: 'Disciplined', tone: 'pos' as const },
  { id: 'revenge', label: 'Revenge trade', tone: 'neg' as const },
]

export interface JournalEntry {
  note: string
  tags: string[]
}

export type JournalMap = Record<string, JournalEntry>

export function journalKey(accountId: string, date: string): string {
  return `${accountId}|${date}`
}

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
  if (s < 60) return `${s}s`
  const m = Math.round(s / 60)
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  return `${h}h ${m % 60}m`
}

function fmtTime(iso: string): string {
  return new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
}

export default function PnlCalendar({
  account,
  compact = false,
  journal,
  onSaveJournal,
}: {
  account: V4Account
  compact?: boolean

  journal?: JournalMap

  onSaveJournal?: (date: string, entry: JournalEntry) => void
}) {
  const [month, setMonth] = useState(currentMonth())
  const [selected, setSelected] = useState<string | null>(null)
  const { data: cal, loading } = useV4Calendar(account, month)
  const todayStr = new Date().toISOString().slice(0, 10)
  const selectedDay = selected && cal ? cal.days.find((d) => d.date === selected) ?? null : null

  const interactive = !!onSaveJournal

  const { data: dayTradesData } = useV4DayTrades(account, selectedDay?.date ?? null)
  const dayTrades = dayTradesData ?? []

  const hasNote = (date: string): boolean => {
    if (!journal) return false
    const e = journal[journalKey(account.id, date)]
    return !!e && (e.note.trim().length > 0 || e.tags.length > 0)
  }

  const selKey = selectedDay ? journalKey(account.id, selectedDay.date) : ''
  const selEntry: JournalEntry = (journal && journal[selKey]) || { note: '', tags: [] }

  const toggleTag = (tagId: string) => {
    if (!selectedDay || !onSaveJournal) return
    const tags = selEntry.tags.includes(tagId)
      ? selEntry.tags.filter((t) => t !== tagId)
      : [...selEntry.tags, tagId]
    onSaveJournal(selectedDay.date, { ...selEntry, tags })
  }

  if (!cal) {
    return (
      <div className="pf-cal">
        <div className="pf-cal__head">
          <div className="pf-cal__title-wrap">
            <span className="pf-cal__title">{monthTitle(month)}</span>
          </div>
          <div className="pf-cal__nav">
            <button
              type="button"
              aria-label="Previous month"
              onClick={() => { setMonth((m) => shiftMonth(m, -1)); setSelected(null) }}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.4} d="M15 19l-7-7 7-7" />
              </svg>
            </button>
            <button
              type="button"
              aria-label="Next month"
              onClick={() => { setMonth((m) => shiftMonth(m, 1)); setSelected(null) }}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.4} d="M9 5l7 7-7 7" />
              </svg>
            </button>
          </div>
        </div>
        <div className="pf-cal__body">
          <div className="pf-cal__cal">
            <p className="pf-cal__detail-empty">{loading ? 'Loading…' : 'No calendar data.'}</p>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="pf-cal">
      <div className="pf-cal__head">
        <div className="pf-cal__title-wrap">
          <span className="pf-cal__title">{monthTitle(month)}</span>
          {!compact && (
            <span
              className={`pf-cal__total mono ${cal.totals.totalPnl >= 0 ? 'pos' : 'neg'}`}
            >
              {fmtMoney(cal.totals.totalPnl, { sign: true })}
            </span>
          )}
        </div>
        <div className="pf-cal__nav">
          <button
            type="button"
            aria-label="Previous month"
            onClick={() => { setMonth((m) => shiftMonth(m, -1)); setSelected(null) }}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.4} d="M15 19l-7-7 7-7" />
            </svg>
          </button>
          <button
            type="button"
            aria-label="Next month"
            onClick={() => { setMonth((m) => shiftMonth(m, 1)); setSelected(null) }}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.4} d="M9 5l7 7-7 7" />
            </svg>
          </button>
        </div>
      </div>

      { }
      <div className={`pf-cal__body ${interactive && selectedDay ? 'pf-cal__body--split' : ''}`}>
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
              const tappable = day.inMonth && (traded || interactive)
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
                  onClick={() => tappable && setSelected((s) => (s === day.date ? null : day.date))}
                  className={`pf-cal__cell ${day.inMonth ? '' : 'out'} ${tone} ${day.date === todayStr ? 'today' : ''} ${selected === day.date ? 'sel' : ''} ${tappable ? 'tappable' : ''}`}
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

        {
 }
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
              <button type="button" className="pf-cal__detail-close" aria-label="Close day" onClick={() => setSelected(null)}>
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
              {dayTrades.length > 0 ? (
                <div className="pf-cal__trades-list">
                  {dayTrades.map((t) => (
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
            {interactive && (
              <div className="pf-cal__detail-section">
                <div className="pf-cal__detail-label">Journal</div>
                <div className="pf-cal__tags">
                  {JOURNAL_TAGS.map((tag) => (
                    <button
                      type="button"
                      key={tag.id}
                      className={`pf-cal__tag pf-cal__tag--${tag.tone} ${selEntry.tags.includes(tag.id) ? 'on' : ''}`}
                      onClick={() => toggleTag(tag.id)}
                    >
                      {tag.label}
                    </button>
                  ))}
                </div>
                <textarea
                  className="pf-cal__notes"
                  placeholder="What happened today? e.g. Overtraded the open, chased a runner. Stuck to the plan after lunch."
                  value={selEntry.note}
                  onChange={(e) =>
                    onSaveJournal && onSaveJournal(selectedDay.date, { ...selEntry, note: e.target.value })
                  }
                />
                <p className="pf-cal__notes-hint">
                  Notes save to this day automatically. Journaled days show a dot on the calendar.
                </p>
              </div>
            )}
          </div>
        )}
      </div>

      {!compact && (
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
      )}
    </div>
  )
}
