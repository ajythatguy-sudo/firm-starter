import crypto from 'crypto'
import { isIdenfyConfigured, createIdenfySession } from './idenfy'

export {
  isIdenfyConfigured,
  canonicalCallbackOrigin,
  fetchIdenfySessionStatus,
  recoverIdenfyClientIdForUser,
  stableIdenfyClientIdForUser,
  isIdenfyClientIdForUser,
  type IdenfySessionStatus,
  verifyIdenfyWebhook,
  mapIdenfyStatus,
  summarizeIdenfyRejection,
  extractIdenfyDocNumber,
  type IdenfyWebhookPayload,
  type IdenfyDocNumber,
} from './idenfy'

export function hashKycDocNumber(doc: {
  docNumber: string
  docType?: string | null
  issuingCountry?: string | null
}): { hash: string; last4: string } | null {
  const num = doc.docNumber.toUpperCase().replace(/[^A-Z0-9]/g, '')

  if (num.length < 3) return null
  const type = (doc.docType || '').toUpperCase().replace(/[^A-Z0-9_]/g, '')
  const country = (doc.issuingCountry || '').toUpperCase().replace(/[^A-Z0-9]/g, '')
  const hash = crypto.createHash('sha256').update(`${country}|${type}|${num}`).digest('hex')
  return { hash, last4: num.slice(-4) }
}

export const KYC_MANUAL_EMAIL_INSTRUCTIONS = [
  'Send the following to support@example.com from the email on your account:',
  '',
  '  1. A government-issued photo ID (passport / driver\'s license front + back / ID card)',
  '  2. A selfie holding the ID with today\'s date written on a piece of paper',
  '  3. Proof of address dated within the last 90 days (utility bill, bank statement)',
  '',
  'We review within 1 business day. You\'ll get an email when your KYC is approved.',
].join('\n')

export function getKycMode(): 'idenfy' | 'manual' {
  return isIdenfyConfigured() ? 'idenfy' : 'manual'
}

export function isKycVendorConfigured(): boolean {
  return isIdenfyConfigured()
}

export function isIdenfyVerified(
  user: { kycStatus?: string | null; kycProvider?: string | null } | null | undefined,
): boolean {
  return !!user && user.kycStatus === 'approved' && user.kycProvider === 'idenfy'
}

export interface KycInitiateResult {
  mode: 'idenfy' | 'manual'
  redirectUrl?: string
  scanRef?: string
  authToken?: string
  clientId?: string
  reason?: 'missing_name' | 'vendor_unavailable'
}

export async function startKycSession(data: {
  externalUserId: string
  idenfyClientId: string
  email: string
  firstName: string
  lastName: string
  country?: string
  successUrl: string
  errorUrl: string
  unverifiedUrl: string
  callbackUrl: string
}): Promise<KycInitiateResult> {
  const firstName = (data.firstName || '').trim()
  const lastName = (data.lastName || '').trim()
  if (!firstName || !lastName) {
    return { mode: 'manual', reason: 'missing_name' }
  }

  if (isIdenfyConfigured()) {
    try {
      const session = await createIdenfySession({
        externalUserId: data.externalUserId,
        clientId: data.idenfyClientId,
        firstName,
        lastName,
        email: data.email,
        country: data.country,
        successUrl: data.successUrl,
        errorUrl: data.errorUrl,
        unverifiedUrl: data.unverifiedUrl,
        callbackUrl: data.callbackUrl,
      })
      return {
        mode: 'idenfy',
        redirectUrl: session.redirectUrl,
        scanRef: session.scanRef,
        authToken: session.authToken,
        clientId: session.clientId,
      }
    } catch (err: any) {
      console.error('[KYC] iDenfy session create failed, falling back to manual:', err?.message)
      return { mode: 'manual', reason: 'vendor_unavailable' }
    }
  }

  return { mode: 'manual' }
}

export function mapManualKycDecision(decision: 'approve' | 'reject' | 'reset'): string {
  switch (decision) {
    case 'approve': return 'approved'
    case 'reject':  return 'rejected'
    case 'reset':   return 'pending'
  }
}
