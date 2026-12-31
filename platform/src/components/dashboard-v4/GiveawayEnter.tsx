'use client'

import { BRAND } from '@/config/brand'
import { useCallback, useEffect, useState } from 'react'
import { useIsLive } from './live/V4Mode'

interface OwnSubmission {
  id: string
  videoUrl: string
  title: string | null
  caption: string | null
  status: 'pending' | 'approved' | 'rejected'
}
interface GalleryItem {
  id: string
  videoUrl: string
  title: string | null
  caption: string | null
  featured: boolean
  displayName: string
}

const STATUS_META: Record<string, { label: string; color: string; sub: string }> = {
  pending: { label: 'In review', color: '#f5c518', sub: 'Our team reviews entries before they appear in the showcase.' },
  approved: { label: 'Approved', color: '#34d399', sub: 'Your entry is live in the showcase. Good luck!' },
  rejected: { label: 'Not accepted', color: '#ff4d6d', sub: 'This entry was not accepted. You can submit a new video.' },
}

export default function GiveawayEnter() {
  const live = useIsLive()
  const [loading, setLoading] = useState(true)
  const [eligible, setEligible] = useState<boolean | null>(null)
  const [eligMsg, setEligMsg] = useState<string>('')
  const [own, setOwn] = useState<OwnSubmission | null>(null)
  const [gallery, setGallery] = useState<GalleryItem[]>([])

  const [videoUrl, setVideoUrl] = useState('')
  const [title, setTitle] = useState('')
  const [caption, setCaption] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  const load = useCallback(async () => {
    if (!live) { setLoading(false); return }
    setLoading(true)
    try {
      const [me, gal] = await Promise.all([
        fetch('/api/giveaway/submit', { cache: 'no-store' }).then(r => r.json()).catch(() => ({})),
        fetch('/api/giveaway/gallery', { cache: 'no-store' }).then(r => r.json()).catch(() => ({})),
      ])
      setEligible(me?.eligibility?.eligible ?? false)
      setEligMsg(me?.eligibility?.message || '')
      setOwn(me?.submission || null)
      if (me?.submission) {
        setVideoUrl(me.submission.videoUrl || '')
        setTitle(me.submission.title || '')
        setCaption(me.submission.caption || '')
      }
      setGallery(Array.isArray(gal?.submissions) ? gal.submissions : [])
    } finally {
      setLoading(false)
    }
  }, [live])

  useEffect(() => { load() }, [load])

  async function submit() {
    if (submitting || !videoUrl.trim()) return
    setSubmitting(true); setMsg(null)
    try {
      const res = await fetch('/api/giveaway/submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ videoUrl: videoUrl.trim(), title: title.trim(), caption: caption.trim() }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) { setMsg({ ok: false, text: data?.error || 'Could not submit your entry.' }); return }
      setMsg({ ok: true, text: data?.message || 'Submission received.' })
      setOwn(data.submission)
      load()
    } catch {
      setMsg({ ok: false, text: 'Could not submit your entry. Please try again.' })
    } finally {
      setSubmitting(false)
    }
  }

  const canEdit = !own || own.status === 'pending'

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      { }
      <div className="pf-card">
        <div className="pf-card__head">
          <div className="pf-card__title">Enter with a video</div>
          {own && (
            <span className="pf-card__label" style={{ color: STATUS_META[own.status]?.color }}>
              {STATUS_META[own.status]?.label}
            </span>
          )}
        </div>

        {!live ? (
          <p className="pf-empty__sub">
            Submit a short video showing your {BRAND.name} journey. Entries are judged on creativity, effort,
            and reach. Approved entries appear in the community showcase below.
          </p>
        ) : loading ? (
          <p className="pf-empty__sub">Loading…</p>
        ) : eligible === false ? (
          <div className="pf-card pf-kyc__status pf-kyc__status--crimson" style={{ marginTop: 8 }}>
            <div className="pf-kyc__status-sub">{eligMsg || 'You are not currently eligible to enter.'}</div>
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {own && (
              <p className="pf-empty__sub" style={{ marginTop: -2 }}>{STATUS_META[own.status]?.sub}</p>
            )}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxWidth: 560 }}>
              <label className="pf-v4__eyebrow">Video link</label>
              <input
                value={videoUrl}
                onChange={e => { setVideoUrl(e.target.value); setMsg(null) }}
                placeholder="YouTube, Vimeo, TikTok, Instagram, Streamable, Google Drive, or direct .mp4"
                disabled={!canEdit || submitting}
                style={inputStyle}
              />
              <label className="pf-v4__eyebrow">Title (optional)</label>
              <input
                value={title}
                onChange={e => setTitle(e.target.value)}
                placeholder="Give your entry a title"
                maxLength={120}
                disabled={!canEdit || submitting}
                style={inputStyle}
              />
              <label className="pf-v4__eyebrow">Caption (optional)</label>
              <textarea
                value={caption}
                onChange={e => setCaption(e.target.value)}
                placeholder="Tell us about your entry"
                maxLength={2000}
                rows={3}
                disabled={!canEdit || submitting}
                style={{ ...inputStyle, resize: 'vertical' }}
              />
              {msg && (
                <div style={{ fontSize: 12.5, color: msg.ok ? '#34d399' : '#ff4d6d' }}>{msg.text}</div>
              )}
              {canEdit && (
                <button
                  type="button"
                  className="pf-kyc__start"
                  disabled={submitting || !videoUrl.trim()}
                  onClick={submit}
                  style={{ alignSelf: 'flex-start' }}
                >
                  {submitting ? 'Submitting…' : own ? 'Update my entry' : 'Submit my entry'}
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      { }
      <div className="pf-card">
        <div className="pf-card__head">
          <div className="pf-card__title">Community showcase</div>
          <div className="pf-card__label">{live ? `${gallery.length} entr${gallery.length === 1 ? 'y' : 'ies'}` : 'Preview'}</div>
        </div>
        {!live ? (
          <p className="pf-empty__sub">Approved entries appear here for the community to watch. Winners are judged on merit.</p>
        ) : gallery.length === 0 ? (
          <div className="pf-empty">
            <div className="pf-empty__title">No entries yet</div>
            <p className="pf-empty__sub">Be the first to enter — approved videos show up here.</p>
          </div>
        ) : (
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))',
              gap: 14,
            }}
          >
            {gallery.map(item => (
              <a
                key={item.id}
                href={item.videoUrl}
                target="_blank"
                rel="noopener noreferrer"
                style={{
                  display: 'block', textDecoration: 'none',
                  border: item.featured ? '1px solid rgba(220,20,60,0.4)' : '1px solid rgba(255,255,255,0.08)',
                  borderRadius: 10, padding: 14, background: 'rgba(255,255,255,0.03)',
                }}
              >
                {item.featured && (
                  <span style={{ fontSize: 9.5, fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.6px', color: '#dc143c' }}>★ Featured</span>
                )}
                <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--v4-text)', marginTop: item.featured ? 4 : 0 }}>
                  {item.title || 'Untitled entry'}
                </div>
                <div style={{ fontSize: 12, color: 'var(--v4-text-dim)', marginTop: 2 }}>by {item.displayName}</div>
                {item.caption && (
                  <p style={{ fontSize: 12, color: 'var(--v4-text-faint)', marginTop: 6, lineHeight: 1.4 }}>
                    {item.caption.length > 120 ? item.caption.slice(0, 120) + '…' : item.caption}
                  </p>
                )}
                <div style={{ fontSize: 12, color: '#7dd3fc', marginTop: 8 }}>Watch →</div>
              </a>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

const inputStyle: React.CSSProperties = {
  background: 'rgba(255,255,255,0.06)',
  color: 'inherit',
  border: '1px solid rgba(255,255,255,0.15)',
  borderRadius: 8,
  padding: '9px 11px',
  fontSize: 13.5,
}
