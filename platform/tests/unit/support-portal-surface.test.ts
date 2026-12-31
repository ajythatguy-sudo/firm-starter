import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync, existsSync } from 'fs'
import { join, relative, resolve } from 'path'

const ROOT = process.cwd()
const SUPPORT_API_DIR = resolve(ROOT, 'src/app/api/support')
const SUPPORT_COMPONENT_DIR = resolve(ROOT, 'src/components/support')

const read = (p: string) => readFileSync(resolve(ROOT, p), 'utf8')

function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map(line => {
      const t = line.trim()
      if (t.startsWith('//') || t.startsWith('*')) return ''

      return line.replace(/(^|[^:])\/\/.*$/, '$1')
    })
    .join('\n')
}

const readCode = (p: string) => stripComments(read(p))

function walk(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) walk(full, out)
    else out.push(full)
  }
  return out
}

const supportRoutes = walk(SUPPORT_API_DIR).filter(f => f.endsWith('route.ts'))
const supportComponents = walk(SUPPORT_COMPONENT_DIR).filter(f => f.endsWith('.tsx'))

const APPROVED_MUTATION_ROUTES = [
  'src/app/api/support/resend-credentials/route.ts',
  'src/app/api/support/resend-activation-email/route.ts',
  'src/app/api/support/payouts/[payoutId]/evaluate/route.ts',
  'src/app/api/support/accounts/grant/route.ts',
  'src/app/api/support/accounts/reactivate/route.ts',
  'src/app/api/support/accounts/retire-passed-eval/route.ts',
  'src/app/api/support/kyc/retrigger/route.ts',
  'src/app/api/support/affiliate-code/route.ts',
  'src/app/api/support/affiliates/route.ts',

  'src/app/api/support/resend-verification-email/route.ts',
]

describe('the support API surface exists and is enumerable', () => {
  it('ships the read endpoints plus exactly the approved actions', () => {
    const rel = supportRoutes.map(f => relative(ROOT, f)).sort()
    expect(rel).toEqual([
      'src/app/api/support/account-diagnostics/route.ts',
      'src/app/api/support/account-failure/route.ts',
      'src/app/api/support/accounts/grant/route.ts',
      'src/app/api/support/accounts/reactivate/route.ts',
      'src/app/api/support/accounts/retire-passed-eval/route.ts',
      'src/app/api/support/affiliate-code/route.ts',
      'src/app/api/support/affiliates/route.ts',
      'src/app/api/support/chargebacks/route.ts',
      'src/app/api/support/drawdown-check/route.ts',
      'src/app/api/support/fraud-rings/route.ts',
      'src/app/api/support/identity-overlap/route.ts',
      'src/app/api/support/kyc/retrigger/route.ts',
      'src/app/api/support/lookup/route.ts',
      'src/app/api/support/payouts/[payoutId]/evaluate/route.ts',
      'src/app/api/support/payouts/route.ts',
      'src/app/api/support/platform-health/route.ts',
      'src/app/api/support/resend-activation-email/route.ts',
      'src/app/api/support/resend-credentials/route.ts',
      'src/app/api/support/resend-verification-email/route.ts',
      'src/app/api/support/rule-standing/route.ts',
      'src/app/api/support/session/route.ts',
    ])
  })
})

describe('support endpoints cannot mutate', () => {
  it('exports no PUT, PATCH or DELETE anywhere', () => {
    for (const file of supportRoutes) {
      const src = readFileSync(file, 'utf8')
      const rel = relative(ROOT, file)
      for (const verb of ['PUT', 'PATCH', 'DELETE']) {
        expect(src, `${rel} exports ${verb}`).not.toMatch(new RegExp(`export\\s+(async\\s+)?function\\s+${verb}\\b`))
      }
    }
  })

  it('exports POST only from the approved action routes', () => {
    for (const file of supportRoutes) {
      const rel = relative(ROOT, file)
      const hasPost = /export\s+(async\s+)?function\s+POST\b/.test(readFileSync(file, 'utf8'))
      expect(hasPost, `${rel} POST`).toBe(APPROVED_MUTATION_ROUTES.includes(rel))
    }
  })

  it('gates every endpoint on requireSupportAccess and answers via supportJson', () => {
    for (const file of supportRoutes) {
      const src = readFileSync(file, 'utf8')
      const rel = relative(ROOT, file)
      expect(src, `${rel} requireSupportAccess`).toContain('requireSupportAccess(request)')
      expect(src, `${rel} supportJson`).toContain('supportJson')

      expect(src, `${rel} raw NextResponse.json`).not.toContain('NextResponse.json')
    }
  })

  it('never reaches a money-moving or account-mutating helper', () => {

    const FORBIDDEN_IMPORTS = [
      'mercury', 'wise', 'requestSendMoney', 'lockUsersForReview',
      'setUserPurchaseBlock', 'enforceChargebackBan', 'freezeUserForCase',
      'updateAccount', 'createAccount', 'disableAccount', 'clawbackCommission',
      'matchAndFlagChargebacks', 'upsertChargebacks', 'setFraudCaseLabel',
      'updateUser', 'setStaffRole', 'provisionAccountForUser', 'createAuthToken',
      'createPasswordlessUser',
    ]

    const FORBIDDEN_IMPORT_EXEMPTIONS: Record<string, string[]> = {
      'src/app/api/support/accounts/grant/route.ts': ['provisionAccountForUser'],
    }
    for (const file of supportRoutes) {
      const code = stripComments(readFileSync(file, 'utf8'))
      const rel = relative(ROOT, file)
      const importBlock = code.slice(0, code.indexOf('export const dynamic')).toLowerCase()
      expect(importBlock, `${rel} has imports`).toContain('import')
      for (const name of FORBIDDEN_IMPORTS) {
        if (FORBIDDEN_IMPORT_EXEMPTIONS[rel]?.includes(name)) continue
        expect(importBlock, `${rel} imports ${name}`).not.toContain(name.toLowerCase())
      }
    }
  })
})

describe('the support client is financially isolated', () => {
  it('never calls an /api/admin endpoint', () => {
    for (const file of supportComponents) {
      expect(stripComments(readFileSync(file, 'utf8')), relative(ROOT, file)).not.toContain('/api/admin')
    }
  })

  it('fetches nothing outside the /api/support allowlist', () => {
    const ALLOWED = new Set([
      '/api/support/lookup',
      '/api/support/account-diagnostics',
      '/api/support/payouts',

      '/api/support/payouts/${payout.payoutId}/evaluate',
      '/api/support/fraud-rings',
      '/api/support/chargebacks',
      '/api/support/resend-credentials',
      '/api/support/resend-activation-email',
      '/api/support/accounts/grant',
      '/api/support/accounts/reactivate',
      '/api/support/accounts/retire-passed-eval',
      '/api/support/drawdown-check',
      '/api/support/kyc/retrigger',
      '/api/support/session',

      '/api/support/account-failure',
      '/api/support/affiliate-code',

      '/api/support/affiliates',

      '/api/support/rule-standing',
      '/api/support/identity-overlap',
      '/api/support/platform-health',
      '/api/support/resend-verification-email',
    ])
    for (const file of supportComponents) {
      const src = stripComments(readFileSync(file, 'utf8'))
      for (const [, url] of src.matchAll(/fetch\(\s*[`'"]([^`'"?]+)/g)) {
        expect(ALLOWED, `${relative(ROOT, file)} fetches ${url}`).toContain(url)
      }
    }
  })

  it('mentions no revenue, cash, bank, settlement or company-income surface', () => {

    const FORBIDDEN_SURFACES = [
      'revenue', 'expenses', 'cashflow', 'cash-flow', 'mercury', 'wise',
      'processor-statements', 'crypto-balance', 'business-health', 'bills',
      'reset-revenue', 'affiliate-payouts', 'affiliate-analytics',
      'forecast', 'overview-kpis', 'bank-balance', 'settlement',
    ]
    for (const file of supportComponents) {
      const src = stripComments(readFileSync(file, 'utf8')).toLowerCase()
      for (const surface of FORBIDDEN_SURFACES) {
        expect(src, `${relative(ROOT, file)} references ${surface}`).not.toContain(surface)
      }
    }
  })

  it('does not reuse LegacyAdminPage or any admin tab component', () => {
    for (const file of supportComponents) {
      const src = stripComments(readFileSync(file, 'utf8'))
      expect(src, relative(ROOT, file)).not.toContain('LegacyAdminPage')
      expect(src, relative(ROOT, file)).not.toContain('components/admin')
    }
  })
})

describe('query-string manipulation cannot open a hidden tab', () => {
  const shell = readCode('src/components/support/SupportPortal.tsx')

  it('reads no URL input at all', () => {
    expect(shell).not.toContain('useSearchParams')
    expect(shell).not.toContain('searchParams')
    expect(shell).not.toContain('window.location')
    expect(shell).not.toContain('URLSearchParams')
  })

  it('renders exactly the six permitted tabs', () => {
    const keys = [...shell.matchAll(/\{ key: '([a-z-]+)', label: '[^']+' \}/g)].map(m => m[1])
    expect(keys).toEqual(['tools', 'payouts', 'affiliates', 'fraud', 'chargebacks', 'health'])

    const branches = [...shell.matchAll(/tab === '([a-z-]+)'/g)].map(m => m[1])
    expect([...new Set(branches)].sort()).toEqual([...keys].sort())
  })
})

describe('/support is protected at both levels', () => {
  it('middleware requires a session for /support but does not treat it as an admin route', () => {
    const mw = read('src/middleware.ts')
    const protectedLine = mw.match(/const protectedRoutes = \[[^\]]*\]/)?.[0] ?? ''
    const adminLine = mw.match(/const adminRoutes = \[[^\]]*\]/)?.[0] ?? ''
    expect(protectedLine).toContain("'/support'")
    expect(adminLine).not.toContain('support')

    expect(adminLine).toContain("'/admin'")
  })

  it('the page re-checks the live database role before rendering any HTML', () => {
    const page = read('src/app/support/page.tsx')
    expect(page).toContain('getUserById')
    expect(page).toContain('resolveSupportRole')
    expect(page).toContain('notFound()')
    expect(page).toContain('ensureSchema')

    expect(page.indexOf('resolveSupportRole')).toBeLessThan(page.indexOf('<SupportPortal'))
  })
})

describe('support staff can never grant or revoke staff access', () => {
  it('keeps the management endpoint under the full-admin /api/admin prefix', () => {
    const route = read('src/app/api/admin/support-access/route.ts')
    expect(route).toContain("from '@/lib/require-admin'")

    const verbs = [...route.matchAll(/export async function (GET|POST|DELETE)\(/g)].map(m => m[1])
    expect(verbs.sort()).toEqual(['DELETE', 'GET', 'POST'])
    expect(route.match(/await requireAdmin\(request\)/g)).toHaveLength(3)
  })

  it('leaves both shared requireAdmin helpers free of any staff-role concept', () => {
    for (const file of ['src/lib/require-admin.ts', 'src/lib/admin-auth.ts']) {
      const src = readCode(file)
      expect(src, file).not.toContain('staffRole')
      expect(src, file).not.toContain('staff_role')

      expect(src, file).toMatch(/if \(!(user|admin)\?\.isAdmin\)/)
    }
  })

  it('does not expose staffRole through the generic updateUser whitelist', () => {

    const db = read('src/lib/db.ts')
    expect(db).not.toContain("staffRole: 'staff_role'")

    expect(db).toContain("safeAddCol('users', 'staff_role', 'VARCHAR(32)')")
    expect(db).toContain('CREATE TABLE IF NOT EXISTS support_audit_log')
  })
})

describe('audit records carry no secrets', () => {
  it('redacts bank-length digit runs, tokens and labelled secrets', async () => {
    const { redactAuditText } = await import('@/lib/support-audit')
    expect(redactAuditText('acct 123456789012 routing 021000021')).toBe('acct [redacted-number] routing [redacted-number]')
    expect(redactAuditText('Authorization: Bearer abc.def-ghi')).toContain('[redacted-token]')
    expect(redactAuditText('password: hunter2')).toBe('password=[redacted]')
    expect(redactAuditText('routing_number=021000021')).toContain('[redacted]')
    expect(redactAuditText(null)).toBeNull()

    expect(redactAuditText('staff_role=support')).toBe('staff_role=support')
  })

  it('never writes a payment or credential column into the audit table', () => {
    const db = read('src/lib/db.ts')
    const ddl = db.slice(db.indexOf('CREATE TABLE IF NOT EXISTS support_audit_log'))
      .slice(0, db.slice(db.indexOf('CREATE TABLE IF NOT EXISTS support_audit_log')).indexOf('`)'))
    for (const banned of ['payment', 'routing', 'account_number', 'password', 'token', 'bank']) {
      expect(ddl.toLowerCase(), `support_audit_log column ${banned}`).not.toContain(banned)
    }
  })
})

describe('the login landing is role-aware', () => {
  it('routes admin -> /admin, support -> /support, trader -> /dashboard', () => {
    const route = read('src/app/api/auth/login/route.ts')
    expect(route).toContain("? '/admin'")
    expect(route).toContain("? '/support'")
    expect(route).toContain(": '/dashboard'")
    expect(route).toContain("user.staffRole === 'support'")
  })

  it('does not put the staff role in the JWT', () => {

    const auth = readCode('src/lib/auth.ts')
    const tokenCall = auth.slice(auth.indexOf('const token = createToken('))
      .slice(0, auth.slice(auth.indexOf('const token = createToken(')).indexOf('})'))
    expect(tokenCall).not.toContain('staffRole')
  })

  it('only ever navigates to an internal path', () => {
    const page = read('src/app/login/page.tsx')
    expect(page).toContain("data.landing.startsWith('/')")
    expect(page).toContain("!data.landing.startsWith('//')")
    expect(page).toContain("!data.landing.includes('://')")
  })
})

describe('the support shell cannot spin', () => {
  it('memoizes showToast — an unstable identity re-fires every tab load effect', () => {
    const shell = readCode('src/components/support/SupportPortal.tsx')

    expect(shell).toMatch(/const showToast = useCallback\(/)
    expect(shell).toMatch(/\}, \[\]\)/)
  })

  it('never puts a raw text input in a load dependency array', () => {

    const payouts = readCode('src/components/support/SupportPayoutsTab.tsx')
    expect(payouts).toContain('appliedSearch')
    expect(payouts).toMatch(/\}, \[status, appliedSearch, showToast\]\)/)
    expect(payouts).not.toMatch(/\}, \[status, search, showToast\]\)/)

    const chargebacks = readCode('src/components/support/SupportChargebacksTab.tsx')
    expect(chargebacks).toContain('appliedEmail')
    expect(chargebacks).toMatch(/\}, \[status, appliedEmail, showToast\]\)/)
    expect(chargebacks).not.toMatch(/\}, \[status, email, showToast\]\)/)
  })

  it('sources chargeback status options from an unfiltered read', () => {

    const route = readCode('src/app/api/support/chargebacks/route.ts')
    expect(route).toContain('const statusSource = status')
    expect(route).toContain('availableStatuses: Array.from(new Set(statusSource')
    expect(route).not.toContain('availableStatuses: Array.from(new Set(rows')
  })
})

describe('the KYC re-trigger stays a narrow, attributable write', () => {
  const route = readCode('src/app/api/support/kyc/retrigger/route.ts')

  it('writes through the narrow KYC helper, never the generic updateUser whitelist', () => {
    expect(route).toContain('clearUserKycForReverification')

    expect(route).not.toContain('updateUser')
  })

  const pinCheckAt = route.indexOf('verifyGrantPin(body')
  const railCheckAt = route.indexOf('countRailLockedPayoutsByUserIdStrict(target.id)')

  it('gates an approved-verdict reset on the grant PIN', () => {

    expect(route).toContain('isIdenfyVerified(target)')
    expect(pinCheckAt).toBeGreaterThan(-1)

    expect(route.indexOf('if (wasIdenfyApproved)')).toBeLessThan(pinCheckAt)
  })

  it('refuses outright while a payout is already on the rail', () => {
    const db = read('src/lib/db.ts')
    const strictRailCheck = db.slice(
      db.indexOf('export async function countRailLockedPayoutsByUserIdStrict'),
      db.indexOf('export async function getLastPaidPayoutDate'),
    )
    expect(strictRailCheck).toContain("'approved', 'processing'")
    expect(strictRailCheck).not.toContain('catch')
    expect(railCheckAt).toBeGreaterThan(-1)

    expect(railCheckAt).toBeLessThan(pinCheckAt)
  })

  it('leaves the KYC column mutation out of the generic updateUser fieldMap path', () => {
    const db = read('src/lib/db.ts')
    const fn = db.slice(db.indexOf('export async function clearUserKycForReverification'))

    const setClause = fn.slice(fn.indexOf('SET '), fn.indexOf('WHERE id = $1'))
    for (const col of ['kyc_status', 'kyc_provider', 'kyc_provider_id', 'kyc_approved_at', 'kyc_rejected_reason']) {
      expect(setClause, `sets ${col}`).toContain(col)
    }

    expect(setClause.match(/=\s*NULL/g)).toHaveLength(5)
    expect(setClause).toContain('kyc_reverification_requested_at')
    expect(setClause).toContain('WHEN $2::boolean THEN NOW()')
    for (const col of ['is_admin', 'staff_role', 'purchase_blocked', 'email', 'password', 'balance']) {
      expect(setClause, `must not touch ${col}`).not.toContain(col)
    }

    expect(fn.slice(0, fn.indexOf('SET '))).toContain('UPDATE users')
  })

  it('does not clear a legacy manual approval before the trader can initiate', () => {
    const branchStart = route.indexOf('if (wasManualApproved)')
    const branchEnd = route.indexOf('if (wasIdenfyApproved)', branchStart)
    expect(branchStart).toBeGreaterThan(-1)
    expect(branchEnd).toBeGreaterThan(branchStart)
    const branch = route.slice(branchStart, branchEnd)
    expect(branch).toContain('sendKycReverificationEmail')
    expect(branch).toContain('preservedUntilInitiation: true')
    expect(branch).not.toContain('clearUserKycForReverification(')

    const initiate = readCode('src/app/api/kyc/initiate/route.ts')
    const db = readCode('src/lib/db.ts')
    const eligibility = readCode('src/app/api/kyc/eligibility/route.ts')
    expect(route).toContain('grantEligibilityBypass: true')
    expect(initiate).toContain('user.kycReverificationRequestedAt != null')
    expect(initiate).toContain('completeUserKycInitiation({')
    const completionStart = db.indexOf('export async function completeUserKycInitiation')
    const completionEnd = db.indexOf('export async function createKycLog', completionStart)
    const completion = db.slice(completionStart, completionEnd)
    expect(completion).toContain('kyc_reverification_requested_at = NULL')
    expect(completion).toContain('kyc_initiation_claim_token = $2')
    expect(eligibility).toContain('user.kycReverificationRequestedAt != null')

    const tab = readCode('src/components/support/SupportToolsTab.tsx')
    expect(tab).toContain('Reset & send new KYC invitation')
    expect(tab).toContain('does not resend an old iDenfy')
  })
})

describe('support WealthCharts corrections stay narrow and evidence-preserving', () => {
  const reactivate = readCode('src/app/api/support/accounts/reactivate/route.ts')
  const retire = readCode('src/app/api/support/accounts/retire-passed-eval/route.ts')

  it('PIN-gates both actions and never exposes a DELETE path', () => {
    for (const route of [reactivate, retire]) {
      expect(route).toContain('verifyGrantPin(body')
      expect(route).toContain('RateLimitPresets.AUTH_STRICT')
      expect(route).toContain('reason')
      expect(route).not.toContain('deleteWcAccount')
      expect(route).not.toMatch(/export\s+(async\s+)?function\s+DELETE\b/)
    }
  })

  it('retires only upgraded evaluations with one strict funded successor', () => {
    expect(retire).toContain("evaluation.status !== 'upgraded'")
    expect(retire).toContain('listAccountsByFundedEvalAccountIdStrict')
    expect(retire).toContain('children.length !== 1')
    expect(retire).toContain(
      'retireWealthchartsEvaluationWithLeaseHeld(externalId)',
    )
    expect(retire).toContain('withWealthchartsAccountMutationLease(')

    expect(retire).not.toContain('setAccountStatus')
    expect(retire).not.toContain('updateAccount')
  })
})

describe('the drawdown check cannot present an unproven result as clean', () => {
  const lib = readCode('src/lib/support-drawdown.ts')
  const route = readCode('src/app/api/support/drawdown-check/route.ts')
  const tab = readCode('src/components/support/SupportToolsTab.tsx')

  it('reuses the evaluator\'s own WealthCharts breach primitive', () => {

    expect(lib).toContain('inspectWealthchartsThresholdFrame')

    const wcStart = lib.indexOf('export function assessWealthchartsFloor')
    const wcEnd = lib.indexOf('export interface BalanceSampleLike')
    expect(wcStart).toBeGreaterThan(-1)
    expect(wcEnd).toBeGreaterThan(wcStart)
    const wcSection = lib.slice(wcStart, wcEnd)
    expect(wcSection).not.toContain('peak -')
    expect(wcSection).not.toContain('peakBalance')
    expect(wcSection).not.toContain('maxLoss -')
  })

  it('emits a three-state verdict, never a bare boolean pass', () => {
    expect(lib).toContain("'breached'")
    expect(lib).toContain("'no_breach_seen'")
    expect(lib).toContain("'unverifiable'")
  })

  it('composes limitation and summary in ONE place so no branch can skip the caveat', () => {

    expect(lib).toContain("Omit<DrawdownFloorAssessment, 'limitation' | 'summary'>")
    const returns = [...lib.matchAll(/return finish\(/g)]
    expect(returns.length).toBeGreaterThanOrEqual(4)

    expect(lib).not.toMatch(/return\s*\{\s*verdict:/)
  })

  it('is read-only — no write verb, no vendor call', () => {
    expect(route).not.toMatch(/export\s+(async\s+)?function\s+POST\b/)
    expect(route).not.toContain('fetch(')
  })

  it('never renders no_breach_seen in a success tone', () => {
    const start = tab.indexOf('function verdictTone')
    expect(start).toBeGreaterThan(-1)
    const tone = tab.slice(start, tab.indexOf('\n}', start))
    expect(tone).toContain("verdict === 'breached'")
    expect(tone).toContain("verdict === 'no_breach_seen'")

    expect(tone).not.toMatch(/return\s*'success'/)
    expect(tone).toMatch(/'no_breach_seen'\)\s*return\s*'warning'/)
  })

  it('always renders the per-row limitation string', () => {
    expect(tab).toContain('{d.limitation}')
  })
})

describe('affiliate enrollment can only ever open a new relationship', () => {
  const route = readCode('src/app/api/support/affiliates/route.ts')
  const db = read('src/lib/db.ts')
  const fn = db.slice(db.indexOf('export async function enrollAffiliateWithCode'))

  it('writes through the three-column helper, never the generic updateUser whitelist', () => {
    expect(route).toContain('enrollAffiliateWithCode')

    expect(route).not.toContain('updateUser')
  })

  it('touches exactly is_affiliate, affiliate_code and affiliate_commission_rate', () => {
    const setClause = fn.slice(fn.indexOf('SET '), fn.indexOf('WHERE id = $1'))
    for (const col of ['is_affiliate', 'affiliate_code', 'affiliate_commission_rate']) {
      expect(setClause, `sets ${col}`).toContain(col)
    }
    for (const col of ['is_admin', 'staff_role', 'affiliate_discount_rate', 'affiliate_status', 'password', 'email']) {
      expect(setClause, `must not touch ${col}`).not.toContain(col)
    }
    expect(fn.slice(0, fn.indexOf('SET '))).toContain('UPDATE users')
  })

  it('cannot overwrite a live code — the UPDATE is guarded on having none', () => {

    const whereClause = fn.slice(fn.indexOf('WHERE id = $1'), fn.indexOf('[userId, next, commissionRate]'))
    expect(whereClause).toContain('affiliate_code IS NULL')
    expect(whereClause).toContain('is_affiliate IS NOT TRUE')
  })

  it('clamps the commission rate to 0-50% in BOTH the route and the helper', () => {

    expect(route).toContain('MAX_COMMISSION_RATE = 0.5')
    expect(route).toMatch(/commissionRate\s*>\s*MAX_COMMISSION_RATE/)
    expect(fn.slice(0, fn.indexOf('UPDATE users'))).toMatch(/commissionRate\s*>\s*0\.5/)
  })

  it('REFUSES a zero rate — a stored 0 is read back as NULL and pays 15%', () => {

    expect(route).toContain('MIN_COMMISSION_RATE = 0')
    expect(route).toMatch(/commissionRate\s*<=\s*MIN_COMMISSION_RATE/)
    expect(fn.slice(0, fn.indexOf('UPDATE users'))).toMatch(/commissionRate\s*<=\s*0/)

    const oc = read('src/lib/order-completion.ts')
    expect(oc).toContain('affiliate.affiliateCommissionRate || DEFAULT_COMMISSION_RATE')
    const cm = read('src/lib/commission-math.ts')
    expect(cm).toMatch(/r\s*<=\s*0/)
  })

  it('never offers a zero rate in the UI either', () => {
    const tab = readCode('src/components/support/SupportAffiliateCodesTab.tsx')

    expect(tab).toContain("const rateBlank = enrollRate.trim() === ''")
    expect(tab).toContain('ratePct === null ? null : ratePct / 100')
    expect(tab).toMatch(/ratePct\s*<=\s*0/)
  })

  it('escapes LIKE metacharacters in the directory search', () => {

    const dir = read('src/lib/db.ts')
    const body = dir.slice(
      dir.indexOf('export async function listAffiliateDirectory'),
      dir.indexOf('export async function enrollAffiliateWithCode'),
    )
    expect(body).toMatch(/replace\(\/\[\\\\%_\]\/g/)
    expect(body).toContain("ESCAPE '\\\\'")
  })

  it('demands the PIN before it looks anything up', () => {

    const pinCheckAt = route.indexOf('verifyGrantPin(body')
    const lookupAt = route.indexOf('getUserByEmail(email)')
    expect(pinCheckAt).toBeGreaterThan(-1)
    expect(lookupAt).toBeGreaterThan(-1)
    expect(pinCheckAt).toBeLessThan(lookupAt)
  })

  it('mints no Whop promo code alongside the affiliate', () => {

    expect(route).not.toContain('createAffiliatePromoCode')
    expect(route).not.toContain('@/lib/whop')
  })
})

describe('the affiliate directory carries counts, never money', () => {
  const fn = (() => {
    const db = read('src/lib/db.ts')
    const start = db.indexOf('export async function listAffiliateDirectory')
    return db.slice(start, db.indexOf('export async function enrollAffiliateWithCode', start))
  })()

  it('selects no monetary column', () => {

    expect(fn).not.toContain('SUM(')
    expect(fn).not.toContain('amount')
    expect(fn).toContain('COUNT(*)::int')
  })

  it('renders no money in the tab', () => {
    const tab = readCode('src/components/support/SupportAffiliateCodesTab.tsx')
    expect(tab).not.toContain('fmtMoney')

    expect(tab).not.toMatch(/\$(?!\{)/)
  })

  it('reports an unreadable count as unknown, never as zero', () => {

    expect(fn).toContain('signupsOk ? (signupsByCode.get(code) ?? 0) : null')
    expect(fn).toContain('salesOk ? (salesByCode.get(code) ?? 0) : null')
    const tab = readCode('src/components/support/SupportAffiliateCodesTab.tsx')
    expect(tab).toMatch(/value == null \? '—'/)
  })
})

describe('free-text values are scrubbed, not just keys', () => {
  it('routes every payout free-text field through the value scrubber', () => {
    const dto = readCode('src/lib/support-dto.ts')

    expect(dto).toContain('DESTINATION_DERIVED_FLAG_TYPES')
    expect(dto).toContain('payment_name_mismatch')
    expect(dto).toContain('redactSupportFreeText(row.aiEvalReasoning)')
    expect(dto).toContain('redactSupportFreeText(row.aiEvalMessage)')
  })
})
