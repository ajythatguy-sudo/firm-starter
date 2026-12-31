import { describe, it, expect, beforeEach } from 'vitest'
import path from 'path'
import {
  loadBotConfig, _resetConfigCacheForTests,
  matchesGlob, isPathBlocked, tierForPath,
  cannedReplyFor, renderTemplate, getRuleSnippet,
} from '@/lib/claude-config'

const CONFIG_DIR = path.join(process.cwd(), 'config', 'bot')

describe('claude-config', () => {
  beforeEach(() => _resetConfigCacheForTests())

  describe('loadBotConfig', () => {
    it('loads + validates every YAML and prompt file', () => {
      const cfg = loadBotConfig(CONFIG_DIR)
      expect(cfg.safetyFloor.paths_blocked.length).toBeGreaterThan(0)
      expect(cfg.riskTiers.length).toBe(3)
      expect(cfg.riskTiers.map(t => t.name)).toEqual(['HIGH', 'MEDIUM', 'LOW'])
      expect(cfg.costLimits.daily_usd_cap).toBe(200)
      expect(cfg.botPolicy.ci_required_checks).toContain('build')
      expect(cfg.botPolicy.ci_required_checks).toContain('test')
      expect(cfg.botPolicy.payout_model_flag_policy).toEqual({
        bot_rule_key: 'bot_like_execution',
        require_server_rule_for_hard_flags: true,
      })
      expect(cfg.cannedResponses.hard_block.affiliate_request.text).toContain('affiliate')
      expect(cfg.classifierCategories.categories.length).toBeGreaterThan(5)
      expect(cfg.prompts['code-fix-agent']).toContain('unified diff')
    })

    it('caches across calls until directory mtime changes', () => {
      const a = loadBotConfig(CONFIG_DIR)
      const b = loadBotConfig(CONFIG_DIR)
      expect(a).toBe(b)
    })
  })

  describe('matchesGlob', () => {
    it('matches direct paths', () => {
      expect(matchesGlob('package.json', 'package.json')).toBe(true)
    })

    it('matches single-segment wildcards', () => {
      expect(matchesGlob('.env.local', '.env.*')).toBe(true)

      expect(matchesGlob('.env.local.bak', '.env.*')).toBe(true)
    })

    it('matches double-star recursive', () => {
      expect(matchesGlob('src/lib/foo.ts', 'src/**')).toBe(true)
      expect(matchesGlob('src/app/api/webhooks/x/route.ts', 'src/app/api/webhooks/**')).toBe(true)
      expect(matchesGlob('src/lib/foo.ts', 'src/app/**')).toBe(false)
    })

    it('matches **/ prefix patterns', () => {
      expect(matchesGlob('docs/AI_PIPELINE_SETUP.md', 'docs/AI_PIPELINE_*.md')).toBe(true)
    })
  })

  describe('isPathBlocked', () => {
    const cfg = loadBotConfig(CONFIG_DIR)

    it('blocks .env files', () => {
      expect(isPathBlocked('.env', cfg)).toBe(true)
      expect(isPathBlocked('.env.production', cfg)).toBe(true)
    })

    it('blocks engineering docs', () => {
      expect(isPathBlocked('CLAUDE.md', cfg)).toBe(true)
      expect(isPathBlocked('TECHNICAL_DOCUMENTATION.md', cfg)).toBe(true)
    })

    it('blocks the bot config itself', () => {
      expect(isPathBlocked('config/bot/safety-floor.yaml', cfg)).toBe(true)
      expect(isPathBlocked('config/bot/prompts/code-fix-agent.md', cfg)).toBe(true)
    })

    it('blocks GitHub workflows', () => {
      expect(isPathBlocked('.github/workflows/test.yml', cfg)).toBe(true)
    })

    it('does NOT block normal source files', () => {
      expect(isPathBlocked('src/lib/db.ts', cfg)).toBe(false)
      expect(isPathBlocked('src/app/api/payouts/route.ts', cfg)).toBe(false)
    })
  })

  describe('tierForPath', () => {
    const cfg = loadBotConfig(CONFIG_DIR)

    it('classifies money flow as HIGH', () => {
      expect(tierForPath('src/lib/db.ts', cfg).name).toBe('HIGH')
      expect(tierForPath('src/lib/order-completion.ts', cfg).name).toBe('HIGH')
      expect(tierForPath('src/lib/authnet.ts', cfg).name).toBe('HIGH')
      expect(tierForPath('src/app/api/webhooks/authnet/route.ts', cfg).name).toBe('HIGH')
      expect(tierForPath('src/app/api/payouts/route.ts', cfg).name).toBe('HIGH')
    })

    it('classifies general API/lib as MEDIUM', () => {
      expect(tierForPath('src/lib/email.ts', cfg).name).toBe('MEDIUM')
      expect(tierForPath('src/app/api/accounts/stats/route.ts', cfg).name).toBe('MEDIUM')
    })

    it('classifies UI as LOW', () => {
      expect(tierForPath('src/app/dashboard/page.tsx', cfg).name).toBe('LOW')
      expect(tierForPath('src/components/dashboard/EquityCurveChart.tsx', cfg).name).toBe('LOW')
    })

    it('uses HIGH min_approvals = 2 (multi-admin requirement)', () => {
      const high = tierForPath('src/lib/db.ts', cfg)
      expect(high.min_approvals).toBe(2)
    })

    it('falls back to LOW for unmatched paths', () => {
      expect(tierForPath('foo/bar.txt', cfg).name).toBe('LOW')
    })
  })

  describe('cannedReplyFor', () => {
    const cfg = loadBotConfig(CONFIG_DIR)

    it('returns the canned text for known slots', () => {
      expect(cannedReplyFor('affiliate_request', cfg)).toContain('affiliate')
      expect(cannedReplyFor('bug_acknowledgment', cfg)).toContain('logged this')
    })

    it('falls back to faq_unknown for missing slots', () => {
      expect(cannedReplyFor('nonsense', cfg)).toContain('teammate')
    })
  })

  describe('renderTemplate', () => {
    it('substitutes variables', () => {
      expect(renderTemplate('hello {{name}}!', { name: 'Ops' })).toBe('hello Ops!')
    })

    it('handles missing variables as empty string', () => {
      expect(renderTemplate('hi {{missing}}', {})).toBe('hi ')
    })

    it('processes {{#if}} blocks with truthy values', () => {
      const out = renderTemplate('a{{#if x}}b{{/if}}c', { x: true })
      expect(out).toBe('abc')
    })

    it('strips {{#if}} blocks with falsy values', () => {
      expect(renderTemplate('a{{#if x}}b{{/if}}c', { x: false })).toBe('ac')
      expect(renderTemplate('a{{#if x}}b{{/if}}c', { x: '' })).toBe('ac')
      expect(renderTemplate('a{{#if x}}b{{/if}}c', { x: null })).toBe('ac')
      expect(renderTemplate('a{{#if x}}b{{/if}}c', { x: [] })).toBe('ac')
    })
  })

  describe('getRuleSnippet', () => {
    const cfg = loadBotConfig(CONFIG_DIR)

    it('extracts a named rule snippet', () => {
      const snippet = getRuleSnippet('hard_rule_authnet_refid_20_chars', cfg)
      expect(snippet).toContain('20 char')
      expect(snippet).toContain('refId')
    })

    it('returns empty for unknown slug', () => {
      expect(getRuleSnippet('does_not_exist', cfg)).toBe('')
    })
  })
})
