/** Empty identifiers are never matches. Email case folding is the only normalization. */
function same(a,b,field) {
  const key = t => typeof t?.[field] !== 'string' ? '' :
    field === 'email' ? t[field].trim().toLowerCase() : t[field].trim()
  return Boolean(key(a) && key(a) === key(b))
}

/** Count one-to-one, same-market entries with similar sizes and simultaneous exits. */
function aligned(ours, theirs, opposite) {
  const used = new Set()
  let count = 0
  for (const a of ours) {
    if (!a.symbol || !['long','short'].includes(a.side) || !(a.quantity > 0)) continue
    for (const b of theirs) {
      if (used.has(b.id) || !b.id || a.symbol !== b.symbol || !['long','short'].includes(b.side)
          || (a.side !== b.side) !== opposite || !(b.quantity > 0)) continue
      const size = a.quantity / b.quantity
      if (size < 0.8 || size > 1.25) continue
      const distance = k => Math.abs(Date.parse(a[k])-Date.parse(b[k]))
      if (distance('openedAt') <= 3000 && distance('closedAt') <= 5000) {
        used.add(b.id)
        count++
        break
      }
    }
  }
  return count
}

/**
 * Produce triage evidence without propagating contact data or accusing a person.
 * Supply only salted, server-side pseudonymous hashes. A shared IP is weak evidence.
 * Inspect the underlying records before taking any action.
 */
export function assessFraud(trader, peers = [], fills = [], peerFills = []) {
  if (!trader?.id || ![peers, fills, peerFills].every(Array.isArray)) throw new Error('Invalid review inputs')
  const signals = []
  const group = new Map()
  for (const t of peerFills) {
    if (!t?.traderId || t.traderId === trader.id) continue
    if (!group.has(t.traderId)) group.set(t.traderId, [])
    group.get(t.traderId).push(t)
  }
  const others = peers.filter(p => p?.id && p.id !== trader.id)
  const ours = [...new Map(fills.filter(t => t?.id && (!t.traderId || t.traderId === trader.id))
    .map(t => [t.id, t])).values()]
  const add = (code, weight, count = 1) => signals.push({code, weight, count})
  if (trader.kycVerified !== true) add('identity_pending', 0)
  if (trader.identityHold) add('identity_hold', 60)
  for (const [field,code,weight] of [
    ['email','email_overlap',30], ['documentHash','document_overlap',70],
    ['bankHash','payment_overlap',40], ['deviceHash','device_overlap',20], ['ipHash','network_overlap',5]
  ]) {
    const count = new Set(others.filter(p => same(trader,p,field)).map(p => p.id)).size
    if (count) add(code, weight, count)
  }
  for (const opposite of [false,true]) {
    let matches = 0
    for (const trades of group.values()) {
      if (trades.length < 3 || ours.length < 3) continue
      const count = aligned(ours,trades,opposite)
      if (count >= 3 && count >= ours.length * 0.7) matches = Math.max(matches,count)
    }
    if (matches) add(opposite ? 'mirrored_entries' : 'synchronized_entries', 35, matches)
  }
  const score = Math.min(100,signals.reduce((sum,s) => sum+s.weight,0))
  return { score, signals, level: score >= 60 ? 'high' : score >= 25 ? 'medium' : 'low',
    requiresReview: score >= 25 || trader.kycVerified !== true }
}
