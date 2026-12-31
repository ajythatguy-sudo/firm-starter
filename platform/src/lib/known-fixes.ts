import fs from 'fs'
import path from 'path'
import YAML from 'yaml'
import { z } from 'zod'
import { matchesGlob } from './claude-config'

const DEFAULT_PATH = path.join(process.cwd(), 'config', 'bot', 'known-fixes.yaml')

const ActionTypeSchema = z.enum(['notify_admin', 'block', 'auto_diff'])

const FixSchema = z.object({
  id: z.string(),
  enabled: z.boolean().optional().default(true),
  name: z.string(),
  description: z.string().optional().default(''),
  match: z.object({
    message_contains: z.array(z.string()).optional(),
    signature_regex: z.string().optional(),
    file_paths: z.array(z.string()).optional(),
  }),
  action: z.object({
    type: ActionTypeSchema,
    runbook_link: z.string().optional().default(''),
    message: z.string().optional().default(''),
  }),
})

const RootSchema = z.object({
  fixes: z.array(FixSchema),
})

export type KnownFix = z.infer<typeof FixSchema>
export type KnownFixActionType = z.infer<typeof ActionTypeSchema>

let _cached: { mtime: number; fixes: KnownFix[] } | null = null

export function loadKnownFixes(filePath: string = DEFAULT_PATH): KnownFix[] {
  let mtime = 0
  try {
    mtime = fs.statSync(filePath).mtimeMs
  } catch {
    return []
  }
  if (_cached && _cached.mtime === mtime) return _cached.fixes
  let fixes: KnownFix[] = []
  try {
    const raw = fs.readFileSync(filePath, 'utf8')
    const parsed = RootSchema.parse(YAML.parse(raw))
    fixes = parsed.fixes
  } catch (err: any) {
    console.error('[known-fixes] failed to load:', err?.message)
    fixes = []
  }
  _cached = { mtime, fixes }
  return fixes
}

export interface MatchTarget {
  message: string
  stack?: string | null
  filePath?: string | null
  signature?: string | null
}

export interface KnownFixMatch {
  fix: KnownFix
  matchedSubstrings: string[]
  matchedFilePath: boolean
  matchedSignature: boolean
}

export function matchKnownFix(target: MatchTarget, fixes?: KnownFix[]): KnownFixMatch | null {
  const list = fixes ?? loadKnownFixes()
  const haystack = `${target.message ?? ''}\n${target.stack ?? ''}`.toLowerCase()
  for (const fix of list) {
    if (fix.enabled === false) continue

    const matchedSubs: string[] = []
    let okMessage = true
    if (fix.match.message_contains && fix.match.message_contains.length > 0) {
      const found = fix.match.message_contains.filter((s: string) => haystack.includes(s.toLowerCase()))
      if (found.length === 0) {
        okMessage = false
      } else {
        matchedSubs.push(...found)
      }
    }

    let matchedSig = false
    let okSig = true
    if (fix.match.signature_regex) {
      try {
        const re = new RegExp(fix.match.signature_regex, 'i')
        const sigText = target.signature ?? haystack
        if (re.test(sigText)) {
          matchedSig = true
        } else {
          okSig = false
        }
      } catch {

        console.error(`[known-fixes] invalid regex in fix ${fix.id}: ${fix.match.signature_regex}`)
        okSig = false
      }
    }

    let matchedPath = false
    let okPath = true
    if (fix.match.file_paths && fix.match.file_paths.length > 0) {
      if (target.filePath) {
        matchedPath = fix.match.file_paths.some((p: string) => matchesGlob(target.filePath!, p))
      }
      if (!matchedPath) okPath = false
    }

    if (okMessage && okSig && okPath) {
      return {
        fix,
        matchedSubstrings: matchedSubs,
        matchedFilePath: matchedPath,
        matchedSignature: matchedSig,
      }
    }
  }
  return null
}

export function summarizeMatch(match: KnownFixMatch): string {
  const lines = [`📒 **Known issue: ${match.fix.name}**`]
  if (match.fix.action.runbook_link) {
    lines.push(`Runbook: ${match.fix.action.runbook_link}`)
  }
  if (match.fix.description) {
    lines.push(match.fix.description.split('\n')[0])
  }
  if (match.fix.action.type === 'block') {
    lines.push('⛔ The agent will NOT auto-fix this — escalating to a human.')
  }
  return lines.join('\n')
}

export function _resetKnownFixesCacheForTests(): void {
  _cached = null
}
