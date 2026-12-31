import fs from 'fs'
import path from 'path'
import YAML from 'yaml'
import { z } from 'zod'

const DEFAULT_CONFIG_DIR = path.join(process.cwd(), 'config', 'bot')

const SafetyFloorSchema = z.object({
  paths_blocked: z.array(z.string()).min(1),
})
export type SafetyFloor = z.infer<typeof SafetyFloorSchema>

const RiskTierSchema = z.object({
  name: z.enum(['HIGH', 'MEDIUM', 'LOW']),
  description: z.string(),
  paths: z.array(z.string()).min(1),
  min_approvals: z.number().int().min(1),
  max_diff_loc: z.number().int().min(1),
  max_diff_files: z.number().int().min(1),

  rules_to_quote_inline: z.array(z.string()),
})
const RiskTiersSchema = z.object({
  tiers: z.array(RiskTierSchema).min(1),
})
export type RiskTier = z.infer<typeof RiskTierSchema>

const CostLimitsSchema = z.object({
  daily_usd_cap: z.number().min(0),
  per_signature_cooldown_minutes: z.number().int().min(0),
  soft_iteration_warn: z.number().int().min(1),
  max_iterations_per_bug: z.number().int().min(1),
  email_per_sender_24h: z.number().int().min(0),
  email_per_domain_24h: z.number().int().min(0),
  email_global_24h: z.number().int().min(0),
  models: z.object({
    classifier: z.string(),
    safety_filter: z.string(),
    bug_reply_interpreter: z.string(),
    faq_replier: z.string(),
    email_autoreply: z.string(),
    site_chat: z.string(),
    code_fix_agent: z.string(),
    error_alert_classifier: z.string(),
    payout_evaluator: z.string(),
    growth_forecaster: z.string(),
    business_health: z.string(),
    admin_chat: z.string(),
    investigator: z.string(),
    staff_rater: z.string(),
  }),
  pricing_per_mtok: z.record(z.string(), z.object({
    input: z.number().nonnegative(),
    output: z.number().nonnegative(),
  })),
})
export type CostLimits = z.infer<typeof CostLimitsSchema>

const BotPolicySchema = z.object({

  ci_required_checks: z.array(z.string()),
  proposals_channel_env: z.string(),
  admin_discord_ids_env: z.string(),
  proposal_re_dm_hours: z.number().min(0),
  proposal_alert_hours: z.number().min(0),
  proposal_expiry_hours: z.number().min(0),
  canary_interval_minutes: z.number().min(1),
  canary_alert_after_minutes: z.number().min(1),
  auto_iterate_on_still_broken: z.boolean(),
  verify_loop_surfaces: z.array(z.string()),
  auto_fix_enabled: z.boolean(),
  auto_merge_after_approval: z.boolean(),

  payout_auto_eval_enabled: z.boolean(),

  confirmed_fraud_auto_finalize_enabled: z.boolean(),

  payout_model_flag_policy: z.object({
    bot_rule_key: z.literal('bot_like_execution'),

    require_server_rule_for_hard_flags: z.literal(true),
  }),
  mercury_send_enabled: z.boolean(),

  auto_vol_reset_enabled: z.boolean(),

  wise_send_enabled: z.boolean(),

  manual_propose_enabled: z.boolean(),

  payout_vol_cycle_close_mode: z.enum(['reset', 'withdraw']),

  mae_reconstruction_mode: z.enum(['off', 'shadow', 'enforcing']),

  wc_t1_reeval_enabled: z.boolean(),

  wc_request_balance_reset_enabled: z.boolean(),

  wc_payout_risk_reset_v2_enabled: z.boolean(),
  email_error_alerts_enabled: z.boolean(),
  email_fix_deployed_enabled: z.boolean(),
  legal_escalation_alerts_enabled: z.boolean(),

  ignored_sender_domains: z.array(z.string()),
  ignored_sender_addresses: z.array(z.string()),
})
export type BotPolicy = z.infer<typeof BotPolicySchema>

const CannedResponseSchema = z.object({ text: z.string() })
const CannedResponsesSchema = z.object({
  hard_block: z.record(z.string(), CannedResponseSchema),
  faq_unknown: CannedResponseSchema,
  bug_acknowledgment: CannedResponseSchema,
  bug_fix_deployed: CannedResponseSchema,
  bug_fix_failed: CannedResponseSchema,
  agent_handoff: CannedResponseSchema,
})
export type CannedResponses = z.infer<typeof CannedResponsesSchema>

const ClassifierCategoriesSchema = z.object({
  categories: z.array(z.object({
    name: z.string(),
    description: z.string(),
    action: z.enum(['hard_block', 'faq_reply', 'route_to_fix_loop', 'escalate_human', 'password_reset', 'resend_credentials']),
  })).min(1),
})
export type ClassifierCategories = z.infer<typeof ClassifierCategoriesSchema>

export interface BotConfig {
  safetyFloor: SafetyFloor
  riskTiers: RiskTier[]
  costLimits: CostLimits
  botPolicy: BotPolicy
  cannedResponses: CannedResponses
  classifierCategories: ClassifierCategories

  prompts: Record<string, string>
}

function readYaml<T>(file: string, schema: z.ZodSchema<T>): T {
  const raw = fs.readFileSync(file, 'utf8')
  const parsed = YAML.parse(raw)
  const result = schema.safeParse(parsed)
  if (!result.success) {
    throw new Error(
      `[claude-config] Invalid YAML at ${file}:\n${JSON.stringify(result.error.format(), null, 2)}`,
    )
  }
  return result.data
}

function readPrompt(promptsDir: string, stem: string): string {
  const file = path.join(promptsDir, `${stem}.md`)
  return fs.readFileSync(file, 'utf8')
}

let _cached: { dir: string; mtime: number; config: BotConfig } | null = null

export function loadBotConfig(configDir: string = DEFAULT_CONFIG_DIR): BotConfig {
  const dirMtime = directoryMtime(configDir)
  if (_cached && _cached.dir === configDir && _cached.mtime === dirMtime) {
    return _cached.config
  }

  const promptsDir = path.join(configDir, 'prompts')

  const config: BotConfig = {
    safetyFloor: readYaml(path.join(configDir, 'safety-floor.yaml'), SafetyFloorSchema),
    riskTiers: readYaml(path.join(configDir, 'risk-tiers.yaml'), RiskTiersSchema).tiers,
    costLimits: readYaml(path.join(configDir, 'cost-limits.yaml'), CostLimitsSchema),
    botPolicy: readYaml(path.join(configDir, 'bot-policy.yaml'), BotPolicySchema),
    cannedResponses: readYaml(path.join(configDir, 'canned-responses.yaml'), CannedResponsesSchema),
    classifierCategories: readYaml(path.join(configDir, 'classifier-categories.yaml'), ClassifierCategoriesSchema),
    prompts: {
      classifier: readPrompt(promptsDir, 'classifier'),
      'safety-filter': readPrompt(promptsDir, 'safety-filter'),
      'bug-reply-interpreter': readPrompt(promptsDir, 'bug-reply-interpreter'),
      'code-fix-agent': readPrompt(promptsDir, 'code-fix-agent'),
      'faq-replier': readPrompt(promptsDir, 'faq-replier'),
      'email-autoreply': readPrompt(promptsDir, 'email-autoreply'),
      'risk-tier-reminders': readPrompt(promptsDir, 'risk-tier-reminders'),
      'admin-chat': readPrompt(promptsDir, 'admin-chat'),
      'staff-performance': readPrompt(promptsDir, 'staff-performance'),
      investigator: readPrompt(promptsDir, 'investigator'),
      'payout-compliance-evaluator': readPrompt(promptsDir, 'payout-compliance-evaluator'),
    },
  }

  _cached = { dir: configDir, mtime: dirMtime, config }
  return config
}

function directoryMtime(dir: string): number {
  let max = 0
  const visit = (p: string) => {
    const stat = fs.statSync(p)
    if (stat.isDirectory()) {
      for (const child of fs.readdirSync(p)) visit(path.join(p, child))
    } else if (stat.mtimeMs > max) {
      max = stat.mtimeMs
    }
  }
  visit(dir)
  return max
}

export function _resetConfigCacheForTests() {
  _cached = null
}

export function matchesGlob(filePath: string, pattern: string): boolean {
  const normalized = filePath.replace(/^\.?\//, '')
  const re = globToRegex(pattern)
  return re.test(normalized)
}

function globToRegex(pattern: string): RegExp {

  let re = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  re = re.replace(/\*\*\//g, '__GLOBSLASH__')
  re = re.replace(/\*\*/g, '__GLOBSTAR__')
  re = re.replace(/\*/g, '[^/]*')
  re = re.replace(/__GLOBSTAR__/g, '.*')
  re = re.replace(/__GLOBSLASH__/g, '(?:.*/)?')
  return new RegExp('^' + re + '$')
}

export function isPathBlocked(filePath: string, config: BotConfig): boolean {
  return config.safetyFloor.paths_blocked.some((p: string) => matchesGlob(filePath, p))
}

export function tierForPath(filePath: string, config: BotConfig): RiskTier {
  for (const tier of config.riskTiers) {
    if (tier.paths.some((p: string) => matchesGlob(filePath, p))) return tier
  }

  return {
    name: 'LOW',
    description: 'Fallback for paths not matched by any tier',
    paths: ['**'],
    min_approvals: 1,
    max_diff_loc: 250,
    max_diff_files: 3,
    rules_to_quote_inline: [],
  }
}

export function cannedReplyFor(slot: string, config: BotConfig): string {
  const block = config.cannedResponses.hard_block as Record<string, { text: string }>
  if (block[slot]) return block[slot].text
  if (slot === 'bug_acknowledgment') return config.cannedResponses.bug_acknowledgment.text
  if (slot === 'bug_fix_deployed') return config.cannedResponses.bug_fix_deployed.text
  if (slot === 'bug_fix_failed') return config.cannedResponses.bug_fix_failed.text
  if (slot === 'agent_handoff') return config.cannedResponses.agent_handoff.text
  return config.cannedResponses.faq_unknown.text
}

export function renderTemplate(template: string, vars: Record<string, unknown>): string {

  let out = template.replace(
    /\{\{#if\s+(\w+)\}\}([\s\S]*?)\{\{\/if\}\}/g,
    (_, key: string, body: string) => {
      const v = vars[key]
      if (v == null || v === false || v === '' || (Array.isArray(v) && v.length === 0)) return ''
      return body
    },
  )

  out = out.replace(/\{\{(\w+)\}\}/g, (_, key: string) => {
    const v = vars[key]
    if (v == null) return ''
    return typeof v === 'string' ? v : JSON.stringify(v)
  })
  return out
}

export function getRuleSnippet(slug: string, config: BotConfig): string {
  const md = config.prompts['risk-tier-reminders']
  if (!md) return ''
  const re = new RegExp(`##\\s+${escapeRegex(slug)}\\s*\\n([\\s\\S]*?)(?=\\n##\\s|$)`, 'i')
  const m = md.match(re)
  return m ? m[1].trim() : ''
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
