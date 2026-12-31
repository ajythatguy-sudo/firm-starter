import fs from 'fs'
import path from 'path'
import { PDFDocument, PDFFont, StandardFonts, rgb } from 'pdf-lib'
import fontkit from '@pdf-lib/fontkit'

const TEMPLATE_WIDTH = 1536
const TEMPLATE_HEIGHT = 1024
const NAME_Y_FROM_TOP = 420
const NAME_BASE_SIZE = 64
const NAME_MIN_SIZE = 44
const NAME_MAX_WIDTH = 920
const NAME_COLOR = rgb(0, 0, 0)

const DATE_X = 370
const DATE_Y_FROM_TOP = 794
const DATE_SIZE = 26

const ID_X = 310
const ID_Y_FROM_TOP = 845
const ID_SIZE = 24

const SIG_X_CENTER = 1120
const SIG_Y_FROM_TOP = 806

const SIG_SIZE = 64.5
const FOUNDER_SIGNATURE = process.env.CERTIFICATE_SIGNATURE || 'Operations'

let _cachedTemplateBytes: Uint8Array | null = null

async function loadTemplateBytes(): Promise<Uint8Array> {
  if (_cachedTemplateBytes) return _cachedTemplateBytes

  const templatePath = path.join(process.cwd(), 'public', 'cert-template.jpg')
  const bytes = await fs.promises.readFile(templatePath)
  _cachedTemplateBytes = new Uint8Array(bytes)
  return _cachedTemplateBytes
}

let _cachedSignatureFontBytes: Uint8Array | null = null
async function loadSignatureFontBytes(): Promise<Uint8Array | null> {
  if (_cachedSignatureFontBytes) return _cachedSignatureFontBytes
  try {
    const p = path.join(process.cwd(), 'public', 'fonts', 'GreatVibes-Regular.ttf')
    const bytes = await fs.promises.readFile(p)
    _cachedSignatureFontBytes = new Uint8Array(bytes)
    return _cachedSignatureFontBytes
  } catch {
    return null
  }
}

async function embedSignatureFont(pdfDoc: PDFDocument): Promise<PDFFont> {
  try {
    const bytes = await loadSignatureFontBytes()
    if (!bytes) throw new Error('signature font bytes unavailable')
    pdfDoc.registerFontkit(fontkit)
    return await pdfDoc.embedFont(bytes, { subset: true })
  } catch (err: any) {
    console.warn('[cert-render] signature font embed failed, using Times italic fallback:', err?.message)
    return await pdfDoc.embedFont(StandardFonts.TimesRomanBoldItalic)
  }
}

export interface CertRenderInput {
  traderName: string
  issuanceDate?: string
  certId?: string

  accountSize?: number
}

function formatToday(): string {
  return new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })
}

export async function renderCertificatePdf(input: CertRenderInput): Promise<Buffer | null> {
  try {
    const templateBytes = await loadTemplateBytes()

    const pdfDoc = await PDFDocument.create()
    const page = pdfDoc.addPage([TEMPLATE_WIDTH, TEMPLATE_HEIGHT])

    const jpg = await pdfDoc.embedJpg(templateBytes)
    page.drawImage(jpg, { x: 0, y: 0, width: TEMPLATE_WIDTH, height: TEMPLATE_HEIGHT })

    const font = await pdfDoc.embedFont(StandardFonts.TimesRomanBold)
    const dateFont = await pdfDoc.embedFont(StandardFonts.TimesRoman)

    const sigFont = await embedSignatureFont(pdfDoc)

    let size = NAME_BASE_SIZE
    while (size > NAME_MIN_SIZE && font.widthOfTextAtSize(input.traderName, size) > NAME_MAX_WIDTH) {
      size -= 1
    }
    const textWidth = font.widthOfTextAtSize(input.traderName, size)

    const textHeight = font.heightAtSize(size)
    page.drawText(input.traderName, {
      x: (TEMPLATE_WIDTH - textWidth) / 2,
      y: TEMPLATE_HEIGHT - NAME_Y_FROM_TOP - textHeight / 2,
      size,
      font,
      color: NAME_COLOR,
    })

    const issuanceDate = input.issuanceDate || formatToday()
    const dateTextHeight = dateFont.heightAtSize(DATE_SIZE)
    page.drawText(issuanceDate, {
      x: DATE_X,
      y: TEMPLATE_HEIGHT - DATE_Y_FROM_TOP - dateTextHeight / 2,
      size: DATE_SIZE,
      font: dateFont,
      color: NAME_COLOR,
    })

    if (input.certId) {
      const idTextHeight = dateFont.heightAtSize(ID_SIZE)
      page.drawText(input.certId, {
        x: ID_X,
        y: TEMPLATE_HEIGHT - ID_Y_FROM_TOP - idTextHeight / 2,
        size: ID_SIZE,
        font: dateFont,
        color: NAME_COLOR,
      })
    }

    const sigWidth = sigFont.widthOfTextAtSize(FOUNDER_SIGNATURE, SIG_SIZE)
    const sigHeight = sigFont.heightAtSize(SIG_SIZE)
    page.drawText(FOUNDER_SIGNATURE, {
      x: SIG_X_CENTER - sigWidth / 2,
      y: TEMPLATE_HEIGHT - SIG_Y_FROM_TOP - sigHeight / 2,
      size: SIG_SIZE,
      font: sigFont,
      color: NAME_COLOR,
    })

    const bytes = await pdfDoc.save()
    return Buffer.from(bytes)
  } catch (err: any) {
    console.error('[cert-render] renderCertificatePdf failed:', err?.message)
    return null
  }
}

export function certificateFilename(traderName: string): string {
  const slug = traderName.replace(/\s+/g, '-').replace(/[^a-zA-Z0-9-]/g, '')
  return `Pilot-Funded-Trader-Certificate-${slug || 'Trader'}.pdf`
}

const PAYOUT_TEMPLATE_WIDTH = 701
const PAYOUT_TEMPLATE_HEIGHT = 561

const TEMPLATE_PAPER = rgb(0.985, 0.978, 0.965)

const PAYOUT_NAME_Y_FROM_TOP = 303
const PAYOUT_NAME_BASE_SIZE = 28
const PAYOUT_NAME_MIN_SIZE = 18
const PAYOUT_NAME_MAX_WIDTH = 460

const PAYOUT_AMOUNT_BOX_COVER_LEFT = 122
const PAYOUT_AMOUNT_BOX_COVER_RIGHT = 578
const PAYOUT_AMOUNT_BOX_COVER_TOP = 358
const PAYOUT_AMOUNT_BOX_COVER_BOTTOM = 452
const PAYOUT_AMOUNT_CENTER_X = 349
const PAYOUT_AMOUNT_CENTER_Y = 380
const PAYOUT_AMOUNT_SIZE = 56
const PAYOUT_AMOUNT_MIN_SIZE = 32
const PAYOUT_AMOUNT_MAX_WIDTH = 440

const PAYOUT_QR_X = 585
const PAYOUT_QR_Y_FROM_TOP = 360
const PAYOUT_QR_SIZE = 104

const PAYOUT_SIG_PATCH_LEFT = 62
const PAYOUT_SIG_PATCH_RIGHT = 218
const PAYOUT_SIG_PATCH_TOP = 458
const PAYOUT_SIG_PATCH_BOTTOM = 512

const PAYOUT_DATE_X_CENTER = 522
const PAYOUT_DATE_Y_FROM_TOP = 492
const PAYOUT_DATE_SIZE = 14

let _cachedPayoutTemplateBytes: Uint8Array | null = null

async function loadPayoutTemplateBytes(): Promise<Uint8Array> {
  if (_cachedPayoutTemplateBytes) return _cachedPayoutTemplateBytes
  const templatePath = path.join(process.cwd(), 'public', 'payout-cert-template.jpg')
  const bytes = await fs.promises.readFile(templatePath)
  _cachedPayoutTemplateBytes = new Uint8Array(bytes)
  return _cachedPayoutTemplateBytes
}

function formatPayoutAmount(amountCents: number): string {

  return `${Math.round(amountCents).toLocaleString('en-US')}`
}

export interface PayoutCertRenderInput {
  traderName: string
  lifetimeAmount: number
  verifyUrl: string
  issuanceDate?: string
}

export async function renderPayoutCertificatePdf(input: PayoutCertRenderInput): Promise<Buffer | null> {
  try {
    const [templateBytes, QRCode] = await Promise.all([
      loadPayoutTemplateBytes(),
      import('qrcode'),
    ])

    const pdfDoc = await PDFDocument.create()
    const page = pdfDoc.addPage([PAYOUT_TEMPLATE_WIDTH, PAYOUT_TEMPLATE_HEIGHT])

    const jpg = await pdfDoc.embedJpg(templateBytes)
    page.drawImage(jpg, { x: 0, y: 0, width: PAYOUT_TEMPLATE_WIDTH, height: PAYOUT_TEMPLATE_HEIGHT })

    const nameFont = await pdfDoc.embedFont(StandardFonts.HelveticaBold)
    const dateFont = await pdfDoc.embedFont(StandardFonts.Helvetica)

    const displayName = input.traderName.trim() || 'Funded Trader'
    let nameSize = PAYOUT_NAME_BASE_SIZE
    while (nameSize > PAYOUT_NAME_MIN_SIZE && nameFont.widthOfTextAtSize(displayName, nameSize) > PAYOUT_NAME_MAX_WIDTH) {
      nameSize -= 1
    }
    const nameWidth = nameFont.widthOfTextAtSize(displayName, nameSize)
    const nameHeight = nameFont.heightAtSize(nameSize)
    page.drawText(displayName, {
      x: (PAYOUT_TEMPLATE_WIDTH - nameWidth) / 2,
      y: PAYOUT_TEMPLATE_HEIGHT - PAYOUT_NAME_Y_FROM_TOP - nameHeight / 2,
      size: nameSize,
      font: nameFont,
      color: rgb(0, 0, 0),
    })

    page.drawRectangle({
      x: PAYOUT_AMOUNT_BOX_COVER_LEFT,
      y: PAYOUT_TEMPLATE_HEIGHT - PAYOUT_AMOUNT_BOX_COVER_BOTTOM,
      width: PAYOUT_AMOUNT_BOX_COVER_RIGHT - PAYOUT_AMOUNT_BOX_COVER_LEFT,
      height: PAYOUT_AMOUNT_BOX_COVER_BOTTOM - PAYOUT_AMOUNT_BOX_COVER_TOP,
      color: TEMPLATE_PAPER,
    })

    const amountText = `$${formatPayoutAmount(input.lifetimeAmount)}`
    let amountSize = PAYOUT_AMOUNT_SIZE
    while (amountSize > PAYOUT_AMOUNT_MIN_SIZE && nameFont.widthOfTextAtSize(amountText, amountSize) > PAYOUT_AMOUNT_MAX_WIDTH) {
      amountSize -= 1
    }
    const amountWidth = nameFont.widthOfTextAtSize(amountText, amountSize)
    const amountHeight = nameFont.heightAtSize(amountSize)
    page.drawText(amountText, {
      x: PAYOUT_AMOUNT_CENTER_X - amountWidth / 2,
      y: PAYOUT_TEMPLATE_HEIGHT - PAYOUT_AMOUNT_CENTER_Y - amountHeight / 2,
      size: amountSize,
      font: nameFont,
      color: rgb(0, 0, 0),
    })

    const qrBuf = await QRCode.toBuffer(input.verifyUrl, {
      type: 'png',
      margin: 1,
      width: 512,
      errorCorrectionLevel: 'M',
      color: { dark: '#000000', light: '#FFFFFF' },
    })
    page.drawRectangle({
      x: PAYOUT_QR_X - 2,
      y: PAYOUT_TEMPLATE_HEIGHT - PAYOUT_QR_Y_FROM_TOP - PAYOUT_QR_SIZE - 2,
      width: PAYOUT_QR_SIZE + 4,
      height: PAYOUT_QR_SIZE + 4,
      color: rgb(1, 1, 1),
    })
    const qrImg = await pdfDoc.embedPng(new Uint8Array(qrBuf))
    page.drawImage(qrImg, {
      x: PAYOUT_QR_X,
      y: PAYOUT_TEMPLATE_HEIGHT - PAYOUT_QR_Y_FROM_TOP - PAYOUT_QR_SIZE,
      width: PAYOUT_QR_SIZE,
      height: PAYOUT_QR_SIZE,
    })

    page.drawRectangle({
      x: PAYOUT_SIG_PATCH_LEFT,
      y: PAYOUT_TEMPLATE_HEIGHT - PAYOUT_SIG_PATCH_BOTTOM,
      width: PAYOUT_SIG_PATCH_RIGHT - PAYOUT_SIG_PATCH_LEFT,
      height: PAYOUT_SIG_PATCH_BOTTOM - PAYOUT_SIG_PATCH_TOP,
      color: TEMPLATE_PAPER,
    })

    const issuanceDate = input.issuanceDate || formatToday()
    const dateWidth = dateFont.widthOfTextAtSize(issuanceDate, PAYOUT_DATE_SIZE)
    const dateHeight = dateFont.heightAtSize(PAYOUT_DATE_SIZE)
    page.drawText(issuanceDate, {
      x: PAYOUT_DATE_X_CENTER - dateWidth / 2,
      y: PAYOUT_TEMPLATE_HEIGHT - PAYOUT_DATE_Y_FROM_TOP - dateHeight / 2,
      size: PAYOUT_DATE_SIZE,
      font: dateFont,
      color: rgb(0, 0, 0),
    })

    const bytes = await pdfDoc.save()
    return Buffer.from(bytes)
  } catch (err: any) {
    console.error('[cert-render] renderPayoutCertificatePdf failed:', err?.message)
    return null
  }
}

export function payoutCertificateFilename(traderName: string): string {
  const slug = traderName.replace(/\s+/g, '-').replace(/[^a-zA-Z0-9-]/g, '')
  return `Pilot-Lifetime-Payouts-Certificate-${slug || 'Trader'}.pdf`
}

const PA_WIDTH = 1536
const PA_HEIGHT = 1024
const PA_BRAND_RED = rgb(220 / 255, 20 / 255, 60 / 255)
const PA_INK = rgb(0.07, 0.08, 0.1)
const PA_MUTED = rgb(0.45, 0.47, 0.52)

let _cachedLogoBytes: Uint8Array | null = null
async function loadLogoBytes(): Promise<Uint8Array | null> {
  if (_cachedLogoBytes) return _cachedLogoBytes
  try {
    const p = path.join(process.cwd(), 'public', 'PILOT_BLACK_SHADOW_TRANSPARENT.png')
    const bytes = await fs.promises.readFile(p)
    _cachedLogoBytes = new Uint8Array(bytes)
    return _cachedLogoBytes
  } catch {
    return null
  }
}

let _cachedPayoutBgBytes: Uint8Array | null = null
async function loadPayoutCertBackgroundBytes(): Promise<Uint8Array | null> {
  if (_cachedPayoutBgBytes) return _cachedPayoutBgBytes
  try {
    const p = path.join(process.cwd(), 'public', 'payout-cert-background.jpg')
    const bytes = await fs.promises.readFile(p)
    _cachedPayoutBgBytes = new Uint8Array(bytes)
    return _cachedPayoutBgBytes
  } catch {
    return null
  }
}

function formatPayoutAmountDollars(amount: number): string {

  const safe = Number.isFinite(amount) ? amount : 0
  return `$${safe.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

export interface PayoutAchievementInput {
  traderName: string
  amount: number
  payoutId: string
  verifyUrl: string
  issuanceDate?: string
  isTest?: boolean

  localAmount?: {
    amount: number
    currency: string
  }
}

export async function renderPayoutAchievementPdf(input: PayoutAchievementInput): Promise<Buffer | null> {
  try {
    const [QRCode, backgroundBytes] = await Promise.all([
      import('qrcode'),
      loadPayoutCertBackgroundBytes(),
    ])

    const pdfDoc = await PDFDocument.create()
    const page = pdfDoc.addPage([PA_WIDTH, PA_HEIGHT])

    const helv = await pdfDoc.embedFont(StandardFonts.Helvetica)
    const helvBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold)
    const helvObl = await pdfDoc.embedFont(StandardFonts.HelveticaOblique)
    const sigFont = await embedSignatureFont(pdfDoc)

    const inset = 36
    const borderColor = rgb(0.85, 0.86, 0.88)
    let backgroundDrawn = false
    if (backgroundBytes) {
      try {
        const bg = await pdfDoc.embedJpg(backgroundBytes)
        page.drawImage(bg, { x: 0, y: 0, width: PA_WIDTH, height: PA_HEIGHT })
        backgroundDrawn = true
      } catch (bgErr: any) {
        console.warn('[cert-render] payout-cert-background.jpg embed failed, using fallback chrome:', bgErr?.message)
      }
    }
    if (!backgroundDrawn) {

      page.drawRectangle({ x: 0, y: 0, width: PA_WIDTH, height: PA_HEIGHT, color: rgb(1, 1, 1) })
      page.drawRectangle({ x: 0, y: PA_HEIGHT - 8, width: PA_WIDTH, height: 8, color: PA_BRAND_RED })
      page.drawRectangle({ x: 0, y: 0, width: PA_WIDTH, height: 8, color: PA_BRAND_RED })
      const borderThickness = 1
      page.drawRectangle({ x: inset, y: inset, width: borderThickness, height: PA_HEIGHT - inset * 2, color: borderColor })
      page.drawRectangle({ x: PA_WIDTH - inset - borderThickness, y: inset, width: borderThickness, height: PA_HEIGHT - inset * 2, color: borderColor })
      page.drawRectangle({ x: inset, y: inset, width: PA_WIDTH - inset * 2, height: borderThickness, color: borderColor })
      page.drawRectangle({ x: inset, y: PA_HEIGHT - inset - borderThickness, width: PA_WIDTH - inset * 2, height: borderThickness, color: borderColor })
      const logoBytes = await loadLogoBytes()
      if (logoBytes) {
        const logo = await pdfDoc.embedPng(logoBytes)
        const logoH = 160
        const ratio = logo.width / logo.height
        const logoW = logoH * ratio
        page.drawImage(logo, {
          x: (PA_WIDTH - logoW) / 2,
          y: PA_HEIGHT - inset - 40 - logoH,
          width: logoW,
          height: logoH,
        })
      }
    }

    const headlineY = PA_HEIGHT - 320
    page.drawRectangle({ x: PA_WIDTH / 2 - 220, y: headlineY + 78, width: 440, height: 2, color: PA_BRAND_RED })

    const headlineText = 'PAYOUT  CERTIFICATE'
    const headlineSize = 46
    const headlineWidth = helvBold.widthOfTextAtSize(headlineText, headlineSize)
    page.drawText(headlineText, {
      x: (PA_WIDTH - headlineWidth) / 2,
      y: headlineY + 16,
      size: headlineSize,
      font: helvBold,
      color: PA_INK,
    })

    page.drawRectangle({ x: PA_WIDTH / 2 - 220, y: headlineY - 12, width: 440, height: 2, color: PA_BRAND_RED })

    const certifiesText = 'This certifies that'
    const certifiesSize = 22
    const certifiesWidth = helvObl.widthOfTextAtSize(certifiesText, certifiesSize)
    page.drawText(certifiesText, {
      x: (PA_WIDTH - certifiesWidth) / 2,
      y: headlineY - 70,
      size: certifiesSize,
      font: helvObl,
      color: PA_MUTED,
    })

    const displayName = (input.traderName || '').trim() || 'Funded Trader'
    let nameSize = 56
    const NAME_MAX_W = 1100
    while (nameSize > 36 && helvBold.widthOfTextAtSize(displayName, nameSize) > NAME_MAX_W) nameSize -= 1
    const nameWidth = helvBold.widthOfTextAtSize(displayName, nameSize)
    const nameY = headlineY - 150
    page.drawText(displayName, {
      x: (PA_WIDTH - nameWidth) / 2,
      y: nameY,
      size: nameSize,
      font: helvBold,
      color: PA_INK,
    })

    const underlineW = Math.max(nameWidth + 60, 480)
    page.drawRectangle({
      x: (PA_WIDTH - underlineW) / 2,
      y: nameY - 12,
      width: underlineW,
      height: 1.5,
      color: rgb(0.7, 0.72, 0.75),
    })

    const subText = 'Has been paid a profit of'
    const subSize = 22
    const subWidth = helvObl.widthOfTextAtSize(subText, subSize)
    page.drawText(subText, {
      x: (PA_WIDTH - subWidth) / 2,
      y: nameY - 78,
      size: subSize,
      font: helvObl,
      color: PA_MUTED,
    })

    const amountText = formatPayoutAmountDollars(input.amount)
    let amountSize = 132
    const AMOUNT_MAX_W = 1100
    while (amountSize > 72 && helvBold.widthOfTextAtSize(amountText, amountSize) > AMOUNT_MAX_W) amountSize -= 2
    const amountWidth = helvBold.widthOfTextAtSize(amountText, amountSize)
    const amountY = nameY - 270
    page.drawText(amountText, {
      x: (PA_WIDTH - amountWidth) / 2,
      y: amountY,
      size: amountSize,
      font: helvBold,
      color: PA_BRAND_RED,
    })

    let taglineY = amountY - 70
    if (input.localAmount && input.localAmount.currency.toUpperCase() !== 'USD') {
      const localFormatted = (Number.isFinite(input.localAmount.amount) ? input.localAmount.amount : 0)
        .toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

      const localText = `Approximately ${localFormatted} ${input.localAmount.currency.toUpperCase()}  at today's rate`
      const localSize = 24
      const localWidth = helvObl.widthOfTextAtSize(localText, localSize)
      page.drawText(localText, {
        x: (PA_WIDTH - localWidth) / 2,
        y: amountY - 50,
        size: localSize,
        font: helvObl,
        color: PA_MUTED,
      })
      taglineY = amountY - 96
    }

    const tagline = 'R E A L   T R A D E R S .   R E A L   R E S U L T S .'
    const tagSize = 14
    const tagWidth = helv.widthOfTextAtSize(tagline, tagSize)
    page.drawText(tagline, {
      x: (PA_WIDTH - tagWidth) / 2,
      y: taglineY,
      size: tagSize,
      font: helv,
      color: PA_MUTED,
    })

    const issuance = input.issuanceDate || formatToday()
    const blockX = 90
    const blockY = 180
    const labelSize = 12
    const valueSize = 16

    const drawLabelValue = (label: string, value: string, yOffset: number) => {
      page.drawText(label.toUpperCase(), {
        x: blockX,
        y: blockY + yOffset + 22,
        size: labelSize,
        font: helvBold,
        color: PA_MUTED,
      })
      page.drawText(value, {
        x: blockX,
        y: blockY + yOffset,
        size: valueSize,
        font: helv,
        color: PA_INK,
      })
    }

    drawLabelValue('Issuance Date', issuance, 92)
    drawLabelValue('Payout ID', input.payoutId, 46)
    drawLabelValue('Verify', input.verifyUrl, 0)

    const qrSize = 168
    const qrX = PA_WIDTH - 90 - qrSize
    const qrY = 156
    const qrBuf = await QRCode.toBuffer(input.verifyUrl, {
      type: 'png',
      margin: 1,
      width: 512,
      errorCorrectionLevel: 'M',
      color: { dark: '#000000', light: '#FFFFFF' },
    })
    page.drawRectangle({ x: qrX - 6, y: qrY - 6, width: qrSize + 12, height: qrSize + 12, color: rgb(1, 1, 1) })
    page.drawRectangle({ x: qrX - 6, y: qrY - 6, width: qrSize + 12, height: qrSize + 12, color: borderColor, borderColor, borderWidth: 0 })
    const qrImg = await pdfDoc.embedPng(new Uint8Array(qrBuf))
    page.drawImage(qrImg, { x: qrX, y: qrY, width: qrSize, height: qrSize })

    const scanLabel = 'SCAN TO VERIFY'
    const scanSize = 11
    const scanWidth = helvBold.widthOfTextAtSize(scanLabel, scanSize)
    page.drawText(scanLabel, {
      x: qrX + (qrSize - scanWidth) / 2,
      y: qrY - 22,
      size: scanSize,
      font: helvBold,
      color: PA_MUTED,
    })

    const sigCenterX = qrX - 180
    const sigText = FOUNDER_SIGNATURE

    const sigSize = 72
    const sigWidth = sigFont.widthOfTextAtSize(sigText, sigSize)
    page.drawText(sigText, {
      x: sigCenterX - sigWidth / 2,
      y: qrY + 60,
      size: sigSize,
      font: sigFont,
      color: PA_INK,
    })
    page.drawRectangle({ x: sigCenterX - 110, y: qrY + 50, width: 220, height: 1, color: rgb(0.7, 0.72, 0.75) })
    const founderLabel = 'Operations, Pilot Firm'
    const founderSize = 11
    const founderWidth = helvBold.widthOfTextAtSize(founderLabel, founderSize)
    page.drawText(founderLabel, {
      x: sigCenterX - founderWidth / 2,
      y: qrY + 30,
      size: founderSize,
      font: helvBold,
      color: PA_MUTED,
    })

    if (input.isTest) {
      const stamp = 'TEST / SAMPLE — NOT A REAL PAYOUT'
      const stampSize = 18
      const stampWidth = helvBold.widthOfTextAtSize(stamp, stampSize)
      page.drawText(stamp, {
        x: (PA_WIDTH - stampWidth) / 2,
        y: PA_HEIGHT - 70,
        size: stampSize,
        font: helvBold,
        color: rgb(0.78, 0.13, 0.18),
      })
    }

    const bytes = await pdfDoc.save()
    return Buffer.from(bytes)
  } catch (err: any) {
    console.error('[cert-render] renderPayoutAchievementPdf failed:', err?.message)
    return null
  }
}

export function payoutAchievementFilename(traderName: string, payoutId: string): string {
  const nameSlug = traderName.replace(/\s+/g, '-').replace(/[^a-zA-Z0-9-]/g, '')
  const idSlug = payoutId.replace(/[^a-zA-Z0-9-]/g, '')
  return `Pilot-Payout-Certificate-${nameSlug || 'Trader'}-${idSlug || 'cert'}.pdf`
}

const LA_AMOUNT_LABEL = 'Has earned in lifetime payouts'

export interface LifetimeAchievementInput {
  traderName: string
  lifetimeAmount: number
  certId: string
  verifyUrl: string
  issuanceDate?: string
  isTest?: boolean
  payoutCount?: number
}

export async function renderLifetimeAchievementPdf(input: LifetimeAchievementInput): Promise<Buffer | null> {
  try {
    const [QRCode, backgroundBytes] = await Promise.all([
      import('qrcode'),
      loadPayoutCertBackgroundBytes(),
    ])

    const pdfDoc = await PDFDocument.create()
    const page = pdfDoc.addPage([PA_WIDTH, PA_HEIGHT])

    const helv = await pdfDoc.embedFont(StandardFonts.Helvetica)
    const helvBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold)
    const helvObl = await pdfDoc.embedFont(StandardFonts.HelveticaOblique)
    const sigFont = await embedSignatureFont(pdfDoc)

    const inset = 36
    const borderColor = rgb(0.85, 0.86, 0.88)
    let backgroundDrawn = false
    if (backgroundBytes) {
      try {
        const bg = await pdfDoc.embedJpg(backgroundBytes)
        page.drawImage(bg, { x: 0, y: 0, width: PA_WIDTH, height: PA_HEIGHT })
        backgroundDrawn = true
      } catch (bgErr: any) {
        console.warn('[cert-render] payout-cert-background.jpg embed failed, using fallback chrome:', bgErr?.message)
      }
    }
    if (!backgroundDrawn) {
      page.drawRectangle({ x: 0, y: 0, width: PA_WIDTH, height: PA_HEIGHT, color: rgb(1, 1, 1) })
      page.drawRectangle({ x: 0, y: PA_HEIGHT - 8, width: PA_WIDTH, height: 8, color: PA_BRAND_RED })
      page.drawRectangle({ x: 0, y: 0, width: PA_WIDTH, height: 8, color: PA_BRAND_RED })
      const borderThickness = 1
      page.drawRectangle({ x: inset, y: inset, width: borderThickness, height: PA_HEIGHT - inset * 2, color: borderColor })
      page.drawRectangle({ x: PA_WIDTH - inset - borderThickness, y: inset, width: borderThickness, height: PA_HEIGHT - inset * 2, color: borderColor })
      page.drawRectangle({ x: inset, y: inset, width: PA_WIDTH - inset * 2, height: borderThickness, color: borderColor })
      page.drawRectangle({ x: inset, y: PA_HEIGHT - inset - borderThickness, width: PA_WIDTH - inset * 2, height: borderThickness, color: borderColor })
      const logoBytes = await loadLogoBytes()
      if (logoBytes) {
        const logo = await pdfDoc.embedPng(logoBytes)
        const logoH = 160
        const ratio = logo.width / logo.height
        const logoW = logoH * ratio
        page.drawImage(logo, {
          x: (PA_WIDTH - logoW) / 2,
          y: PA_HEIGHT - inset - 40 - logoH,
          width: logoW,
          height: logoH,
        })
      }
    }

    const headlineY = PA_HEIGHT - 360
    page.drawRectangle({ x: PA_WIDTH / 2 - 240, y: headlineY + 78, width: 480, height: 2, color: PA_BRAND_RED })
    const headlineText = 'LIFETIME  PAYOUTS'
    const headlineSize = 50
    const headlineWidth = helvBold.widthOfTextAtSize(headlineText, headlineSize)
    page.drawText(headlineText, {
      x: (PA_WIDTH - headlineWidth) / 2,
      y: headlineY + 16,
      size: headlineSize,
      font: helvBold,
      color: PA_INK,
    })
    page.drawRectangle({ x: PA_WIDTH / 2 - 240, y: headlineY - 12, width: 480, height: 2, color: PA_BRAND_RED })

    const certifiesText = 'This certifies that'
    const certifiesSize = 22
    const certifiesWidth = helvObl.widthOfTextAtSize(certifiesText, certifiesSize)
    page.drawText(certifiesText, {
      x: (PA_WIDTH - certifiesWidth) / 2,
      y: headlineY - 70,
      size: certifiesSize,
      font: helvObl,
      color: PA_MUTED,
    })

    const displayName = (input.traderName || '').trim() || 'Funded Trader'
    let nameSize = 56
    const NAME_MAX_W = 1100
    while (nameSize > 36 && helvBold.widthOfTextAtSize(displayName, nameSize) > NAME_MAX_W) nameSize -= 1
    const nameWidth = helvBold.widthOfTextAtSize(displayName, nameSize)
    const nameY = headlineY - 150
    page.drawText(displayName, {
      x: (PA_WIDTH - nameWidth) / 2,
      y: nameY,
      size: nameSize,
      font: helvBold,
      color: PA_INK,
    })
    const underlineW = Math.max(nameWidth + 60, 480)
    page.drawRectangle({
      x: (PA_WIDTH - underlineW) / 2,
      y: nameY - 12,
      width: underlineW,
      height: 1.5,
      color: rgb(0.7, 0.72, 0.75),
    })

    const subText = LA_AMOUNT_LABEL
    const subSize = 22
    const subWidth = helvObl.widthOfTextAtSize(subText, subSize)
    page.drawText(subText, {
      x: (PA_WIDTH - subWidth) / 2,
      y: nameY - 78,
      size: subSize,
      font: helvObl,
      color: PA_MUTED,
    })

    const amountText = formatPayoutAmountDollars(input.lifetimeAmount)
    let amountSize = 132
    const AMOUNT_MAX_W = 1100
    while (amountSize > 72 && helvBold.widthOfTextAtSize(amountText, amountSize) > AMOUNT_MAX_W) amountSize -= 2
    const amountWidth = helvBold.widthOfTextAtSize(amountText, amountSize)
    const amountY = nameY - 230
    page.drawText(amountText, {
      x: (PA_WIDTH - amountWidth) / 2,
      y: amountY,
      size: amountSize,
      font: helvBold,
      color: PA_BRAND_RED,
    })

    let taglineY = amountY - 70
    if (input.payoutCount && input.payoutCount > 0) {
      const countText = `Across ${input.payoutCount.toLocaleString('en-US')} paid payout${input.payoutCount === 1 ? '' : 's'}`
      const countSize = 22
      const countWidth = helvObl.widthOfTextAtSize(countText, countSize)
      page.drawText(countText, {
        x: (PA_WIDTH - countWidth) / 2,
        y: amountY - 50,
        size: countSize,
        font: helvObl,
        color: PA_MUTED,
      })
      taglineY = amountY - 96
    }

    const tagline = 'R E A L   T R A D E R S .   R E A L   R E S U L T S .'
    const tagSize = 14
    const tagWidth = helv.widthOfTextAtSize(tagline, tagSize)
    page.drawText(tagline, {
      x: (PA_WIDTH - tagWidth) / 2,
      y: taglineY,
      size: tagSize,
      font: helv,
      color: PA_MUTED,
    })

    const issuance = input.issuanceDate || formatToday()
    const blockX = 90
    const blockY = 180
    const labelSize = 12
    const valueSize = 16
    const drawLabelValue = (label: string, value: string, yOffset: number) => {
      page.drawText(label.toUpperCase(), {
        x: blockX,
        y: blockY + yOffset + 22,
        size: labelSize,
        font: helvBold,
        color: PA_MUTED,
      })
      page.drawText(value, {
        x: blockX,
        y: blockY + yOffset,
        size: valueSize,
        font: helv,
        color: PA_INK,
      })
    }
    drawLabelValue('Issuance Date', issuance, 92)
    drawLabelValue('Certificate ID', input.certId, 46)
    drawLabelValue('Verify', input.verifyUrl, 0)

    const qrSize = 168
    const qrX = PA_WIDTH - 90 - qrSize
    const qrY = 156
    const qrBuf = await QRCode.toBuffer(input.verifyUrl, {
      type: 'png',
      margin: 1,
      width: 512,
      errorCorrectionLevel: 'M',
      color: { dark: '#000000', light: '#FFFFFF' },
    })
    page.drawRectangle({ x: qrX - 6, y: qrY - 6, width: qrSize + 12, height: qrSize + 12, color: rgb(1, 1, 1) })
    const qrImg = await pdfDoc.embedPng(new Uint8Array(qrBuf))
    page.drawImage(qrImg, { x: qrX, y: qrY, width: qrSize, height: qrSize })

    const scanLabel = 'SCAN TO VERIFY'
    const scanSize = 11
    const scanWidth = helvBold.widthOfTextAtSize(scanLabel, scanSize)
    page.drawText(scanLabel, {
      x: qrX + (qrSize - scanWidth) / 2,
      y: qrY - 22,
      size: scanSize,
      font: helvBold,
      color: PA_MUTED,
    })

    const sigCenterX = qrX - 180
    const sigText = FOUNDER_SIGNATURE

    const sigSize = 72
    const sigWidth = sigFont.widthOfTextAtSize(sigText, sigSize)
    page.drawText(sigText, {
      x: sigCenterX - sigWidth / 2,
      y: qrY + 60,
      size: sigSize,
      font: sigFont,
      color: PA_INK,
    })
    page.drawRectangle({ x: sigCenterX - 110, y: qrY + 50, width: 220, height: 1, color: rgb(0.7, 0.72, 0.75) })
    const founderLabel = 'Operations, Pilot Firm'
    const founderSize = 11
    const founderWidth = helvBold.widthOfTextAtSize(founderLabel, founderSize)
    page.drawText(founderLabel, {
      x: sigCenterX - founderWidth / 2,
      y: qrY + 30,
      size: founderSize,
      font: helvBold,
      color: PA_MUTED,
    })

    if (input.isTest) {
      const stamp = 'TEST / SAMPLE — NOT A REAL PAYOUT'
      const stampSize = 18
      const stampWidth = helvBold.widthOfTextAtSize(stamp, stampSize)
      page.drawText(stamp, {
        x: (PA_WIDTH - stampWidth) / 2,
        y: PA_HEIGHT - 70,
        size: stampSize,
        font: helvBold,
        color: rgb(0.78, 0.13, 0.18),
      })
    }

    const bytes = await pdfDoc.save()
    return Buffer.from(bytes)
  } catch (err: any) {
    console.error('[cert-render] renderLifetimeAchievementPdf failed:', err?.message)
    return null
  }
}

export function lifetimeAchievementFilename(traderName: string): string {
  const slug = traderName.replace(/\s+/g, '-').replace(/[^a-zA-Z0-9-]/g, '')
  return `Pilot-Lifetime-Payouts-${slug || 'Trader'}.pdf`
}

const AG_PAGE_WIDTH = 612
const AG_PAGE_HEIGHT = 792
const AG_MARGIN = 56
const AG_BODY_SIZE = 9.5
const AG_LINE_HEIGHT = 13
const AG_INK = rgb(0.1, 0.11, 0.13)
const AG_MUTED = rgb(0.42, 0.44, 0.48)
const AG_BRAND_RED = rgb(220 / 255, 20 / 255, 60 / 255)

export interface AgreementPdfInput {

  agreementText: string

  signatureName: string

  acceptedAtISO: string
  accountId: string
  orderNumber?: string | null
  agreementVersion: string

  agreementSha256?: string | null
  accountHolderName?: string | null
  ipAddress?: string | null
}

function formatSignedAt(iso: string): string {
  try {
    return new Date(iso).toLocaleString('en-US', {
      timeZone: 'America/Los_Angeles',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      timeZoneName: 'short',
    })
  } catch {
    return iso
  }
}

function wrapLine(line: string, font: any, size: number, maxWidth: number): string[] {
  if (line.trim() === '') return ['']
  const words = line.split(/\s+/)
  const out: string[] = []
  let cur = ''
  for (const w of words) {
    const candidate = cur ? `${cur} ${w}` : w
    if (font.widthOfTextAtSize(candidate, size) <= maxWidth || !cur) {
      cur = candidate
    } else {
      out.push(cur)
      cur = w
    }
  }
  if (cur) out.push(cur)
  return out
}

export async function renderAgreementPdf(input: AgreementPdfInput): Promise<Buffer | null> {
  try {
    const pdfDoc = await PDFDocument.create()
    const body = await pdfDoc.embedFont(StandardFonts.Helvetica)
    const bold = await pdfDoc.embedFont(StandardFonts.HelveticaBold)
    const mono = await pdfDoc.embedFont(StandardFonts.Courier)

    const contentWidth = AG_PAGE_WIDTH - AG_MARGIN * 2
    let page = pdfDoc.addPage([AG_PAGE_WIDTH, AG_PAGE_HEIGHT])
    let y = AG_PAGE_HEIGHT - AG_MARGIN

    const newPage = () => {
      page = pdfDoc.addPage([AG_PAGE_WIDTH, AG_PAGE_HEIGHT])
      y = AG_PAGE_HEIGHT - AG_MARGIN
    }
    const ensureSpace = (needed: number) => {
      if (y - needed < AG_MARGIN) newPage()
    }
    const drawBodyText = (text: string, font: any, size: number, color = AG_INK) => {
      const physical = wrapLine(text, font, size, contentWidth)
      for (const ln of physical) {
        ensureSpace(AG_LINE_HEIGHT)
        if (ln !== '') {
          page.drawText(ln, { x: AG_MARGIN, y, size, font, color })
        }
        y -= AG_LINE_HEIGHT
      }
    }

    const lines = input.agreementText.split('\n')
    for (const raw of lines) {
      const line = raw.replace(/\t/g, '  ')
      const trimmed = line.trim()
      const isHeading =
        /^[0-9]+\.\s+[A-Z]/.test(trimmed) ||
        (trimmed.length > 0 && trimmed.length <= 60 && trimmed === trimmed.toUpperCase() && /[A-Z]/.test(trimmed))
      drawBodyText(line, isHeading ? bold : body, AG_BODY_SIZE, isHeading ? AG_INK : AG_INK)
    }

    const SIG_BLOCK_HEIGHT = 150
    ensureSpace(SIG_BLOCK_HEIGHT + 24)
    y -= 18
    page.drawRectangle({ x: AG_MARGIN, y, width: contentWidth, height: 1.5, color: AG_BRAND_RED })
    y -= 20

    page.drawText('ELECTRONIC SIGNATURE', { x: AG_MARGIN, y, size: 11, font: bold, color: AG_INK })
    y -= 20

    const sigLabel = 'Signed by'
    page.drawText(sigLabel, { x: AG_MARGIN, y, size: AG_BODY_SIZE, font: body, color: AG_MUTED })
    const sigLabelW = body.widthOfTextAtSize(sigLabel + '  ', AG_BODY_SIZE)
    page.drawText(input.signatureName || '(unsigned)', {
      x: AG_MARGIN + sigLabelW,
      y,
      size: 14,
      font: bold,
      color: AG_INK,
    })
    y -= 18

    const stampLine = (label: string, value: string) => {
      ensureSpace(AG_LINE_HEIGHT + 2)
      page.drawText(`${label}:`, { x: AG_MARGIN, y, size: AG_BODY_SIZE, font: bold, color: AG_MUTED })
      const lw = bold.widthOfTextAtSize(`${label}:  `, AG_BODY_SIZE)
      page.drawText(value, { x: AG_MARGIN + lw, y, size: AG_BODY_SIZE, font: body, color: AG_INK })
      y -= AG_LINE_HEIGHT + 1
    }

    stampLine('Signed on', formatSignedAt(input.acceptedAtISO))
    if (input.accountHolderName) stampLine('Account holder', input.accountHolderName)
    stampLine('Account', input.accountId)
    if (input.orderNumber) stampLine('Order', input.orderNumber)
    stampLine('Agreement version', input.agreementVersion)
    if (input.ipAddress) stampLine('Signed from IP', input.ipAddress)

    if (input.agreementSha256) {
      y -= 4
      ensureSpace(AG_LINE_HEIGHT * 2)
      page.drawText('Document fingerprint (SHA-256):', { x: AG_MARGIN, y, size: 8, font: bold, color: AG_MUTED })
      y -= AG_LINE_HEIGHT

      page.drawText(input.agreementSha256, { x: AG_MARGIN, y, size: 7.5, font: mono, color: AG_MUTED })
      y -= AG_LINE_HEIGHT
    }

    const bytes = await pdfDoc.save()
    return Buffer.from(bytes)
  } catch (err: any) {
    console.error('[cert-render] renderAgreementPdf failed:', err?.message)
    return null
  }
}

export function agreementPdfFilename(accountId: string): string {
  const slug = (accountId || '').replace(/[^a-zA-Z0-9-]/g, '')
  return `Pilot-Account-Agreement-${slug || 'account'}.pdf`
}
