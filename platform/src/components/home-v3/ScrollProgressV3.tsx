'use client'

import { useEffect, useRef } from 'react'

export default function ScrollProgressV3() {
  const barRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    const bar = barRef.current
    if (!bar) return

    const cssScrollTimeline =
      typeof CSS !== 'undefined' &&
      typeof CSS.supports === 'function' &&
      CSS.supports('animation-timeline: scroll()')
    if (cssScrollTimeline) return

    bar.dataset.fallback = 'true'

    const root = document.documentElement
    let frame = 0

    const compute = () => {
      frame = 0

      const max = root.scrollHeight - root.clientHeight
      const p = max > 0 ? Math.min(1, Math.max(0, root.scrollTop / max)) : 0

      bar.style.setProperty('--hv3-scroll-progress', String(p))
    }

    const onScroll = () => {

      if (frame) return
      frame = requestAnimationFrame(compute)
    }

    compute()
    window.addEventListener('scroll', onScroll, { passive: true })

    window.addEventListener('resize', onScroll, { passive: true })

    return () => {
      if (frame) cancelAnimationFrame(frame)
      window.removeEventListener('scroll', onScroll)
      window.removeEventListener('resize', onScroll)
    }
  }, [])

  return (
    <div className="hv3-progress" aria-hidden>
      <div className="hv3-progress-bar" ref={barRef} />
    </div>
  )
}
