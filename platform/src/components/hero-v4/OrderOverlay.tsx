'use client'

import { useEffect, useRef } from 'react'
import {
  priceToYFrac,
  TARGET_DIST,
  STOP_DIST,
  TOP_INSET,
  BOT_INSET,
  type MarketRef,
} from './market'

interface OrderOverlayProps {
  frozen?: boolean
  marketRef: MarketRef
}

const PNL_MULT = 50

const priceToTopPct = (price: number) => priceToYFrac(price) * 100
const priceOnScreen = (price: number) => {
  const pct = priceToYFrac(price) * 100
  return pct >= TOP_INSET && pct <= BOT_INSET
}

const fmtPnl = (v: number) => `+$${Math.max(0, v).toFixed(2)}`
const fmtPrice = (v: number) => `$${v.toFixed(2)}`

const WIN_MIN = 500
const WIN_MAX = 2750
const WIN_STEP = 25
const MAX_LIVE_POPS = 3

const randomWinAmount = () => {
  const raw = WIN_MIN + Math.random() * (WIN_MAX - WIN_MIN)
  return Math.round(raw / WIN_STEP) * WIN_STEP
}
const fmtWin = (v: number) => `+$${v.toLocaleString('en-US')}`

export default function OrderOverlay({ frozen = false, marketRef }: OrderOverlayProps) {
  const rootRef = useRef<HTMLDivElement>(null)

  const targetRef = useRef<HTMLDivElement>(null)
  const limitRef = useRef<HTMLDivElement>(null)
  const positionRef = useRef<HTMLDivElement>(null)
  const stopRef = useRef<HTMLDivElement>(null)
  const toastRef = useRef<HTMLDivElement>(null)

  const pnlRef = useRef<HTMLSpanElement>(null)
  const sideRef = useRef<HTMLSpanElement>(null)
  const tgtNumRef = useRef<HTMLSpanElement>(null)
  const stpNumRef = useRef<HTMLSpanElement>(null)
  const toastValRef = useRef<HTMLSpanElement>(null)

  const popLayerRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const target = targetRef.current
    const limit = limitRef.current
    const position = positionRef.current
    const stop = stopRef.current
    const toast = toastRef.current
    const pnlEl = pnlRef.current
    const sideEl = sideRef.current
    const tgtNum = tgtNumRef.current
    const stpNum = stpNumRef.current
    const toastVal = toastValRef.current
    const popLayer = popLayerRef.current
    if (
      !target ||
      !limit ||
      !position ||
      !stop ||
      !toast ||
      !pnlEl ||
      !sideEl ||
      !tgtNum ||
      !stpNum ||
      !toastVal ||
      !popLayer
    )
      return

    if (frozen) {
      const plan = marketRef.current.plan
      const dirSign = plan.dirSign
      const entry = plan.entry
      const tgt = plan.tgt
      const stp = plan.stp
      const price = tgt
      const priceBase = 540

      sideEl.textContent = dirSign > 0 ? 'BUY 1' : 'SELL 1'
      position.dataset.side = dirSign > 0 ? 'long' : 'short'

      position.style.top = `${priceToTopPct(entry)}%`
      target.style.top = `${priceToTopPct(tgt)}%`
      stop.style.top = `${priceToTopPct(stp)}%`

      tgtNum.textContent = fmtPrice(tgt + priceBase)
      stpNum.textContent = fmtPrice(stp + priceBase)

      target.style.opacity = priceOnScreen(tgt) ? '0.85' : '0'
      limit.style.opacity = '0'
      position.style.opacity = priceOnScreen(entry) ? '1' : '0'
      stop.style.opacity = priceOnScreen(stp) ? '0.6' : '0'
      toast.style.opacity = '0'

      pnlEl.textContent = fmtPnl((price - entry) * dirSign * PNL_MULT)
      pnlEl.dataset.dir = 'up'

      const chip = document.createElement('div')
      chip.className = 'hv4-win-pop hv4-win-pop-static'
      chip.style.left = '68%'
      chip.style.top = '20%'
      chip.textContent = fmtWin(1350)
      popLayer.appendChild(chip)
      return
    }

    let raf = 0

    const priceBase = 540

    const ui = {
      plan: marketRef.current.plan,
      phaseT: 0,
      flashT: -1,
      pnl: 0,
    }

    const adoptPlan = (slideReset: boolean) => {
      const plan = ui.plan
      const dir = plan.dirSign
      sideEl.textContent = dir > 0 ? 'BUY 1' : 'SELL 1'
      position.dataset.side = dir > 0 ? 'long' : 'short'

      tgtNum.textContent = fmtPrice(plan.tgt + priceBase)
      stpNum.textContent = fmtPrice(plan.stp + priceBase)
      delete position.dataset.flash
      delete target.dataset.flash
      if (slideReset) ui.phaseT = 0
    }
    adoptPlan(true)
    pnlEl.textContent = fmtPnl(0)
    pnlEl.dataset.dir = 'up'

    let livePops = 0
    const popTimers = new Set<ReturnType<typeof setTimeout>>()

    const spawnWinPop = (amount = randomWinAmount()) => {
      if (livePops >= MAX_LIVE_POPS) return
      livePops += 1
      const chip = document.createElement('div')
      chip.className = 'hv4-win-pop'
      chip.textContent = fmtWin(amount)
      const left = 52 + Math.random() * 30
      const top = 8 + Math.random() * 26
      chip.style.left = `${left.toFixed(1)}%`
      chip.style.top = `${top.toFixed(1)}%`
      const dur = 1.5 + Math.random() * 0.7
      chip.style.animationDuration = `${dur.toFixed(2)}s`
      const cleanup = () => {
        chip.removeEventListener('animationend', cleanup)
        chip.remove()
        livePops = Math.max(0, livePops - 1)
      }
      chip.addEventListener('animationend', cleanup)
      popLayer.appendChild(chip)
    }

    const scheduleMomentumPop = () => {
      const delay = 3500 + Math.random() * 3500
      const id = setTimeout(() => {
        popTimers.delete(id)
        if (ui.flashT < 0 && ui.pnl > 0) {
          spawnWinPop()
          if (Math.random() < 0.25) {
            const id2 = setTimeout(() => {
              popTimers.delete(id2)
              if (ui.flashT < 0 && ui.pnl > 0) spawnWinPop()
            }, 260 + Math.random() * 220)
            popTimers.add(id2)
          }
        }
        scheduleMomentumPop()
      }, delay)
      popTimers.add(id)
    }
    scheduleMomentumPop()

    const setLineOpacity = (el: HTMLDivElement, opacity: number, slideX = 0) => {
      el.style.opacity = String(opacity)
      el.style.transform = `translateX(${slideX}px)`
    }

    const setLineCulled = (el: HTMLDivElement, price: number, phaseOpacity: number, slideX = 0) => {
      const op = priceOnScreen(price) ? phaseOpacity : 0
      setLineOpacity(el, op, slideX)
    }

    let lastTextAt = 0
    let lastT = performance.now()

    const tick = (now: number) => {
      const delta = Math.min((now - lastT) / 1000, 1 / 20)
      lastT = now
      ui.phaseT += delta

      const livePlan = marketRef.current.plan
      if (livePlan !== ui.plan) {

        const win = randomWinAmount()
        toast.dataset.kind = 'tp'
        toast.querySelector('.hv4-toast-label')!.textContent = 'TP FILLED'
        toastVal.textContent = fmtWin(win)
        target.dataset.flash = 'hit'
        position.dataset.flash = 'tp'
        pnlEl.textContent = `+$${win.toLocaleString('en-US')}`
        pnlEl.dataset.dir = 'up'
        spawnWinPop(win)
        ui.flashT = 0

        ui.plan = livePlan
        adoptPlan(true)
      }

      const plan = ui.plan
      const price = marketRef.current.price
      const entry = plan.entry
      const dir = plan.dirSign

      ui.pnl = Math.max(0, (price - entry) * dir * PNL_MULT)

      position.style.top = `${priceToTopPct(entry)}%`
      target.style.top = `${priceToTopPct(plan.tgt)}%`
      stop.style.top = `${priceToTopPct(plan.stp)}%`

      const k = Math.min(1, ui.phaseT / 0.6)
      setLineCulled(position, entry, k, (1 - k) * -20)
      setLineCulled(target, plan.tgt, k * 0.85, 0)
      setLineCulled(stop, plan.stp, k * 0.62, 0)

      if (ui.flashT >= 0) {
        ui.flashT += delta
        toast.style.opacity = String(
          Math.min(1, ui.flashT / 0.18) * (1 - Math.max(0, (ui.flashT - 0.6) / 0.4)),
        )
        if (ui.flashT >= 1.0) {
          ui.flashT = -1
          toast.style.opacity = '0'
          delete position.dataset.flash
          delete target.dataset.flash
          pnlEl.textContent = fmtPnl(0)
          pnlEl.dataset.dir = 'up'
        }
      } else if (now - lastTextAt > 150) {

        lastTextAt = now
        pnlEl.textContent = fmtPnl(ui.pnl)
        pnlEl.dataset.dir = 'up'
      }

      raf = requestAnimationFrame(tick)
    }

    raf = requestAnimationFrame(tick)
    return () => {
      cancelAnimationFrame(raf)
      popTimers.forEach((id) => clearTimeout(id))
      popTimers.clear()
      while (popLayer.firstChild) popLayer.removeChild(popLayer.firstChild)
    }
  }, [frozen, marketRef])

  return (
    <div ref={rootRef} className="hv4-orders" aria-hidden="true">
      { }
      <div ref={targetRef} className="hv4-ord-line hv4-ord-target" style={{ top: '13%', opacity: 0 }}>
        <span className="hv4-ord-pill hv4-pill-target">
          <span className="hv4-pill-tag">TGT</span>
          <span ref={tgtNumRef} className="hv4-pill-num">
            $641.50
          </span>
        </span>
      </div>

      { }
      <div ref={limitRef} className="hv4-ord-line hv4-ord-limit" style={{ top: '27%', opacity: 0 }}>
        <span className="hv4-ord-pill hv4-pill-limit">
          <span className="hv4-pill-tag">LMT</span>
          <span className="hv4-pill-num">$635.00</span>
          <span className="hv4-chip hv4-chip-x">X</span>
        </span>
      </div>

      { }
      <div
        ref={positionRef}
        className="hv4-ord-line hv4-ord-position"
        data-side="long"
        style={{ top: '50%', opacity: 0 }}
      >
        <span className="hv4-ord-pill hv4-pill-position">
          <span ref={sideRef} className="hv4-pill-tag hv4-pill-side">
            BUY 1
          </span>
          <span ref={pnlRef} className="hv4-pill-pnl" data-dir="up">
            +$0.00
          </span>
          <span className="hv4-chip">SL</span>
          <span className="hv4-chip">TP</span>
          <span className="hv4-chip hv4-chip-x">X</span>
        </span>
      </div>

      { }
      <div ref={stopRef} className="hv4-ord-line hv4-ord-stop" style={{ top: '88%', opacity: 0 }}>
        <span className="hv4-ord-pill hv4-pill-stop">
          <span className="hv4-pill-tag">STP</span>
          <span ref={stpNumRef} className="hv4-pill-num">
            $628.00
          </span>
          <span className="hv4-chip hv4-chip-x">X</span>
        </span>
      </div>

      { }
      <div ref={popLayerRef} className="hv4-win-pops" aria-hidden="true" />

      { }
      <div ref={toastRef} className="hv4-ord-toast" data-kind="tp" style={{ opacity: 0 }}>
        <span className="hv4-toast-label">TP FILLED</span>
        <span ref={toastValRef} className="hv4-toast-val">
          +$240.00
        </span>
      </div>
    </div>
  )
}
