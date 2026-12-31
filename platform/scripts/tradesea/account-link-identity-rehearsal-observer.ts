#!/usr/bin/env npx tsx

import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import path from 'node:path'

import { Pool } from 'pg'

import {
  TRADESEA_REPOSITORY_ROOT,
  verifyCheckedInComingSoonPosture,
} from './verify-coming-soon-posture.mjs'
import {
  ACCOUNT_LINK_IDENTITY_REHEARSAL_SOURCE_DIGEST_PATHS,
  accountLinkIdentityRehearsalSourceFingerprint,
  captureAccountLinkIdentityRehearsalSnapshot,
  compareAccountLinkIdentityRehearsalSnapshots,
  validateAccountLinkIdentityPostflightSnapshot,
  validateAccountLinkIdentityPreflightSnapshot,
  type AccountLinkIdentityRehearsalPhase,
  type AccountLinkIdentityRehearsalSource,
  type AccountLinkIdentityRehearsalSnapshot,
} from './account-link-identity-rehearsal-snapshot'

const TARGET_URL_ENV = 'ACCOUNT_LINK_IDENTITY_REHEARSAL_PG_URL'
const DATABASE_PATTERN = /^[a-zA-Z0-9_]+_identity_rehearsal$/
const SHA1_PATTERN = /^[a-f0-9]{40}$/
const SHA256_PATTERN = /^[a-f0-9]{64}$/

type ObserverPhase =
  | AccountLinkIdentityRehearsalPhase
  | 'verify-evidence'

interface CliOptions {
  phase: ObserverPhase
  rehearsalId: string
  expectedDatabase?: string
  expectedSourceSha: string
  expectedTargetFingerprint?: string
  preflightPath?: string
  postflightPath?: string
}

function blocked(message: string): never {
  throw new Error(`account_link_identity_rehearsal_blocked: ${message}`)
}

function requiredSingle(
  values: Map<string, string[]>,
  name: string,
): string {
  const found = values.get(name) ?? []
  if (found.length !== 1 || found[0].length === 0) {
    blocked(`exactly one --${name} value is required`)
  }
  return found[0]
}

function optionalSingle(
  values: Map<string, string[]>,
  name: string,
): string | undefined {
  const found = values.get(name) ?? []
  if (found.length > 1) {
    blocked(`--${name} may be supplied at most once`)
  }
  return found[0]
}

export function parseAccountLinkIdentityObserverArgs(
  args: string[],
): CliOptions {
  const accepted = new Set([
    'phase',
    'rehearsal-id',
    'expected-database',
    'expected-source-sha',
    'expected-target-fingerprint',
    'preflight',
    'postflight',
  ])
  const values = new Map<string, string[]>()
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index]
    if (!argument.startsWith('--')) {
      blocked(`unexpected positional argument ${argument}`)
    }
    const equalsIndex = argument.indexOf('=')
    const name = argument.slice(
      2,
      equalsIndex === -1 ? undefined : equalsIndex,
    )
    if (!accepted.has(name)) {
      blocked(`unknown or unsafe option --${name}`)
    }
    const value = equalsIndex === -1
      ? args[++index]
      : argument.slice(equalsIndex + 1)
    if (value == null || value.startsWith('--')) {
      blocked(`--${name} requires a value`)
    }
    values.set(name, [...(values.get(name) ?? []), value])
  }

  const phase = requiredSingle(values, 'phase') as ObserverPhase
  if (
    phase !== 'identify'
    && phase !== 'preflight'
    && phase !== 'postflight'
    && phase !== 'verify-evidence'
  ) {
    blocked('phase must be identify, preflight, postflight, or verify-evidence')
  }
  const rehearsalId = requiredSingle(values, 'rehearsal-id')
  const expectedSourceSha = requiredSingle(
    values,
    'expected-source-sha',
  )
  if (!SHA1_PATTERN.test(expectedSourceSha)) {
    blocked('expected source SHA must be lowercase and 40 characters')
  }

  const expectedDatabase = optionalSingle(
    values,
    'expected-database',
  )
  const expectedTargetFingerprint = optionalSingle(
    values,
    'expected-target-fingerprint',
  )
  const preflightPath = optionalSingle(values, 'preflight')
  const postflightPath = optionalSingle(values, 'postflight')

  if (phase === 'verify-evidence') {
    if (!preflightPath || !postflightPath) {
      blocked('verify-evidence requires --preflight and --postflight')
    }
    if (expectedDatabase || expectedTargetFingerprint) {
      blocked(
        'verify-evidence does not accept database connection options',
      )
    }
  } else {
    if (
      !expectedDatabase
      || !DATABASE_PATTERN.test(expectedDatabase)
    ) {
      blocked('expected database must end in _identity_rehearsal')
    }
    if (postflightPath) {
      blocked('--postflight is only valid with verify-evidence')
    }
    if (
      phase === 'identify'
      && (expectedTargetFingerprint || preflightPath)
    ) {
      blocked(
        'identify does not accept a target fingerprint or evidence file',
      )
    }
    if (
      phase === 'preflight'
      && (
        !expectedTargetFingerprint
        || !SHA256_PATTERN.test(expectedTargetFingerprint)
        || preflightPath
      )
    ) {
      blocked(
        'preflight requires one target fingerprint and no evidence file',
      )
    }
    if (
      phase === 'postflight'
      && (
        !expectedTargetFingerprint
        || !SHA256_PATTERN.test(expectedTargetFingerprint)
        || !preflightPath
      )
    ) {
      blocked(
        'postflight requires target fingerprint and preflight evidence',
      )
    }
  }

  return {
    phase,
    rehearsalId,
    expectedDatabase,
    expectedSourceSha,
    expectedTargetFingerprint,
    preflightPath,
    postflightPath,
  }
}

function runGit(args: string[]): string {
  const result = spawnSync('git', args, {
    cwd: TRADESEA_REPOSITORY_ROOT,
    encoding: 'utf8',
    shell: false,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  if (result.status !== 0) {
    blocked('unable to establish checked-out source identity')
  }
  return result.stdout.trim()
}

function assertRepositoryRoot(): void {
  const gitTopLevel = runGit(['rev-parse', '--show-toplevel'])
  if (path.resolve(gitTopLevel) !== TRADESEA_REPOSITORY_ROOT) {
    blocked('observer module root is not the checked-out Git repository')
  }
}

function sha256File(relativePath: string): string {
  const bytes = readFileSync(
    path.resolve(TRADESEA_REPOSITORY_ROOT, relativePath),
  )
  return createHash('sha256').update(bytes).digest('hex')
}

export function resolveAccountLinkIdentityRehearsalSource(
  expectedSourceSha: string,
): AccountLinkIdentityRehearsalSource {
  const postureErrors = verifyCheckedInComingSoonPosture()
  if (postureErrors.length > 0) {
    blocked(`checked-in posture failed: ${postureErrors.join('; ')}`)
  }

  assertRepositoryRoot()
  const commitSha = runGit(['rev-parse', 'HEAD'])
  const treeSha = runGit(['rev-parse', 'HEAD^{tree}'])
  const dirty = runGit([
    'status',
    '--porcelain=v1',
    '--untracked-files=normal',
  ])
  if (commitSha !== expectedSourceSha) {
    blocked('checked-out commit does not match --expected-source-sha')
  }
  if (!SHA1_PATTERN.test(commitSha) || !SHA1_PATTERN.test(treeSha)) {
    blocked('checked-out commit or tree SHA is malformed')
  }
  if (dirty.length !== 0) {
    blocked('observer worktree must be completely clean')
  }

  return {
    commitSha,
    treeSha,
    clean: true,
    comingSoonVerified: true,
    publicCeiling: 'coming_soon',
    permitPosture: 'coming_soon',
    permitCount: 0,
    installCeiling: 'disabled',
    sourceDigestsSha256: Object.fromEntries(
      ACCOUNT_LINK_IDENTITY_REHEARSAL_SOURCE_DIGEST_PATHS.map(
        relativePath => [
        relativePath,
        sha256File(relativePath),
        ],
      ),
    ),
  }
}

export function resolveAccountLinkIdentityRehearsalTarget(
  value: string | undefined,
  expectedDatabase: string,
): string {
  if (!value) {
    blocked(`${TARGET_URL_ENV} is required`)
  }
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    blocked(`${TARGET_URL_ENV} is not a valid URL`)
  }
  if (
    parsed.protocol !== 'postgres:'
    && parsed.protocol !== 'postgresql:'
  ) {
    blocked('rehearsal target must use PostgreSQL')
  }
  if (parsed.search.length > 0 || parsed.hash.length > 0) {
    blocked(
      'rehearsal target URL must not contain parameters or a fragment',
    )
  }
  if (
    parsed.hostname !== '127.0.0.1'
    && parsed.hostname !== '::1'
    && parsed.hostname !== '[::1]'
  ) {
    blocked(
      'rehearsal target must be reached through an explicit loopback tunnel',
    )
  }
  const port = Number.parseInt(parsed.port, 10)
  if (
    !/^[0-9]{1,5}$/.test(parsed.port)
    || port < 1
    || port > 65_535
  ) {
    blocked('rehearsal target must use an explicit valid tunnel port')
  }
  const database = decodeURIComponent(
    parsed.pathname.replace(/^\/+/, ''),
  )
  if (
    database !== expectedDatabase
    || !DATABASE_PATTERN.test(database)
  ) {
    blocked('target URL database does not match the rehearsal database')
  }
  if (!parsed.username || !parsed.password) {
    blocked(
      'target URL must contain the dedicated observer role and credential',
    )
  }
  return parsed.toString()
}

function readEvidence(pathname: string): {
  bytes: Buffer
  value: unknown
} {
  try {
    const bytes = readFileSync(pathname)
    return {
      bytes,
      value: JSON.parse(bytes.toString('utf8')),
    }
  } catch {
    blocked('evidence file is missing or invalid JSON')
  }
}

function assertSourceBinding(
  evidenceSource: AccountLinkIdentityRehearsalSource,
  checkedOutSource: AccountLinkIdentityRehearsalSource,
): void {
  if (
    accountLinkIdentityRehearsalSourceFingerprint(evidenceSource)
    !== accountLinkIdentityRehearsalSourceFingerprint(checkedOutSource)
  ) {
    blocked('evidence source does not match the checked-out source')
  }
}

function assertPreflightEvidenceForPostflight(
  value: unknown,
  options: CliOptions,
  checkedOutSource: AccountLinkIdentityRehearsalSource,
): AccountLinkIdentityRehearsalSnapshot {
  const snapshot = validateAccountLinkIdentityPreflightSnapshot(value)
  if (
    snapshot.rehearsalId !== options.rehearsalId
    || snapshot.target.database !== options.expectedDatabase
    || snapshot.target.targetFingerprintSha256
      !== options.expectedTargetFingerprint
  ) {
    blocked('preflight evidence does not bind this postflight capture')
  }
  assertSourceBinding(snapshot.source, checkedOutSource)
  return snapshot
}

function redactedError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return message
    .replace(
      /\b(?:postgres(?:ql)?):\/\/[^\s]+/gi,
      '[redacted-postgresql-url]',
    )
    .replace(
      /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi,
      '[redacted-email]',
    )
    .slice(0, 2_000)
}

export async function runAccountLinkIdentityRehearsalObserver(
  args: string[],
  environment: NodeJS.ProcessEnv = process.env,
): Promise<unknown> {
  const options = parseAccountLinkIdentityObserverArgs(args)
  const source = resolveAccountLinkIdentityRehearsalSource(
    options.expectedSourceSha,
  )

  if (options.phase === 'verify-evidence') {
    const preflightEvidence = readEvidence(options.preflightPath!)
    const postflightEvidence = readEvidence(options.postflightPath!)
    const preflight = validateAccountLinkIdentityPreflightSnapshot(
      preflightEvidence.value,
    )
    const postflight = validateAccountLinkIdentityPostflightSnapshot(
      postflightEvidence.value,
    )
    assertSourceBinding(preflight.source, source)
    assertSourceBinding(postflight.source, source)
    const preflightArtifactSha256 =
      createHash('sha256')
        .update(preflightEvidence.bytes)
        .digest('hex')
    if (
      postflight.preflightArtifactSha256
      !== preflightArtifactSha256
    ) {
      blocked('postflight evidence does not bind the preflight artifact')
    }
    const comparison = compareAccountLinkIdentityRehearsalSnapshots(
      preflight,
      postflight,
    )
    if (comparison.rehearsalId !== options.rehearsalId) {
      blocked('evidence does not match --rehearsal-id')
    }
    return {
      ...comparison,
      preflightArtifactSha256,
      postflightArtifactSha256:
        createHash('sha256')
          .update(postflightEvidence.bytes)
          .digest('hex'),
    }
  }

  const connectionString =
    resolveAccountLinkIdentityRehearsalTarget(
      environment[TARGET_URL_ENV],
      options.expectedDatabase!,
    )
  let preflightWalLsn: string | undefined
  let preflightArtifactSha256: string | undefined
  if (options.phase === 'postflight') {
    const preflightEvidence = readEvidence(options.preflightPath!)
    const preflight = assertPreflightEvidenceForPostflight(
      preflightEvidence.value,
      options,
      source,
    )
    preflightWalLsn = preflight.operations!.walLsn
    preflightArtifactSha256 =
      createHash('sha256')
        .update(preflightEvidence.bytes)
        .digest('hex')
  }

  const pool = new Pool({
    connectionString,
    max: 1,
    application_name: 'account_link_identity_rehearsal_observer',
    connectionTimeoutMillis: 10_000,
  })
  try {
    const client = await pool.connect()
    try {
      return await captureAccountLinkIdentityRehearsalSnapshot(
        client,
        {
          phase: options.phase,
          rehearsalId: options.rehearsalId,
          expectedDatabase: options.expectedDatabase!,
          expectedTargetFingerprint:
            options.expectedTargetFingerprint,
          preflightWalLsn,
          preflightArtifactSha256,
          source,
        },
      )
    } finally {
      client.release(true)
    }
  } finally {
    await pool.end()
  }
}

async function main(): Promise<void> {
  try {
    const result = await runAccountLinkIdentityRehearsalObserver(
      process.argv.slice(2),
    )
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
  } catch (error) {
    process.stderr.write(`${redactedError(error)}\n`)
    process.exitCode = 1
  }
}

const scriptUrl = process.argv[1]
  ? pathToFileURL(path.resolve(process.argv[1])).href
  : ''
const directExecution = (
  typeof require !== 'undefined'
  && typeof module !== 'undefined'
)
  ? require.main === module
  : import.meta.url === scriptUrl
if (directExecution) {
  void main()
}
