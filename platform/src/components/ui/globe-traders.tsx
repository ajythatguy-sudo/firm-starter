'use client'

import { BRAND } from '@/config/brand'

import { useEffect, useRef, useState } from 'react'
import createGlobe from 'cobe'
import { cn } from '@/lib/utils'

const RED: [number, number, number] = [0.86, 0.08, 0.24]

const BASE_SPEED = 0.0035

const FRICTION = 0.94

const DRAG_TO_PHI = 1 / 200

const MAX_SPIN_VELOCITY = 0.09

const SPIN_THRESHOLD = 0.0008

const VELOCITY_SMOOTHING = 0.4

const THETA = 0.28

const MAX_LABELS = 6

type City = { name: string; location: [number, number]; trader: string }

const CITIES: City[] = [
  { name: 'New York', location: [40.7128, -74.006], trader: 'Marcus T.' },
  { name: 'Chicago', location: [41.8781, -87.6298], trader: 'James K.' },
  { name: 'Toronto', location: [43.6532, -79.3832], trader: 'Noah P.' },
  { name: 'Sao Paulo', location: [-23.5505, -46.6333], trader: 'Diego M.' },
  { name: 'London', location: [51.5074, -0.1278], trader: 'Liam O.' },
  { name: 'Frankfurt', location: [50.1109, 8.6821], trader: 'Sofia R.' },
  { name: 'Dubai', location: [25.2048, 55.2708], trader: 'Aisha N.' },
  { name: 'Mumbai', location: [19.076, 72.8777], trader: 'Arjun D.' },
  { name: 'Singapore', location: [1.3521, 103.8198], trader: 'Wei L.' },
  { name: 'Hong Kong', location: [22.3193, 114.1694], trader: 'Mei C.' },
  { name: 'Tokyo', location: [35.6762, 139.6503], trader: 'Yuki H.' },
  { name: 'Sydney', location: [-33.8688, 151.2093], trader: 'Ethan B.' },
  { name: 'Lagos', location: [6.5244, 3.3792], trader: 'Chidi A.' },
  { name: 'Johannesburg', location: [-26.2041, 28.0473], trader: 'Alvin S.' },
]

const ARCS: { from: [number, number]; to: [number, number]; color: [number, number, number] }[] = [
  { from: [40.7128, -74.006], to: [51.5074, -0.1278], color: RED },
  { from: [51.5074, -0.1278], to: [25.2048, 55.2708], color: RED },
  { from: [25.2048, 55.2708], to: [1.3521, 103.8198], color: RED },
  { from: [1.3521, 103.8198], to: [35.6762, 139.6503], color: RED },
  { from: [41.8781, -87.6298], to: [-23.5505, -46.6333], color: RED },
  { from: [35.6762, 139.6503], to: [-33.8688, 151.2093], color: RED },
]

function prefersReducedMotion() {
  if (typeof window === 'undefined' || !window.matchMedia) return false
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

function projectMarker(
  lat: number,
  lon: number,
  phi: number,
  theta: number
): { x: number; y: number; front: boolean } {
  const latR = (lat * Math.PI) / 180
  const lonR = (lon * Math.PI) / 180

  const a = lonR + phi
  let x = Math.cos(latR) * Math.sin(a)
  let y = Math.sin(latR)
  let z = Math.cos(latR) * Math.cos(a)

  const ct = Math.cos(theta)
  const st = Math.sin(theta)
  const y2 = y * ct - z * st
  const z2 = y * st + z * ct
  y = y2
  z = z2

  return {
    x: 0.5 + x * 0.5,
    y: 0.5 - y * 0.5,
    front: z > 0.06,
  }
}

export function GlobeTraders({ className }: { className?: string }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const labelsLayerRef = useRef<HTMLDivElement>(null)

  const labelRefs = useRef<(HTMLDivElement | null)[]>([])

  const phiRef = useRef(0)
  const widthRef = useRef(0)

  const isDragging = useRef(false)
  const dragLastX = useRef(0)

  const dragVelocity = useRef(0)

  const spinVelocity = useRef(0)

  const [liveGlobe, setLiveGlobe] = useState<boolean | null>(null)

  useEffect(() => {
    const smallOrTouch = window.matchMedia('(max-width: 768px), (pointer: coarse)')
    const resolve = () => setLiveGlobe(!smallOrTouch.matches)
    resolve()
    smallOrTouch.addEventListener('change', resolve)
    return () => smallOrTouch.removeEventListener('change', resolve)
  }, [])

  useEffect(() => {
    if (!liveGlobe) return
    const canvas = canvasRef.current
    const wrap = wrapRef.current
    if (!canvas || !wrap) return

    const reduced = prefersReducedMotion()

    canvas.style.cursor = 'grab'

    const onResize = () => {
      widthRef.current = wrap.offsetWidth
    }
    onResize()
    const ro = new ResizeObserver(onResize)
    ro.observe(wrap)

    let inView = true
    const io =
      typeof IntersectionObserver !== 'undefined'
        ? new IntersectionObserver(
            (entries) => {
              for (const e of entries) inView = e.isIntersecting
            },
            { threshold: 0.01 },
          )
        : null
    io?.observe(wrap)

    const globe = createGlobe(canvas, {
      devicePixelRatio: Math.min(window.devicePixelRatio || 1, 1.5),
      width: widthRef.current * 2,
      height: widthRef.current * 2,
      phi: 0,
      theta: 0.28,
      dark: 1,
      diffuse: 1.2,
      mapSamples: 11000,
      mapBrightness: 5,

      baseColor: [0.11, 0.11, 0.13],

      glowColor: [0.42, 0.06, 0.13],

      markerColor: RED,
      markers: CITIES.map((c) => ({ location: c.location, size: 0.05 })),
      arcs: ARCS,
    })

    let frame = 0
    const tick = () => {

      if (!inView) {
        frame = requestAnimationFrame(tick)
        return
      }
      if (reduced) {

        spinVelocity.current = 0
        dragVelocity.current = 0
      } else if (isDragging.current) {

      } else if (Math.abs(spinVelocity.current) > SPIN_THRESHOLD) {

        phiRef.current += spinVelocity.current
        spinVelocity.current *= FRICTION
      } else {

        spinVelocity.current = 0
        phiRef.current += BASE_SPEED
      }

      const phi = phiRef.current
      globe.update({
        phi,
        width: widthRef.current * 2,
        height: widthRef.current * 2,
      })

      const layer = labelsLayerRef.current
      if (layer) {
        const w = layer.clientWidth
        const h = layer.clientHeight
        const visible: { i: number; x: number; y: number; depth: number }[] = []
        for (let i = 0; i < CITIES.length; i++) {
          const [lat, lon] = CITIES[i].location
          const p = projectMarker(lat, lon, phi, THETA)
          if (!p.front) continue

          const dx = p.x - 0.5
          const dy = p.y - 0.5
          visible.push({ i, x: p.x, y: p.y, depth: dx * dx + dy * dy })
        }
        visible.sort((a, b) => a.depth - b.depth)
        const shown = new Set<number>()
        const placed: { x: number; y: number }[] = []

        const minGap = Math.max(64, w * 0.13)
        for (let k = 0; k < visible.length && shown.size < MAX_LABELS; k++) {
          const v = visible[k]
          const px = v.x * w
          const py = v.y * h

          let clash = false
          for (const q of placed) {
            if (Math.hypot(px - q.x, py - q.y) < minGap) {
              clash = true
              break
            }
          }
          if (clash) continue
          shown.add(v.i)
          placed.push({ x: px, y: py })
          const el = labelRefs.current[v.i]
          if (!el) continue
          el.style.transform = `translate(-50%, -50%) translate(${px}px, ${py}px)`

          const edge = Math.min(1, (0.5 - Math.sqrt(v.depth)) / 0.16)
          el.style.opacity = String(Math.max(0, Math.min(1, edge)))
        }

        for (let i = 0; i < CITIES.length; i++) {
          if (shown.has(i)) continue
          const el = labelRefs.current[i]
          if (el) el.style.opacity = '0'
        }
      }

      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)

    requestAnimationFrame(() => {
      canvas.style.opacity = '1'
    })

    return () => {
      cancelAnimationFrame(frame)
      globe.destroy()
      ro.disconnect()
      io?.disconnect()
    }
  }, [liveGlobe])

  const startDrag = (clientX: number) => {
    isDragging.current = true
    dragLastX.current = clientX
    dragVelocity.current = 0
    spinVelocity.current = 0
    const canvas = canvasRef.current
    if (canvas) canvas.style.cursor = 'grabbing'
  }

  const moveDrag = (clientX: number) => {
    if (!isDragging.current) return
    const deltaX = clientX - dragLastX.current
    dragLastX.current = clientX
    const deltaPhi = deltaX * DRAG_TO_PHI
    phiRef.current += deltaPhi

    dragVelocity.current =
      dragVelocity.current * (1 - VELOCITY_SMOOTHING) + deltaPhi * VELOCITY_SMOOTHING
  }

  const endDrag = () => {
    if (!isDragging.current) return
    isDragging.current = false
    spinVelocity.current = Math.max(
      -MAX_SPIN_VELOCITY,
      Math.min(MAX_SPIN_VELOCITY, dragVelocity.current)
    )
    dragVelocity.current = 0
    const canvas = canvasRef.current
    if (canvas) canvas.style.cursor = 'grab'
  }

  if (!liveGlobe) return null

  return (
    <div className={cn('gt-panel', className)}>
      <div className="gt-panel-head">
        <span className="hv3-eyebrow">Traders worldwide</span>
        <h2 className="dlab-section-title">Funded traders around the world.</h2>
        <p className="dlab-section-sub">
          {BRAND.name} traders log in from across the globe. Drag the globe to spin it.
        </p>
      </div>

      <div className="gt-globe-wrap" ref={wrapRef}>
        <>
          <canvas
            ref={canvasRef}
            className="gt-globe-canvas"
            style={{ opacity: 0 }}
            onPointerDown={(e) => {
              startDrag(e.clientX)
            }}
            onPointerUp={endDrag}
            onPointerLeave={endDrag}
            onPointerCancel={endDrag}
            onMouseMove={(e) => {
              moveDrag(e.clientX)
            }}
            onTouchStart={(e) => {
              if (e.touches[0]) startDrag(e.touches[0].clientX)
            }}
            onTouchMove={(e) => {
              if (e.touches[0]) moveDrag(e.touches[0].clientX)
            }}
            onTouchEnd={endDrag}
          />

          {
 }
          <div className="gt-labels" ref={labelsLayerRef} aria-hidden="true">
            {CITIES.map((c, i) => (
              <div
                key={c.name}
                className="gt-label"
                ref={(el) => {
                  labelRefs.current[i] = el
                }}
              >
                <span className="gt-label-dot" />
                {c.trader}
              </div>
            ))}
          </div>
        </>
      </div>
    </div>
  )
}

export default GlobeTraders
