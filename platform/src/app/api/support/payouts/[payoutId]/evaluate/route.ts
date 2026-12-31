import { NextRequest } from 'next/server'
import { requireSupportAccess, supportJson } from '@/lib/support-auth'
import { logSupportAudit } from '@/lib/support-audit'
import { requeuePayoutAiEval } from '@/lib/db'
import {
  toSupportEvalReportDto, toSupportEvalMetaDto, redactSupportFreeText,
} from '@/lib/support-dto'
import { rateLimit } from '@/lib/rate-limit'

export const dynamic = 'force-dynamic'

export const maxDuration = 300

const SUPPORT_EVAL_RATE_LIMIT = {
  maxRequests: 15,
  windowMs: 15 * 60 * 1000,
  message: 'Too many compliance evaluations. Try again in 15 minutes.',
}

export async function POST(
  request: NextRequest,
  { params }: { params: { payoutId: string } },
) {
  const gate = await requireSupportAccess(request)
  if ('response' in gate) return gate.response
  const { user, role } = gate.actor

  const rl = await rateLimit(request, SUPPORT_EVAL_RATE_LIMIT, user.id)
  if (rl) return rl

  const payoutId = String(params.payoutId ?? '').trim()
  if (!payoutId) {
    return supportJson({ error: 'Missing payout id' }, { status: 400 })
  }

  if (!process.env.CRON_SECRET) {
    return supportJson(
      { error: 'Evaluator hand-off not configured on this deployment' },
      { status: 503 },
    )
  }

  const audit = async (result: 'success' | 'failure', detail: string) =>
    logSupportAudit({
      actorUserId: user.id,
      actorEmail: user.email,
      actorRole: role,
      action: 'support.payout_eval_run',
      result,
      ...(result === 'failure' ? { failureReason: detail } : { detail }),
    })

  try {
    const origin = process.env.NEXT_PUBLIC_APP_URL || 'https://www.example.com'
    const res = await fetch(
      `${origin}/api/admin/payouts/evaluate/${encodeURIComponent(payoutId)}?persist=1&caller=support-portal`,
      {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${process.env.CRON_SECRET}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({}),

        signal: AbortSignal.timeout(250_000),
      },
    )
    const data = await res.json().catch(() => ({} as any))

    if (!res.ok) {

      const passthrough = [404, 409, 422, 503]
      const status = passthrough.includes(res.status) ? res.status : 502
      const message = passthrough.includes(res.status)
        ? (redactSupportFreeText(data?.error) || 'Compliance evaluation failed')
        : 'Compliance evaluation failed'
      await audit('failure', `payout=${payoutId} http=${res.status} ${String(data?.error ?? '').slice(0, 200)}`)
      return supportJson({ error: message }, { status })
    }

    const report = toSupportEvalReportDto(data?.report)
    const meta = toSupportEvalMetaDto(data?.meta)

    const requeue = await requeuePayoutAiEval(payoutId, {
      allowPersistOnlyDiagnostic: true,
    })
    if (!requeue.requeued) {
      await audit(
        'failure',
        `payout=${payoutId} diagnostic_decision=${report.decision} automatic_requeue=${requeue.reason}`,
      )
      const status = requeue.reason === 'not_found' ? 404 : 409
      return supportJson(
        {
          error: 'The diagnostic completed, but automatic adjudication could not be queued because the payout changed concurrently. Refresh and retry.',
          automaticAdjudicationQueued: false,
        },
        { status },
      )
    }

    await audit(
      'success',
      `payout=${payoutId} diagnostic_decision=${report.decision} gen=${meta.evalGeneration ?? '?'} automatic_adjudication=queued`,
    )
    return supportJson({
      ok: true,
      payoutId,
      report,
      meta,
      diagnosticOnly: true,
      automaticAdjudicationQueued: true,
    })
  } catch (error: any) {
    const timedOut = error?.name === 'TimeoutError' || error?.name === 'AbortError'
    console.error('[SupportPayoutEval] failed:', error?.message || error)
    await audit('failure', `payout=${payoutId} ${timedOut ? 'timeout' : (error?.message || 'unknown_error')}`)
    return supportJson(
      {
        error: timedOut
          ? 'The evaluation is taking longer than the request window. It may still complete — refresh the payout list in a minute to see the stored result.'
          : 'Compliance evaluation failed',
      },
      { status: timedOut ? 504 : 500 },
    )
  }
}
