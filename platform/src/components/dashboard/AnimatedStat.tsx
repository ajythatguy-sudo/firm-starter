'use client'

import { useCountUp, useMountReveal } from '@/lib/useCountUp'

export function CountUpNumber({
  value,
  format,
  duration = 900,
  className,
}: {
  value: number
  format: (n: number) => string
  duration?: number
  className?: string
}) {
  const animated = useCountUp(value, duration)
  return <span className={className}>{format(animated)}</span>
}

export function AnimatedBar({
  percent,
  className,
  minPercent = 0,
}: {
  percent: number
  className?: string
  minPercent?: number
}) {
  const target = Math.max(minPercent, Math.min(100, Number.isFinite(percent) ? percent : 0))
  const width = useMountReveal(target)
  return (
    <div
      className={className}
      style={{ width: `${width}%`, transition: 'width 0.9s cubic-bezier(0.22,1,0.36,1)' }}
    />
  )
}
