import { NextRequest, NextResponse } from 'next/server'
import { verifyCronAuth } from '@/lib/cron-auth'
import { ensureSchema } from '@/lib/db'
import { runSecurityAudit } from '@/lib/security-audit'
import { sendSecurityAuditEmail } from '@/lib/email'
import { logClaudeEvent } from '@/lib/claude-events'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const SECURITY_AUDIT_RECIPIENT =
  process.env.SECURITY_AUDIT_EMAIL_TO
  || process.env.SUPPORT_EMAIL
  || 'support@example.com'

export async function GET(request: NextRequest) {
  if (!verifyCronAuth(request)) {
    return NextResponse.json({ ok: false, error: 'unauthorized' }, { status: 401 })
  }

  try {
    await ensureSchema()
    const report = await runSecurityAudit()

    for (const f of report.findings) {
      if (f.severity !== 'critical') continue
      await logClaudeEvent({
        type: 'admin_dm_posted',
        surface: 'security_audit',
        data: {
          findingId: f.id,
          title: f.title,
          category: f.category,
          count: f.count ?? null,
          detail: f.detail.slice(0, 500),
        },
      }).catch(() => {   })
    }

    try {
      await sendSecurityAuditEmail({
        to: SECURITY_AUDIT_RECIPIENT,
        report,
      })
    } catch (emailErr: any) {
      console.error("[daily-security-audit] email send failed [daily-security-audit/route.ts:46]")
    }

    return NextResponse.json({
      ok: true,
      summary: report.summary,
      findingsCount: report.findings.length,
      failedChecks: report.meta.failed_checks.length,
      emailedTo: SECURITY_AUDIT_RECIPIENT,
    })
  } catch (err: any) {
    console.error('[daily-security-audit] fatal:', err)

    return NextResponse.json({ ok: false, error: err?.message ?? 'audit failed' })
  }
}
