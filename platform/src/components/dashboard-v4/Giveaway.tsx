'use client'

import { BRAND } from '@/config/brand'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Icon } from './icons'
import GiveawayEnter from './GiveawayEnter'
import { GIVEAWAY_END_LABEL } from '@/config/giveaway'
import {
  V4_GIVEAWAY_DEADLINE,
  V4_GIVEAWAY_ELIGIBILITY,
  V4_GIVEAWAY_STEPS,
  V4_GIVEAWAY_CRITERIA,
} from './demo'

const DISCORD_INVITE = BRAND.community
const OFFICIAL_RULES_HREF = '/legal/giveaway-rules'
const ENTRY_CODE = 'SAMPLE'

type GiveTab = 'overview' | 'enter' | 'rules'

const TABS: { key: GiveTab; label: string }[] = [
  { key: 'overview', label: 'Overview' },
  { key: 'enter', label: 'Enter & Showcase' },
  { key: 'rules', label: 'Rules' },
]

function useCountdown(targetIso: string) {
  const target = useMemo(() => new Date(targetIso).getTime(), [targetIso])
  const [mounted, setMounted] = useState(false)
  const [now, setNow] = useState<number>(target)

  useEffect(() => {
    setMounted(true)
    setNow(Date.now())
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])

  const diff = Math.max(0, target - now)
  const totalHours = diff / 3600000
  const days = Math.floor(diff / 86400000)
  const hours = Math.floor((diff % 86400000) / 3600000)
  const mins = Math.floor((diff % 3600000) / 60000)
  const secs = Math.floor((diff % 60000) / 1000)
  return {
    mounted,
    days,
    hours,
    mins,
    secs,
    ended: mounted && diff === 0,
    urgent: mounted && diff > 0 && totalHours < 48,
    finalHours: mounted && diff > 0 && totalHours < 24,
  }
}

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

export default function Giveaway() {
  const cd = useCountdown(V4_GIVEAWAY_DEADLINE)
  const elig = V4_GIVEAWAY_ELIGIBILITY

  const [tab, setTab] = useState<GiveTab>('overview')
  const tabRefs = useRef<Record<GiveTab, HTMLButtonElement | null>>({
    overview: null,
    enter: null,
    rules: null,
  })

  const onTabKeyDown = (e: React.KeyboardEvent, idx: number) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return
    e.preventDefault()
    const dir = e.key === 'ArrowRight' ? 1 : -1
    const nextIdx = (idx + dir + TABS.length) % TABS.length
    const nextKey = TABS[nextIdx].key
    setTab(nextKey)
    tabRefs.current[nextKey]?.focus()
  }

  const panelId = (k: GiveTab) => `pf-give-panel-${k}`
  const tabId = (k: GiveTab) => `pf-give-tab-${k}`

  return (
    <>
      { }
      <div className="pf-v4__section-head">
        <div>
          <div className="pf-v4__eyebrow">Skill contest</div>
          <h2>Win a prize</h2>
          <p>
            A judged video contest for {BRAND.name} traders. Get a {BRAND.name} account started January 1 or
            later, join the Discord, post and tag {BRAND.name}, then submit your entry. The {BRAND.name} judges
            pick the winner on merit. No random draw.
          </p>
        </div>
      </div>

      { }
      <div
        className={`pf-card pf-card--accent pf-give__header ${
          cd.urgent ? 'is-urgent' : ''
        }`}
      >
        <div className="pf-give__header-prize">
          <span className="pf-give__hero-tag">
            <Icon name="trophy" />
            Grand prize
          </span>
          <h3 className="pf-give__header-name">A prize</h3>

          <div className="pf-give__chips">
            <span className={`pf-give__chip ${elig.hasActiveAccount ? 'is-ok' : 'is-no'}`}>
              <Icon name={elig.hasActiveAccount ? 'certificates' : 'plus'} />
              {elig.hasActiveAccount ? 'Eligible account active' : 'Eligible account required'}
            </span>
            { }
            {elig.inDiscord ? (
              <span className="pf-give__chip is-ok">
                <Icon name="discord" />
                Discord joined
              </span>
            ) : (
              <a
                className="pf-give__chip pf-give__chip--action is-no"
                href={DISCORD_INVITE}
                target="_blank"
                rel="noopener noreferrer"
              >
                <Icon name="discord" />
                Discord required
              </a>
            )}
          </div>
        </div>

        <div className="pf-give__header-count">
          <div className="pf-give__count-label">
            Entries close in
            {cd.finalHours && !cd.ended && (
              <span className="pf-give__final-hours">Final hours</span>
            )}
          </div>
          {cd.ended ? (
            <div className="pf-give__count-ended">This giveaway has ended</div>
          ) : (
            <div className={`pf-give__count ${cd.urgent ? 'is-urgent' : ''}`}>
              <div className="pf-give__count-unit">
                <span className="pf-give__count-num mono">{cd.mounted ? pad(cd.days) : '--'}</span>
                <span className="pf-give__count-cap">Days</span>
              </div>
              <div className="pf-give__count-sep">:</div>
              <div className="pf-give__count-unit">
                <span className="pf-give__count-num mono">{cd.mounted ? pad(cd.hours) : '--'}</span>
                <span className="pf-give__count-cap">Hrs</span>
              </div>
              <div className="pf-give__count-sep">:</div>
              <div className="pf-give__count-unit">
                <span className="pf-give__count-num mono">{cd.mounted ? pad(cd.mins) : '--'}</span>
                <span className="pf-give__count-cap">Min</span>
              </div>
              <div className="pf-give__count-sep">:</div>
              <div className="pf-give__count-unit">
                <span className="pf-give__count-num mono">{cd.mounted ? pad(cd.secs) : '--'}</span>
                <span className="pf-give__count-cap">Sec</span>
              </div>
            </div>
          )}
          { }
          <div className="pf-give__count-ends">Ends {GIVEAWAY_END_LABEL}</div>
        </div>
      </div>

      { }
      <div className="pf-tabs pf-tabs--scroll pf-give__tabs" role="tablist" aria-label="Giveaway sections">
        {TABS.map((t, i) => (
          <button
            key={t.key}
            ref={(el) => {
              tabRefs.current[t.key] = el
            }}
            type="button"
            role="tab"
            id={tabId(t.key)}
            aria-selected={tab === t.key}
            aria-controls={panelId(t.key)}
            tabIndex={tab === t.key ? 0 : -1}
            className={`pf-tab ${tab === t.key ? 'active' : ''}`}
            onClick={() => setTab(t.key)}
            onKeyDown={(e) => onTabKeyDown(e, i)}
          >
            {t.label}
          </button>
        ))}
      </div>

      { }
      {tab === 'overview' && (
        <div role="tabpanel" id={panelId('overview')} aria-labelledby={tabId('overview')}>
          { }
          <div className="pf-card">
            <div className="pf-give__showcase">
              <div className="pf-give__showcase-art" role="img" aria-label="Stylized luxury watch render (placeholder for a licensed asset)">
                <span className="pf-give__showcase-frame">
                  <Icon name="watch" />
                </span>
                <span className="pf-give__showcase-tag">Placeholder render</span>
              </div>
              <div className="pf-give__showcase-body">
                <span className="pf-give__hero-tag">
                  <Icon name="trophy" />
                  Grand prize
                </span>
                <h3 className="pf-give__hero-prize">A prize on the line</h3>
                <p className="pf-give__hero-line">
                  Show the {BRAND.name} judges why it should be you. Public video application, judged on
                  skill. No random draw.
                </p>
              </div>
            </div>
          </div>

          { }
          <div className="pf-card">
            <div className="pf-card__head">
              <div className="pf-card__title">Your eligibility</div>
              <div className="pf-card__label">2 requirements</div>
            </div>

            <div className="pf-give__elig">
              { }
              <div className={`pf-give__elig-row ${elig.hasActiveAccount ? 'is-ok' : 'is-no'}`}>
                <span className="pf-give__elig-mark">
                  <Icon name={elig.hasActiveAccount ? 'certificates' : 'plus'} />
                </span>
                <div className="pf-give__elig-body">
                  <div className="pf-give__elig-title">Active {BRAND.name} account (opened January 1, 2000 or later)</div>
                  <div className="pf-give__elig-sub">
                    Your {BRAND.name} account must be started on or after January 1, 2000. Older accounts are
                    not eligible.
                  </div>
                </div>
                {elig.hasActiveAccount ? (
                  <span className="pf-give__elig-state is-ok">Eligible</span>
                ) : (
                  <div className="pf-give__elig-cta">
                    <span className="pf-give__code">
                      Use code <strong className="mono">{ENTRY_CODE}</strong> for 40% off an Electric account
                    </span>
                    <a className="pf-give__btn" href="/accounts">
                      Get funded
                    </a>
                  </div>
                )}
              </div>

              { }
              <div className={`pf-give__elig-row ${elig.inDiscord ? 'is-ok' : 'is-no'}`}>
                <span className="pf-give__elig-mark">
                  <Icon name="discord" />
                </span>
                <div className="pf-give__elig-body">
                  <div className="pf-give__elig-title">Member of the {BRAND.name} Discord</div>
                  <div className="pf-give__elig-sub">
                    {elig.inDiscord
                      ? `You are in the ${BRAND.name} Discord.`
                      : `Required to enter. Join the ${BRAND.name} Discord to qualify.`}
                  </div>
                </div>
                {elig.inDiscord ? (
                  <span className="pf-give__elig-state is-ok">Joined</span>
                ) : (
                  <a
                    className="pf-give__btn"
                    href={DISCORD_INVITE}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    <Icon name="discord" />
                    Join Discord
                  </a>
                )}
              </div>
            </div>
          </div>

          { }
          <div className="pf-card">
            <div className="pf-card__head">
              <div className="pf-card__title">How to enter</div>
              <div className="pf-card__label">3 steps</div>
            </div>
            <ol className="pf-give__steps">
              {V4_GIVEAWAY_STEPS.map((s) => (
                <li className="pf-give__step" key={s.n}>
                  <span className="pf-give__step-num mono">{s.n}</span>
                  <div>
                    <div className="pf-give__step-title">{s.title}</div>
                    <div className="pf-give__step-body">{s.body}</div>
                  </div>
                </li>
              ))}
            </ol>
          </div>

          { }
          <div className="pf-card">
            <div className="pf-card__head">
              <div className="pf-card__title">How winners are judged</div>
              <div className="pf-card__label">Skill, not chance</div>
            </div>
            <p className="pf-give__criteria-lead">
              Winners are judged on creativity, effort, and reach.
            </p>
            <div className="pf-give__criteria">
              {V4_GIVEAWAY_CRITERIA.map((c) => (
                <div className="pf-give__crit" key={c.label}>
                  <div className="pf-give__crit-top">
                    <span className="pf-give__crit-dot" aria-hidden="true" />
                    <span className="pf-give__crit-label">{c.label}</span>
                  </div>
                  <div className="pf-give__crit-note">{c.note}</div>
                </div>
              ))}
            </div>
            <p className="pf-give__criteria-note">
              Creativity leads. Chosen by {BRAND.name} judges on merit, no random draw. The strongest
              content wins.
            </p>
          </div>

          { }
          <div className="pf-card">
            <div className="pf-give__cta-block">
              <a className="pf-give__btn pf-give__btn--lg" href="/accounts">
                <Icon name="trophy" />
                Get funded
              </a>
              <a
                className="pf-give__btn"
                href={DISCORD_INVITE}
                target="_blank"
                rel="noopener noreferrer"
              >
                <Icon name="discord" />
                Join Discord
              </a>
            </div>
            <p className="pf-give__cta-note">
              Use code <strong className="mono">{ENTRY_CODE}</strong> for 40% off an Electric account.
            </p>
            <a
              className="pf-give__rules-link"
              href={OFFICIAL_RULES_HREF}
              target="_blank"
              rel="noopener noreferrer"
            >
              Read the full Official Contest Rules
            </a>
          </div>
        </div>
      )}

      { }
      {tab === 'enter' && (
        <div role="tabpanel" id={panelId('enter')} aria-labelledby={tabId('enter')}>
          <GiveawayEnter />
        </div>
      )}

      {tab === 'rules' && (
        <div
          className="pf-card"
          role="tabpanel"
          id={panelId('rules')}
          aria-labelledby={tabId('rules')}
        >
          <div className="pf-card__head">
            <div className="pf-card__title">Rules and fine print</div>
            <div className="pf-card__label">Read before you enter</div>
          </div>

          <div className="pf-give__rules pf-give__rules--open">
            <p className="pf-give__rules-lead">
              <strong>Must hold an active {BRAND.name} account opened on or after January 1, 2000.</strong>{' '}
              Older accounts are not eligible.
            </p>
            <ul className="pf-give__rules-list">
              <li>Must hold an active {BRAND.name} account opened on or after January 1, 2000.</li>
              <li>Must be a member of the {BRAND.name} Discord.</li>
              <li>Post creative content that promotes {BRAND.name}, tag {BRAND.name}, and submit your entry.</li>
              <li>
                Your video is an endorsement. Include a clear <strong>#ad</strong> disclosure on
                every entry.
              </li>
              <li>The winner is responsible for shipping, import, taxes, and fees.</li>
            </ul>
            <p className="pf-give__rules-disclaimer">
              Not sponsored or endorsed by Instagram, TikTok, or X.
            </p>
            <a
              className="pf-give__rules-link"
              href={OFFICIAL_RULES_HREF}
              target="_blank"
              rel="noopener noreferrer"
            >
              Read the full Official Contest Rules
            </a>
          </div>
        </div>
      )}
    </>
  )
}
