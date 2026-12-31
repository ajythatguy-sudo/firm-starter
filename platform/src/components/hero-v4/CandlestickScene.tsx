'use client'

import { useMemo, useRef } from 'react'
import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { Environment, Lightformer, RoundedBox, OrthographicCamera } from '@react-three/drei'
import { EffectComposer, Bloom, Vignette } from '@react-three/postprocessing'
import * as THREE from 'three'
import {
  type MarketRef,
  type TradePlan,
  CENTER_PRICE,
  PRICE_SCALE,
  PRICE_CLAMP_MIN,
  PRICE_CLAMP_MAX,
  ORTHO_HALF_HEIGHT,
  CHART_GROUP_Y,
  priceToWorldY,
  buildTradePlan,
  stpGuard,
} from './market'

const UP = '#16c784'
const DOWN = '#dc143c'

const POOL = 8
const SLOT_W = 0.92
const BODY_W = 0.7
const WICK_R = 0.045

const HALF_SLOTS = (POOL - 1) / 2
const RIGHTMOST_SLOT_X = HALF_SLOTS * SLOT_W
const EDGE_MARGIN = 0.55

const MIN_HALF_WIDTH = RIGHTMOST_SLOT_X + (BODY_W / 2) * 1.12 + EDGE_MARGIN

const CANDLE_LIFETIME = 1.5
const SHIFT_DURATION = 0.5
const POST_WIN_BEAT = 0.9

const MIN_WICK = 0.4
const WICK_NOISE = 1.6

interface Excursion {

  up: number
  dn: number

  upNoise: number
  dnNoise: number
}
function rollExcursion(): Excursion {
  return {
    up: 0.35 + Math.random() * 0.65,
    dn: 0.35 + Math.random() * 0.65,
    upNoise: Math.random() * WICK_NOISE,
    dnNoise: Math.random() * WICK_NOISE,
  }
}

const BAND_WORLD = ORTHO_HALF_HEIGHT * 2
const MAX_BODY_WORLD = BAND_WORLD * 0.92
const MAX_WICK_WORLD = BAND_WORLD * 0.22

const MAX_TOTAL_WORLD = BAND_WORLD * 0.98

const EDGE_DAMP = 10
const EXIT_DROP = 0.55
const EXIT_SCALE = 0.82

const ENTER_DROP = 0.85
const ENTER_SCALE = 0.6
const ENTER_DUR = 0.7
const ENTER_OVERSHOOT = 0.12
const ENTER_FADE_DUR = 0.34

const MOUNT_STAGGER = 0.055

function easeOutBack(u: number, s: number): number {
  const t = u - 1
  return 1 + (s + 1) * t * t * t + s * t * t
}

function enterScaleSpring(u: number): number {
  if (u >= 1) return 1
  if (u <= 0) return ENTER_SCALE

  const span = 1 - ENTER_SCALE
  const s = ENTER_OVERSHOOT / (0.0898 * span)
  const e = easeOutBack(u, s)
  return ENTER_SCALE + span * e
}

function enterYSpring(u: number): number {
  if (u >= 1) return 0
  if (u <= 0) return -ENTER_DROP
  const s = 1.2
  const e = easeOutBack(u, s)

  return -ENTER_DROP + ENTER_DROP * e
}

interface CandleData {
  open: number
  close: number
  high: number
  low: number

  exc: Excursion
}

interface SlotRefs {
  group: THREE.Group | null
  body: THREE.Mesh | null
  wickUp: THREE.Mesh | null
  wickDn: THREE.Mesh | null
  matUp: THREE.MeshPhysicalMaterial | null
  matDn: THREE.MeshPhysicalMaterial | null
  opacity: number
  yOff: number
  scl: number

  enterT: number
}

function computeClosedWicks(c: CandleData, plan: TradePlan) {
  const exc = c.exc
  const bodyTop = Math.max(c.open, c.close)
  const bodyBot = Math.min(c.open, c.close)
  const bodyRange = bodyTop - bodyBot

  const upBias = c.close >= c.open ? 0.7 : 1.0
  const dnBias = c.close >= c.open ? 1.0 : 0.7
  const upLen = Math.max(MIN_WICK, bodyRange * 0.55 * exc.up * upBias + exc.upNoise)
  const dnLen = Math.max(MIN_WICK, bodyRange * 0.55 * exc.dn * dnBias + exc.dnNoise)
  let high = bodyTop + upLen
  let low = bodyBot - dnLen

  high = Math.min(PRICE_CLAMP_MAX, high)
  low = Math.max(PRICE_CLAMP_MIN, low)

  if (plan.dirSign > 0) low = stpGuard(plan, low)
  else high = stpGuard(plan, high)

  c.high = Math.max(high, bodyTop)
  c.low = Math.min(low, bodyBot)
}

function updateFormingWicks(c: CandleData, price: number, plan: TradePlan) {
  const exc = c.exc
  const bodyTop = Math.max(c.open, price)
  const bodyBot = Math.min(c.open, price)
  const bodyRange = bodyTop - bodyBot

  const upLen = Math.max(MIN_WICK, bodyRange * 0.45 * exc.up + exc.upNoise * 0.6)
  const dnLen = Math.max(MIN_WICK, bodyRange * 0.45 * exc.dn + exc.dnNoise * 0.6)
  let high = Math.max(c.high, bodyTop + upLen)
  let low = Math.min(c.low, bodyBot - dnLen)
  high = Math.min(PRICE_CLAMP_MAX, high)
  low = Math.max(PRICE_CLAMP_MIN, low)
  if (plan.dirSign > 0) low = stpGuard(plan, low)
  else high = stpGuard(plan, high)

  c.high = Math.max(c.high, high, bodyTop)
  c.low = Math.min(c.low, low, bodyBot)
}

function Chart({ frozen, marketRef }: { frozen: boolean; marketRef: MarketRef }) {
  const groupRef = useRef<THREE.Group>(null)
  const parallax = useRef(new THREE.Vector2())

  const ptr = useRef({ lastX: 0, lastY: 0, idle: 0 })

  const slotMats = useMemo(() => {
    const base = {
      metalness: 1,
      roughness: 0.13,
      clearcoat: 1,
      clearcoatRoughness: 0.08,
      envMapIntensity: 1.2,
      emissiveIntensity: 0.16,
      transparent: true,
      depthWrite: false,
    } as const
    return Array.from({ length: POOL }, () => ({
      up: new THREE.MeshPhysicalMaterial({
        ...base,
        color: new THREE.Color(UP),
        emissive: new THREE.Color(UP),
      }),
      dn: new THREE.MeshPhysicalMaterial({
        ...base,
        color: new THREE.Color(DOWN),
        emissive: new THREE.Color(DOWN),
      }),
    }))
  }, [])

  const data = useRef<CandleData[]>(
    (() => {
      const plan0 = marketRef.current.plan
      const entry0 = plan0.entry
      const arr: CandleData[] = []

      const startP = Math.max(PRICE_CLAMP_MIN, entry0 - 9)
      for (let i = 0; i < POOL - 1; i++) {
        const exc = rollExcursion()
        const t0 = i / (POOL - 1)
        const t1 = (i + 1) / (POOL - 1)
        const open = startP + (entry0 - startP) * t0
        const close = startP + (entry0 - startP) * t1
        const c: CandleData = { open, close, high: close, low: open, exc }

        computeClosedWicks(c, plan0)
        arr.push(c)
      }

      const active: CandleData = {
        open: entry0,
        close: entry0,
        high: entry0,
        low: entry0,
        exc: rollExcursion(),
      }
      updateFormingWicks(active, entry0, plan0)
      arr.push(active)
      return arr
    })(),
  )

  const engine = useRef({
    candleAge: 0,
    shifting: false,
    shiftT: 0,
    justRolled: false,
    prevPrice: CENTER_PRICE,
    smoothTrend: 0,

    resting: false,
    restT: 0,

    activeOpen: CENTER_PRICE,

    mountBuildIn: true,
  })

  const slots = useRef<SlotRefs[]>(
    Array.from({ length: POOL }, (_, i) => ({
      group: null,
      body: null,
      wickUp: null,
      wickDn: null,
      matUp: null,
      matDn: null,
      opacity: 0,
      yOff: -ENTER_DROP,
      scl: ENTER_SCALE,

      enterT: -MOUNT_STAGGER * i,
    })),
  )

  const scratch = useRef({ swayTarget: 0 })

  function applyCandle(slot: SlotRefs, c: CandleData, slotX: number, delta: number, damp: boolean) {
    if (!slot.group || !slot.body || !slot.wickUp || !slot.wickDn || !slot.matUp || !slot.matDn)
      return

    slot.group.position.x = slotX
    slot.group.position.y = slot.yOff
    slot.group.scale.setScalar(slot.scl)

    const up = c.close >= c.open
    const mat = up ? slot.matUp : slot.matDn

    if (slot.body.material !== mat) slot.body.material = mat
    if (slot.wickUp.material !== mat) slot.wickUp.material = mat
    if (slot.wickDn.material !== mat) slot.wickDn.material = mat

    const fading = slot.opacity < 0.999
    slot.matUp.opacity = slot.opacity
    slot.matDn.opacity = slot.opacity
    if (slot.matUp.depthWrite === fading) {
      slot.matUp.depthWrite = !fading
      slot.matDn.depthWrite = !fading
    }

    const bodyTop = Math.max(c.open, c.close)
    const bodyBot = Math.min(c.open, c.close)

    const bodyHWorld = Math.min(
      Math.max((bodyTop - bodyBot) * PRICE_SCALE, 0.15),
      MAX_BODY_WORLD,
    )
    const bodyCenterY = priceToWorldY((bodyTop + bodyBot) / 2)

    const wickBudget = Math.max(0, MAX_TOTAL_WORLD - bodyHWorld)

    if (damp) {
      slot.body.scale.y = THREE.MathUtils.damp(slot.body.scale.y, bodyHWorld, 14, delta)
      slot.body.position.y = THREE.MathUtils.damp(slot.body.position.y, bodyCenterY, 14, delta)
    } else {
      slot.body.scale.y = bodyHWorld
      slot.body.position.y = bodyCenterY
    }

    const upLen = Math.min(
      Math.max((c.high - bodyTop) * PRICE_SCALE, 0.0001),
      MAX_WICK_WORLD,
      wickBudget * 0.5,
    )
    const upCenterY = priceToWorldY(bodyTop) + upLen / 2
    if (damp) {
      slot.wickUp.scale.y = THREE.MathUtils.damp(slot.wickUp.scale.y, upLen, 14, delta)
      slot.wickUp.position.y = THREE.MathUtils.damp(slot.wickUp.position.y, upCenterY, 14, delta)
    } else {
      slot.wickUp.scale.y = upLen
      slot.wickUp.position.y = upCenterY
    }

    const dnLen = Math.min(
      Math.max((bodyBot - c.low) * PRICE_SCALE, 0.0001),
      MAX_WICK_WORLD,
      wickBudget * 0.5,
    )
    const dnCenterY = priceToWorldY(bodyBot) - dnLen / 2
    if (damp) {
      slot.wickDn.scale.y = THREE.MathUtils.damp(slot.wickDn.scale.y, dnLen, 14, delta)
      slot.wickDn.position.y = THREE.MathUtils.damp(slot.wickDn.position.y, dnCenterY, 14, delta)
    } else {
      slot.wickDn.scale.y = dnLen
      slot.wickDn.position.y = dnCenterY
    }
  }

  useFrame((state, rawDelta) => {
    const g = groupRef.current
    if (!g) return
    const delta = Math.min(rawDelta, 1 / 30)
    const eng = engine.current
    const arr = data.current
    const s = slots.current

    const half = (POOL - 1) / 2

    if (frozen) {
      const plan = marketRef.current.plan

      const n = plan.plannedCloses.length
      for (let i = 0; i < POOL; i++) {

        const planIdx = i - (POOL - n)
        if (planIdx >= 0 && planIdx < n) {
          const open = planIdx === 0 ? plan.entry : plan.plannedCloses[planIdx - 1]
          const close = plan.plannedCloses[planIdx]
          arr[i].open = open
          arr[i].close = close

          computeClosedWicks(arr[i], plan)
        }

        s[i].opacity = 1
        s[i].yOff = 0
        s[i].scl = 1
        s[i].enterT = ENTER_DUR
        applyCandle(s[i], arr[i], (i - half) * SLOT_W, delta, false)
      }
      g.position.x = 0
      g.position.y = CHART_GROUP_Y
      g.rotation.x = 0
      g.rotation.y = 0.1

      marketRef.current.price = plan.tgt
      marketRef.current.trend = plan.dirSign
      return
    }

    const plan = marketRef.current.plan

    if (eng.resting) {

      eng.restT += delta
      if (eng.restT >= POST_WIN_BEAT) {
        eng.resting = false
        eng.restT = 0

        const nextDir = (plan.dirSign === 1 ? -1 : 1) as 1 | -1
        marketRef.current.plan = buildTradePlan(nextDir, arr[POOL - 1].close)

        eng.shifting = true
        eng.shiftT = 0
      }
    } else if (!eng.shifting) {

      eng.candleAge += delta
      const active = arr[POOL - 1]
      const target = plan.plannedCloses[Math.min(plan.step, plan.steps - 1)]

      const u = Math.min(1, eng.candleAge / CANDLE_LIFETIME)
      const e = 1 - Math.pow(1 - u, 3)
      let close = eng.activeOpen + (target - eng.activeOpen) * e
      close = Math.max(PRICE_CLAMP_MIN, Math.min(PRICE_CLAMP_MAX, close))
      active.close = close

      updateFormingWicks(active, close, plan)

      if (eng.candleAge >= CANDLE_LIFETIME) {
        eng.candleAge = 0

        active.close = target

        active.high = Math.max(active.high, Math.max(active.open, target))
        active.low = Math.min(active.low, Math.min(active.open, target))

        if (plan.step >= plan.steps - 1) {
          eng.resting = true
          eng.restT = 0
        } else {

          plan.step += 1
          eng.shifting = true
          eng.shiftT = 0
        }
      }
    } else {

      eng.shiftT += delta / SHIFT_DURATION
      if (eng.shiftT >= 1) {
        const last = arr[POOL - 1]

        for (let i = 0; i < POOL - 1; i++) {
          arr[i].open = arr[i + 1].open
          arr[i].close = arr[i + 1].close
          arr[i].high = arr[i + 1].high
          arr[i].low = arr[i + 1].low
          arr[i].exc = arr[i + 1].exc
        }

        const o = last.close
        const fresh = arr[POOL - 1]
        fresh.open = o
        fresh.close = o
        fresh.high = o
        fresh.low = o
        fresh.exc = rollExcursion()
        eng.activeOpen = o
        updateFormingWicks(fresh, o, marketRef.current.plan)
        eng.shifting = false
        eng.shiftT = 0
        eng.candleAge = 0
        eng.justRolled = true

        s[0].opacity = 1
        s[0].yOff = 0
        s[0].scl = 1
        s[0].enterT = ENTER_DUR
      }
    }

    const priceNow = arr[POOL - 1].close
    const slope = (priceNow - eng.prevPrice) / Math.max(delta, 1e-3)
    eng.prevPrice = priceNow

    eng.smoothTrend += (slope - eng.smoothTrend) * Math.min(1, delta * 3)
    marketRef.current.price = priceNow
    marketRef.current.trend = eng.smoothTrend

    let shiftOffset = 0
    if (eng.shifting) {

      const tt = eng.shiftT
      const e = tt < 0.5 ? 4 * tt * tt * tt : 1 - Math.pow(-2 * tt + 2, 3) / 2
      shiftOffset = e * SLOT_W
    }

    g.position.x = -shiftOffset

    if (eng.justRolled) {
      const ent = s[POOL - 1]
      ent.opacity = 0
      ent.yOff = -ENTER_DROP
      ent.scl = ENTER_SCALE
      ent.enterT = 0
    }

    for (let i = 0; i < POOL; i++) {
      const slot = s[i]
      let opT = 1
      let yT = 0
      let sclT = 1

      if (eng.shifting && i === 0) {

        const tt = eng.shiftT
        const fade = tt * tt * tt
        opT = 1 - fade
        yT = -EXIT_DROP * fade
        sclT = 1 - (1 - EXIT_SCALE) * fade
      }

      const entering = slot.enterT < ENTER_DUR
      if (entering) slot.enterT = Math.min(ENTER_DUR, slot.enterT + delta)

      if (entering) {

        if (slot.enterT < 0) {
          slot.yOff = -ENTER_DROP
          slot.scl = ENTER_SCALE
          slot.opacity = 0
        } else {

          const u = slot.enterT / ENTER_DUR
          slot.yOff = enterYSpring(u)
          slot.scl = enterScaleSpring(u)
          slot.opacity = Math.min(1, slot.enterT / ENTER_FADE_DUR)
        }
      } else {
        slot.opacity = THREE.MathUtils.damp(slot.opacity, opT, EDGE_DAMP, delta)
        slot.yOff = THREE.MathUtils.damp(slot.yOff, yT, EDGE_DAMP, delta)
        slot.scl = THREE.MathUtils.damp(slot.scl, sclT, EDGE_DAMP, delta)
      }

      if (!eng.mountBuildIn && !(i === 0 && eng.shifting) && i !== POOL - 1)
        slot.opacity = 1
    }

    if (eng.mountBuildIn && s[POOL - 1].enterT >= ENTER_DUR) {
      eng.mountBuildIn = false
    }

    const useDamp = !eng.justRolled
    for (let i = 0; i < POOL; i++) {
      applyCandle(s[i], arr[i], (i - half) * SLOT_W, delta, useDamp)
    }
    eng.justRolled = false

    const t = state.clock.elapsedTime
    const px = state.pointer.x
    const moved = Math.abs(px - ptr.current.lastX)
    ptr.current.lastX = px
    if (moved > 0.001) ptr.current.idle = 0
    else ptr.current.idle += delta
    const active = ptr.current.idle < 0.4
    const PMAX = 0.6
    const tx = active ? THREE.MathUtils.clamp(px, -PMAX, PMAX) : 0

    parallax.current.x = THREE.MathUtils.damp(parallax.current.x, tx, 3, delta)

    scratch.current.swayTarget = 0.1 + Math.sin(t * 0.2) * 0.04 + parallax.current.x * 0.1
    g.rotation.y = THREE.MathUtils.damp(g.rotation.y, scratch.current.swayTarget, 4, delta)

    g.rotation.x = 0
    g.position.y = CHART_GROUP_Y
  })

  const half = (POOL - 1) / 2

  return (
    <group ref={groupRef} position={[0, CHART_GROUP_Y, 0]} rotation={[0, 0.1, 0]}>
      {Array.from({ length: POOL }).map((_, i) => (
        <group
          key={i}
          ref={(el) => {
            slots.current[i].group = el

            slots.current[i].matUp = slotMats[i].up
            slots.current[i].matDn = slotMats[i].dn
          }}
          position={[(i - half) * SLOT_W, 0, 0]}
        >
          { }
          <RoundedBox
            ref={(el) => {
              slots.current[i].body = el as unknown as THREE.Mesh
            }}
            args={[BODY_W, 1, BODY_W]}
            radius={0.06}
            smoothness={5}
            material={slotMats[i].up}
          />
          { }
          <mesh
            ref={(el) => {
              slots.current[i].wickUp = el
            }}
            material={slotMats[i].up}
          >
            <cylinderGeometry args={[WICK_R, WICK_R, 1, 12]} />
          </mesh>
          { }
          <mesh
            ref={(el) => {
              slots.current[i].wickDn = el
            }}
            material={slotMats[i].up}
          >
            <cylinderGeometry args={[WICK_R, WICK_R, 1, 12]} />
          </mesh>
        </group>
      ))}
    </group>
  )
}

function OrthoRig() {
  const camRef = useRef<THREE.OrthographicCamera>(null)
  const { size } = useThree()

  const aspect = size.width / Math.max(size.height, 1)
  const halfH = ORTHO_HALF_HEIGHT
  const halfW = Math.max(halfH * aspect, MIN_HALF_WIDTH)

  return (
    <OrthographicCamera
      ref={camRef}
      makeDefault

      position={[0, 0, 12]}
      left={-halfW}
      right={halfW}
      top={halfH}
      bottom={-halfH}
      near={0.1}
      far={100}
    />
  )
}

function StudioEnv() {
  return (
    <Environment resolution={256} background={false}>
      { }
      <Lightformer
        form="rect"
        intensity={3}
        color="#ffffff"
        position={[5, 5, 2]}
        scale={[8, 8, 1]}
        rotation={[0, -Math.PI / 4, 0]}
      />
      { }
      <Lightformer
        form="rect"
        intensity={1.6}
        color="#eef1f6"
        position={[-6, 3, 1]}
        scale={[7, 7, 1]}
        rotation={[0, Math.PI / 4, 0]}
      />
      { }
      <Lightformer
        form="rect"
        intensity={2.2}
        color="#ffffff"
        position={[0, 7, 0]}
        scale={[10, 3, 1]}
        rotation={[Math.PI / 2, 0, 0]}
      />
      { }
      <Lightformer
        form="rect"
        intensity={2}
        color="#ffffff"
        position={[0, 1, -6]}
        scale={[6, 1.2, 1]}
      />
      { }
      <Lightformer
        form="rect"
        intensity={2.4}
        color="#dc143c"
        position={[3.5, -3, 3]}
        scale={[5, 4, 1]}
        rotation={[0, -Math.PI / 5, 0]}
      />
    </Environment>
  )
}

export default function CandlestickScene({
  frozen = false,
  marketRef,
}: {
  frozen?: boolean
  marketRef: MarketRef
}) {
  return (
    <Canvas
      dpr={[1, 2]}
      gl={{ antialias: true, alpha: true }}
      style={{ background: 'transparent' }}
    >
      {

 }
      <OrthoRig />

      {
 }
      <ambientLight intensity={0.18} />
      <directionalLight position={[4, 6, 5]} intensity={1.0} color="#ffffff" />
      <directionalLight position={[-5, 2, 3]} intensity={0.4} color="#eef1f6" />
      <pointLight position={[-5, 2, 3]} intensity={28} color="#dc143c" distance={20} decay={2} />
      <pointLight position={[5, -2, 2]} intensity={14} color="#ff5c78" distance={18} decay={2} />

      <StudioEnv />

      <Chart frozen={frozen} marketRef={marketRef} />

      <EffectComposer>
        {
 }
        <Bloom
          intensity={0.42}
          luminanceThreshold={0.78}
          luminanceSmoothing={0.5}
          mipmapBlur
        />
        <Vignette eskil={false} offset={0.3} darkness={0.7} />
      </EffectComposer>
    </Canvas>
  )
}
