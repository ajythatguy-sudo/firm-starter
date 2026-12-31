'use client'

import { BRAND } from '@/config/brand'
import { DISCORD_INVITE_URL } from '@/app/home-data'

const FEATURES = [
  {
    title: 'Instant Support',
    body: 'Get help from our team and experienced traders 24/7.',
    path: 'M13 2L3 14h7l-1 8 10-12h-7l1-8z',
  },
  {
    title: 'Active Community',
    body: 'Share strategies, discuss trades, and learn from others.',
    path: 'M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2 M9 7a4 4 0 1 0 0-0.01',
  },
  {
    title: 'Updates & News',
    body: 'Stay informed about platform updates and announcements.',
    path: 'M3 11l18-8-3 18-6-6-6 2-3-6z',
  },
]

const DISCORD_PATH =
  'M20.317 4.37a19.79 19.79 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028 14.09 14.09 0 0 0 1.226-1.994.076.076 0 0 0-.041-.106 13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.299 12.299 0 0 1-1.873.892.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.839 19.839 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.03zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z'

export default function CommunityV2() {
  return (
    <section className="py-20 sm:py-24 px-5 sm:px-6">
      <div className="max-w-[900px] mx-auto">
        <div className="text-center mb-12">
          <div className="text-[12px] font-extrabold uppercase tracking-[0.14em] text-[#DC143C] mb-3.5">
            Community &amp; Support
          </div>
          <h2 className="text-[32px] sm:text-[44px] lg:text-[48px] font-extrabold tracking-tight leading-[1.1] mb-4" style={{ color: '#0a0a0c' }}>
            Join Our <span className="gradient-text">Trading Community</span>
          </h2>
          <p className="text-[18px] text-black/55 max-w-[640px] mx-auto">
            Get instant support, connect with fellow traders, and stay updated with the latest news.
          </p>
        </div>

        <div className="flat-card p-8 sm:p-12 text-center animate-fade-up">
          <div
            className="inline-flex items-center justify-center w-20 h-20 rounded-2xl text-white mb-6"
            style={{ background: '#5865F2' }}
          >
            <svg viewBox="0 0 24 24" className="w-11 h-11" fill="currentColor" aria-hidden>
              <path d={DISCORD_PATH} />
            </svg>
          </div>
          <h3 className="text-[24px] font-extrabold tracking-tight mb-2" style={{ color: '#0a0a0c' }}>
            Official Discord Server
          </h3>
          <p className="text-[15px] text-black/60 max-w-[520px] mx-auto mb-9">
            Our Discord server is the primary support channel for all {BRAND.name} traders.
          </p>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-5 mb-10 text-left">
            {FEATURES.map((f) => (
              <div key={f.title} className="rounded-xl border border-black/[0.08] p-5 bg-white">
                <div className="flex items-center justify-center w-10 h-10 rounded-lg mb-3 text-[#DC143C] bg-[#DC143C]/[0.08]">
                  <svg viewBox="0 0 24 24" className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
                    <path d={f.path} />
                  </svg>
                </div>
                <h4 className="text-[15px] font-bold mb-1" style={{ color: '#0a0a0c' }}>{f.title}</h4>
                <p className="text-[13px] text-black/60 leading-relaxed">{f.body}</p>
              </div>
            ))}
          </div>

          <a
            href={DISCORD_INVITE_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center justify-center gap-2.5 px-8 py-4 rounded-full text-[16px] font-bold text-white no-underline transition-transform hover:-translate-y-0.5"
            style={{ background: '#5865F2', boxShadow: '0 8px 24px rgba(88,101,242,0.35)' }}
          >
            <svg viewBox="0 0 24 24" className="w-5 h-5" fill="currentColor" aria-hidden>
              <path d={DISCORD_PATH} />
            </svg>
            Join Our Discord Server
          </a>
          <p className="mt-5 text-[13px] text-black/55">
            Need support? Join our Discord and open a ticket — our on-demand support team is standing by.
          </p>
        </div>
      </div>
    </section>
  )
}
