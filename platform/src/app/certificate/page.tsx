'use client'

import { BRAND } from '@/config/brand'
import { useState, useEffect, useRef, useCallback, Suspense } from 'react'
import { useSearchParams } from 'next/navigation'

interface CertData {
  traderName: string
  accountSize: number
  accountType: string
  issuanceDate?: string
  certId?: string
}

const TEMPLATE_WIDTH = 1536
const TEMPLATE_HEIGHT = 1024

const CERT_LAYOUT = {
  nameY: 420,

  dateX: 370,
  dateY: 794,

  idX: 310,
  idY: 845,

  signatureX: 1120,
  signatureY: 806,
}

const FOUNDER_SIGNATURE = BRAND.signature

let templateImagePromise: Promise<HTMLImageElement> | null = null

function loadTemplateImage() {
  if (!templateImagePromise) {
    templateImagePromise = new Promise((resolve, reject) => {
      const img = new Image()
      img.crossOrigin = 'anonymous'
      img.onload = () => resolve(img)
      img.onerror = () => reject(new Error('Failed to load template'))
      img.src = '/cert-template.jpg'
    })
  }

  return templateImagePromise
}

let signatureFontPromise: Promise<void> | null = null
function loadSignatureFont() {
  if (!signatureFontPromise) {
    signatureFontPromise = (async () => {
      try {
        if (typeof FontFace === 'undefined' || !document.fonts) return
        const face = new FontFace('Great Vibes', "url('/fonts/GreatVibes-Regular.ttf')")
        await face.load()
        document.fonts.add(face)
      } catch {

      }
    })()
  }

  return signatureFontPromise
}

function setFittedFont(
  ctx: CanvasRenderingContext2D,
  text: string,
  options: {
    baseSize: number
    minSize: number
    maxWidth: number
    weight?: string
    family: string
    style?: string
  }
) {
  let size = options.baseSize
  const weight = options.weight ? `${options.weight} ` : ''
  const style = options.style ? `${options.style} ` : ''

  while (size >= options.minSize) {
    ctx.font = `${style}${weight}${size}px ${options.family}`
    if (ctx.measureText(text).width <= options.maxWidth) break
    size -= 1
  }

  return size
}

async function drawCertificate(canvas: HTMLCanvasElement, data: CertData) {
  canvas.width = TEMPLATE_WIDTH
  canvas.height = TEMPLATE_HEIGHT

  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Failed to get drawing context')

  const [img] = await Promise.all([loadTemplateImage(), loadSignatureFont()])
  ctx.clearRect(0, 0, TEMPLATE_WIDTH, TEMPLATE_HEIGHT)
  ctx.drawImage(img, 0, 0, TEMPLATE_WIDTH, TEMPLATE_HEIGHT)

  ctx.textBaseline = 'middle'

  ctx.textAlign = 'center'
  ctx.fillStyle = '#000000'
  setFittedFont(ctx, data.traderName, {
    baseSize: 64,
    minSize: 44,
    maxWidth: 920,
    weight: 'bold',
    family: 'Georgia, "Times New Roman", serif',
  })
  ctx.fillText(data.traderName, TEMPLATE_WIDTH / 2, CERT_LAYOUT.nameY)

  const issuanceDate =
    data.issuanceDate ||
    new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })
  ctx.textAlign = 'left'
  ctx.font = '26px Georgia, "Times New Roman", serif'
  ctx.fillText(issuanceDate, CERT_LAYOUT.dateX, CERT_LAYOUT.dateY)

  if (data.certId) {
    ctx.font = '24px Georgia, "Times New Roman", serif'
    ctx.fillText(data.certId, CERT_LAYOUT.idX, CERT_LAYOUT.idY)
  }

  ctx.textAlign = 'center'

  ctx.font = '64.5px "Great Vibes", "Snell Roundhand", "Apple Chancery", "Lucida Handwriting", cursive'
  ctx.fillText(FOUNDER_SIGNATURE, CERT_LAYOUT.signatureX, CERT_LAYOUT.signatureY)
}

function CertificateContent() {
  const searchParams = useSearchParams()
  const id = searchParams.get('id')
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [data, setData] = useState<CertData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [downloading, setDownloading] = useState(false)

  useEffect(() => {
    if (!id) {
      setError('Invalid certificate link')
      setLoading(false)
      return
    }
    fetch(`/api/certificate?id=${id}`)
      .then(async r => {
        const body = await r.json().catch(() => ({}))
        if (!r.ok) {
          throw new Error(body?.error || `Certificate not available (HTTP ${r.status})`)
        }
        return body
      })
      .then(d => { setData(d); setLoading(false) })
      .catch(e => { setError(e.message); setLoading(false) })
  }, [id])

  useEffect(() => {
    if (!data || !canvasRef.current) return

    let cancelled = false

    drawCertificate(canvasRef.current, data).catch(err => {
      if (cancelled) return
      console.error('Certificate render failed:', err)
      setError('Failed to render certificate')
    })

    return () => {
      cancelled = true
    }
  }, [data])

  const downloadCertificate = useCallback(async () => {
    if (!data) return
    setDownloading(true)

    try {
      const canvas = document.createElement('canvas')
      await drawCertificate(canvas, data)

      const link = document.createElement('a')
      link.download = `${BRAND.name}-Funded-Trader-Certificate-${data.traderName.replace(/\s+/g, '-')}.png`
      link.href = canvas.toDataURL('image/png')
      document.body.appendChild(link)
      link.click()
      document.body.removeChild(link)
    } catch (err) {
      console.error('Download failed:', err)
      alert('Failed to generate certificate image. Please try again.')
    } finally {
      setDownloading(false)
    }
  }, [data])

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-100">
        <div className="text-center">
          <div className="w-12 h-12 border-4 border-red-500 border-t-transparent rounded-full animate-spin mx-auto mb-4" />
          <p className="text-gray-500">Loading certificate...</p>
        </div>
      </div>
    )
  }

  if (error || !data) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-100">
        <div className="text-center">
          <div className="text-6xl mb-4">🔒</div>
          <p className="text-gray-600 text-lg">{error || 'Certificate not found'}</p>
          <a href={BRAND.siteUrl} className="text-red-600 hover:underline mt-4 block">
            ← Back to {BRAND.name}
          </a>
        </div>
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-gray-100 to-gray-200 py-8 px-4">
      <div className="max-w-5xl mx-auto">
        { }
        <div className="text-center mb-8">
          <div className="text-5xl mb-3">🏆</div>
          <h1 className="text-3xl font-bold text-gray-800 mb-2">Funded Trader Certificate</h1>
          <p className="text-gray-500">{BRAND.name}</p>
        </div>

        { }
        <div className="bg-white rounded-2xl shadow-2xl overflow-hidden mb-6">
          <canvas
            ref={canvasRef}
            width={TEMPLATE_WIDTH}
            height={TEMPLATE_HEIGHT}
            aria-label="Funded trader certificate preview"
            className="block w-full h-auto"
          />
        </div>

        { }
        <div className="flex flex-col sm:flex-row justify-center items-center gap-4 mb-8">
          <button
            onClick={downloadCertificate}
            disabled={downloading}
            className="bg-gradient-to-r from-red-600 to-red-700 text-white px-8 py-3 rounded-lg font-semibold hover:shadow-lg transition-all disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2"
          >
            {downloading ? (
              <>
                <div className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                Generating...
              </>
            ) : (
              <>📥 Download Certificate</>
            )}
          </button>
        </div>

        { }
        <div className="bg-white rounded-xl shadow-md p-6 max-w-md mx-auto">
          <h3 className="font-semibold text-gray-800 mb-3 text-center">Certificate Details</h3>
          <div className="space-y-2 text-sm">
            <div className="flex justify-between">
              <span className="text-gray-500">Trader</span>
              <span className="font-medium text-gray-800">{data.traderName}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-gray-500">Account Size</span>
              <span className="font-medium text-gray-800">${data.accountSize?.toLocaleString()}</span>
            </div>
          </div>
        </div>

        { }
        <div className="text-center mt-8">
          <a href={BRAND.siteUrl} className="text-red-600 hover:underline text-sm">
            {BRAND.domain}
          </a>
        </div>
      </div>
    </div>
  )
}

export default function CertificatePage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen flex items-center justify-center bg-gray-100">
          <div className="w-12 h-12 border-4 border-red-500 border-t-transparent rounded-full animate-spin" />
        </div>
      }
    >
      <CertificateContent />
    </Suspense>
  )
}
