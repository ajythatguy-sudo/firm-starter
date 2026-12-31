import { randomBytes } from 'node:crypto'
import {
  composeBatch,
  addUser,
  addAccount,
  assignAccountToUser,
  equityRun,
  setRmsAccount,
  setRmsProduct,
  setIbAutoLiquidate,
  setIbMultipleLiquidationCriteria,
  resetAutoLiquidateEodThresholdValue,
  modifyUser,
  setUserExchangeEntitlements,
  type RithmicOp,
} from './composer'
import { RITHMIC_PRODUCT_CAPS } from './templates'
import type { AccountStyle } from '@/lib/accountRules'
import { encryptRithmicPasswordRequired } from '@/lib/rithmic-password-crypto'
import {
  assertTradeseaVendorWriteCapability,
  type TradeseaReleaseCapability,
} from '@/lib/tradesea-release-policy'
import {
  dispatchRithmicFile,
  makeBatchFilename,
  isRithmicConfigured,
  RithmicSftpDispatchError,
  SFTP_FOLDERS,
  type RithmicSftpDispatchFailureOutcome,
} from './sftp'
import {
  getSizeConfig,
  numericToSizeKey,
  getRmsRules,
  getAccountName,
  type SizeKey,
} from './templates'
import {
  createRithmicGrantBatchUnderCaseAuthority,
  createRithmicOutgoingFile,
  markRithmicBatchSubmitted,
  markRithmicBatchFailed,
  markRithmicBatchUnknownOutcome,
  markRithmicOutgoingAck,
  markRithmicGrantNotDispatchedStrict,
  hasInFlightGrantForUser,
  findUserIdByRithmicUserId,
  nextRithmicAccountSequence,
  type RithmicBatchQueueRow,
  type User,
} from '@/lib/db'
import {
  assertTradeseaActivationGrantInput,
  loadTradeseaActivationContract,
  type TradeseaActivationContract,
  type TradeseaActivationEvidence,
} from '@/lib/tradesea-activation-contract'

export type GrantAccountType = 'evaluation' | 'funded'
export type GrantBillingStyle = 'standard' | 'activation' | 'instant'

export interface TradeseaGrantInput {

  releaseCapability: Extract<
    TradeseaReleaseCapability,
    'new_eval_purchase' | 'activation_purchase' | 'funded_auto_grant' | 'admin_expansive_write'
  >
  user: User
  accountSize: 25_000 | 50_000 | 100_000 | 150_000
  accountType: GrantAccountType
  billingStyle: GrantBillingStyle

  accountStyle?: AccountStyle

  evalAccountId?: string

  activationEvidence?: TradeseaActivationEvidence
}

export interface TradeseaGrantResult {
  batchId: string
  filename: string
  sftpPath: string
  externalUserId: string
  externalAccountId: string
  rowCount: number
}

export class TradeseaGrantError extends Error {
  public readonly conflictingBatch!: RithmicBatchQueueRow | null

  constructor(
    message: string,
    public stage:
      | 'precondition'
      | 'compose'
      | 'sftp'
      | 'db'
      | 'concurrent'
      | 'authority',
    public readonly dispatchOutcome: RithmicSftpDispatchFailureOutcome = 'not_dispatched',
    conflictingBatch: RithmicBatchQueueRow | null = null,
  ) {
    super(message)
    this.name = 'TradeseaGrantError'

    Object.defineProperty(this, 'conflictingBatch', {
      value: conflictingBatch,
      enumerable: false,
      writable: false,
      configurable: false,
    })
  }
}

const ID_PREFIX_USER = 'KIT'

export async function makeExternalUserIdFromName(
  firstName: string,
  lastName: string,
  currentUserId: string,
): Promise<string> {

  const norm = (s: string) =>
    s.normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9]/g, '')
  const first = norm(firstName)
  const last = norm(lastName)
  if (!first || !last) {
    throw new TradeseaGrantError(
      `Cannot derive Rithmic user ID — name/surname must contain alphanumeric chars after normalisation. Got first=${JSON.stringify(firstName)} last=${JSON.stringify(lastName)}`,
      'precondition',
    )
  }
  const base = `${ID_PREFIX_USER}${first}${last}`.slice(0, 24)

  for (let n = 0; n < 100; n++) {
    const candidate = n === 0 ? base : `${base}${n + 1}`
    const owner = await findUserIdByRithmicUserId(candidate)
    if (!owner || owner === currentUserId) return candidate
  }
  throw new TradeseaGrantError(
    `Could not find a free Rithmic user ID slot for ${firstName} ${lastName} after 100 attempts`,
    'precondition',
  )
}

export async function newExternalAccountId(): Promise<string> {
  const n = await nextRithmicAccountSequence()
  return `kit${String(n).padStart(8, '0')}`
}

const PASSWORD_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789'
export function newPassword(len: number = 12): string {
  const bytes = randomBytes(len)
  let out = ''
  for (let i = 0; i < len; i++) {
    out += PASSWORD_ALPHABET[bytes[i] % PASSWORD_ALPHABET.length]
  }
  return out
}

function batchId(): string {

  return `rtb_${Date.now()}_${randomBytes(4).toString('hex')}`
}

function outgoingFileId(): string {
  return `rof_${Date.now()}_${randomBytes(4).toString('hex')}`
}

const ISO2_TO_RITHMIC_COUNTRY: Record<string, string> = {
  US: 'USA',
  CA: 'Canada',
  GB: 'United Kingdom',
  AU: 'Australia',
  DE: 'Germany',
  FR: 'France',
  ES: 'Spain',
  IT: 'Italy',
  JP: 'Japan',
  SG: 'Singapore',
  IN: 'India',
  BR: 'Brazil',
  MX: 'Mexico',
  NL: 'Netherlands',
  SE: 'Sweden',
  NO: 'Norway',
  CH: 'Switzerland',
  AE: 'United Arab Emirates',
  IE: 'Ireland',
  NZ: 'New Zealand',
  ZA: 'South Africa',
  PH: 'Philippines',
  MY: 'Malaysia',
  ID: 'Indonesia',
  TH: 'Thailand',
  VN: 'Vietnam',
  KR: 'South Korea',
  HK: 'Hong Kong',
  TW: 'Taiwan',
  CN: 'China',
  AR: 'Argentina',
  CL: 'Chile',
  CO: 'Colombia',
  PE: 'Peru',
  PT: 'Portugal',
  PL: 'Poland',
  BE: 'Belgium',
  DK: 'Denmark',
  FI: 'Finland',
  AT: 'Austria',
  TR: 'Turkey',
  IL: 'Israel',
  SA: 'Saudi Arabia',
  EG: 'Egypt',
  NG: 'Nigeria',
  KE: 'Kenya',
  PK: 'Pakistan',
  BD: 'Bangladesh',
  LK: 'Sri Lanka',
}

const VALID_RITHMIC_COUNTRY_VALUES = new Set(
  Object.values(ISO2_TO_RITHMIC_COUNTRY),
)

function rithmicCountry(raw: string | null | undefined): string {
  const trimmed = (raw || '').trim()
  if (!trimmed) {
    throw new TradeseaGrantError(
      'User country is required (Rithmic add_user f36). Have the trader complete address fields on /dashboard before granting.',
      'precondition',
    )
  }
  if (VALID_RITHMIC_COUNTRY_VALUES.has(trimmed)) return trimmed
  const upper = trimmed.toUpperCase()
  if (ISO2_TO_RITHMIC_COUNTRY[upper]) return ISO2_TO_RITHMIC_COUNTRY[upper]

  const ISO3_TO_ISO2: Record<string, string> = {
    USA: 'US', CAN: 'CA', GBR: 'GB', AUS: 'AU', DEU: 'DE', FRA: 'FR',
    ESP: 'ES', ITA: 'IT', JPN: 'JP', SGP: 'SG', IND: 'IN', BRA: 'BR',
    MEX: 'MX', NLD: 'NL', SWE: 'SE', NOR: 'NO', CHE: 'CH', ARE: 'AE',
    IRL: 'IE', NZL: 'NZ', ZAF: 'ZA',
  }
  if (ISO3_TO_ISO2[upper]) {
    const mapped = ISO2_TO_RITHMIC_COUNTRY[ISO3_TO_ISO2[upper]]
    if (mapped) return mapped
  }

  throw new TradeseaGrantError(
    `Country ${JSON.stringify(raw)} is not a recognised Rithmic country (Appendix E). Add it to ISO2_TO_RITHMIC_COUNTRY in src/lib/rithmic/grant.ts.`,
    'precondition',
  )
}

const STATE_CODE_TO_NAME: Record<string, string> = {

  AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas',
  CA: 'California', CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware',
  FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho',
  IL: 'Illinois', IN: 'Indiana', IA: 'Iowa', KS: 'Kansas',
  KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland',
  MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi',
  MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada',
  NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York',
  NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma',
  OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina',
  SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah',
  VT: 'Vermont', VA: 'Virginia', WA: 'Washington', WV: 'West Virginia',
  WI: 'Wisconsin', WY: 'Wyoming', DC: 'Washington DC',

  AB: 'Alberta', BC: 'British Columbia', MB: 'Manitoba', NB: 'New Brunswick',
  NL: 'Newfoundland', NS: 'Nova Scotia', NT: 'Northwest Territories',
  NU: 'Nunavut', ON: 'Ontario', PE: 'Prince Edward Island',
  QC: 'Quebec', SK: 'Saskatchewan', YT: 'Yukon',
}

function rithmicState(country: string, raw: string | null | undefined): string {

  if (country !== 'USA' && country !== 'Canada') return ''
  const trimmed = (raw || '').trim()
  if (!trimmed) {
    throw new TradeseaGrantError(
      `User state is required when country=${country} (Rithmic add_user f37). Have the trader complete address fields on /dashboard before granting.`,
      'precondition',
    )
  }

  const upper = trimmed.toUpperCase()
  if (/^[A-Z]{2}$/.test(upper) && STATE_CODE_TO_NAME[upper]) {
    return STATE_CODE_TO_NAME[upper]
  }

  rejectCsvUnsafe(trimmed, 'State')
  return trimmed
}

function rithmicPostalCode(raw: string | null | undefined): string {
  const trimmed = (raw || '').trim()
  if (!trimmed) {
    throw new TradeseaGrantError(
      'User postal code is required (Rithmic add_user f38). Have the trader complete address fields on /dashboard before granting.',
      'precondition',
    )
  }
  return trimmed.slice(0, 20)
}

function rejectCsvUnsafe(raw: string, fieldLabel: string): void {
  if (/[,\n"\r]/.test(raw)) {
    throw new TradeseaGrantError(
      `${fieldLabel} contains a character Rithmic doesn't accept (comma, quote, or newline). Have the trader edit the value on /dashboard before granting.`,
      'precondition',
    )
  }
}

function rithmicCity(raw: string | null | undefined): string {
  const trimmed = (raw || '').trim()
  if (!trimmed) {
    throw new TradeseaGrantError(
      'User city is required (Rithmic add_user f35). Have the trader complete address fields on /dashboard before granting.',
      'precondition',
    )
  }
  rejectCsvUnsafe(trimmed, 'City')
  return trimmed.slice(0, 100)
}

function rithmicAddress1(raw: string | null | undefined): string {
  const trimmed = (raw || '').trim()
  if (!trimmed) {
    throw new TradeseaGrantError(
      'User street address is required (Rithmic add_user f33). Have the trader complete address fields on /dashboard before granting.',
      'precondition',
    )
  }
  rejectCsvUnsafe(trimmed, 'Street address')
  return trimmed.slice(0, 100)
}

function computeLoginExpirationUtc(): string | undefined {
  const days = parseInt(process.env.RITHMIC_USER_EXPIRY_DAYS || '25', 10)
  if (!days || days <= 0 || !Number.isFinite(days)) return undefined
  const exp = new Date(Date.now() + days * 24 * 60 * 60 * 1000)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${exp.getUTCFullYear()}-${pad(exp.getUTCMonth() + 1)}-${pad(exp.getUTCDate())} ${pad(exp.getUTCHours())}:${pad(exp.getUTCMinutes())}:${pad(exp.getUTCSeconds())}`
}

export async function buildGrantBatch(input: TradeseaGrantInput): Promise<{
  ops: RithmicOp[]
  externalUserId: string
  externalAccountId: string
  password: string
  sizeKey: SizeKey
  reusingUser: boolean
}> {
  const ibId = process.env.RITHMIC_IB_ID || ''
  if (!ibId) {
    throw new TradeseaGrantError(
      'RITHMIC_IB_ID is not set — add it to Vercel env before granting.',
      'precondition',
    )
  }
  if (!input.user.name || !input.user.surname) {
    throw new TradeseaGrantError(
      'User must have name + surname before granting a Tradesea account.',
      'precondition',
    )
  }
  if (!input.user.email) {
    throw new TradeseaGrantError('User must have an email.', 'precondition')
  }

  rejectCsvUnsafe(input.user.name, 'First name')
  rejectCsvUnsafe(input.user.surname, 'Last name')
  rejectCsvUnsafe(input.user.email, 'Email')

  const sizeKey = numericToSizeKey(input.accountSize)
  const sizeConfig = getSizeConfig(sizeKey)

  const reusingUser = !!(input.user.rithmicUserId && input.user.rithmicPassword)
  const externalUserId = reusingUser
    ? input.user.rithmicUserId!
    : await makeExternalUserIdFromName(input.user.name, input.user.surname, input.user.id)
  const password = reusingUser
    ? input.user.rithmicPassword!
    : newPassword(12)
  const externalAccountId = await newExternalAccountId()

  const country = rithmicCountry(input.user.country)
  const state = rithmicState(country, (input.user as any).state)

  const postalCode = reusingUser
    ? ''
    : rithmicPostalCode(
      (input.user as any).postalCode
      || (input.user as any).postal_code,
    )
  const city = reusingUser
    ? ''
    : rithmicCity((input.user as any).city)
  const address1 = reusingUser
    ? ''
    : rithmicAddress1((input.user as any).address)
  const mobilePhone = reusingUser
    ? ''
    : ((input.user as any).phone || '').trim().slice(0, 20)

  if (mobilePhone) rejectCsvUnsafe(mobilePhone, 'Phone')

  const accountName = getAccountName({
    sizeKey,
    accountType: input.accountType,
    billingStyle: input.billingStyle,
  })
  const startingBalance = sizeConfig.size

  const accountStyle: AccountStyle = input.accountStyle === 'street' ? 'street' : 'track'
  const rules = getRmsRules({
    sizeKey,
    accountType: input.accountType,
    billingStyle: input.billingStyle,
    accountStyle,
    createdAt: new Date(),
  })

  const loginExpirationUtc = input.accountType === 'funded' ? undefined : computeLoginExpirationUtc()
  if (loginExpirationUtc) {
    console.log(`[tradesea-grant] login expiration set to ${loginExpirationUtc} UTC (RITHMIC_USER_EXPIRY_DAYS=${process.env.RITHMIC_USER_EXPIRY_DAYS || '25'}, accountType=${input.accountType})`)
  } else {
    console.log(`[tradesea-grant] login expiration disabled (accountType=${input.accountType}, RITHMIC_USER_EXPIRY_DAYS=${process.env.RITHMIC_USER_EXPIRY_DAYS || '0'})`)
  }

  const ops: RithmicOp[] = []
  if (!reusingUser) {
    ops.push(addUser({
      ibId,
      userId: externalUserId,
      firstName: input.user.name,
      lastName: input.user.surname,
      password,
      email: input.user.email,
      country, state, city, postalCode,
      address1,
      mobilePhone: mobilePhone || undefined,
      loginExpirationUtc,
    }))

    const exchanges = (process.env.RITHMIC_GRANT_EXCHANGES || 'CME,CBOT,NYMEX,COMEX')
      .split(',')
      .map(e => e.trim().toUpperCase())
      .filter(Boolean)
    const marketDepthRaw = (process.env.RITHMIC_GRANT_MARKET_DEPTH || 'Disabled').trim()
    const marketDepth: 'Enabled' | 'Disabled' = marketDepthRaw === 'Enabled' ? 'Enabled' : 'Disabled'
    for (const exchange of exchanges) {
      ops.push(setUserExchangeEntitlements({
        userId: externalUserId,
        exchange,
        status: 'Enabled',
        marketDepth,
      }))
    }
  } else {
    console.log(`[tradesea-grant] REUSING existing Rithmic user ${externalUserId} for local user=${input.user.id} (no add_user op, no entitlement re-emit)`)
    if (input.accountType === 'evaluation' && loginExpirationUtc) {

      ops.push(modifyUser({
        ibId,
        userId: externalUserId,
        firstName: input.user.name,
        lastName: input.user.surname,
        email: input.user.email,
        country,
        state,
        loginExpirationUtc,
      }))
      console.log(`[tradesea-grant] reused-user eval: modify_user extends login expiry to ${loginExpirationUtc}`)
    }
    if (input.accountType === 'funded') {

      ops.push(modifyUser({
        ibId,
        userId: externalUserId,
        firstName: input.user.name,
        lastName: input.user.surname,
        email: input.user.email,
        country,
        state,

      }))
      console.log(`[tradesea-grant] funded conversion: modify_user clears login expiry for ${externalUserId}`)
    }
  }
  ops.push(
    addAccount({
      ibId,
      accountId: externalAccountId,
      accountName,
    }),
    assignAccountToUser({
      ibId,
      userId: externalUserId,
      accountId: externalAccountId,
      permission: 'Read/Write',
    }),
    equityRun({
      operation: 'set',
      ibId,
      accountId: externalAccountId,
      amount: startingBalance,
    }),
    setRmsAccount({
      ibId,
      accountId: externalAccountId,
      ...rules.rms,
    }),
  )

  for (const p of RITHMIC_PRODUCT_CAPS) {
    const cap = p.micro ? rules.contractCapMini * 10 : rules.contractCapMini
    ops.push(setRmsProduct({
      ibId,
      accountId: externalAccountId,
      productCode: p.code,
      exchange: p.exchange,
      buyLimit: cap,
      sellLimit: cap,
      maxOrderQuantity: cap,
    }))
  }

  if (rules.drawdownMode === 'eod') {
    if (rules.ibAutoLiquidate) {
      ops.push(setIbAutoLiquidate({
        ibId,
        accountId: externalAccountId,
        ...rules.ibAutoLiquidate,
      }))
    }
    for (const row of rules.criteriaRows ?? []) {
      ops.push(setIbMultipleLiquidationCriteria({
        ibId,
        accountId: externalAccountId,
        enabled: row.enabled,
        criteria: row.criteria,
        threshold: row.threshold,
        maxMinAccountBalance: row.maxMinAccountBalance,
      }))
    }
    if (rules.eodFloorSeed !== undefined) {
      ops.push(resetAutoLiquidateEodThresholdValue(ibId, externalAccountId, rules.eodFloorSeed))
    }
    console.log(`[tradesea-grant] EOD rule shape: criteria=${(rules.criteriaRows ?? []).map(r => r.criteria).join('|')} floorSeed=${rules.eodFloorSeed}`)
  }

  return { ops, externalUserId, externalAccountId, password, sizeKey, reusingUser }
}

export async function grantTradeseaAccount(
  input: TradeseaGrantInput,
): Promise<TradeseaGrantResult> {

  assertTradeseaVendorWriteCapability(input.releaseCapability)
  let activationContract: TradeseaActivationContract | null = null
  const loadExactActivationContract = async () => {
    if (
      input.releaseCapability !== 'activation_purchase'
      || !input.evalAccountId?.trim()
      || !input.activationEvidence
    ) {
      throw new TradeseaGrantError(
        'activation_purchase requires exact eval, invoice, order, and payment lineage',
        'precondition',
      )
    }
    try {
      const contract = await loadTradeseaActivationContract({
        evalAccountId: input.evalAccountId,
        expectedUserId: input.user.id,
        expectedInvoiceId: input.activationEvidence.invoiceId,
        expectedOrderId: input.activationEvidence.orderId,
        expectedPaymentId: input.activationEvidence.paymentId,
        phase: 'dispatch',
        requirePaymentEvidence: true,
      })
      assertTradeseaActivationGrantInput(contract, input)
      return contract
    } catch (error: any) {
      if (error instanceof TradeseaGrantError) throw error
      throw new TradeseaGrantError(
        `TradeSea activation contract refused dispatch: ${error?.message || error}`,
        'precondition',
      )
    }
  }
  if (
    input.accountType === 'funded'
    && (
      input.releaseCapability === 'activation_purchase'
      || input.releaseCapability === 'funded_auto_grant'
    )
    && !input.evalAccountId?.trim()
  ) {
    throw new TradeseaGrantError(
      `${input.releaseCapability} requires the originating TradeSea eval account id`,
      'precondition',
    )
  }
  if (
    input.accountType === 'funded'
    && (
      input.releaseCapability === 'activation_purchase'
      || input.releaseCapability === 'funded_auto_grant'
    )
    && (
      !input.user.rithmicUserId?.trim()
      || !input.user.rithmicPassword?.trim()
    )
  ) {
    throw new TradeseaGrantError(
      `${input.releaseCapability} requires the originating trader's complete Rithmic credentials`,
      'precondition',
    )
  }
  if (input.releaseCapability === 'activation_purchase') {
    activationContract = await loadExactActivationContract()
  }

  const t0 = Date.now()
  console.log("[tradesea-grant] START [rithmic/grant.ts:632]")

  if (!isRithmicConfigured()) {
    console.error('[tradesea-grant] PRECONDITION FAIL: Rithmic SFTP env vars not set')
    throw new TradeseaGrantError(
      'Rithmic SFTP env vars not set on this deployment.',
      'precondition',
    )
  }

  if (await hasInFlightGrantForUser(input.user.id)) {
    console.warn(`[tradesea-grant] ABORT: in-flight grant already exists for user=${input.user.id}`)
    throw new TradeseaGrantError(
      'A Tradesea grant for this user is already in flight. Wait for it to complete or fail before issuing another.',
      'concurrent',
    )
  }

  if (!!input.user.rithmicUserId !== !!input.user.rithmicPassword) {
    throw new TradeseaGrantError(
      'The existing Rithmic credential is incomplete and requires reconciliation before another account can be granted.',
      'precondition',
    )
  }

  let buildResult
  try {
    buildResult = await buildGrantBatch(input)
  } catch (err: any) {
    console.error(`[tradesea-grant] buildGrantBatch FAILED: ${err?.message || err}`)
    throw err
  }
  const { ops, externalUserId, externalAccountId, password, sizeKey, reusingUser } = buildResult
  let encryptedPassword: string
  try {
    encryptedPassword = encryptRithmicPasswordRequired(password)
  } catch (error: any) {
    throw new TradeseaGrantError(
      `Credential encryption unavailable: ${error?.message || error}`,
      'precondition',
    )
  }
  console.log(`[tradesea-grant] composed ops=${ops.length} sizeKey=${sizeKey} externalUserId=${externalUserId} externalAccountId=${externalAccountId} pwLen=${password.length} reusingUser=${reusingUser}`)

  let csv: string
  let rowCount: number
  try {
    const result = composeBatch(ops)
    csv = result.csv
    rowCount = result.rowCount
    console.log(`[tradesea-grant] composeBatch ok rowCount=${rowCount} bytes=${csv.length}`)
  } catch (err: any) {
    console.error(`[tradesea-grant] composeBatch FAILED: ${err?.message || err}`)
    throw new TradeseaGrantError(`Compose failed: ${err.message}`, 'compose')
  }

  const id = batchId()
  const ofId = outgoingFileId()

  const filename = makeBatchFilename(id.slice(-8))
  console.log(`[tradesea-grant] generated batchId=${id} filename=${filename}`)

  try {
    const admission = await createRithmicGrantBatchUnderCaseAuthority({
      id,
      userId: input.user.id,
      payloadJson: {
        externalUserId,
        externalAccountId,
        sizeKey,
        accountSize: input.accountSize,
        accountType: input.accountType,
        billingStyle: input.billingStyle,
        releaseCapability: input.releaseCapability,

        accountStyle: input.accountStyle === 'street' ? 'street' : 'track',
        evalAccountId: input.evalAccountId?.trim() || null,
        activationInvoiceId:
          input.activationEvidence?.invoiceId.trim() || null,
        activationOrderId:
          input.activationEvidence?.orderId.trim() || null,
        activationPaymentId:
          input.activationEvidence?.paymentId.trim() || null,
        email: input.user.email,
        name: input.user.name,
        surname: input.user.surname,
        encryptedPassword,
        filename,

      },
    })
    if (admission.disposition === 'authority_blocked') {
      throw new TradeseaGrantError(
        'TradeSea grant parked because the owner is case-frozen or case release is still converging.',
        'authority',
      )
    }
    if (admission.disposition === 'missing') {
      throw new TradeseaGrantError(
        'TradeSea grant refused because its owner authority row is missing.',
        'authority',
      )
    }
    if (admission.disposition === 'concurrent') {
      throw new TradeseaGrantError(
        'A TradeSea grant for this user is already in flight. Wait for it to complete or fail before issuing another.',
        'concurrent',
        'not_dispatched',
        admission.batch,
      )
    }
    console.log(`[tradesea-grant] DB row created (pending) batchId=${id}`)
  } catch (err: any) {
    if (err instanceof TradeseaGrantError) throw err
    console.error(`[tradesea-grant] createRithmicBatch FAILED batchId=${id}: ${err?.message || err}`)
    throw new TradeseaGrantError(`DB insert failed: ${err?.message || err}`, 'db')
  }

  const expectedFinalPath = `${SFTP_FOLDERS.COPERATIONS}/${filename}`
  try {
    await createRithmicOutgoingFile({
      id: ofId,
      filename,
      sftpPath: expectedFinalPath,
      rowCount,
      ackState: 'in_flight',
    })
    console.log(`[tradesea-grant] outgoing-file breadcrumb in_flight ofId=${ofId} filename=${filename}`)
  } catch (err: any) {
    console.error(`[tradesea-grant] createRithmicOutgoingFile (in_flight) FAILED batchId=${id}: ${err?.message || err}`)
    await markRithmicBatchFailed(id, `Pre-SFTP outgoing-file insert failed: ${err?.message || err}`).catch(() => {})
    throw new TradeseaGrantError(`Pre-SFTP DB insert failed: ${err?.message || err}`, 'db')
  }

  if (activationContract) {
    try {

      activationContract = await loadExactActivationContract()
    } catch (error: any) {
      const message =
        `Pre-SFTP activation contract changed: ${error?.message || error}`
      try {
        await markRithmicGrantNotDispatchedStrict({
          batchId: id,
          filename,
          error: message,
        })
      } catch (ledgerError: any) {
        throw new TradeseaGrantError(
          `Pre-SFTP activation contract changed and the not-dispatched ledger transition failed: ${ledgerError?.message || ledgerError}`,
          'db',
          'not_dispatched',
        )
      }
      throw new TradeseaGrantError(
        message,
        'precondition',
        'not_dispatched',
      )
    }
  }

  let sftpPath = expectedFinalPath
  try {
    const dispatched = await dispatchRithmicFile(
      input.releaseCapability,
      filename,
      csv,
    )
    sftpPath = dispatched.finalPath
    console.log(`[tradesea-grant] SFTP ok finalPath=${sftpPath}`)
  } catch (err: any) {
    const outcome =
      err instanceof RithmicSftpDispatchError
        ? err.outcome
        : 'unknown_outcome'
    const msg =
      outcome === 'not_dispatched'
        ? `SFTP dispatch failed before rename: ${err?.message || err}`
        : `SFTP put/rename outcome unknown: ${err?.message || err}`
    console.error(`[tradesea-grant] ${msg} batchId=${id}`)
    if (outcome === 'not_dispatched') {
      await markRithmicOutgoingAck(filename, 'not_dispatched', msg).catch(() => {})
      await markRithmicBatchFailed(id, msg).catch((e) => {
        console.error(`[tradesea-grant] markRithmicBatchFailed ALSO failed: ${e?.message}`)
      })
    } else {
      await markRithmicOutgoingAck(filename, 'unknown_outcome', msg).catch(() => {})
      await markRithmicBatchUnknownOutcome(id, msg).catch((e) => {
        console.error(`[tradesea-grant] markRithmicBatchUnknownOutcome ALSO failed: ${e?.message}`)
      })
    }

    throw new TradeseaGrantError(msg, 'sftp', outcome)
  }

  try {
    await markRithmicOutgoingAck(filename, 'submitted')
    if (!await markRithmicBatchSubmitted(id, filename)) {
      throw new Error('submitted transition refused because the batch left pending state')
    }
    console.log('[tradesea-grant] DB writes ok (outgoing_file=submitted batch=submitted)')
  } catch (err: any) {
    console.error(`[tradesea-grant] POST-SFTP DB write FAILED batchId=${id}: ${err?.message || err}`)

    await markRithmicBatchUnknownOutcome(
      id,
      `SFTP succeeded but post-SFTP DB update failed: ${err?.message || err}`,
    ).catch((e) => {
      console.error(`[tradesea-grant] unknown-outcome write ALSO failed: ${e?.message}`)
    })
    throw new TradeseaGrantError(
      `SFTP succeeded but post-SFTP DB update failed: ${err?.message || err}. Outgoing-file row exists at ofId=${ofId} (state may still be 'in_flight') and batch row exists at batchId=${id}. Poll worker will reconcile on next pass.`,
      'db',
      'unknown_outcome',
    )
  }

  console.log(`[tradesea-grant] DONE batchId=${id} totalMs=${Date.now() - t0}`)
  return {
    batchId: id,
    filename,
    sftpPath,
    externalUserId,
    externalAccountId,
    rowCount,
  }
}
