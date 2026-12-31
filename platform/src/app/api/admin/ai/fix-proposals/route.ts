import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { verifyToken } from '@/lib/auth'
import { getUserById } from '@/lib/db'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const token = request.cookies.get('token')?.value
  if (!token) return NextResponse.json({ error: 'not authenticated' }, { status: 401 })
  const payload = verifyToken(token)
  if (!payload) return NextResponse.json({ error: 'invalid token' }, { status: 401 })
  const user = await getUserById(payload.userId)
  if (!user?.isAdmin) return NextResponse.json({ error: 'not authorized' }, { status: 403 })

  const { searchParams } = new URL(request.url)
  const status = searchParams.get('status')
  const limit = Math.min(200, Math.max(1, parseInt(searchParams.get('limit') || '100')))

  const conds: string[] = []
  const params: unknown[] = []
  if (status && status !== 'all') {
    conds.push(`p.status = $${params.length + 1}`)
    params.push(status)
  }
  params.push(limit)

  try {
    const { rows } = await sql.query(
      `SELECT
         p.id, p.error_report_id, p.iteration, p.pr_number, p.pr_url,
         p.branch_name, p.target_file, p.risk_level, p.cost_usd,
         p.status, p.expires_at, p.dm_sent_at, p.approved_at, p.deployed_at,
         p.vercel_deployment_url, p.created_at,
         p.discord_dm_channel_id, p.discord_dm_message_id,
         p.previous_failure_reason,
         COALESCE(p.approvers, '[]'::jsonb) AS approvers,
         COALESCE(p.approvals_received, 0) AS approvals_received,
         SUBSTRING(p.diff, 1, 8000) AS diff_preview,
         LENGTH(p.diff) AS diff_full_length,
         e.error_class, e.message AS error_message, e.file_path AS error_file_path,
         e.signature
       FROM error_fix_proposals p
       LEFT JOIN error_reports e ON e.id = p.error_report_id
       ${conds.length ? 'WHERE ' + conds.join(' AND ') : ''}
       ORDER BY p.created_at DESC
       LIMIT $${params.length}`,
      params,
    )
    return NextResponse.json({
      proposals: rows.map((r: any) => ({
        id: Number(r.id),
        errorReportId: r.error_report_id,
        iteration: r.iteration,
        prNumber: r.pr_number,
        prUrl: r.pr_url,
        branchName: r.branch_name,
        targetFile: r.target_file,
        riskLevel: r.risk_level,
        costUsd: r.cost_usd ? Number(r.cost_usd) : 0,
        status: r.status,
        expiresAt: r.expires_at?.toISOString?.() ?? null,
        dmSentAt: r.dm_sent_at?.toISOString?.() ?? null,
        approvedAt: r.approved_at?.toISOString?.() ?? null,
        deployedAt: r.deployed_at?.toISOString?.() ?? null,
        vercelDeploymentUrl: r.vercel_deployment_url,
        createdAt: r.created_at?.toISOString?.() ?? String(r.created_at),
        discordDmChannelId: r.discord_dm_channel_id,
        discordDmMessageId: r.discord_dm_message_id,
        previousFailureReason: r.previous_failure_reason,
        approvers: r.approvers,
        approvalsReceived: r.approvals_received,
        diffPreview: r.diff_preview,
        diffFullLength: r.diff_full_length,
        error: r.error_class
          ? {
              class: r.error_class,
              message: r.error_message,
              filePath: r.error_file_path,
              signature: r.signature,
            }
          : null,
      })),
    })
  } catch (err: any) {
    console.error('[ai/fix-proposals] failed:', err?.message)
    return NextResponse.json({ proposals: [], error: err?.message })
  }
}
