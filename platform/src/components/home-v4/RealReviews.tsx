'use client'

import { BRAND } from '@/config/brand'

import { useEffect, useState } from 'react'
import { HolographicCard } from '../ui/holographic-card'

type PayoutProof = {
  id: string
  username: string | null
  avatarUrl: string | null
  imageUrl: string
  contentSnippet: string | null
  postedAt: string
}

type Review = {
  key: string
  quote: string
  name: string
  role: string
  avatar: string

}

const TARGET_REVIEWS = 9

const GRID_COLUMNS = 3

const COLLECT_LIMIT = 12

const MIN_QUOTE_LEN = 25
const MAX_QUOTE_LEN = 220

const MIN_WORDS = 5

const FALLBACK_AVATAR = 'https://cdn.discordapp.com/embed/avatars/0.png'

function cleanText(raw: string): string {
  let q = raw

  q = q.replace(/<a?:\w+:\d+>/g, ' ')

  q = q.replace(/<[@#][!&]?\d+>/g, ' ')

  q = q.replace(/@\w+/g, ' ')

  q = q.replace(/`+/g, ' ')

  q = q.replace(/[*_~]{1,3}/g, ' ')

  q = q.replace(/[✅✔❌☑]/g, ' ')

  q = q.replace(/\s+/g, ' ').trim()

  q = q.replace(/^["'“”]+|["'“”]+$/g, '').trim()

  q = q.replace(/^[^A-Za-z0-9]+/, '').trim()

  q = q
    .replace(/[\s\uD800-\uDFFF☀-➿︀-️‍←-⇿⬀-⯿]+$/, '')
    .trim()

  return q
}

function tidy(q: string): string {
  let out = q.charAt(0).toUpperCase() + q.slice(1)
  if (!/[.!?]$/.test(out)) out += '.'
  return out
}

function wordCount(s: string): number {
  return (s.match(/[A-Za-z']{2,}/g) || []).length
}

function toQuote(raw: string | null): string | null {
  if (!raw) return null
  let q = cleanText(raw)
  if (q.length < MIN_QUOTE_LEN) return null
  if (wordCount(q) < MIN_WORDS) return null

  if (q.length > MAX_QUOTE_LEN) {
    q = q.slice(0, MAX_QUOTE_LEN)
    q = q.replace(/\s+\S*$/, '').trim()
  }
  return tidy(q)
}

function toReview(p: PayoutProof): Review | null {
  const quote = toQuote(p.contentSnippet)
  if (!quote) return null
  const uname = (p.username || '').trim()
  return {
    key: p.id,
    quote,
    name: uname ? '@' + uname : `${BRAND.name} trader`,
    role: 'Funded trader',
    avatar: p.avatarUrl || FALLBACK_AVATAR,

  }
}

export default function RealReviews() {
  const [reviews, setReviews] = useState<Review[]>([])

  useEffect(() => {
    let active = true

    if (!BRAND.publishReviews) return
    fetch('/api/payout-proofs?limit=60')
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error('HTTP ' + r.status))))
      .then((data: { proofs?: PayoutProof[] }) => {
        if (!active) return
        const proofs = Array.isArray(data?.proofs) ? data.proofs : []
        const kept: Review[] = []
        const seenQuotes = new Set<string>()
        const seenUsers = new Set<string>()
        for (const p of proofs) {
          const rev = toReview(p)
          if (!rev) continue

          const qSig = rev.quote.toLowerCase()
          const uSig = rev.name.toLowerCase()
          if (seenQuotes.has(qSig) || seenUsers.has(uSig)) continue
          seenQuotes.add(qSig)
          seenUsers.add(uSig)
          kept.push(rev)
          if (kept.length >= COLLECT_LIMIT) break
        }
        setReviews(kept)
      })
      .catch(() => {
        if (active) setReviews([])
      })
    return () => {
      active = false
    }
  }, [])

  const displayCount = Math.min(
    TARGET_REVIEWS,
    Math.floor(reviews.length / GRID_COLUMNS) * GRID_COLUMNS,
  )
  const displayed = reviews.slice(0, displayCount)

  if (displayed.length === 0) return null

  return (
    <div className="hv4-reviews-wrap">
      <div className="hv4-holo-row">
        {displayed.map((r) => (
          <HolographicCard
            key={r.key}
            quote={r.quote}
            name={r.name}
            role={r.role}
            avatar={r.avatar}

          />
        ))}
      </div>
    </div>
  )
}
