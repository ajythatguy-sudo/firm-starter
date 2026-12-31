import fs from 'fs'
import path from 'path'
import YAML from 'yaml'

const CONFIG_DIR = process.env.BOT_CONFIG_DIR || path.join(__dirname, '..', 'config', 'bot')

export interface BotPolicy {
  ci_required_checks: string[]
  proposals_channel_env: string
  admin_discord_ids_env: string
  proposal_re_dm_hours: number
  proposal_alert_hours: number
  proposal_expiry_hours: number
  canary_interval_minutes: number
  canary_alert_after_minutes: number
  auto_iterate_on_still_broken: boolean
  verify_loop_surfaces: string[]
  auto_fix_enabled: boolean
  auto_merge_after_approval: boolean

  redis_consumer_enabled?: boolean
}

export interface RiskTier {
  name: 'HIGH' | 'MEDIUM' | 'LOW'
  description: string
  paths: string[]
  min_approvals: number
  max_diff_loc: number
  max_diff_files: number
  rules_to_quote_inline: string[]
}

let _policy: BotPolicy | null = null
let _tiers: RiskTier[] | null = null

function readYaml<T>(file: string): T {
  return YAML.parse(fs.readFileSync(file, 'utf8')) as T
}

export function loadPolicy(): BotPolicy {
  if (_policy) return _policy
  _policy = readYaml<BotPolicy>(path.join(CONFIG_DIR, 'bot-policy.yaml'))
  return _policy
}

export function loadRiskTiers(): RiskTier[] {
  if (_tiers) return _tiers
  const parsed = readYaml<{ tiers: RiskTier[] }>(path.join(CONFIG_DIR, 'risk-tiers.yaml'))
  _tiers = parsed.tiers
  return _tiers
}

export function adminDiscordIds(): string[] {
  const policy = loadPolicy()
  const raw = process.env[policy.admin_discord_ids_env] || ''
  return raw.split(',').map(s => s.trim()).filter(Boolean)
}

export function proposalsChannelId(): string {
  const policy = loadPolicy()
  const id = process.env[policy.proposals_channel_env] || ''
  if (!id) throw new Error(`[bot/config] env ${policy.proposals_channel_env} is not set`)
  return id
}

export function tierFor(filePath: string): RiskTier | null {
  const tiers = loadRiskTiers()
  for (const tier of tiers) {
    if (tier.paths.some(p => globMatches(filePath, p))) return tier
  }
  return null
}

function globMatches(filePath: string, pattern: string): boolean {
  let re = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  re = re.replace(/\*\*\//g, '__GS__')
  re = re.replace(/\*\*/g, '__G__')
  re = re.replace(/\*/g, '[^/]*')
  re = re.replace(/__G__/g, '.*')
  re = re.replace(/__GS__/g, '(?:.*/)?')
  return new RegExp('^' + re + '$').test(filePath)
}
