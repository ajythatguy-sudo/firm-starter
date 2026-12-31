import { sql } from '@vercel/postgres'
import { DEAD_FUNDED_STATUSES } from '@/lib/accountRules'
import { validatePayoutApprovalRecord } from '@/lib/payout-verdict-binding'
import { PAYOUT_EVALUATOR_REVISION } from '@/lib/payout-evaluator-revision'

const DISCORD_API = 'https://discord.com/api/v10'

function getRoleConfig() {
  return {
    community: process.env.DISCORD_ROLE_COMMUNITY || '',
    evaluator: process.env.DISCORD_ROLE_EVALUATOR || '',
    fundedTrader: process.env.DISCORD_ROLE_FUNDED_TRADER || '',
    payoutClub: process.env.DISCORD_ROLE_PAYOUT_CLUB || '',
    affiliate: process.env.DISCORD_ROLE_AFFILIATE || '',
  }
}

function getGuildId() {
  return process.env.DISCORD_GUILD_ID || ''
}

function getBotToken() {
  return process.env.DISCORD_BOT_TOKEN || ''
}

function getTradingRoles() {
  const roles = getRoleConfig()
  return [roles.community, roles.evaluator, roles.fundedTrader]
}

async function discordRequest(endpoint: string, options: RequestInit = {}) {
  const token = getBotToken()
  if (!token) {
    console.error('[Discord] DISCORD_BOT_TOKEN not configured')
    return null
  }

  const url = `${DISCORD_API}${endpoint}`
  const res = await fetch(url, {
    ...options,
    headers: {
      'Authorization': `Bot ${token}`,
      'Content-Type': 'application/json',
      ...options.headers,
    },
  })

  if (!res.ok) {
    const text = await res.text()
    console.error(`[Discord] API error ${res.status}: ${text}`)
    return null
  }

  if (res.status === 204) return { success: true }

  return res.json()
}

export async function addRole(discordUserId: string, roleId: string): Promise<boolean> {
  const guildId = getGuildId()
  if (!guildId || !discordUserId || !roleId) return false

  const result = await discordRequest(
    `/guilds/${guildId}/members/${discordUserId}/roles/${roleId}`,
    { method: 'PUT' }
  )
  return result !== null
}

export async function removeRole(discordUserId: string, roleId: string): Promise<boolean> {
  const guildId = getGuildId()
  if (!guildId || !discordUserId || !roleId) return false

  const result = await discordRequest(
    `/guilds/${guildId}/members/${discordUserId}/roles/${roleId}`,
    { method: 'DELETE' }
  )
  return result !== null
}

export async function getMemberRoles(discordUserId: string): Promise<string[]> {
  const guildId = getGuildId()
  if (!guildId || !discordUserId) return []

  const member = await discordRequest(`/guilds/${guildId}/members/${discordUserId}`)
  return member?.roles || []
}

export async function syncDiscordRole(
  discordUserId: string,
  accountStatus: string,
  extras?: { isPayout?: boolean; isAffiliate?: boolean }
): Promise<{ success: boolean; role?: string; error?: string }> {
  if (!discordUserId) {
    return { success: false, error: 'No Discord user ID' }
  }

  const roles = getRoleConfig()
  const guildId = getGuildId()
  const token = getBotToken()

  if (!guildId || !token) {
    return { success: false, error: 'Discord not configured' }
  }

  let targetRole: string
  let roleName: string

  switch (accountStatus) {
    case 'active':
      targetRole = roles.evaluator
      roleName = 'Evaluator'
      break
    case 'passed':
    case 'upgraded':
      targetRole = roles.fundedTrader
      roleName = 'Funded Trader'
      break
    case 'failed':
      targetRole = roles.evaluator
      roleName = 'Evaluator'
      break
    case 'disabled':
    case 'initialized':
      targetRole = roles.community
      roleName = 'Community'
      break
    default:
      targetRole = roles.community
      roleName = 'Community'
  }

  try {

    const tradingRoles = getTradingRoles()
    for (const role of tradingRoles) {
      if (role && role !== targetRole) {
        if (!await removeRole(discordUserId, role)) {
          throw new Error(`Discord refused trading-role removal (${role})`)
        }
      }
    }

    if (targetRole) {
      if (!await addRole(discordUserId, targetRole)) {
        throw new Error(`Discord refused trading-role grant (${targetRole})`)
      }
    }

    if (roles.payoutClub) {
      const ok = extras?.isPayout
        ? await addRole(discordUserId, roles.payoutClub)
        : await removeRole(discordUserId, roles.payoutClub)
      if (!ok) throw new Error('Discord refused Payout Club reconciliation')
    }
    if (roles.affiliate) {
      const ok = extras?.isAffiliate
        ? await addRole(discordUserId, roles.affiliate)
        : await removeRole(discordUserId, roles.affiliate)
      if (!ok) throw new Error('Discord refused Affiliate role reconciliation')
    }

    console.log(`[Discord] Synced user ${discordUserId} to role: ${roleName}`)
    return { success: true, role: roleName }
  } catch (error: any) {
    console.error(`[Discord] Failed to sync role for ${discordUserId}:`, error?.message)
    return { success: false, error: error?.message || String(error) }
  }
}

export async function syncDiscordRoleForUser(
  userId: string
): Promise<{ success: boolean; role?: string; error?: string }> {
  try {
    if (!userId || !isDiscordConfigured()) {
      return { success: false, error: 'No user id or Discord not configured' }
    }

    const userRes = await sql.query(
      'SELECT discord_id, is_affiliate FROM users WHERE id = $1',
      [userId]
    )
    const discordId = userRes.rows[0]?.discord_id
    if (!discordId) return { success: false, error: 'User has no linked Discord account' }
    const isAffiliate = userRes.rows[0]?.is_affiliate || false

    const dead = Array.from(DEAD_FUNDED_STATUSES)
    const deadPlaceholders = dead.map((_, i) => `$${i + 2}`).join(', ')
    const standRes = await sql.query(
      `SELECT
         bool_or(account_type = 'funded' AND status NOT IN (${deadPlaceholders})) AS has_funded,
         bool_or(status = 'passed') AS has_passed,
         bool_or(status = 'active') AS has_active,
         bool_or(status = 'failed') AS has_failed
       FROM accounts WHERE user_id = $1`,
      [userId, ...dead]
    )
    const s = standRes.rows[0] || {}
    const standing = (s.has_funded || s.has_passed) ? 'upgraded'
      : s.has_active ? 'active'
      : s.has_failed ? 'failed'
      : 'disabled'

    const payRes = await sql.query(
      `SELECT id, user_id, account_id, created_at, amount,
              payment_method, payment_details, tos_ack_version, tos_ack_sha256,
              tos_ack_snapshot,
              provider,
              trade_data_snapshot, status, ai_eval_status, ai_eval_decision,
              ai_eval_reason_code, ai_eval_generation, ai_eval_evidence
         FROM payout_requests
        WHERE user_id = $1
          AND status IN ('approved', 'paid')`,
      [userId],
    )
    const isPayout = payRes.rows.some((row: any) =>
      validatePayoutApprovalRecord({
        payout: {
          id: row.id,
          userId: row.user_id,
          accountId: row.account_id,
          createdAt: row.created_at,
          amount: Number(row.amount),
          paymentMethod: row.payment_method,
          paymentDetails: row.payment_details,
          tosAckVersion: row.tos_ack_version,
          tosAckSha256: row.tos_ack_sha256,
          tosAckSnapshot: row.tos_ack_snapshot,
          provider: row.provider,
          tradeDataSnapshot: row.trade_data_snapshot,
          status: row.status,
          aiEvalStatus: row.ai_eval_status,
          aiEvalDecision: row.ai_eval_decision,
          aiEvalReasonCode: row.ai_eval_reason_code,
          aiEvalGeneration: row.ai_eval_generation,
          aiEvalEvidence: row.ai_eval_evidence,
        },
        expectedEvaluatorRevision: PAYOUT_EVALUATOR_REVISION,
        allowedStatuses: ['approved', 'paid'],
      }).ok,
    )

    return await syncDiscordRole(discordId, standing, { isPayout, isAffiliate })
  } catch (error: any) {
    console.error(`[Discord] syncDiscordRoleForUser failed for ${userId}:`, error?.message)
    return { success: false, error: error?.message || String(error) }
  }
}

export async function assignCommunityRole(discordUserId: string): Promise<boolean> {
  const roles = getRoleConfig()
  if (!roles.community) return false
  return addRole(discordUserId, roles.community)
}

export async function sendDM(discordUserId: string, message: string): Promise<boolean> {

  const channel = await discordRequest('/users/@me/channels', {
    method: 'POST',
    body: JSON.stringify({ recipient_id: discordUserId }),
  })

  if (!channel?.id) return false

  const result = await discordRequest(`/channels/${channel.id}/messages`, {
    method: 'POST',
    body: JSON.stringify({ content: message }),
  })

  return result !== null
}

export function isDiscordConfigured(): boolean {
  return !!(getBotToken() && getGuildId())
}
