import Client from 'ssh2-sftp-client'
import { timingSafeEqual } from 'node:crypto'
import {
  assertTradeseaVendorWriteCapability,
  isTradeseaVendorMutationCapability,
  type TradeseaReleaseCapability,
  type TradeseaVendorMutationCapability,
} from '@/lib/tradesea-release-policy-core'
import { isSafeFilename } from './composer'

export type RithmicSftpDispatchFailureOutcome =
  | 'not_dispatched'
  | 'unknown_outcome'

export type RithmicSftpDispatchPhase =
  | 'connect'
  | 'prepare'
  | 'upload'
  | 'rename'

export class RithmicSftpDispatchError extends Error {
  constructor(
    message: string,
    public readonly outcome: RithmicSftpDispatchFailureOutcome,
    public readonly phase: RithmicSftpDispatchPhase,
    options?: { cause?: unknown },
  ) {
    super(message, options)
    this.name = 'RithmicSftpDispatchError'
  }
}

const HOST = process.env.RITHMIC_SFTP_HOST || ''
const PORT = parseInt(process.env.RITHMIC_SFTP_PORT || '22', 10)
const USER = process.env.RITHMIC_SFTP_USER || ''
const PASSWORD = process.env.RITHMIC_SFTP_PASSWORD || ''
const HOST_KEY_FINGERPRINT = process.env.RITHMIC_SFTP_HOST_KEY_SHA256?.trim() || ''
const READY_TIMEOUT_MS = 20_000
const CALLBACK_READ_METHODS = new Set([
  'list',
  'exists',
  'stat',
  'get',
  'fastGet',
  'realPath',
  'cwd',
  'createReadStream',
])
const ADMITTED_SESSION_CLIENTS = new WeakMap<
  object,
  { raw: Client; releaseCapability: TradeseaReleaseCapability }
>()

export function createRithmicHostVerifier(
  fingerprint: string,
): ((hostHashHex: string) => boolean) | null {
  const normalized = fingerprint.trim()
  if (!/^SHA256:[A-Za-z0-9+/]{43}=?$/.test(normalized)) return null
  const expected = Buffer.from(normalized.slice('SHA256:'.length), 'base64')
  if (expected.length !== 32) return null

  return (hostHashHex: string): boolean => {
    if (!/^[0-9a-f]{64}$/i.test(hostHashHex)) return false
    const actual = Buffer.from(hostHashHex, 'hex')
    return actual.length === expected.length && timingSafeEqual(actual, expected)
  }
}

const HOST_VERIFIER = createRithmicHostVerifier(HOST_KEY_FINGERPRINT)

function normalizePrefix(raw: string): string {
  if (!raw) return ''
  return raw.replace(/\/+$/, '') + '/'
}

const OPS_PREFIX = normalizePrefix(
  process.env.RITHMIC_OPS_PREFIX ?? process.env.RITHMIC_PATH_PREFIX ?? 'RithmicTest/'
)
const ENV_SUFFIX = process.env.RITHMIC_ENV_SUFFIX ?? process.env.RITHMIC_REPORT_SUFFIX ?? '_RithmicTest'

export const SFTP_FOLDERS = {
  IN_FLIGHT: process.env.RITHMIC_IN_FLIGHT_FOLDER || `${OPS_PREFIX}in_flight`,
  COPERATIONS: process.env.RITHMIC_COPERATIONS_FOLDER || `${OPS_PREFIX}coperations`,
  UNPROCESSED: process.env.RITHMIC_UNPROCESSED_FOLDER || `${OPS_PREFIX}unprocessed_files`,
  ARCHIVE: process.env.RITHMIC_ARCHIVE_FOLDER || `${OPS_PREFIX}archive`,
  ERRORS: process.env.RITHMIC_ERRORS_FOLDER || `${OPS_PREFIX}errors`,

  AUDIT_TRAIL: process.env.RITHMIC_AUDIT_TRAIL_FOLDER || `${OPS_PREFIX}archive`,
  REPORT_ACCOUNTS: process.env.RITHMIC_REPORT_ACCOUNTS_FOLDER || `report_accounts${ENV_SUFFIX}`,
  REPORT_USERS: `report_users${ENV_SUFFIX}`,
  REPORT_RELATIONSHIPS: `report_relationships${ENV_SUFFIX}`,
  REPORT_ACCOUNT_CODE_RISK: `report_account_code_risk${ENV_SUFFIX}`,
  REPORT_PRODUCT_CODE_RISK: `report_product_code_risk${ENV_SUFFIX}`,
  FILLS: `fills${ENV_SUFFIX}`,
  PERFORMANCE_REPORTS: `performance_reports${ENV_SUFFIX}`,
  REPORT_ENTITLEMENTS: 'report_entitlements',
} as const

export function isRithmicConfigured(): boolean {
  return Boolean(HOST && USER && PASSWORD)
}

function assertConfigured() {
  if (!isRithmicConfigured()) {
    throw new Error(
      'Rithmic SFTP not configured — set RITHMIC_SFTP_HOST, RITHMIC_SFTP_USER, RITHMIC_SFTP_PASSWORD',
    )
  }
  if (!HOST_VERIFIER) {
    throw new Error(
      'Rithmic SFTP requires a valid RITHMIC_SFTP_HOST_KEY_SHA256 fingerprint',
    )
  }
}

function capabilityScopedClient(
  raw: Client,
  releaseCapability: TradeseaReleaseCapability,
): Client {
  const proxy = new Proxy(raw as object, {
    get(target, property, receiver) {
      if (typeof property !== 'string') {
        return Reflect.get(target, property, receiver)
      }
      if (!CALLBACK_READ_METHODS.has(property)) {
        const value = Reflect.get(target, property, receiver)
        if (typeof value === 'function') {
          return async () => {
            throw new Error(
              `Rithmic capability-scoped session forbids direct client.${property}()`,
            )
          }
        }
        throw new Error(
          `Rithmic capability-scoped session forbids direct access to client.${property}`,
        )
      }
      const value = Reflect.get(target, property, receiver)
      return typeof value === 'function' ? value.bind(raw) : value
    },
  }) as Client
  ADMITTED_SESSION_CLIENTS.set(proxy as object, { raw, releaseCapability })
  return proxy
}

function rawSessionClient(
  client: Client,
  releaseCapability: TradeseaReleaseCapability,
): Client {
  const admitted = ADMITTED_SESSION_CLIENTS.get(client as object)
  if (!admitted) {
    throw new Error('Rithmic operation requires an admitted capability-scoped session')
  }
  if (admitted.releaseCapability !== releaseCapability) {
    throw new Error(
      `Rithmic session capability mismatch: admitted ${admitted.releaseCapability}, received ${releaseCapability}`,
    )
  }
  return admitted.raw
}

export async function withSftpSession<T>(
  releaseCapability: TradeseaReleaseCapability,
  fn: (client: Client) => Promise<T>,
): Promise<T> {

  assertTradeseaVendorWriteCapability(releaseCapability)
  assertConfigured()
  const client = new Client()
  const t0 = Date.now()
  console.log(`[rithmic-sftp] connecting host=${HOST} port=${PORT} user=${USER}`)
  try {
    await client.connect({
      host: HOST,
      port: PORT,
      username: USER,
      password: PASSWORD,
      readyTimeout: READY_TIMEOUT_MS,
      ...(HOST_VERIFIER
        ? {
            hostHash: 'sha256',
            hostVerifier: HOST_VERIFIER,
          }
        : {}),
    })
    const connectMs = Date.now() - t0
    console.log(`[rithmic-sftp] connected in ${connectMs}ms`)
    const callbackClient = capabilityScopedClient(client, releaseCapability)
    const result = await fn(callbackClient)
    console.log(`[rithmic-sftp] session done in ${Date.now() - t0}ms`)
    return result
  } catch (err: any) {
    console.error(`[rithmic-sftp] session FAILED after ${Date.now() - t0}ms: ${err?.message || err}`)
    throw err
  } finally {
    try {
      await client.end()
    } catch (err) {
      console.warn(`[rithmic-sftp] close error: ${(err as Error)?.message}`)
    }
  }
}

export async function putAndRename(
  client: Client,
  filename: string,
  csv: string | Buffer,
  releaseCapability: TradeseaVendorMutationCapability,
  destFolder: string = SFTP_FOLDERS.COPERATIONS,
): Promise<{ inFlightPath: string; finalPath: string }> {
  if (!isTradeseaVendorMutationCapability(releaseCapability)) {
    throw new Error(
      `Rithmic put-and-rename rejects non-mutation capability ${releaseCapability}`,
    )
  }
  assertTradeseaVendorWriteCapability(releaseCapability)
  const raw = rawSessionClient(client, releaseCapability)

  if (!isSafeFilename(filename)) {
    throw new RithmicSftpDispatchError(
      `Unsafe filename for Rithmic SFTP: ${JSON.stringify(filename)}`,
      'not_dispatched',
      'prepare',
    )
  }

  const inFlightPath = `${SFTP_FOLDERS.IN_FLIGHT}/${filename}`
  const finalPath = `${destFolder}/${filename}`

  const buf = typeof csv === 'string' ? Buffer.from(csv, 'utf8') : csv
  console.log(`[rithmic-sftp] putAndRename filename=${filename} bytes=${buf.length} dest=${destFolder}`)

  try {
    const tDir = Date.now()
    await ensureDir(raw, SFTP_FOLDERS.IN_FLIGHT)
    await ensureDir(raw, destFolder)
    console.log(`[rithmic-sftp] ensureDir done in ${Date.now() - tDir}ms`)
  } catch (error) {
    throw new RithmicSftpDispatchError(
      `Rithmic SFTP directory preparation failed: ${error instanceof Error ? error.message : String(error)}`,
      'not_dispatched',
      'prepare',
      { cause: error },
    )
  }

  try {
    const tPut = Date.now()
    await raw.put(buf, inFlightPath)
    console.log(`[rithmic-sftp] put → ${inFlightPath} (${Date.now() - tPut}ms)`)
  } catch (error) {
    throw new RithmicSftpDispatchError(
      `Rithmic SFTP upload failed before dispatch: ${error instanceof Error ? error.message : String(error)}`,
      'not_dispatched',
      'upload',
      { cause: error },
    )
  }

  try {
    const tRename = Date.now()
    await raw.rename(inFlightPath, finalPath)
    console.log(`[rithmic-sftp] rename → ${finalPath} (${Date.now() - tRename}ms)`)
  } catch (error) {
    throw new RithmicSftpDispatchError(
      `Rithmic SFTP rename outcome is unknown: ${error instanceof Error ? error.message : String(error)}`,
      'unknown_outcome',
      'rename',
      { cause: error },
    )
  }

  return { inFlightPath, finalPath }
}

export async function dispatchRithmicFile(
  releaseCapability: TradeseaVendorMutationCapability,
  filename: string,
  csv: string | Buffer,
  destFolder: string = SFTP_FOLDERS.COPERATIONS,
): Promise<{ inFlightPath: string; finalPath: string }> {
  try {
    return await withSftpSession(releaseCapability, (client) =>
      putAndRename(client, filename, csv, releaseCapability, destFolder))
  } catch (error) {
    if (error instanceof RithmicSftpDispatchError) throw error
    throw new RithmicSftpDispatchError(
      `Rithmic SFTP connection failed before dispatch: ${error instanceof Error ? error.message : String(error)}`,
      'not_dispatched',
      'connect',
      { cause: error },
    )
  }
}

export async function requestReport(
  client: Client,
  reportFolder: string,
  releaseCapability: Extract<
    TradeseaReleaseCapability,
    'background_vendor_read' | 'customer_vendor_read'
  >,
  markerName: string = `marker.${Date.now()}.txt`,
): Promise<{ markerPath: string }> {
  assertTradeseaVendorWriteCapability(releaseCapability)

  if (
    !isSafeFilename(markerName)
    || !markerName.startsWith('marker.')
  ) {
    throw new Error(`Unsafe marker filename: ${JSON.stringify(markerName)}`)
  }
  if (
    reportFolder !== SFTP_FOLDERS.REPORT_ACCOUNTS
    && reportFolder !== SFTP_FOLDERS.REPORT_ACCOUNT_CODE_RISK
  ) {
    throw new Error(`Unsupported Rithmic report folder: ${reportFolder}`)
  }
  const raw = rawSessionClient(client, releaseCapability)
  await ensureDir(raw, reportFolder)
  const markerPath = `${reportFolder}/${markerName}`
  await raw.put(Buffer.from(''), markerPath)
  console.log(`[rithmic-sftp] requestReport dropped marker ${markerPath}`)
  return { markerPath }
}

export async function listDir(client: Client, dir: string) {
  try {
    const entries = await client.list(dir)
    console.log(`[rithmic-sftp] listDir ${dir} → ${entries.length} entries`)
    return entries
  } catch (err: any) {
    if (err?.code === 2 || /no such file/i.test(err?.message || '')) {
      console.log(`[rithmic-sftp] listDir ${dir} → folder not found (returning empty)`)
      return []
    }
    console.error(`[rithmic-sftp] listDir ${dir} FAILED: ${err?.message || err}`)
    throw err
  }
}

export async function getFile(client: Client, remotePath: string): Promise<Buffer> {
  const t = Date.now()

  const result = (await client.get(remotePath)) as unknown
  let buf: Buffer
  if (Buffer.isBuffer(result)) {
    buf = result
  } else if (typeof result === 'string') {
    buf = Buffer.from(result, 'utf8')
  } else if (result instanceof Uint8Array || ArrayBuffer.isView(result as any)) {
    buf = Buffer.from(result as Uint8Array)
  } else if (Array.isArray(result)) {

    buf = Buffer.concat(
      result.map((c) =>
        Buffer.isBuffer(c)
          ? c
          : typeof c === 'string'
            ? Buffer.from(c, 'utf8')
            : Buffer.from(c as Uint8Array),
      ),
    )
  } else if (result && typeof (result as any).pipe === 'function') {

    buf = await new Promise<Buffer>((resolve, reject) => {
      const chunks: Buffer[] = []
      const stream = result as NodeJS.ReadableStream
      stream.on('data', (chunk) => {
        chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : (chunk as Buffer))
      })
      stream.on('end', () => resolve(Buffer.concat(chunks)))
      stream.on('error', reject)
    })
  } else {
    const ctor = (result as any)?.constructor?.name || 'unknown'
    throw new Error(`Unexpected SFTP get result type: ${typeof result} (constructor: ${ctor})`)
  }
  console.log(`[rithmic-sftp] getFile ${remotePath} → ${buf.length}b (${Date.now() - t}ms)`)
  return buf
}

export async function deleteFile(
  client: Client,
  remotePath: string,
  releaseCapability: Extract<TradeseaVendorMutationCapability, 'risk_containment_write'>,
): Promise<void> {
  assertTradeseaVendorWriteCapability(releaseCapability)
  const raw = rawSessionClient(client, releaseCapability)
  await raw.delete(remotePath)
  console.log(`[rithmic-sftp] deleteFile ${remotePath}`)
}

export async function deleteReportMarker(
  client: Client,
  reportFolder: string,
  markerName: string,
  releaseCapability: Extract<
    TradeseaReleaseCapability,
    'background_vendor_read'
  >,
): Promise<void> {
  assertTradeseaVendorWriteCapability(releaseCapability)
  if (
    reportFolder !== SFTP_FOLDERS.REPORT_ACCOUNTS
    && reportFolder !== SFTP_FOLDERS.REPORT_ACCOUNT_CODE_RISK
  ) {
    throw new Error(`Unsupported Rithmic report folder: ${reportFolder}`)
  }
  if (!isSafeFilename(markerName) || !markerName.startsWith('marker.')) {
    throw new Error(`Unsafe marker filename: ${JSON.stringify(markerName)}`)
  }
  const raw = rawSessionClient(client, releaseCapability)
  const markerPath = `${reportFolder}/${markerName}`
  await raw.delete(markerPath)
  console.log(`[rithmic-sftp] deleteReportMarker ${markerPath}`)
}

async function ensureDir(client: Client, dir: string): Promise<void> {
  try {
    await client.list(dir)
  } catch {
    try {
      await client.mkdir(dir, true)
      console.log(`[rithmic-sftp] mkdir created ${dir}`)
    } catch (err) {
      console.warn(`[rithmic-sftp] mkdir ${dir} failed: ${(err as Error)?.message}`)
    }
  }
}

export function makeBatchFilename(tag: number | string, now: Date = new Date()): string {
  const pad = (n: number, w = 2) => String(n).padStart(w, '0')
  const y = now.getUTCFullYear()
  const m = pad(now.getUTCMonth() + 1)
  const d = pad(now.getUTCDate())
  const h = pad(now.getUTCHours())
  const mi = pad(now.getUTCMinutes())
  const s = pad(now.getUTCSeconds())
  const tagStr = typeof tag === 'number' ? pad(tag, 4) : String(tag).replace(/[^A-Za-z0-9-]/g, '')
  return `KIT.${y}${m}${d}T${h}${mi}${s}.${tagStr}.csv`
}
