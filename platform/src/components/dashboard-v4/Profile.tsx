'use client'

import { useState } from 'react'
import { Icon } from './icons'
import { fmtMoney } from './demo'
import { useIsLive } from './live/V4Mode'
import { useLiveProfile, useLiveBilling } from './live/hooks'
import { saveProfile, savePassword } from './live/fetchers'

type ProfileTab = 'details' | 'billing' | 'payment' | 'preferences'

const TABS: { key: ProfileTab; label: string }[] = [
  { key: 'details', label: 'Profile Details' },
  { key: 'billing', label: 'Billing History' },
  { key: 'payment', label: 'Payment Methods' },
  { key: 'preferences', label: 'Preferences' },
]

const BILLING_ROWS = [
  { date: 'Jun 12, 2026', item: 'Gas 100K Evaluation', amount: '$549', status: 'Paid' },
  { date: 'Jun 10, 2026', item: 'Diesel 150K Evaluation', amount: '$799', status: 'Paid' },
  { date: 'May 28, 2026', item: 'Trade Through the Heat (Power-Up)', amount: '$300', status: 'Paid' },
  { date: 'May 15, 2026', item: 'Electric 50K Evaluation', amount: '$349', status: 'Paid' },
]

export default function Profile() {
  const [tab, setTab] = useState<ProfileTab>('details')

  return (
    <>
      <div className="pf-v4__section-head">
        <div>
          <div className="pf-v4__eyebrow">Account</div>
          <h2>Profile</h2>
          <p>Your account details, billing history, payment methods, and preferences.</p>
        </div>
      </div>

      { }
      <div className="pf-tabs pf-tabs--scroll pf-prof__tabs" role="tablist" aria-label="Profile sections">
        {TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={tab === t.key}
            className={`pf-tab ${tab === t.key ? 'active' : ''}`}
            onClick={() => setTab(t.key)}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'details' && <ProfileDetails />}
      {tab === 'billing' && <BillingHistory />}
      {tab === 'payment' && <PaymentMethods />}
      {tab === 'preferences' && <Preferences />}
    </>
  )
}

function ProfileDetails() {
  const live = useIsLive()
  if (!live) return <ProfileDetailsDemo />
  return <ProfileDetailsLive />
}

function ProfileDetailsDemo() {
  return (
    <div className="pf-v4__grid pf-v4__grid--2">
      { }
      <div className="pf-card">
        <div className="pf-card__head">
          <div className="pf-card__title">Account Information</div>
        </div>
        <div className="pf-set__form">
          <label className="pf-field">
            <span className="pf-field__label">
              Email <span className="pf-field__ro">Read only</span>
            </span>
            <div className="pf-field__static">trader@example.test</div>
          </label>
          <label className="pf-field">
            <span className="pf-field__label">
              Username <span className="pf-field__ro">Read only</span>
            </span>
            <div className="pf-field__static">jordandoe</div>
          </label>
          <label className="pf-field">
            <span className="pf-field__label">Nickname</span>
            <input className="pf-field__input" defaultValue="jordandoe" />
          </label>
          <div className="pf-prof__row2">
            <label className="pf-field">
              <span className="pf-field__label">First name</span>
              <input className="pf-field__input" defaultValue="Jordan" />
            </label>
            <label className="pf-field">
              <span className="pf-field__label">Last name</span>
              <input className="pf-field__input" defaultValue="Doe" />
            </label>
          </div>
          <label className="pf-field">
            <span className="pf-field__label">Phone</span>
            <input className="pf-field__input" defaultValue="(202) 555-0142" type="tel" />
          </label>
          <label className="pf-field">
            <span className="pf-field__label">Company (optional)</span>
            <input className="pf-field__input" placeholder="Company name" />
          </label>
        </div>
      </div>

      { }
      <div className="pf-card">
        <div className="pf-card__head">
          <div className="pf-card__title">Billing Address</div>
        </div>
        <div className="pf-set__form">
          <label className="pf-field">
            <span className="pf-field__label">Address line 1</span>
            <input className="pf-field__input" defaultValue="100 Example Street" />
          </label>
          <label className="pf-field">
            <span className="pf-field__label">Address line 2 (optional)</span>
            <input className="pf-field__input" placeholder="Apartment, suite, etc." />
          </label>
          <div className="pf-prof__row2">
            <label className="pf-field">
              <span className="pf-field__label">City</span>
              <input className="pf-field__input" defaultValue="Sample City" />
            </label>
            <label className="pf-field">
              <span className="pf-field__label">State / Province</span>
              <input className="pf-field__input" defaultValue="CA" />
            </label>
          </div>
          <div className="pf-prof__row2">
            <label className="pf-field">
              <span className="pf-field__label">Country</span>
              <select className="pf-field__input" defaultValue="US">
                <option value="US">United States</option>
                <option value="CA">Canada</option>
                <option value="GB">United Kingdom</option>
                <option value="AU">Australia</option>
              </select>
            </label>
            <label className="pf-field">
              <span className="pf-field__label">ZIP / Postal code</span>
              <input className="pf-field__input mono" defaultValue="00000" />
            </label>
          </div>
        </div>
      </div>

      <div className="pf-prof__save-bar">
        <button type="button" className="pf-set__save" disabled title="Preview only">
          Save Changes
        </button>
      </div>
    </div>
  )
}

function ProfileDetailsLive() {
  const { data: me, loading, error, reload } = useLiveProfile()
  const user = me?.user

  const [name, setName] = useState('')
  const [surname, setSurname] = useState('')
  const [phone, setPhone] = useState('')
  const [address, setAddress] = useState('')
  const [city, setCity] = useState('')
  const [state, setState] = useState('')
  const [country, setCountry] = useState('')
  const [postalCode, setPostalCode] = useState('')
  const [seeded, setSeeded] = useState(false)

  const [saving, setSaving] = useState(false)
  const [saveOk, setSaveOk] = useState(false)
  const [saveErr, setSaveErr] = useState<string | null>(null)

  if (user && !seeded) {
    setName(user.name ?? '')
    setSurname(user.surname ?? '')
    setPhone(user.phone ?? '')
    setAddress(user.address ?? '')
    setCity(user.city ?? '')
    setState(user.state ?? '')
    setCountry(user.country ?? '')
    setPostalCode(user.postalCode ?? '')
    setSeeded(true)
  }

  if (!user && loading) {
    return (
      <div className="pf-card">
        <div className="pf-empty">Loading…</div>
      </div>
    )
  }
  if (!user) {
    return (
      <div className="pf-card">
        <div className="pf-empty">
          {error ? 'Could not load your profile.' : 'Profile unavailable.'}{' '}
          <button type="button" className="pf-prof__link" onClick={reload}>
            Retry
          </button>
        </div>
      </div>
    )
  }

  const onSave = async () => {
    setSaving(true)
    setSaveOk(false)
    setSaveErr(null)
    try {
      await saveProfile({ name, surname, phone, country, address, city, state, postalCode })
      setSaveOk(true)
      reload()
    } catch (e: any) {
      setSaveErr(e?.message || 'Could not save changes.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="pf-v4__grid pf-v4__grid--2">
      { }
      <div className="pf-card">
        <div className="pf-card__head">
          <div className="pf-card__title">Account Information</div>
        </div>
        <div className="pf-set__form">
          <label className="pf-field">
            <span className="pf-field__label">
              Email <span className="pf-field__ro">Read only</span>
            </span>
            <div className="pf-field__static">{user.email || '—'}</div>
          </label>
          { }
          <div className="pf-prof__row2">
            <label className="pf-field">
              <span className="pf-field__label">First name</span>
              <input
                className="pf-field__input"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label className="pf-field">
              <span className="pf-field__label">Last name</span>
              <input
                className="pf-field__input"
                value={surname}
                onChange={(e) => setSurname(e.target.value)}
              />
            </label>
          </div>
          <label className="pf-field">
            <span className="pf-field__label">Phone</span>
            <input
              className="pf-field__input"
              type="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
            />
          </label>
        </div>
      </div>

      { }
      <div className="pf-card">
        <div className="pf-card__head">
          <div className="pf-card__title">Billing Address</div>
        </div>
        <div className="pf-set__form">
          <label className="pf-field">
            <span className="pf-field__label">Address line 1</span>
            <input
              className="pf-field__input"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
            />
          </label>
          { }
          <div className="pf-prof__row2">
            <label className="pf-field">
              <span className="pf-field__label">City</span>
              <input
                className="pf-field__input"
                value={city}
                onChange={(e) => setCity(e.target.value)}
              />
            </label>
            <label className="pf-field">
              <span className="pf-field__label">State / Province</span>
              <input
                className="pf-field__input"
                value={state}
                onChange={(e) => setState(e.target.value)}
              />
            </label>
          </div>
          <div className="pf-prof__row2">
            <label className="pf-field">
              <span className="pf-field__label">Country</span>
              <input
                className="pf-field__input"
                value={country}
                onChange={(e) => setCountry(e.target.value)}
              />
            </label>
            <label className="pf-field">
              <span className="pf-field__label">ZIP / Postal code</span>
              <input
                className="pf-field__input mono"
                value={postalCode}
                onChange={(e) => setPostalCode(e.target.value)}
              />
            </label>
          </div>
        </div>
      </div>

      <div className="pf-prof__save-bar">
        {saveOk && <span className="pf-field__ro">Saved</span>}
        {saveErr && <span className="pf-field__ro">{saveErr}</span>}
        <button type="button" className="pf-set__save" onClick={onSave} disabled={saving}>
          {saving ? 'Saving…' : 'Save Changes'}
        </button>
      </div>
    </div>
  )
}

function BillingHistory() {
  const live = useIsLive()
  if (!live) return <BillingHistoryDemo />
  return <BillingHistoryLive />
}

function BillingHistoryDemo() {
  const empty = false
  return (
    <div className="pf-card">
      <div className="pf-card__head">
        <div className="pf-card__title">Order &amp; Billing History</div>
        <div className="pf-card__label">{BILLING_ROWS.length} orders</div>
      </div>

      {empty ? (
        <div className="pf-prof__empty">
          <div className="pf-prof__empty-emblem">
            <Icon name="receipt" />
          </div>
          <div className="pf-prof__empty-title">No orders yet</div>
          <div className="pf-prof__empty-body">
            Your evaluations, funded accounts, and Power-Up purchases will appear here.
          </div>
        </div>
      ) : (
        <div className="pf-table-wrap">
          <table className="pf-table">
            <thead>
              <tr>
                <th className="when">Date</th>
                <th>Item</th>
                <th className="num">Amount</th>
                <th>Status</th>
                <th className="num">Invoice</th>
              </tr>
            </thead>
            <tbody>
              {BILLING_ROWS.map((r, i) => (
                <tr key={i}>
                  <td className="when mono">{r.date}</td>
                  <td className="sym">{r.item}</td>
                  <td className="num mono">{r.amount}</td>
                  <td>
                    <span className="pf-acct__pill pf-acct__pill--emerald">{r.status}</span>
                  </td>
                  <td className="num">
                    <button type="button" className="pf-prof__link" disabled title="Preview only">
                      <Icon name="download" /> PDF
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

function billingItemLabel(paymentType: string | null | undefined): string {
  const t = String(paymentType || '').toLowerCase()
  if (t.startsWith('powerup')) return 'Power-Up'
  if (t.startsWith('funded')) return 'Funded account'
  return 'Evaluation'
}

function BillingHistoryLive() {
  const { data: bill, loading, error, reload } = useLiveBilling(true)
  const payments: any[] = Array.isArray(bill?.payments) ? bill.payments : []

  if (!bill && loading) {
    return (
      <div className="pf-card">
        <div className="pf-empty">Loading…</div>
      </div>
    )
  }

  return (
    <div className="pf-card">
      <div className="pf-card__head">
        <div className="pf-card__title">Order &amp; Billing History</div>
        {!!payments.length && (
          <div className="pf-card__label">
            {payments.length} {payments.length === 1 ? 'order' : 'orders'}
          </div>
        )}
      </div>

      {!bill && error ? (
        <div className="pf-empty">
          Could not load your order history.{' '}
          <button type="button" className="pf-prof__link" onClick={reload}>
            Retry
          </button>
        </div>
      ) : payments.length === 0 ? (
        <div className="pf-prof__empty">
          <div className="pf-prof__empty-emblem">
            <Icon name="receipt" />
          </div>
          <div className="pf-prof__empty-title">No orders yet</div>
          <div className="pf-prof__empty-body">
            Your evaluations, funded accounts, and Power-Up purchases will appear here.
          </div>
        </div>
      ) : (
        <div className="pf-table-wrap">
          <table className="pf-table">
            <thead>
              <tr>
                <th className="when">Date</th>
                <th>Item</th>
                <th className="num">Amount</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {payments.map((p) => {
                const d = p.createdAt ? new Date(p.createdAt) : null
                const dateLabel = d && !isNaN(d.getTime()) ? d.toLocaleDateString() : '—'
                const cur = String(p.currency || 'usd').toUpperCase()
                return (
                  <tr key={p.id}>
                    <td className="when mono">{dateLabel}</td>
                    <td className="sym">{billingItemLabel(p.paymentType)}</td>
                    <td className="num mono">
                      {fmtMoney(Number(p.amount ?? 0) / 100)} {cur}
                    </td>
                    <td>
                      <span className="pf-acct__pill pf-acct__pill--emerald">{p.status || '—'}</span>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

function PaymentMethods() {
  const live = useIsLive()
  if (live) {
    return (
      <div className="pf-card">
        <div className="pf-card__head">
          <div className="pf-card__title">Saved payment methods</div>
        </div>
        <div className="pf-prof__empty">
          <div className="pf-prof__empty-emblem">
            <Icon name="card" />
          </div>
          <div className="pf-prof__empty-title">No saved cards</div>
          <div className="pf-prof__empty-body">
            For your security, card details are entered fresh at checkout and never stored on our
            servers.
          </div>
        </div>
      </div>
    )
  }

  const cards = [
    { brand: 'Visa', last4: '0000', exp: '08 / 28', primary: true },
    { brand: 'Mastercard', last4: '1111', exp: '02 / 27', primary: false },
  ]
  return (
    <div className="pf-card">
      <div className="pf-card__head">
        <div className="pf-card__title">Saved payment methods</div>
      </div>
      <div className="pf-prof__cards">
        {cards.map((c) => (
          <div className="pf-prof__card-row" key={c.last4}>
            <div className="pf-prof__card-emblem">
              <Icon name="card" />
            </div>
            <div className="pf-prof__card-meta">
              <div className="pf-prof__card-brand">
                {c.brand} <span className="mono">•••• {c.last4}</span>
                {c.primary && <span className="pf-acct__pill pf-acct__pill--emerald">Primary</span>}
              </div>
              <div className="pf-prof__card-exp mono">Expires {c.exp}</div>
            </div>
            <button type="button" className="pf-prof__link" disabled title="Preview only">
              Remove
            </button>
          </div>
        ))}

        <button type="button" className="pf-prof__addcard" disabled title="Preview only">
          <Icon name="plus" />
          Add payment method
        </button>
      </div>
    </div>
  )
}

function Preferences() {
  const live = useIsLive()
  const [notifs, setNotifs] = useState({
    payouts: true,
    objectives: true,
    breach: true,
    marketing: false,
  })
  const toggle = (k: keyof typeof notifs) => setNotifs((n) => ({ ...n, [k]: !n[k] }))

  const [curPw, setCurPw] = useState('')
  const [newPw, setNewPw] = useState('')
  const [pwSaving, setPwSaving] = useState(false)
  const [pwOk, setPwOk] = useState(false)
  const [pwErr, setPwErr] = useState<string | null>(null)

  const onUpdatePassword = async () => {
    setPwSaving(true)
    setPwOk(false)
    setPwErr(null)
    try {
      await savePassword(curPw, newPw)
      setPwOk(true)
      setCurPw('')
      setNewPw('')
    } catch (e: any) {
      setPwErr(e?.message || 'Could not update password.')
    } finally {
      setPwSaving(false)
    }
  }

  return (
    <div className="pf-v4__grid pf-v4__grid--2">
      { }
      <div className="pf-card">
        <div className="pf-card__head">
          <div className="pf-card__title">Security</div>
        </div>
        <div className="pf-set__form">
          <label className="pf-field">
            <span className="pf-field__label">Current password</span>
            <input
              className="pf-field__input"
              type="password"
              placeholder="••••••••"
              value={live ? curPw : ''}
              defaultValue={live ? undefined : ''}
              onChange={live ? (e) => setCurPw(e.target.value) : undefined}
              readOnly={!live}
            />
          </label>
          <label className="pf-field">
            <span className="pf-field__label">New password</span>
            <input
              className="pf-field__input"
              type="password"
              placeholder="••••••••"
              value={live ? newPw : ''}
              defaultValue={live ? undefined : ''}
              onChange={live ? (e) => setNewPw(e.target.value) : undefined}
              readOnly={!live}
            />
          </label>
          {live ? (
            <>
              {pwOk && <span className="pf-field__ro">Password updated</span>}
              {pwErr && <span className="pf-field__ro">{pwErr}</span>}
              <button
                type="button"
                className="pf-set__save"
                onClick={onUpdatePassword}
                disabled={pwSaving || !curPw || !newPw}
              >
                {pwSaving ? 'Updating…' : 'Update password'}
              </button>
            </>
          ) : (
            <button type="button" className="pf-set__save" disabled title="Preview only">
              Update password
            </button>
          )}
        </div>
      </div>

      { }
      <div className="pf-card">
        <div className="pf-card__head">
          <div className="pf-card__title">Notifications</div>
          <div className="pf-card__label">Preferences are local only — not yet saved</div>
        </div>
        <div className="pf-set__toggles">
          {([
            ['payouts', 'Payout updates', 'Status changes on your payout requests.'],
            ['objectives', 'Objective progress', 'When you clear a trading day or winning day.'],
            ['breach', 'Risk alerts', 'When you approach a drawdown or loss limit.'],
            ['marketing', 'Product news', 'New account styles, perks, and offers.'],
          ] as [keyof typeof notifs, string, string][]).map(([key, label, body]) => (
            <div className="pf-toggle-row" key={key}>
              <div>
                <div className="pf-toggle-row__label">{label}</div>
                <div className="pf-toggle-row__body">{body}</div>
              </div>
              <button
                type="button"
                className={`pf-toggle ${notifs[key] ? 'on' : ''}`}
                role="switch"
                aria-checked={notifs[key]}
                aria-label={label}
                onClick={() => toggle(key)}
              >
                <span className="pf-toggle__knob" />
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
