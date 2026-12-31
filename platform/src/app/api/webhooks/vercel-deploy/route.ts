import { NextRequest, NextResponse } from 'next/server'
import crypto from 'crypto'
import { sql } from '@vercel/postgres'
import { logClaudeEvent } from '@/lib/claude-events'
import { fanOutVerifyLoop } from '@/lib/verify-loop'
import { maybeEmailFixDeployed } from '@/lib/error-alert'

export const dynamic = 'force-dynamic'

const VERCEL_DEPLOY_WEBHOOK_SECRET = process.env.VERCEL_DEPLOY_WEBHOOK_SECRET

const RE_CLAUDE_BRANCH = /^claude\/fix-([a-f0-9]+)-i(\d+)$/

export async function POST(request: NextRequest) {
  const rawBody = await request.text()

  if (!VERCEL_DEPLOY_WEBHOOK_SECRET) {
    console.error('[vercel-deploy] VERCEL_DEPLOY_WEBHOOK_SECRET not set — accepting anyway in dev mode')
    return NextResponse.json({ ok: true, skipped: 'unconfigured' })
  }

  const sigHeader = request.headers.get('x-vercel-signature') ?? ''
  if (!verifySignature(rawBody, sigHeader, VERCEL_DEPLOY_WEBHOOK_SECRET)) {
    console.error('[vercel-deploy] invalid signature')
    return NextResponse.json({ ok: true, skipped: 'unauthorized' })
  }

  let body: any
  try {
    body = JSON.parse(rawBody)
  } catch {
    return NextResponse.json({ ok: true, skipped: 'unparseable' })
  }

  const deployment = body?.payload?.deployment ?? body?.deployment ?? body
  const branch: string =
    deployment?.meta?.githubCommitRef
    ?? deployment?.gitSource?.ref
    ?? deployment?.target?.gitSource?.ref
    ?? ''

  const m = branch.match(RE_CLAUDE_BRANCH)
  if (!m) {
    return NextResponse.json({ ok: true, skipped: `non-claude branch: ${branch}` })
  }

  const target: string = deployment?.target ?? body?.payload?.target ?? ''

  if (target !== 'production' && target !== '') {
    return NextResponse.json({ ok: true, skipped: `non-production deploy: ${target}` })
  }

  const deploymentUrl: string = deployment?.url ? `https://${deployment.url}` : ''

  try {
    const { rows } = await sql.query(
      `SELECT p.id, p.error_report_id, p.pr_number, p.pr_url, p.status,
              p.risk_level, p.iteration,
              e.error_class, e.file_path
         FROM error_fix_proposals p
         LEFT JOIN error_reports e ON e.id = p.error_report_id
        WHERE p.branch_name = $1`,
      [branch],
    )
    if (rows.length === 0) {
      return NextResponse.json({ ok: true, skipped: `no proposal matching branch ${branch}` })
    }
    const proposal = rows[0]
    if (proposal.status === 'deployed') {

      return NextResponse.json({ ok: true, alreadyDeployed: true })
    }

    await sql.query(
      `UPDATE error_fix_proposals
         SET status = 'deployed', deployed_at = NOW(), vercel_deployment_url = $1
       WHERE id = $2`,
      [deploymentUrl, proposal.id],
    )

    await logClaudeEvent({
      type: 'deploy_succeeded',
      surface: 'logdrain',
      proposalId: proposal.id,
      errorReportId: proposal.error_report_id,
      data: { branch, deploymentUrl, prNumber: proposal.pr_number },
    })

    await fanOutVerifyLoop({
      proposalId: proposal.id,
      errorReportId: proposal.error_report_id,
      deploymentUrl,
    }).catch((err: any) => {
      console.error('[vercel-deploy] verify-loop fan-out failed:', err?.message)
    })

    void maybeEmailFixDeployed({
      proposalId: proposal.id,
      prNumber: proposal.pr_number,
      prUrl: proposal.pr_url,
      errorClass: proposal.error_class,
      filePath: proposal.file_path,
      riskLevel: String(proposal.risk_level || 'LOW'),
      vercelDeploymentUrl: deploymentUrl || null,
      iteration: Number(proposal.iteration) || 1,
    })

    return NextResponse.json({ ok: true, proposalId: proposal.id, branch })
  } catch (err: any) {
    console.error('[vercel-deploy] handler error:', err?.message)
    return NextResponse.json({ ok: true, error: err?.message })
  }
}

export async function GET() {
  return NextResponse.json({
    endpoint: '/api/webhooks/vercel-deploy',
    method: 'POST',
    expectedSignatureHeader: 'x-vercel-signature: <hmac-sha1-hex>',
    configured: !!VERCEL_DEPLOY_WEBHOOK_SECRET,
  })
}

function verifySignature(rawBody: string, header: string, secret: string): boolean {
  if (!header) return false
  const expected = crypto.createHmac('sha1', secret).update(rawBody).digest('hex')

  const provided = header.replace(/^sha1=/i, '').trim()
  const a = Buffer.from(expected)
  const b = Buffer.from(provided)
  if (a.length !== b.length) return false
  return crypto.timingSafeEqual(a, b)
}
