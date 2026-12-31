import Anthropic from '@anthropic-ai/sdk'
import { applyPatch, parsePatch, type ParsedDiff } from 'diff'
import crypto from 'crypto'
import { sql } from '@vercel/postgres'
import {
  loadBotConfig, renderTemplate, isPathBlocked, tierForPath, getRuleSnippet,
  type BotConfig, type RiskTier,
} from './claude-config'
import { redactPii } from './pii-redactor'
import { reserveBudget, commitSpend, releaseBudget, centsForUsage } from './cost-tracker'
import { logClaudeEvent } from './claude-events'
import { matchKnownFix, summarizeMatch, type KnownFixMatch } from './known-fixes'
import {
  getMainHeadSha, getFileContent, createBranch, commitFile, openDraftPullRequest,
} from './github-app'
import { postProposalToBot, isBotConfigured } from './discord-bot-client'

const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY

let _client: Anthropic | null = null
function client(): Anthropic {
  if (_client) return _client
  if (!ANTHROPIC_API_KEY) throw new Error('[error-fix-agent] ANTHROPIC_API_KEY not set')
  _client = new Anthropic({ apiKey: ANTHROPIC_API_KEY })
  return _client
}

const FIX_AGENT_ESTIMATE_CENTS = 25

export type ProposeResult =
  | { ok: true; proposalId: number; prNumber: number; prUrl: string; iteration: number }
  | { ok: false; reason: ProposeFailureReason; detail?: string }

export type ProposeFailureReason =
  | 'cap'
  | 'cooldown'
  | 'no_api_key'
  | 'unknown_error_report'
  | 'unknown_target_file'
  | 'safety_floor'
  | 'invalid_diff'
  | 'diff_too_big'
  | 'diff_apply_failed'
  | 'github_error'
  | 'api_error'
  | 'iteration_cap'
  | 'known_fix_blocked'

export interface ProposeOptions {

  bypassCooldown?: boolean
}

export async function proposeFixForError(
  errorReportId: number,
  opts?: ProposeOptions,
): Promise<ProposeResult> {
  if (!ANTHROPIC_API_KEY) return { ok: false, reason: 'no_api_key' }

  const cfg = loadBotConfig()
  if (!cfg.botPolicy.auto_fix_enabled) {
    return { ok: false, reason: 'cap', detail: 'auto_fix_enabled=false' }
  }

  const errorReport = await loadErrorReport(errorReportId)
  if (!errorReport) return { ok: false, reason: 'unknown_error_report' }
  if (!errorReport.file_path) return { ok: false, reason: 'unknown_target_file' }

  const iteration = (errorReport.iteration || 0) + 1
  if (iteration > cfg.costLimits.max_iterations_per_bug) {
    return { ok: false, reason: 'iteration_cap', detail: `${iteration} > ${cfg.costLimits.max_iterations_per_bug}` }
  }
  if (!opts?.bypassCooldown) {
    const cooldownActive = await isInCooldown(errorReport.signature, cfg.costLimits.per_signature_cooldown_minutes)
    if (cooldownActive) {
      await logClaudeEvent({
        type: 'cooldown_blocked',
        surface: 'logdrain',
        errorReportId,
        data: { signature: errorReport.signature.slice(0, 12), iteration },
      })
      return { ok: false, reason: 'cooldown' }
    }
  }

  if (isPathBlocked(errorReport.file_path, cfg)) {
    return { ok: false, reason: 'safety_floor', detail: errorReport.file_path }
  }
  const tier = tierForPath(errorReport.file_path, cfg)

  const knownMatch = matchKnownFix({
    message: errorReport.message ?? '',
    stack: errorReport.stack,
    filePath: errorReport.file_path,
    signature: errorReport.signature,
  })
  if (knownMatch && knownMatch.fix.action.type === 'block') {
    await logClaudeEvent({
      type: 'cooldown_blocked',
      surface: 'logdrain',
      errorReportId,
      data: {
        reason: 'known_fix_blocked',
        fix_id: knownMatch.fix.id,
        runbook_link: knownMatch.fix.action.runbook_link,
        iteration,
      },
    })
    return { ok: false, reason: 'known_fix_blocked', detail: knownMatch.fix.id }
  }

  let fileFromGit
  try {
    fileFromGit = await getFileContent(errorReport.file_path)
  } catch (err: any) {
    return { ok: false, reason: 'github_error', detail: err?.message }
  }
  if (!fileFromGit) return { ok: false, reason: 'unknown_target_file', detail: errorReport.file_path }

  const reservation = await reserveBudget(FIX_AGENT_ESTIMATE_CENTS)
  if (!reservation) {
    await logClaudeEvent({ type: 'cap_blocked', surface: 'logdrain', errorReportId, data: { stage: 'fix_agent' } })
    return { ok: false, reason: 'cap' }
  }

  const previousAttempts = await loadPreviousAttempts(errorReportId)
  const systemPrompt = renderTemplate(cfg.prompts['code-fix-agent'], {
    risk_tier: tier.name,
    max_diff_loc: tier.max_diff_loc,
    max_diff_files: tier.max_diff_files,
    rules_to_quote_inline: buildRulesBlock(tier, cfg),
    file_path: errorReport.file_path,
    file_contents: redactPii(fileFromGit.content),
    stack_trace: redactPii(errorReport.stack || ''),
    error_message: redactPii(errorReport.message || ''),
    previous_attempts: formatPreviousAttempts(previousAttempts),
    iteration: String(iteration),
  })

  let diffText: string
  let inputTokens = 0
  let outputTokens = 0
  try {
    const result = await client().messages.create({
      model: cfg.costLimits.models.code_fix_agent,
      max_tokens: 12288,
      thinking: { type: 'enabled', budget_tokens: 8192 },
      system: systemPrompt,
      messages: [{ role: 'user', content: 'Generate the diff.' }],
    })
    diffText = extractText(result).trim()
    inputTokens = result.usage.input_tokens
    outputTokens = result.usage.output_tokens
  } catch (err: any) {
    await releaseBudget(reservation.id)
    console.error('[error-fix-agent] Opus call failed:', err?.message)
    return { ok: false, reason: 'api_error', detail: err?.message }
  }
  const cents = centsForUsage(cfg.costLimits.models.code_fix_agent, inputTokens, outputTokens)
  await commitSpend(reservation.id, cents)

  if (diffText.startsWith('NEEDS_NEW_FILE') || diffText.startsWith('NEEDS_DESIGN')) {
    await persistRejection(errorReportId, iteration, diffText, cents, tier.name)
    return { ok: false, reason: 'invalid_diff', detail: diffText.slice(0, 200) }
  }

  const validation = validateDiff(diffText, fileFromGit.content, tier, cfg)
  if (!validation.ok) {
    await persistRejection(errorReportId, iteration, diffText, cents, tier.name, validation.reason)
    return { ok: false, reason: validation.reason, detail: validation.detail }
  }

  const branchName = `claude/fix-${errorReport.signature.slice(0, 12)}-i${iteration}`
  let prNumber: number, prUrl: string
  try {
    const baseSha = await getMainHeadSha()
    await createBranch(branchName, baseSha)
    await commitFile({
      branch: branchName,
      path: errorReport.file_path,
      newContent: validation.newContent,
      oldSha: fileFromGit.sha,
      message: `claude: fix ${errorReport.error_class || 'error'} in ${errorReport.file_path}`,
    })
    const pr = await openDraftPullRequest({
      branch: branchName,
      title: `[claude-fix] ${errorReport.error_class || 'fix'} in ${errorReport.file_path} (iter ${iteration})`,
      body: buildPrBody({ errorReport, tier, iteration, cents, costEstimate: FIX_AGENT_ESTIMATE_CENTS, knownMatch }),
    })
    prNumber = pr.number
    prUrl = pr.url
  } catch (err: any) {
    await persistRejection(errorReportId, iteration, diffText, cents, tier.name, 'github_error', err?.message)
    return { ok: false, reason: 'github_error', detail: err?.message }
  }

  const proposalId = await persistProposal({
    errorReportId,
    iteration,
    branchName,
    diff: diffText,
    targetFile: errorReport.file_path,
    prNumber,
    prUrl,
    riskLevel: tier.name,
    costCents: cents,
    expiryHours: cfg.botPolicy.proposal_expiry_hours,
  })

  await sql.query(
    `UPDATE error_reports SET iteration = $1 WHERE id = $2`,
    [iteration, errorReportId],
  )

  await logClaudeEvent({
    type: 'fix_proposal_drafted',
    surface: 'logdrain',
    errorReportId,
    proposalId,
    model: cfg.costLimits.models.code_fix_agent,
    costCents: cents,
    data: {
      tier: tier.name,
      iteration,
      filePath: errorReport.file_path,
      prNumber,
      prUrl,
      branchName,
    },
  })

  if (isBotConfigured()) {
    const botResult = await postProposalToBot(proposalId)
    if (!botResult.ok) {
      console.warn(`[error-fix-agent] bot post-proposal failed (will retry via sweep):`, botResult.error)
    }
  }

  return { ok: true, proposalId, prNumber, prUrl, iteration }
}

interface ValidationOk {
  ok: true
  newContent: string
  filesTouched: string[]
  loc: number
}
interface ValidationFail {
  ok: false
  reason: Exclude<ProposeFailureReason, 'cap' | 'cooldown' | 'no_api_key' | 'unknown_error_report' | 'unknown_target_file' | 'github_error' | 'api_error' | 'iteration_cap'>
  detail: string
}

function validateDiff(
  diffText: string,
  oldContent: string,
  tier: RiskTier,
  cfg: BotConfig,
): ValidationOk | ValidationFail {
  let parsed: ParsedDiff[]
  try {
    parsed = parsePatch(diffText)
  } catch (err: any) {
    return { ok: false, reason: 'invalid_diff', detail: 'parsePatch threw: ' + err?.message }
  }
  if (!parsed.length) return { ok: false, reason: 'invalid_diff', detail: 'no hunks found' }

  const filesTouched = parsed.map(p => stripDiffPathPrefix(p.newFileName || p.oldFileName || ''))
    .filter(Boolean)
  const uniqueFiles = Array.from(new Set(filesTouched))
  if (uniqueFiles.length > tier.max_diff_files) {
    return { ok: false, reason: 'diff_too_big', detail: `${uniqueFiles.length} files > tier max ${tier.max_diff_files}` }
  }
  for (const f of uniqueFiles) {
    if (isPathBlocked(f, cfg)) {
      return { ok: false, reason: 'safety_floor', detail: f }
    }
  }

  const loc = parsed.reduce((sum: number, p: ParsedDiff) =>
    sum + p.hunks.reduce((s: number, h: { lines: string[] }) =>
      s + h.lines.filter((l: string) => l.startsWith('+') || l.startsWith('-')).length, 0,
    ), 0,
  )
  if (loc > tier.max_diff_loc) {
    return { ok: false, reason: 'diff_too_big', detail: `${loc} LOC > tier max ${tier.max_diff_loc}` }
  }

  if (uniqueFiles.length === 0) return { ok: false, reason: 'invalid_diff', detail: 'no file targets' }
  const primary = parsed[0]
  const newContent = applyPatch(oldContent, primary)
  if (newContent === false || typeof newContent !== 'string') {
    return { ok: false, reason: 'diff_apply_failed', detail: 'applyPatch returned false' }
  }

  return { ok: true, newContent, filesTouched: uniqueFiles, loc }
}

function stripDiffPathPrefix(p: string): string {
  if (p === '/dev/null') return ''
  return p.replace(/^[ab]\//, '')
}

function buildRulesBlock(tier: RiskTier, cfg: BotConfig): string {
  if (tier.rules_to_quote_inline.length === 0) return ''
  const blocks = tier.rules_to_quote_inline.map((slug: string) => {
    const snippet = getRuleSnippet(slug, cfg)
    return snippet ? `### ${slug}\n${snippet}` : ''
  }).filter(Boolean)
  return blocks.join('\n\n')
}

type PreviousAttempt = { iteration: number; diff: string; previous_failure_reason: string | null }

function formatPreviousAttempts(prev: PreviousAttempt[]): string {
  if (prev.length === 0) return ''
  return prev.slice(0, 3).map((p: PreviousAttempt) =>
    `Iteration ${p.iteration}:\n` +
    (p.previous_failure_reason ? `Reason rejected: ${p.previous_failure_reason}\n` : '') +
    `Diff (truncated):\n${p.diff.slice(0, 500)}…`,
  ).join('\n\n---\n\n')
}

function extractText(result: any): string {
  const block = result.content?.find?.((b: any) => b.type === 'text')
  return block?.text ?? ''
}

function buildPrBody(input: {
  errorReport: ErrorReportRow
  tier: RiskTier
  iteration: number
  cents: number
  costEstimate: number
  knownMatch?: KnownFixMatch | null
}): string {
  const dollars = (input.cents / 100).toFixed(2)
  const riskBadge = input.tier.name === 'HIGH' ? '🚨 HIGH RISK' : input.tier.name === 'MEDIUM' ? '⚠️ MEDIUM' : '✅ LOW'

  const sections: string[] = [
    `**Risk tier**: ${riskBadge}`,
    `**Iteration**: ${input.iteration}`,
    `**File**: \`${input.errorReport.file_path}\``,
    `**Error**: \`${input.errorReport.error_class ?? 'unknown'}\``,
    `**Cost**: $${dollars}`,
  ]

  if (input.knownMatch) {
    sections.push('')
    sections.push('---')
    sections.push('')
    sections.push(`### 📒 Matched a known issue: ${input.knownMatch.fix.name}`)
    if (input.knownMatch.fix.action.runbook_link) {
      sections.push(`Runbook: ${input.knownMatch.fix.action.runbook_link}`)
    }
    if (input.knownMatch.fix.description) {
      sections.push('')
      sections.push(input.knownMatch.fix.description)
    }
  }

  sections.push('')
  sections.push('---')
  sections.push('')
  sections.push('### Original error message')
  sections.push('```')
  sections.push((input.errorReport.message || '').slice(0, 1000))
  sections.push('```')
  sections.push('')
  sections.push('### Stack (first 3000 chars)')
  sections.push('```')
  sections.push((input.errorReport.stack || '').slice(0, 3000))
  sections.push('```')
  sections.push('')
  sections.push('> Auto-generated by the AI fix-agent. **Draft PR — needs admin approval before merge.**')
  sections.push(`> Risk-tier rules quoted inline to the model: ${input.tier.rules_to_quote_inline.length}`)
  sections.push(`> Required CI checks before merge: build, test`)

  return sections.join('\n')
}

interface ErrorReportRow {
  id: number
  signature: string
  error_class: string | null
  message: string | null
  file_path: string | null
  line: number | null
  stack: string | null
  iteration: number
}

async function loadErrorReport(id: number): Promise<ErrorReportRow | null> {
  const { rows } = await sql.query(
    `SELECT id, signature, error_class, message, file_path, line, stack, iteration
     FROM error_reports WHERE id = $1`,
    [id],
  )
  return rows[0] ? (rows[0] as ErrorReportRow) : null
}

async function isInCooldown(signature: string, cooldownMinutes: number): Promise<boolean> {
  if (cooldownMinutes <= 0) return false
  const { rows } = await sql.query(
    `SELECT 1 FROM error_fix_proposals p
     JOIN error_reports e ON e.id = p.error_report_id
     WHERE e.signature = $1
       AND p.created_at > NOW() - ($2::int || ' minutes')::interval
     LIMIT 1`,
    [signature, cooldownMinutes],
  )
  return rows.length > 0
}

async function loadPreviousAttempts(errorReportId: number): Promise<Array<{ iteration: number; diff: string; previous_failure_reason: string | null }>> {
  const { rows } = await sql.query(
    `SELECT iteration, diff, previous_failure_reason
     FROM error_fix_proposals
     WHERE error_report_id = $1
     ORDER BY iteration DESC
     LIMIT 3`,
    [errorReportId],
  )
  return rows.map((r: any) => ({
    iteration: r.iteration,
    diff: r.diff || '',
    previous_failure_reason: r.previous_failure_reason,
  }))
}

async function persistProposal(input: {
  errorReportId: number
  iteration: number
  branchName: string
  diff: string
  targetFile: string
  prNumber: number
  prUrl: string
  riskLevel: string
  costCents: number
  expiryHours: number
}): Promise<number> {
  const previewToken = crypto.randomBytes(8).toString('hex')
  const { rows } = await sql.query(
    `INSERT INTO error_fix_proposals
       (error_report_id, iteration, preview_token, pr_number, pr_url,
        branch_name, diff, target_file, risk_level, cost_usd,
        expires_at, status)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
             NOW() + ($11::int || ' hours')::interval, 'pending')
     RETURNING id`,
    [
      input.errorReportId,
      input.iteration,
      previewToken,
      input.prNumber,
      input.prUrl,
      input.branchName,
      input.diff,
      input.targetFile,
      input.riskLevel,
      (input.costCents / 100).toFixed(4),
      input.expiryHours,
    ],
  )
  return rows[0]?.id ?? 0
}

async function persistRejection(
  errorReportId: number,
  iteration: number,
  diff: string,
  costCents: number,
  riskLevel: string,
  reason: string = 'invalid',
  detail?: string,
): Promise<void> {
  await sql.query(
    `INSERT INTO error_fix_proposals
       (error_report_id, iteration, diff, risk_level, cost_usd,
        status, previous_failure_reason)
     VALUES ($1, $2, $3, $4, $5, 'rejected', $6)`,
    [errorReportId, iteration, diff, riskLevel, (costCents / 100).toFixed(4), `${reason}${detail ? `: ${detail}` : ''}`],
  ).catch((err: any) => console.error('[error-fix-agent] persistRejection failed:', err?.message))
  await logClaudeEvent({
    type: 'fix_proposal_rejected',
    surface: 'logdrain',
    errorReportId,
    costCents,
    data: { iteration, reason, detail },
  })
}
