'use client'

import { BRAND } from '@/config/brand'
import { useState, useRef, useEffect } from 'react'

import '@/components/home-v3/home-v3.css'
import '@/components/home-v4/home-v4-page.css'
import HomeNavV3 from '@/components/home-v3/HomeNavV3'
import FooterV3 from '@/components/home-v3/FooterV3'

interface FormData {
  fullName: string
  email: string
  country: string
  discord: string
  primaryPlatform: string
  channelLinks: string
  audienceSize: string
  avgViews: string
  tradingPercent: string
  analyticsLinks: string
  whyPilot: string
  otherFirms: string
  promotionMethods: string[]
  isCurrentTrader: string
  accountEmail: string
  age18: boolean
  understandsFunded: boolean
  noPaidAds: boolean
  ftcDisclosure: boolean
  riskDisclaimer: boolean
  agreeTerms: boolean
}

const EMPTY_FORM: FormData = {
  fullName: '',
  email: '',
  country: '',
  discord: '',
  primaryPlatform: '',
  channelLinks: '',
  audienceSize: '',
  avgViews: '',
  tradingPercent: '',
  analyticsLinks: '',
  whyPilot: '',
  otherFirms: '',
  promotionMethods: [],
  isCurrentTrader: '',
  accountEmail: '',
  age18: false,
  understandsFunded: false,
  noPaidAds: false,
  ftcDisclosure: false,
  riskDisclaimer: false,
  agreeTerms: false,
}

const PROMOTION_METHODS = [
  'YouTube long-form',
  'YouTube Shorts',
  'X posts',
  'Instagram Reels',
  'Instagram Stories',
  'TikTok',
  'Discord',
  'Email newsletter',
  'Live streams',
  'Written content',
  'Other',
]

const STATS = [
  { value: 10, suffix: '%', label: 'Affiliate Commission' },
  { value: 15, suffix: '%', label: 'Ambassador Commission' },
  { value: 3, suffix: '', label: 'Partner Tiers' },
]

interface TierData {
  tierLabel: string
  name: string
  badge: string
  entry: string
  commission: string
  commissionNote: string
  perks: string[]
  badgeColor: string
  badgeBg: string
  borderColor: string
  glowShadow: string
  isFeatured?: boolean
  ctaLabel?: string
  ctaHref?: string
}

const TIERS: TierData[] = [
  {
    tierLabel: 'Tier 1',
    name: 'Affiliate Program',
    badge: 'OPEN APPLICATION',
    entry: `Application based. This is where every ${BRAND.name} partner starts.`,
    commission: '10%',
    commissionNote: 'commission on referred sales',
    perks: [
      'Personalized discount code',
      'Dashboard access',
      'Direct communication channel',
      'Structured onboarding and brand guidelines',
      'Giveaway collaboration opportunities',
      'Performance-based retainer eligibility for top producers',
      'Merch perks',
    ],
    badgeColor: '#d1d5db',
    badgeBg: 'rgba(209,213,219,0.12)',
    borderColor: 'rgba(255,255,255,0.14)',
    glowShadow: '0 0 30px rgba(255,255,255,0.05)',
    ctaLabel: 'Apply Now',
    ctaHref: '#apply-form',
  },
  {
    tierLabel: 'Tier 2',
    name: 'Brand Ambassador Program',
    badge: 'INVITE ONLY',
    entry: 'Invite only or performance-based selection from Tier 1.',
    commission: '15%',
    commissionNote: 'commission on referred sales',
    perks: [
      'Personalized discount code',
      'Dashboard access',
      'Paid live trading session opportunities (Discord)',
      'Structured onboarding and brand guidelines',
      'Event sponsorship opportunities',
      'Direct communication channel',
      'Giveaway collaboration opportunities',
      'Strategic campaign participation',
      'Retainer',
      'Merch perks',
    ],
    badgeColor: '#ff8fa3',
    badgeBg: 'rgba(220,20,60,0.1)',
    borderColor: 'rgba(220,20,60,0.35)',
    glowShadow: '0 0 40px rgba(220,20,60,0.12)',
  },
  {
    tierLabel: 'Tier 3',
    name: `${BRAND.name} Partner Program`,
    badge: 'BESPOKE',
    entry: 'Invite only or performance-based selection. Our highest level of partnership.',
    commission: 'Custom',
    commissionNote: 'bespoke deal with retainer and custom commission rate',
    perks: [
      'Personalized discount code',
      'Dashboard access',
      'Paid live trading session opportunities (Discord)',
      'Structured onboarding and brand guidelines',
      'Event sponsorship opportunities',
      'Direct communication channel',
      'Giveaway collaboration opportunities',
      'Strategic campaign participation',
      'Merch perks',
    ],
    badgeColor: '#DC143C',
    badgeBg: 'rgba(220,20,60,0.15)',
    borderColor: 'rgba(220,20,60,0.5)',
    glowShadow: '0 0 60px rgba(220,20,60,0.25)',
    isFeatured: true,
  },
]

const FAQS = [
  {
    q: 'How do I earn commissions?',
    a: 'You get a personalized discount code. When a trader purchases through your code, you earn your tier commission rate on the sale. Every tier tracks the same way, through your dashboard.',
  },
  {
    q: 'How do payouts work?',
    a: 'All tiers have a $500 minimum per withdraw request. Once your commission balance reaches $500, submit a withdraw request from your dashboard and our team processes it.',
  },
  {
    q: `How do I move up to Brand Ambassador or ${BRAND.name} Partner?`,
    a: 'Tiers 2 and 3 are invite only or performance based. Top-producing Tier 1 affiliates get invited up. There is no separate application, your Tier 1 results are the application.',
  },
  {
    q: 'Can I promote other prop firms at the same time?',
    a: `Contact us at ${BRAND.support} to discuss your situation.`,
  },
  {
    q: `Do I need to be a ${BRAND.name} trader to apply?`,
    a: 'No. Traders get a faster review track, but you can apply without being a current customer.',
  },
  {
    q: 'How do I track my referrals?',
    a: `You can check your portal any time. Log into your ${BRAND.name} account and your referral stats will be there. Questions? Email ${BRAND.support}.`,
  },
]

function IconZero() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <line x1="12" y1="1" x2="12" y2="23" />
      <path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6" />
    </svg>
  )
}

function IconClock() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="10" />
      <polyline points="12 6 12 12 16 14" />
    </svg>
  )
}

function IconShield() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
    </svg>
  )
}

function IconCheck() {
  return (
    <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <polyline points="20 6 9 17 4 12" />
    </svg>
  )
}

function IconCheckSm({ color }: { color: string }) {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0, marginTop: '3px' }}>
      <polyline points="20 6 9 17 4 12" />
    </svg>
  )
}

function SectionHeader({ num, title, sub }: { num: string; title: string; sub?: string }) {
  return (
    <div className="mb-6">
      <div className="flex items-center gap-3">
        <span className="aff-num">{num}</span>
        <h3 className="text-white font-bold text-lg" style={{ letterSpacing: '-0.01em' }}>{title}</h3>
      </div>
      {sub && <p className="text-sm mt-2" style={{ color: '#a1a1aa', paddingLeft: '40px' }}>{sub}</p>}
    </div>
  )
}

export default function CreatorPartnerPage() {
  const [form, setForm] = useState<FormData>(EMPTY_FORM)
  const [submitting, setSubmitting] = useState(false)
  const [submitted, setSubmitted] = useState(false)
  const [errorMsg, setErrorMsg] = useState('')
  const formRef = useRef<HTMLDivElement>(null)

  const statsRef = useRef<HTMLDivElement>(null)
  const [statsVisible, setStatsVisible] = useState(false)
  const [counts, setCounts] = useState([0, 0, 0])

  useEffect(() => {
    const el = statsRef.current
    if (!el) return
    const obs = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) { setStatsVisible(true); obs.disconnect() }
      },
      { threshold: 0.3 }
    )
    obs.observe(el)
    return () => obs.disconnect()
  }, [])

  useEffect(() => {
    if (!statsVisible) return
    const targets = STATS.map(s => s.value)
    const duration = 2200
    const start = Date.now()
    let raf: number
    const update = () => {
      const elapsed = Date.now() - start
      const p = Math.min(elapsed / duration, 1)
      const eased = 1 - Math.pow(1 - p, 3)
      setCounts(targets.map(t => Math.round(t * eased)))
      if (p < 1) { raf = requestAnimationFrame(update) }
    }
    raf = requestAnimationFrame(update)
    return () => cancelAnimationFrame(raf)
  }, [statsVisible])

  function setField(field: keyof FormData, value: string | boolean) {
    setForm(prev => ({ ...prev, [field]: value }))
  }

  function toggleMethod(method: string) {
    setForm(prev => {
      const current = prev.promotionMethods
      return {
        ...prev,
        promotionMethods: current.includes(method)
          ? current.filter(m => m !== method)
          : [...current, method],
      }
    })
  }

  function setAgreements(checked: boolean) {
    setForm(prev => ({
      ...prev,
      age18: checked,
      understandsFunded: checked,
      noPaidAds: checked,
      ftcDisclosure: checked,
      riskDisclaimer: checked,
      agreeTerms: checked,
    }))
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    setErrorMsg('')

    if (!form.fullName.trim()) { setErrorMsg('Full name is required.'); return }
    if (!form.email.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email)) { setErrorMsg('A valid email address is required.'); return }
    if (!form.country.trim()) { setErrorMsg('Country is required.'); return }
    if (!form.primaryPlatform) { setErrorMsg('Select your primary platform.'); return }
    if (!form.channelLinks.trim()) { setErrorMsg('Channel/profile links are required.'); return }
    if (!form.audienceSize) { setErrorMsg('Select your audience size.'); return }
    if (!form.avgViews.trim()) { setErrorMsg('Average views per post is required.'); return }
    if (!form.tradingPercent) { setErrorMsg('Select how much of your content is trading-related.'); return }
    if (!form.whyPilot.trim() || form.whyPilot.trim().length < 50) { setErrorMsg(`Tell us why ${BRAND.name} specifically (50 characters minimum).`); return }
    if (!form.isCurrentTrader) { setErrorMsg(`Please indicate if you are a current ${BRAND.name} trader.`); return }
    if (!form.agreeTerms) { setErrorMsg('Please agree to the Affiliate Program Terms.'); return }

    setSubmitting(true)
    try {
      const res = await fetch('/api/affiliate-apply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form),
      })
      const data = await res.json()
      if (!res.ok || !data.ok) {
        setErrorMsg(data.error || 'Something went wrong. Please try again.')
        setSubmitting(false)
        return
      }
      setSubmitted(true)
    } catch {
      setErrorMsg('Network error. Please try again.')
      setSubmitting(false)
    }
  }

  return (
    <div className="hv4-skin hv4-page">
      {
 }
      <div className="hv4-bgfield" aria-hidden>
        <div className="hv4-glow" />
        <div className="hv4-vignette" />
      </div>
      <div className="hv4-grain" aria-hidden />

      <div className="hv4-content">
      {

 }
      <HomeNavV3 />

      <div className="aff-v4">
      <style>{`
        @keyframes fadeInUp {
          from { opacity: 0; transform: translateY(28px); }
          to { opacity: 1; transform: translateY(0); }
        }
        @keyframes heroGlow {
          0%, 100% { opacity: 0.18; transform: translate(-50%,-50%) scale(1); }
          50% { opacity: 0.28; transform: translate(-50%,-50%) scale(1.08); }
        }
        @keyframes elitePulse {
          0%, 100% { box-shadow: 0 0 40px rgba(220,20,60,0.2), 0 0 0 1px rgba(220,20,60,0.45); }
          50% { box-shadow: 0 0 80px rgba(220,20,60,0.4), 0 0 0 1px rgba(220,20,60,0.6); }
        }
        @keyframes shimmerSweep {
          0% { transform: translateX(-100%) skewX(-15deg); }
          100% { transform: translateX(300%) skewX(-15deg); }
        }
        @keyframes dotBlink {
          0%, 100% { opacity: 1; }
          50% { opacity: 0.3; }
        }
        .tier-card {
          transition: transform 0.35s cubic-bezier(0.22,1,0.36,1), box-shadow 0.35s ease;
        }
        .tier-card:hover {
          transform: translateY(-6px);
        }
        .tier-elite-anim {
          animation: elitePulse 3s ease-in-out infinite;
        }
        .shimmer-line {
          position: absolute;
          top: 0; left: 0;
          width: 40%;
          height: 100%;
          background: linear-gradient(90deg, transparent, rgba(255,255,255,0.06), transparent);
          animation: shimmerSweep 3s ease-in-out infinite;
          pointer-events: none;
        }
        .section-fade {
          animation: fadeInUp 0.7s cubic-bezier(0.22,1,0.36,1) both;
        }
        .live-dot {
          display: inline-block;
          width: 8px; height: 8px;
          border-radius: 50%;
          background: #DC143C;
          animation: dotBlink 1.2s ease-in-out infinite;
          flex-shrink: 0;
        }

        /* ── v4 dark chrome-glass, page-scoped under .aff-v4 ──
           Every section on this page is NATIVELY dark (no light-section
           recoloring hacks). Crimson #dc143c only; emerald only for success. */
        .aff-v4 { color-scheme: dark; }

        /* Dark glass card */
        .aff-v4 .aff-card {
          background: rgba(13,13,16,0.72);
          -webkit-backdrop-filter: blur(18px) saturate(140%);
          backdrop-filter: blur(18px) saturate(140%);
          border: 1px solid rgba(255,255,255,0.08);
          border-radius: 16px;
          box-shadow: 0 24px 60px -30px rgba(0,0,0,0.8);
        }

        /* Numbered section badge */
        .aff-v4 .aff-num {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          width: 28px;
          height: 28px;
          border-radius: 50%;
          background: rgba(220,20,60,0.14);
          border: 1px solid rgba(220,20,60,0.45);
          color: #ff4d6d;
          font-size: 0.8rem;
          font-weight: 700;
          flex-shrink: 0;
        }

        /* Form fields: dark inputs, visible borders, crimson focus ring */
        .aff-v4 .aff-label {
          display: block;
          color: #e4e4e7;
          font-size: 0.85rem;
          font-weight: 600;
          letter-spacing: 0.01em;
          margin-bottom: 6px;
        }
        .aff-v4 .aff-req { color: #ff4d6d; margin-left: 2px; }
        .aff-v4 .aff-opt { color: #71717a; font-weight: 400; }
        .aff-v4 .aff-input {
          width: 100%;
          background: #0d0d10;
          border: 1px solid rgba(255,255,255,0.1);
          border-radius: 10px;
          padding: 11px 14px;
          color: #f4f4f6;
          font-size: 0.9rem;
          line-height: 1.4;
          transition: border-color 0.18s ease, box-shadow 0.18s ease;
        }
        .aff-v4 .aff-input::placeholder { color: #71717a; }
        .aff-v4 .aff-input:focus {
          outline: none;
          border-color: rgba(220,20,60,0.7);
          box-shadow: 0 0 0 3px rgba(220,20,60,0.22);
        }
        .aff-v4 select.aff-input { appearance: auto; }
        .aff-v4 select.aff-input option { background: #0d0d10; color: #f4f4f6; }

        /* Checkbox / radio chips */
        .aff-v4 .aff-chip {
          display: flex;
          align-items: center;
          gap: 8px;
          cursor: pointer;
          user-select: none;
          border: 1px solid rgba(255,255,255,0.1);
          border-radius: 10px;
          padding: 9px 12px;
          font-size: 0.85rem;
          color: #d4d4d8;
          background: rgba(255,255,255,0.02);
          transition: background 0.15s ease, border-color 0.15s ease;
        }
        .aff-v4 .aff-chip:hover {
          background: rgba(255,255,255,0.05);
          border-color: rgba(255,255,255,0.18);
        }

        /* Primary btn -> v4 crimson */
        .aff-v4 .btn.btn-primary {
          background: linear-gradient(180deg, #dc143c 0%, #c41e1e 100%) !important;
          color: #fff !important;
          border: none !important;
          box-shadow: 0 0 28px -2px rgba(220,20,60,0.5) !important;
        }
        .aff-v4 .btn.btn-primary:hover { filter: brightness(1.06); }
        .aff-v4 .text-primary { color: #ff4d6d !important; }
      `}</style>

      { }
      <section style={{ background: '#0A0A0A', position: 'relative', overflow: 'hidden' }} className="py-16 px-4">
        { }
        <div
          style={{
            position: 'absolute',
            top: '50%',
            left: '50%',
            width: '900px',
            height: '600px',
            background: 'radial-gradient(ellipse at center, rgba(220,20,60,0.22) 0%, transparent 65%)',
            animation: 'heroGlow 6s ease-in-out infinite',
            pointerEvents: 'none',
          }}
        />
        { }
        <div
          style={{
            position: 'absolute',
            inset: 0,
            backgroundImage: 'radial-gradient(circle, rgba(255,255,255,0.025) 1px, transparent 1px)',
            backgroundSize: '40px 40px',
            pointerEvents: 'none',
          }}
        />
        <div className="max-w-5xl mx-auto text-center relative section-fade">
          <img
            src="/affiliate-assets/Affiliate2.png"
            alt={`${BRAND.name} Creator Partner Program`}
            className="w-full rounded-2xl mb-12 mx-auto"
            style={{ maxWidth: '960px', display: 'block' }}
          />

          <p
            className="text-xs font-bold tracking-widest uppercase mb-5"
            style={{ color: 'rgba(220,20,60,0.8)', letterSpacing: '0.25em' }}
          >
            {BRAND.name} Partner Program
          </p>

          <h1
            className="font-bold text-white mb-6 leading-none"
            style={{ fontSize: 'clamp(2.8rem, 7vw, 5.5rem)', letterSpacing: '-0.03em' }}
          >
            Send traders.
            <br />
            <span style={{ color: '#DC143C' }}>Get paid.</span>
          </h1>

          <p className="text-xl text-gray-400 mb-10 max-w-xl mx-auto" style={{ lineHeight: '1.6' }}>
            Three partner tiers. Real cash commissions on every referred sale, tracked through your own discount code and dashboard. Start at 10%, get invited up from there.
          </p>

          <div className="flex flex-col sm:flex-row gap-4 justify-center">
            <a
              href="#apply-form"
              className="btn btn-primary"
              style={{ position: 'relative', overflow: 'hidden', fontSize: '1rem', padding: '14px 36px' }}
            >
              <span className="shimmer-line" />
              Apply Now
            </a>
            <a
              href="#how-it-works"
              className="btn btn-secondary"
              style={{ color: '#ffffff', background: 'rgba(255,255,255,0.08)', border: '1px solid rgba(255,255,255,0.15)', fontSize: '1rem', padding: '14px 36px' }}
            >
              See the Tiers
            </a>
          </div>
        </div>
      </section>

      { }
      <section
        ref={statsRef}
        className="py-16 px-4"
        style={{ background: 'linear-gradient(180deg, #0A0A0A 0%, #0a0a0c 100%)', borderBottom: '1px solid rgba(255,255,255,0.06)' }}
      >
        <div className="max-w-4xl mx-auto">
          <div className="grid grid-cols-3 gap-6 md:gap-12">
            {STATS.map((stat, i) => (
              <div key={stat.label} className="text-center" style={{ animationDelay: `${i * 0.12}s` }}>
                <div
                  className="text-4xl md:text-5xl font-bold mb-2 tabular-nums"
                  style={{ color: '#DC143C', fontVariantNumeric: 'tabular-nums', letterSpacing: '-0.02em' }}
                >
                  {counts[i]}{stat.suffix}
                </div>
                <div className="text-gray-400 text-sm font-medium tracking-wide uppercase">{stat.label}</div>
              </div>
            ))}
          </div>
        </div>
      </section>

      { }
      <section className="py-20 px-4" style={{ background: '#050507' }}>
        <div className="max-w-5xl mx-auto">
          <h2 className="text-3xl font-bold text-center text-white mb-4">Why {BRAND.name} Is Easy to Promote</h2>
          <p className="text-center mb-12 max-w-xl mx-auto" style={{ color: '#a1a1aa' }}>
            Your audience will thank you. These three things make {BRAND.name} a natural fit for any trading creator.
          </p>
          <div className="grid md:grid-cols-3 gap-6">
            <div className="aff-card" style={{ padding: '28px 24px', transition: 'transform 0.3s ease, box-shadow 0.3s ease' }}
              onMouseEnter={e => { (e.currentTarget as HTMLDivElement).style.transform = 'translateY(-4px)'; (e.currentTarget as HTMLDivElement).style.boxShadow = '0 12px 40px rgba(220,20,60,0.15)' }}
              onMouseLeave={e => { (e.currentTarget as HTMLDivElement).style.transform = ''; (e.currentTarget as HTMLDivElement).style.boxShadow = '' }}
            >
              <div
                className="w-12 h-12 rounded-full flex items-center justify-center mb-4"
                style={{ background: 'rgba(220,20,60,0.12)', color: '#DC143C' }}
              >
                <IconZero />
              </div>
              <h3 className="font-bold text-white mb-2">$0 Activation Fee</h3>
              <p className="text-sm leading-relaxed" style={{ color: '#a1a1aa' }}>
                The easiest sell in prop trading. Your audience pays nothing extra to start.
              </p>
            </div>
            <div className="aff-card" style={{ padding: '28px 24px', transition: 'transform 0.3s ease, box-shadow 0.3s ease' }}
              onMouseEnter={e => { (e.currentTarget as HTMLDivElement).style.transform = 'translateY(-4px)'; (e.currentTarget as HTMLDivElement).style.boxShadow = '0 12px 40px rgba(220,20,60,0.15)' }}
              onMouseLeave={e => { (e.currentTarget as HTMLDivElement).style.transform = ''; (e.currentTarget as HTMLDivElement).style.boxShadow = '' }}
            >
              <div
                className="w-12 h-12 rounded-full flex items-center justify-center mb-4"
                style={{ background: 'rgba(220,20,60,0.12)', color: '#DC143C' }}
              >
                <IconClock />
              </div>
              <h3 className="font-bold text-white mb-2">24-48 Hour Payouts</h3>
              <p className="text-sm leading-relaxed" style={{ color: '#a1a1aa' }}>
                Show them the receipts. {BRAND.name} pays traders faster than any firm we know of.
              </p>
            </div>
            <div className="aff-card" style={{ padding: '28px 24px', transition: 'transform 0.3s ease, box-shadow 0.3s ease' }}
              onMouseEnter={e => { (e.currentTarget as HTMLDivElement).style.transform = 'translateY(-4px)'; (e.currentTarget as HTMLDivElement).style.boxShadow = '0 12px 40px rgba(220,20,60,0.15)' }}
              onMouseLeave={e => { (e.currentTarget as HTMLDivElement).style.transform = ''; (e.currentTarget as HTMLDivElement).style.boxShadow = '' }}
            >
              <div
                className="w-12 h-12 rounded-full flex items-center justify-center mb-4"
                style={{ background: 'rgba(220,20,60,0.12)', color: '#DC143C' }}
              >
                <IconShield />
              </div>
              <h3 className="font-bold text-white mb-2">3 Rules. One Page.</h3>
              <p className="text-sm leading-relaxed" style={{ color: '#a1a1aa' }}>
                No hidden violations. No consistency rule to pass the eval. No minimum trading days to pass. Content creates itself.
              </p>
            </div>
          </div>
        </div>
      </section>

      { }
      <div className="py-8 px-4" style={{ background: '#050507' }}>
        <div className="max-w-5xl mx-auto">
          <img
            src="/affiliate-assets/Affiliate4.png"
            alt={`${BRAND.name} Partner Program`}
            className="w-full rounded-xl"
            style={{ display: 'block' }}
          />
        </div>
      </div>

      { }
      <section id="how-it-works" className="py-20 px-4" style={{ background: '#0a0a0c' }}>
        <div className="max-w-6xl mx-auto">
          <h2 className="text-3xl font-bold text-white text-center mb-4">Three Tiers. One Path Up.</h2>
          <p className="text-gray-400 text-center mb-14 max-w-xl mx-auto">
            Everyone starts as an Affiliate. Perform, and you get invited up. Brand Ambassador and {BRAND.name} Partner are invite only or performance based, there is no separate application.
          </p>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            {TIERS.map((tier, i) => (
              <div
                key={tier.name}
                className={`tier-card${tier.isFeatured ? ' tier-elite-anim' : ''}`}
                style={{
                  position: 'relative',
                  overflow: 'hidden',
                  borderRadius: '16px',
                  padding: '32px 28px',
                  background: 'rgba(12,12,12,0.9)',
                  backdropFilter: 'blur(20px)',
                  WebkitBackdropFilter: 'blur(20px)',
                  border: `1px solid ${tier.borderColor}`,
                  boxShadow: tier.glowShadow,
                  animationDelay: `${i * 0.08}s`,
                  display: 'flex',
                  flexDirection: 'column',
                }}
              >
                { }
                {!tier.isFeatured && <div className="shimmer-line" style={{ animationDelay: `${i * 0.6}s` }} />}

                { }
                <div className="flex items-center justify-between mb-4">
                  <span className="text-xs uppercase tracking-widest font-medium" style={{ color: '#a1a1aa' }}>{tier.tierLabel}</span>
                  <span
                    className="inline-block px-3 py-1 rounded-full text-xs font-bold tracking-widest"
                    style={{
                      background: tier.badgeBg,
                      color: tier.badgeColor,
                      border: `1px solid ${tier.borderColor}`,
                      letterSpacing: '0.1em',
                    }}
                  >
                    {tier.badge}
                  </span>
                </div>

                { }
                <h3 className="text-white font-bold text-xl mb-3" style={{ letterSpacing: '-0.01em' }}>
                  {tier.name}
                </h3>

                { }
                <div className="mb-1">
                  <span
                    className="font-bold tabular-nums"
                    style={{ fontSize: '2.4rem', color: tier.isFeatured ? '#DC143C' : '#f4f4f6', letterSpacing: '-0.02em' }}
                  >
                    {tier.commission}
                  </span>
                </div>
                <p className="text-sm mb-1" style={{ color: tier.isFeatured ? '#ff8fa3' : '#9ca3af' }}>
                  {tier.commissionNote}
                </p>
                <p className="text-xs mb-5" style={{ color: '#9ca3af' }}>$500 minimum per withdraw request</p>

                { }
                <p className="text-sm text-gray-400 leading-relaxed mb-5" style={{ minHeight: '2.5rem' }}>
                  {tier.entry}
                </p>

                { }
                <div style={{ height: '1px', background: 'rgba(255,255,255,0.08)', marginBottom: '20px' }} />

                { }
                <ul className="space-y-2.5 mb-6" style={{ listStyle: 'none', padding: 0, flexGrow: 1 }}>
                  {tier.perks.map(perk => (
                    <li key={perk} className="flex items-start gap-2.5 text-sm" style={{ color: '#d1d5db', lineHeight: '1.5' }}>
                      <IconCheckSm color={tier.isFeatured ? '#DC143C' : tier.badgeColor} />
                      {perk}
                    </li>
                  ))}
                </ul>

                { }
                {tier.ctaHref ? (
                  <a
                    href={tier.ctaHref}
                    className="btn btn-primary block text-center"
                    style={{ position: 'relative', overflow: 'hidden', textDecoration: 'none' }}
                  >
                    <span className="shimmer-line" />
                    {tier.ctaLabel}
                  </a>
                ) : (
                  <div
                    className="block text-center text-xs font-bold py-3 rounded-lg uppercase"
                    style={{
                      background: 'rgba(220,20,60,0.08)',
                      color: tier.isFeatured ? '#DC143C' : '#ff8fa3',
                      border: '1px solid rgba(220,20,60,0.3)',
                      letterSpacing: '0.08em',
                    }}
                  >
                    Invite only. Earned through Tier 1
                  </div>
                )}
              </div>
            ))}
          </div>

          <p className="text-xs text-center mt-8 max-w-2xl mx-auto" style={{ color: '#9ca3af' }}>
            Commissions are tracked through your personalized discount code and visible in your dashboard. All tiers carry a $500 minimum per withdraw request.
          </p>
        </div>
      </section>

      { }
      <section id="apply-form" className="py-20 px-4" style={{ background: '#050507', borderTop: '1px solid rgba(255,255,255,0.05)' }}>
        <div className="max-w-2xl mx-auto">
          <h2 className="text-3xl font-bold text-white text-center mb-4">Apply to the Affiliate Program</h2>
          <p className="text-center mb-10" style={{ color: '#a1a1aa' }}>
            This application is for Tier 1. Brand Ambassador and {BRAND.name} Partner are invite only, top Tier 1 performers get invited up. We review every application and you will hear back within 48 hours.
          </p>

          <div ref={formRef}>
            {submitted ? (
              <div className="aff-card text-center" style={{ padding: '56px 32px' }}>
                <div
                  className="w-20 h-20 rounded-full flex items-center justify-center mx-auto mb-6"
                  style={{ background: 'rgba(16,185,129,0.12)', color: '#34d399' }}
                >
                  <IconCheck />
                </div>
                <h3 className="text-xl font-bold text-white mb-3">Application Received</h3>
                <p className="max-w-sm mx-auto" style={{ color: '#a1a1aa' }}>
                  We will review your application and be in touch within 48 hours. Check your email for a confirmation.
                </p>
              </div>
            ) : (
              <form onSubmit={handleSubmit} noValidate className="space-y-6">

                { }
                <div className="aff-card" style={{ padding: '28px 24px' }}>
                  <SectionHeader num="1" title="Contact" sub="Who you are and how the team reaches you." />
                  <div className="grid md:grid-cols-2 gap-4">
                    <div>
                      <label className="aff-label" htmlFor="fullName">Full Name<span className="aff-req">*</span></label>
                      <input id="fullName" type="text" className="aff-input" placeholder="Jane Smith"
                        value={form.fullName} onChange={e => setField('fullName', e.target.value)} required />
                    </div>
                    <div>
                      <label className="aff-label" htmlFor="email">Email<span className="aff-req">*</span></label>
                      <input id="email" type="email" className="aff-input" placeholder="jane@example.com"
                        value={form.email} onChange={e => setField('email', e.target.value)} required />
                    </div>
                    <div>
                      <label className="aff-label" htmlFor="country">Country<span className="aff-req">*</span></label>
                      <input id="country" type="text" className="aff-input" placeholder="United States"
                        value={form.country} onChange={e => setField('country', e.target.value)} required />
                    </div>
                    <div>
                      <label className="aff-label" htmlFor="discord">
                        Discord Username <span className="aff-opt">(optional)</span>
                      </label>
                      <input id="discord" type="text" className="aff-input" placeholder="username or user#0000"
                        value={form.discord} onChange={e => setField('discord', e.target.value)} />
                    </div>
                  </div>
                </div>

                { }
                <div className="aff-card" style={{ padding: '28px 24px' }}>
                  <SectionHeader num="2" title="Your Audience" sub="Where you post and who is watching." />
                  <div className="grid md:grid-cols-2 gap-4">
                    <div>
                      <label className="aff-label" htmlFor="primaryPlatform">Primary Platform<span className="aff-req">*</span></label>
                      <select id="primaryPlatform" className="aff-input" value={form.primaryPlatform}
                        onChange={e => setField('primaryPlatform', e.target.value)} required>
                        <option value="">Select a platform</option>
                        <option value="YouTube">YouTube</option>
                        <option value="X/Twitter">X/Twitter</option>
                        <option value="Instagram">Instagram</option>
                        <option value="TikTok">TikTok</option>
                        <option value="Discord">Discord</option>
                        <option value="Other">Other</option>
                      </select>
                    </div>
                    <div>
                      <label className="aff-label" htmlFor="audienceSize">Total Audience Size<span className="aff-req">*</span></label>
                      <select id="audienceSize" className="aff-input" value={form.audienceSize}
                        onChange={e => setField('audienceSize', e.target.value)} required>
                        <option value="">Select range</option>
                        <option value="1K-5K">1K - 5K</option>
                        <option value="5K-25K">5K - 25K</option>
                        <option value="25K-100K">25K - 100K</option>
                        <option value="100K-500K">100K - 500K</option>
                        <option value="500K-1M">500K - 1M</option>
                        <option value="1M-5M">1M - 5M</option>
                        <option value="5M+">5M+</option>
                      </select>
                    </div>
                    <div className="md:col-span-2">
                      <label className="aff-label" htmlFor="channelLinks">Channel/Profile Links<span className="aff-req">*</span></label>
                      <textarea id="channelLinks" className="aff-input" rows={3}
                        placeholder="Paste all your channel links, one per line"
                        value={form.channelLinks} onChange={e => setField('channelLinks', e.target.value)}
                        required style={{ resize: 'vertical', minHeight: '80px' }} />
                    </div>
                    <div>
                      <label className="aff-label" htmlFor="avgViews">Avg Views per Post - Last 30 Days<span className="aff-req">*</span></label>
                      <input id="avgViews" type="number" className="aff-input" placeholder="5000" min="0"
                        value={form.avgViews} onChange={e => setField('avgViews', e.target.value)} required />
                    </div>
                    <div>
                      <label className="aff-label" htmlFor="tradingPercent">% Trading/Futures Content<span className="aff-req">*</span></label>
                      <select id="tradingPercent" className="aff-input" value={form.tradingPercent}
                        onChange={e => setField('tradingPercent', e.target.value)} required>
                        <option value="">Select percentage</option>
                        <option value="100%">100%</option>
                        <option value="75%+">75%+</option>
                        <option value="50%+">50%+</option>
                        <option value="25-50%">25-50%</option>
                        <option value="Under 25%">Under 25%</option>
                      </select>
                    </div>
                    <div className="md:col-span-2">
                      <label className="aff-label" htmlFor="analyticsLinks">
                        Analytics Screenshot Links <span className="aff-opt">(optional)</span>
                      </label>
                      <textarea id="analyticsLinks" className="aff-input" rows={2}
                        placeholder="Paste Google Drive / Dropbox links to your analytics screenshots"
                        value={form.analyticsLinks} onChange={e => setField('analyticsLinks', e.target.value)}
                        style={{ resize: 'vertical', minHeight: '60px' }} />
                    </div>
                  </div>
                </div>

                { }
                <div className="aff-card" style={{ padding: '28px 24px' }}>
                  <SectionHeader num="3" title="How You'll Promote" sub={`Your plan, your fit, and your history with ${BRAND.name}.`} />
                  <div className="space-y-5">
                    <div>
                      <span className="aff-label">How Will You Promote {BRAND.name}?</span>
                      <div className="grid grid-cols-2 gap-2 mt-1">
                        {PROMOTION_METHODS.map(method => (
                          <label key={method} className="aff-chip">
                            <input type="checkbox" checked={form.promotionMethods.includes(method)}
                              onChange={() => toggleMethod(method)}
                              style={{ accentColor: '#DC143C', width: '16px', height: '16px', flexShrink: 0 }} />
                            {method}
                          </label>
                        ))}
                      </div>
                    </div>
                    <div>
                      <label className="aff-label" htmlFor="whyPilot">Why {BRAND.name} Specifically?<span className="aff-req">*</span></label>
                      <textarea id="whyPilot" className="aff-input" rows={4}
                        placeholder={`Tell us why you want to partner with ${BRAND.name} and not another firm`}
                        minLength={50} value={form.whyPilot}
                        onChange={e => setField('whyPilot', e.target.value)}
                        required style={{ resize: 'vertical', minHeight: '100px' }} />
                      <p className="text-xs mt-1" style={{ color: '#71717a' }}>{form.whyPilot.length} / 50 characters minimum</p>
                    </div>
                    <div>
                      <label className="aff-label" htmlFor="otherFirms">
                        Other Prop Firms You Have Promoted - Still Active? <span className="aff-opt">(optional)</span>
                      </label>
                      <textarea id="otherFirms" className="aff-input" rows={2} placeholder="List any firms, or write 'None'"
                        value={form.otherFirms} onChange={e => setField('otherFirms', e.target.value)}
                        style={{ resize: 'vertical', minHeight: '60px' }} />
                    </div>
                    <div>
                      <span className="aff-label">Are You a Current {BRAND.name} Trader?<span className="aff-req">*</span></span>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 mt-1">
                        {['Yes', 'No', 'Applied but not yet passed'].map(option => (
                          <label key={option} className="aff-chip">
                            <input type="radio" name="isCurrentTrader" value={option}
                              checked={form.isCurrentTrader === option}
                              onChange={() => setField('isCurrentTrader', option)}
                              style={{ accentColor: '#DC143C', width: '16px', height: '16px', flexShrink: 0 }} />
                            {option}
                          </label>
                        ))}
                      </div>
                      {form.isCurrentTrader === 'Yes' && (
                        <div className="mt-3">
                          <label className="aff-label" htmlFor="accountEmail">Account Email Address (for verification)</label>
                          <input id="accountEmail" type="email" className="aff-input"
                            placeholder={`The email on your ${BRAND.name} account`}
                            value={form.accountEmail} onChange={e => setField('accountEmail', e.target.value)} />
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                { }
                <div className="aff-card" style={{ padding: '28px 24px' }}>
                  <SectionHeader num="4" title="Agreement" />
                  <div
                    className="flex items-start gap-3 rounded-lg px-4 py-3"
                    style={{ border: '1px solid rgba(255,255,255,0.1)', background: 'rgba(255,255,255,0.02)' }}
                  >
                    <input
                      id="agreeAll"
                      type="checkbox"
                      checked={form.agreeTerms}
                      onChange={e => setAgreements(e.target.checked)}
                      style={{ accentColor: '#DC143C', width: '16px', height: '16px', flexShrink: 0, marginTop: '3px' }}
                    />
                    <span className="text-sm leading-relaxed" style={{ color: '#d4d4d8' }}>
                      <label htmlFor="agreeAll" style={{ cursor: 'pointer' }}>I have read and agree to the </label>
                      <a
                        href="/legal/affiliate"
                        target="_blank"
                        rel="noopener noreferrer"
                        style={{ color: '#ff4d6d', textDecoration: 'underline', textUnderlineOffset: '3px' }}
                      >
                        Affiliate Program Terms
                      </a>
                    </span>
                  </div>
                  <p className="text-xs mt-3" style={{ color: '#71717a' }}>
                    The terms cover the 18+ requirement, FTC disclosure, promotional guidelines, risk disclaimer, and commission policy.
                  </p>
                </div>

                {errorMsg && (
                  <div className="rounded-lg px-4 py-3 text-sm"
                    style={{ background: 'rgba(220,20,60,0.1)', color: '#ff8fa3', border: '1px solid rgba(220,20,60,0.35)' }}>
                    {errorMsg}
                  </div>
                )}

                <button type="submit" disabled={submitting} className="btn btn-primary w-full"
                  style={{ opacity: submitting ? 0.7 : 1, cursor: submitting ? 'not-allowed' : 'pointer', position: 'relative', overflow: 'hidden' }}>
                  {!submitting && <span className="shimmer-line" />}
                  {submitting ? 'Submitting...' : 'Submit Application'}
                </button>
              </form>
            )}
          </div>
        </div>
      </section>

      { }
      <section className="py-20 px-4" style={{ background: '#0a0a0c', borderTop: '1px solid rgba(255,255,255,0.05)' }}>
        <div className="max-w-3xl mx-auto">
          <h2 className="text-3xl font-bold text-white text-center mb-12">Frequently Asked Questions</h2>
          <div className="space-y-4">
            {FAQS.map(faq => (
              <div key={faq.q} className="aff-card" style={{ padding: '24px' }}>
                <h3 className="font-bold text-white mb-2">{faq.q}</h3>
                <p className="text-sm leading-relaxed" style={{ color: '#a1a1aa' }}>{faq.a}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      </div>

      <FooterV3 />
      </div>
    </div>
  )
}
