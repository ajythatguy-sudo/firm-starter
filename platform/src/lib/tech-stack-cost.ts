export type TechStackCategory = 'infra' | 'payments' | 'email' | 'support' | 'marketing' | 'other'

export interface TechStackLine {
  vendor: string
  category: TechStackCategory
  amountUsd: number
  note: string
}

export const TECH_STACK_FIXED_LINES: TechStackLine[] = [
  {
    vendor: 'Hosting and database',
    category: 'infra',
    amountUsd: Number(process.env.BUDGET_HOSTING_MONTHLY_USD || 0),
    note: 'Monthly planning input. Set BUDGET_HOSTING_MONTHLY_USD for this deployment.',
  },
  {
    vendor: 'Bot hosting',
    category: 'infra',
    amountUsd: Number(process.env.BUDGET_BOT_MONTHLY_USD || 0),
    note: 'Monthly planning input. Set BUDGET_BOT_MONTHLY_USD for this deployment.',
  },
  {
    vendor: 'DNS and WAF',
    category: 'infra',
    amountUsd: Number(process.env.BUDGET_DNS_MONTHLY_USD || 0),
    note: 'Monthly planning input. Set BUDGET_DNS_MONTHLY_USD for this deployment.',
  },
  {
    vendor: 'Transactional email',
    category: 'email',
    amountUsd: Number(process.env.BUDGET_EMAIL_MONTHLY_USD || 0),
    note: 'Monthly planning input. Set BUDGET_EMAIL_MONTHLY_USD for this deployment.',
  },
  {
    vendor: 'Workspace',
    category: 'email',
    amountUsd: Number(process.env.BUDGET_WORKSPACE_MONTHLY_USD || 0),
    note: 'Monthly planning input. Set BUDGET_WORKSPACE_MONTHLY_USD for this deployment.',
  },
  {
    vendor: 'Payment gateway',
    category: 'payments',
    amountUsd: Number(process.env.BUDGET_GATEWAY_MONTHLY_USD || 0),
    note: 'Monthly planning input. Set BUDGET_GATEWAY_MONTHLY_USD for this deployment.',
  },
  {
    vendor: 'Processor retainers',
    category: 'payments',
    amountUsd: Number(process.env.BUDGET_PROCESSING_MONTHLY_USD || 0),
    note: 'Monthly planning input. Set BUDGET_PROCESSING_MONTHLY_USD for this deployment.',
  },
  {
    vendor: 'Community moderation',
    category: 'support',
    amountUsd: Number(process.env.BUDGET_COMMUNITY_MONTHLY_USD || 0),
    note: 'Monthly planning input. Set BUDGET_COMMUNITY_MONTHLY_USD for this deployment.',
  },
  {
    vendor: 'Customer support',
    category: 'support',
    amountUsd: Number(process.env.BUDGET_SUPPORT_MONTHLY_USD || 0),
    note: 'Monthly planning input. Set BUDGET_SUPPORT_MONTHLY_USD for this deployment.',
  },
  {
    vendor: 'Display advertising budget',
    category: 'marketing',
    amountUsd: Number(process.env.BUDGET_DISPLAY_ADS_MONTHLY_USD || 0),
    note: 'Monthly planning input. Set BUDGET_DISPLAY_ADS_MONTHLY_USD for this deployment.',
  },
  {
    vendor: 'Search advertising budget',
    category: 'marketing',
    amountUsd: Number(process.env.BUDGET_SEARCH_ADS_MONTHLY_USD || 0),
    note: 'Monthly planning input. Set BUDGET_SEARCH_ADS_MONTHLY_USD for this deployment.',
  },
]

export function getTechStackFixedMonthlyUsd(): number {
  return TECH_STACK_FIXED_LINES
    .filter(l => l.category !== 'marketing')
    .reduce((sum, l) => sum + l.amountUsd, 0)
}

export function getMarketingBudgetMonthlyUsd(): number {
  return TECH_STACK_FIXED_LINES
    .filter(l => l.category === 'marketing')
    .reduce((sum, l) => sum + l.amountUsd, 0)
}

export function getTechStackAccruedUsd(daysElapsed: number, daysInCycle: number): number {
  const monthly = getTechStackFixedMonthlyUsd()
  if (daysInCycle <= 0) return monthly
  const ratio = Math.max(0, Math.min(1, daysElapsed / daysInCycle))
  return Math.round(monthly * ratio * 100) / 100
}
