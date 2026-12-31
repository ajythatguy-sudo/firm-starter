import {
  getAccountRules,
  accountTraderSharePct,
  accountMaxPayoutGross,
  accountMaxPayoutNet,
  accountRequestPct,
  classifyGeneration,
  maeDenyPct,
  type AccountStyle,
} from '@/lib/accountRules'

export const AGREEMENT_VERSION = '3.6'

export const AGREEMENT_MIN_REQUIRED_VERSION = '3.2'

export function compareAgreementVersions(a: string | null | undefined, b: string | null | undefined): number {
  const pa = String(a ?? '').split('.').map(n => parseInt(n, 10))
  const pb = String(b ?? '').split('.').map(n => parseInt(n, 10))
  const len = Math.max(pa.length, pb.length)
  for (let i = 0; i < len; i++) {
    const x = Number.isFinite(pa[i]) ? pa[i] : -1
    const y = Number.isFinite(pb[i]) ? pb[i] : -1
    if (x !== y) return x - y
  }
  return 0
}

export function signedAgreementTodayPT(signedAtISO: string | null | undefined): boolean {
  if (!signedAtISO) return false
  const signed = new Date(signedAtISO)
  if (isNaN(signed.getTime())) return false
  const ptDay = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' })
  return ptDay(signed) === ptDay(new Date())
}

export function agreementNeedsResign(
  signedVersion: string | null | undefined,
  signedAtISO?: string | null,
): boolean {
  if (!signedVersion) return true
  if (compareAgreementVersions(signedVersion, AGREEMENT_MIN_REQUIRED_VERSION) >= 0) return false

  if (signedAtISO && signedAgreementTodayPT(signedAtISO)) return false
  return true
}

export interface AgreementAccount {
  volumetricaAccountId: string
  accountType: string
  accountSize: number
  createdAt?: string | null
  splitBasisAt?: string | null
  provider?: string | null
  orderNumber?: string | null

  accountStyle?: string | null

  billingStyle?: string | null

  legacyMigrationBonus?: boolean | null
}

export interface AgreementRules {
  version: string
  accountId: string
  accountType: 'evaluation' | 'funded'
  isFunded: boolean
  accountSize: number
  sizeLabel: string
  provider: string
  orderNumber: string | null

  style: AccountStyle

  drawdownType: 'trailing' | 'eod'

  drawdownLabel: string

  consistencyPct: number | null

  maePct: number

  profitTarget: number
  maxDrawdown: number
  contractLimit: number
  microContractLimit: number
  minWinningDayPnl: number

  traderSharePct: number
  firmSharePct: number
  maxPayoutGross: number
  maxPayoutNet: number
  requestPct: number
  minTradingDays: number
  minWinningDays: number
  minPayout: number
}

const fmtUsd = (n: number) => `$${n.toLocaleString('en-US')}`

function resolveAgreementStyle(account: AgreementAccount): AccountStyle {
  const raw = (account.accountStyle || '').toLowerCase()
  if (raw === 'street') return 'street'
  if (raw === 'track') return 'track'
  if ((account.billingStyle || '').toLowerCase() === 'instant') return 'street'
  return 'track'
}

export function buildAgreementRules(account: AgreementAccount): AgreementRules {
  const size = Number(account.accountSize) || 100000
  const style = resolveAgreementStyle(account)
  const isStreet = style === 'street'

  const tier = getAccountRules(size, style)
  const basis = account.splitBasisAt ?? account.createdAt ?? null
  const traderSharePct = accountTraderSharePct(basis)
  const isFunded = account.accountType === 'funded'

  const generation = classifyGeneration({
    accountStyle: account.accountStyle,
    splitBasisAt: basis,
    legacyMigrationBonus: !!account.legacyMigrationBonus,
  })

  const isDiesel = isStreet && (account.billingStyle || '').toLowerCase() === 'instant'
  const drawdownType: 'trailing' | 'eod' = isDiesel ? 'trailing' : tier.drawdownType
  const drawdownLabel = drawdownType === 'eod'
    ? 'End-of-day trailing drawdown'
    : 'Trailing drawdown (applies 24/7)'
  return {
    version: AGREEMENT_VERSION,
    accountId: account.volumetricaAccountId,
    accountType: isFunded ? 'funded' : 'evaluation',
    isFunded,
    accountSize: size,
    sizeLabel: fmtUsd(size),
    provider: account.provider ?? 'volumetrica',
    orderNumber: account.orderNumber ?? null,
    style,
    drawdownType,
    drawdownLabel,

    consistencyPct: tier.fundedConsistencyPct,
    maePct: maeDenyPct(style, generation, account.createdAt ?? null),

    profitTarget: isFunded ? 0 : tier.profitTarget,
    maxDrawdown: tier.maxDrawdown,
    contractLimit: isFunded ? tier.fundedContracts : tier.evalContracts,
    microContractLimit: (isFunded ? tier.fundedContracts : tier.evalContracts) * 10,
    minWinningDayPnl: tier.minWinningDayPnl,
    traderSharePct,
    firmSharePct: Math.round((1 - traderSharePct) * 100) / 100,
    maxPayoutGross: accountMaxPayoutGross(size, basis),
    maxPayoutNet: accountMaxPayoutNet(size, basis),
    requestPct: accountRequestPct(basis),
    minTradingDays: 8,
    minWinningDays: 6,
    minPayout: 500,
  }
}

export function renderAgreementText(r: AgreementRules, signedAtISO: string): string {
  const split = `${Math.round(r.traderSharePct * 100)}% to the Trader, ${Math.round(r.firmSharePct * 100)}% to the Company`
  const requestLine =
    r.requestPct >= 1
      ? 'Each cycle you may request up to 100% of your accumulated profit, subject to the per-cycle cap above.'
      : `Each cycle you may request up to ${Math.round(r.requestPct * 100)}% of your accumulated profit, subject to the per-cycle cap above.`

  const isStreet = r.style === 'street'

  const isEod = r.drawdownType === 'eod'

  const drawdownClause = isEod
    ? `- End-of-day trailing drawdown: ${fmtUsd(r.maxDrawdown)}. The drawdown floor trails the Account's highest end-of-session balance — it moves up only at session close, never intraday, and never moves down. Falling below the floor at any time fails the Account immediately.`
    : `- Trailing drawdown (applies 24/7): ${fmtUsd(r.maxDrawdown)}. The trailing drawdown applies 24 hours a day, 7 days a week, including overnight and weekend gaps. Breaching it fails the Account immediately.`

  const consistencyPct = r.consistencyPct ?? 30
  const consistencyClause = isStreet
    ? `- Payout consistency rule: this Account is subject to a ${consistencyPct}% payout consistency rule. No single trading day may account for more than ${consistencyPct}% of the profit in a payout cycle; a breach denies that payout cycle.`
    : false

  const maeClause =
    `- Single-trade risk limit: if any single trade's maximum adverse excursion (the largest drawdown that trade reaches before it is closed) reaches ${r.maePct}% of your Account's maximum drawdown, the payout for that cycle is denied. Three or more such trades in a single payout cycle result in termination of the Account.`

  const section1Bullets = [

    r.isFunded ? false : `- Profit target: ${fmtUsd(r.profitTarget)}.`,
    drawdownClause,
    maeClause,
    `- Contract limit: ${r.contractLimit} mini contracts or ${r.microContractLimit} micro contracts per side, scaling at a 1:10 ratio on mixed positions.`,
    `- No daily loss limit. Only the ${isEod ? 'end-of-day' : 'trailing'} drawdown operates as a loss-limit rule.`,
    `- No overnight or weekend holds — all positions must be flat by the daily session close; a hold denies that cycle’s payout. The ${isEod ? 'end-of-day' : 'trailing'} drawdown applies while a position is open.`,
    consistencyClause,
    `- Account caps: a maximum of 5 active funded accounts per trader at any one time. Evaluations in progress do not count toward this cap. All of your accounts must be held under the same verified identity. Hedging between your own accounts is prohibited.`,
  ].filter((x): x is string => typeof x === 'string')

  return [
    `FUNDED ACCOUNT AGREEMENT`,
    `Version ${r.version} - Pilot Technologies, LLC (d/b/a Pilot Firm)`,
    `Governs Account ${r.accountId}${r.orderNumber ? ` - Order ${r.orderNumber}` : ''} - Signed ${signedAtISO}`,
    ``,
    `This Funded Account Agreement (the "Agreement") is entered into between Pilot Technologies, LLC, doing business as Pilot Firm (the "Company," "Pilot," "we," or "us"), and the individual accepting it (the "Trader," "you," or "your"). It governs the single ${r.isFunded ? 'funded' : 'evaluation'} account identified above (the "Account").`,
    ``,
    `By signing this Agreement, you acknowledge and agree in full to Pilot's Terms of Service, compliance policies, and everything they contain — including the Professional Traders provisions in Section 6A of the Terms of Service — as published at example.com/legal/terms. You also agree to this Agreement and to the documents it incorporates by reference: the Trading Rules at example.com/rules, the Trader Agreement, the Risk Disclosure, the Refund Policy, and the Privacy Policy.`,
    ``,
    `RECITALS`,
    `A. You have passed, or are completing, the Company's simulated evaluation for a ${r.sizeLabel} account.`,
    `B. The Company will provide a ${r.isFunded ? 'funded' : 'simulated evaluation'} account using simulated capital and, once funded, will pay you a financial reward for performance, calculated under this Agreement (the "Reward").`,
    `C. No actual trading of commodity futures occurs under this arrangement. Trades occur in a simulated environment, the Company is the counterparty to your simulated activity, and any Reward is paid from the Company's own funds.`,
    `D. The simulated capital, account balances, buying power, and profit figures shown in the Account have no monetary or cash value, are not real money or securities, and are provided only as part of the Services. You have no right, title, ownership, or beneficial interest in them, and no simulated figure entitles you to any payment except a Reward that becomes due strictly under this Agreement.`,
    ``,
    `1. ACCOUNT-SPECIFIC RULES (the "Locked Rules")`,
    `These rules govern this ${r.sizeLabel} Account as in force on the date you accept this Agreement:`,
    ...section1Bullets,
    `The complete and current rules are published at example.com/rules and are incorporated into this Agreement.`,
    ``,
    `2. PAYOUT AND PROFIT SPLIT`,
    `- Minimum ${r.minTradingDays} trading days per payout cycle.`,
    `- Minimum ${r.minWinningDays} winning days, each with at least ${fmtUsd(r.minWinningDayPnl)} in profit.`,
    `- Minimum payout request ${fmtUsd(r.minPayout)} per cycle; maximum ${fmtUsd(r.maxPayoutGross)} (gross) per cycle.`,
    `- ${requestLine}`,
    `- Profit split: ${split}, applied to the requested amount. At the maximum request, the net amount paid to you is up to ${fmtUsd(r.maxPayoutNet)} per cycle.`,
    `- Identity verification (KYC) and AML screening must be completed before any payout is released. A Reward is payable only when all applicable conditions are met; any denial will state the specific rule or condition relied on.`,
    ``,
    `3. POWER-UPS AND ADD-ONS`,
    `All power-ups are non-refundable and take effect at the time of purchase. They apply only to the Account for which they are purchased, do not transfer, and do not survive a breach, reset, cancellation, or termination of that Account. Conduct waivers waive only the single named rule and never waive the anti-manipulation, anti-wash, and market-abuse provisions of Section 4. Balance and credit add-ons are not trading profit and do not count toward your accumulated profit for payout purposes.`,
    ``,
    `4. PROHIBITED TRADING CONDUCT`,
    `The following are prohibited and may result in immediate failure or termination of this Account without a Reward, even where a power-up is active: gambling, all-in, or grossly excessive risk-taking, and doubling strategies designed to exploit the drawdown model; hedging or coordinated group trading across multiple Pilot accounts to manufacture a payout; exploiting platform errors, latency, pricing, data, or rule loopholes; any form of market manipulation, wash trading, or abusive trading; account sharing or allowing another person to trade your Account; using automated systems, bots, or expert advisors without the Company's prior written approval; creating multiple accounts to circumvent rules, caps, or a prior breach.`,
    ``,
    `5. FUNDING IS A DISCRETIONARY PRIVILEGE`,
    `Funding is offered at the Company's discretion and is a privilege, not a right. Passing an evaluation or reaching a profit target does not, by itself, entitle you to be funded, to remain funded, or to receive any Reward. Your funded status and any Reward are conditioned at all times on (a) your compliance with the Rules in force for that Account, (b) successful identity and AML verification, and (c) the conduct standard in Section 6. The Company may also, at any time it deems appropriate and in its sole discretion, elect to transition your Account, or offer to transition your Account, to a live trading account with the Company or an affiliate; any such transition takes effect under a separate live-account agreement, which you must accept before any live trading begins.`,
    ``,
    `6. CONDUCT STANDARD; SUSPENSION OR TERMINATION`,
    `The Company may decline, restrict, suspend, or terminate any Account, and may withhold a Reward, where it determines in good faith that you have engaged in: material or repeated violation of the Rules or any prohibited practice in Section 4; fraud or misrepresentation; harassment, threats, or abusive communications toward staff or other traders; any attempt to coerce, extort, or manipulate the Company into a payout or outcome you are not entitled to; bad-faith payment disputes or chargebacks. Conduct warnings and strikes are recorded against you as the trader, not against a single Account; an open warning applies across all of your Accounts, and a repeat of the warned conduct on any of your Accounts may result in denial of a payout or other action. The Company will act in good faith and retain the record supporting its decision. Nothing in this Section restricts your right to express honest opinions or post truthful reviews; the Company will not penalize you for lawfully and truthfully criticizing it.`,
    ``,
    `7. CHANGES TO THE RULES`,
    `The Company may amend the Rules with at least fourteen (14) days' notice by in-product acceptance and email. Amendments apply prospectively only. Each funded Account stays on its Locked Rules until you affirmatively accept an amendment for that Account.`,
    ``,
    `8. PAYMENT DISPUTES AND CHARGEBACKS`,
    `Initiating a chargeback without first using the Company's support process is a breach. Where the Company has delivered the purchased Account, a chargeback that contradicts that delivery is a bad-faith dispute under Section 6 and may result in termination of all your Accounts and forfeiture of any pending Reward.`,
    ``,
    `9. IDENTITY, PAYOUT ELIGIBILITY, MARKET DATA, AND COMPLIANCE`,
    `No Reward is released until you complete identity verification (KYC: government photo ID plus liveness). Payouts are made only to a bank account or wallet held in your own verified legal name. A valid tax form (W-9 or W-8) must be on file before a payout is released. You and your payouts are screened against sanctions, PEP, and AML lists. Market data is provided through the Company's vendors and their upstream providers (for example, Rithmic, and Volumetrica via dxFeed) under exchange license including CME Group; you must accept the applicable exchange market-data subscriber agreement and accurately self-certify your Non-Professional or Professional status.`,
    ``,
    `10. RISK ACKNOWLEDGMENT`,
    `Trading futures involves substantial risk. This Account is simulated and does not place your own capital at market risk, but the fees you paid are at risk. Past performance is not indicative of future results. You are solely responsible for your trading decisions.`,
    ``,
    `11. LIMITATION OF LIABILITY`,
    `The Company's liability is limited to the fees you paid for this Account, except for fraud, willful misconduct, gross negligence, or any liability that may not be limited under applicable law.`,
    ``,
    `12. GOVERNING LAW; ARBITRATION; DISPUTES`,
    `This Agreement is governed by the laws of the State of Wyoming, except where your state of residence provides non-waivable consumer protections. Disputes are resolved by binding arbitration (AAA Consumer Rules) with a small-claims carve-out; jury-trial and class-action waivers apply; you may opt out within thirty (30) days by email. California residents retain the right to seek public injunctive relief under the UCL, CLRA, or FAL.`,
    ``,
    `13. COORDINATED AND COPIED TRADING ACROSS ACCOUNTS`,
    `You may not, alone or acting in concert with any other person, and whether or not the accounts involved are connected, held under the same identity, or held under different identities, place trades that mirror, copy, or coordinate with trades on any other account - including performing the same or opposite trades in the same or similar time increments, or any activity designed to pool, hedge, or offset risk across accounts - for the purpose of obtaining a Reward or an unfair advantage. Where the Company determines in good faith that an Account's trading is coordinated with, or copied from or to, another account in this manner, the payout for the affected cycle is denied, and the Company may terminate the affected Account(s), withhold or cancel any related pending or future Reward, and treat accumulated simulated profits on the affected Account(s) as forfeited. The rights in this Section are in addition to, and do not limit, any other remedy available to the Company.`,
    ``,
    `14. DUPLICATE OR SHARED PAYOUT METHODS`,
    `Your payout method - including the bank account or wallet, the routing-and-account-number combination it uses, and the email associated with an international (Wise) payout - must belong to you, the verified account holder, and be unique to your Account. The email on your Wise account must match the email on your Pilot account for an international payout to be processed and verified. Where an international (Wise) transfer requires your acceptance before funds are released, you must accept it within forty-eight (48) hours of dispatch; the Company may cancel an unaccepted transfer and recall the funds. A cancelled transfer does not forfeit the Reward - the approved amount remains payable and is re-issued after you contact support and confirm your payment details; repeated cancellations for non-acceptance may require updated or verified payout details before re-issue. Where the same payout method or destination, the same routing-and-account-number combination, or a payout email that does not match your account email, is submitted or used on more than one account, or where a payout method does not belong to the verified account holder, the affected accounts are treated as shared or duplicate accounts (a prohibited practice under Section 4). The payout for the affected cycle is denied until you provide a valid payout method held in your own name and unique to the Account, and the Company may terminate the additional or duplicate account(s), withhold or cancel any related pending or future Reward, and treat accumulated simulated profits as forfeited.`,
    ``,
    `15. RECOVERY OF REWARDS; INDEMNITY`,
    `A Reward is payable, and remains payable, only where all applicable conditions of this Agreement have been met. Where the Company determines in good faith - whether before or after a Reward has been disbursed - that a Reward was obtained through a violation of this Agreement or the Rules, through prohibited conduct, through a chargeback, payment dispute, or reversal on any order or payment associated with the Account or the trader, or through information that was inaccurate, incomplete, or not disclosed at the time of the request, the Company may withhold, cancel, offset against other amounts, or reclaim that Reward and any related Reward. You agree to promptly return any amount subject to recovery under this Section, and to indemnify the Company for the reasonable costs of that recovery, including reasonable attorneys' fees and costs, to the extent permitted by applicable law. The rights in this Section are in addition to, and do not limit, any other remedy available to the Company.`,
    ``,
    `16. ELIGIBILITY, ACCURACY, AND BACKGROUND`,
    `You represent that the information you provide is accurate and complete, and you consent to the Company verifying it, including through identity and background checks to the extent permitted by law. You may be ineligible for an Account or a Reward if you have initiated a chargeback or payment dispute against the Company or a payment processor, used a fraudulent or unauthorized payment method, have been the subject of disciplinary action by a self-regulatory or governmental authority (including the NFA or CFTC), or have outstanding debts to a clearing or financial-services firm. Failure to provide accurate information, or the discovery of any of the foregoing, is a material breach. Where the Company declines to open, or terminates, an Account on any of these grounds, the fees paid are not refundable.`,
    ``,
    `17. INACTIVITY AND ABANDONMENT`,
    `You must place at least one trade within each inactivity window: twenty-five (25) consecutive calendar days for an evaluation Account, and fourteen (14) consecutive calendar days for a funded Account. Activity means a placed trade; logging in or loading a chart does not count. The Company reserves the right to close any Account, and treat it as abandoned, where no trade has been placed within the applicable window. Before closing a funded Account that carries an accrued and unpaid Reward balance, the Company will send notice to the email on file and provide a reasonable opportunity to resume activity or request a payout; an Account that remains inactive after that opportunity may be closed, and any accrued and unpaid Reward balance on it forfeited.`,
    ``,
    `18. RISK MANAGEMENT AND PLATFORM INTEGRITY`,
    `To protect the integrity of the simulated trading environment for all traders, the Company may, at any time and without prior notice, flatten (close) open positions and suspend or restrict trading access on any Account for risk-management, platform-integrity, security, or compliance-review purposes. Action taken under this Section is limited to those purposes and does not, by itself, indicate a violation by you; where no violation is found, trading access is restored.`,
    ``,
    `19. NATURE OF THE SIMULATED CAPITAL; NO OWNERSHIP`,
    `The account balance, buying power, and any capital, funds, or profit figures shown in your Account are simulated and exist only as part of the Services the Company provides to evaluate and reward trading performance. They have no monetary or cash value, are not real money or securities, and are not held, deposited, or owned on your behalf. You acknowledge and agree that you have no right, title, ownership, or beneficial interest in any such simulated capital, balance, or profit, and that no simulated figure creates any debt, obligation, or entitlement to payment except a Reward that becomes due strictly under this Agreement. The Company may adjust, reset, suspend, or remove simulated capital or balances, and may close or liquidate any simulated position, at any time, for any reason or no reason, without prior notice; any such action affects only simulated values and does not deprive you of money or property.`,
    ``,
    `20. ENTIRE AGREEMENT; SUPERSESSION`,
    `This Agreement, together with the documents it incorporates by reference and the Company's Terms of Service, is the entire agreement between you and the Company with respect to this Account. Upon your acceptance, it supersedes and replaces in their entirety any and all prior or contemporaneous agreements, trader agreements, account agreements, rule sets, or understandings, whether written or oral, that previously governed this Account, including any prior version of this Agreement and any "locked", grandfathered, or generation-specific rules previously applicable to the Account. Where this Agreement conflicts with any prior agreement or rule set for the Account, this Agreement controls, and your acceptance is your affirmative acceptance, for purposes of Section 7, of its terms as the current and controlling rules for the Account.`,
    ``,
    `21. ELECTRONIC SIGNATURE AND ACKNOWLEDGMENT`,
    `By typing your full legal name and submitting, you adopt that name as your electronic signature and you certify that: you are the account holder named on this Account and are at least 18 years of age; you have read and understood this Agreement and accept the Locked Rules for this ${r.sizeLabel} Account as in force today; you understand power-ups are non-refundable and never waive the anti-manipulation rules in Section 4; your acceptance, together with your IP address, device, and timestamp, is recorded and establishes the rule set and the binding agreement for this Account. If this Account is an evaluation that upgrades in place into a funded account, your signature here also binds that funded account under its then-current Locked Rules, which mirror the funded payout, profit-split, and conduct terms set out above; you will not be asked to sign again upon that upgrade. This Agreement is legally binding.`,
  ].join('\n')
}

export function normalizeName(s: string): string {
  return (s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function lev(a: string, b: string): number {
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)])
  for (let j = 0; j <= b.length; j++) d[0][j] = j
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    }
  }
  return d[a.length][b.length]
}

function tokMatch(t: string, ref: string): boolean {
  if (t === ref) return true

  if ((t.length === 1 || ref.length === 1) && t[0] === ref[0]) return true

  return Math.min(t.length, ref.length) >= 4 && lev(t, ref) <= 1
}

export function signatureMatchesHolder(typed: string, holder: string): boolean {
  const t = normalizeName(typed).split(' ').filter(Boolean)
  const a = normalizeName(holder).split(' ').filter(Boolean)

  if (t.length < 2 || a.length < 1) return false
  const first = a[0]
  const last = a[a.length - 1]
  const hasFirst = t.some((x) => tokMatch(x, first))
  const hasLast = t.some((x) => tokMatch(x, last))

  return hasFirst && hasLast
}
