import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { verifyToken } from '@/lib/auth'
import { getUserByEmail, getUserById, getAccountsByUserId } from '@/lib/db'

export const dynamic = 'force-dynamic'

interface TimelineEvent {
  ts: string
  kind: string
  summary: string
  details: Record<string, unknown>
}

export async function GET(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })

    const { searchParams } = new URL(request.url)
    const email = searchParams.get('email')?.trim().toLowerCase()
    const userId = searchParams.get('userId')?.trim()
    const sinceParam = searchParams.get('since')
    const untilParam = searchParams.get('until')

    if (!email && !userId) {
      return NextResponse.json({ error: 'email or userId query param required' }, { status: 400 })
    }

    const user = email ? await getUserByEmail(email) : await getUserById(userId!)
    if (!user) return NextResponse.json({ error: 'User not found' }, { status: 404 })

    const since = sinceParam ? new Date(sinceParam) : new Date(Date.now() - 7 * 24 * 3600 * 1000)
    const until = untilParam ? new Date(untilParam) : new Date()

    const localAccounts = await getAccountsByUserId(user.id)
    const accountIds = localAccounts.map(a => a.id)
    const volAccountIds = localAccounts.map(a => a.volumetricaAccountId).filter(v => v && v !== 'pending')

    const events: TimelineEvent[] = []

    for (const acc of localAccounts) {
      events.push({
        ts: acc.createdAt,
        kind: 'account_created',
        summary: `${acc.accountType} ${acc.accountSize >= 150000 ? '$150K' : acc.accountSize >= 100000 ? '$100K' : acc.accountSize >= 50000 ? '$50K' : '$25K'} created · status=${acc.status} · vol=${acc.volumetricaAccountId}`,
        details: {
          accountId: acc.id,
          accountType: acc.accountType,
          accountSize: acc.accountSize,
          status: acc.status,
          volumetricaAccountId: acc.volumetricaAccountId,
          billingStyle: acc.billingStyle,
          fundedEvalAccountId: (acc as any).fundedEvalAccountId,
          provisioningStatus: (acc as any).provisioningStatus,
        },
      })
    }

    if (accountIds.length > 0) {
      const placeholders = accountIds.map((_, i) => `$${i + 1}`).join(',')
      try {
        const { rows } = await sql.query(
          `SELECT id, account_id, amount, status, created_at, reviewed_at, paid_at, updated_at, admin_notes
           FROM payout_requests
           WHERE account_id IN (${placeholders})
           ORDER BY created_at DESC`,
          accountIds,
        )
        for (const r of rows) {
          events.push({
            ts: r.created_at?.toISOString?.() ?? String(r.created_at),
            kind: 'payout_requested',
            summary: `Payout #${r.id} requested · $${r.amount} · status=${r.status}`,
            details: {
              payoutId: r.id,
              accountId: r.account_id,
              amount: Number(r.amount),
              status: r.status,
              adminNotes: r.admin_notes,
            },
          })
          if (r.reviewed_at) {
            events.push({
              ts: r.reviewed_at.toISOString?.() ?? String(r.reviewed_at),
              kind: 'payout_reviewed',
              summary: `Payout #${r.id} reviewed · status=${r.status}`,
              details: { payoutId: r.id, status: r.status, adminNotes: r.admin_notes },
            })
          }
          if (r.paid_at) {
            events.push({
              ts: r.paid_at.toISOString?.() ?? String(r.paid_at),
              kind: 'payout_paid',
              summary: `Payout #${r.id} paid · $${r.amount}`,
              details: { payoutId: r.id, amount: Number(r.amount) },
            })
          }
        }
      } catch (err: any) {
        console.error('[timeline] payout_requests query failed:', err?.message)
      }
    }

    if (accountIds.length > 0) {
      const placeholders = accountIds.map((_, i) => `$${i + 1}`).join(',')
      try {
        const { rows } = await sql.query(
          `SELECT id, account_id, task_type, status, attempts, created_at,
                  started_at, completed_at, last_error, payload
           FROM provisioning_queue
           WHERE account_id IN (${placeholders})
              OR (user_id = $${accountIds.length + 1})
           ORDER BY created_at DESC`,
          [...accountIds, user.id],
        )
        for (const r of rows) {
          events.push({
            ts: r.created_at?.toISOString?.() ?? String(r.created_at),
            kind: 'provisioning_enqueued',
            summary: `${r.task_type} enqueued · acc=${r.account_id} · status=${r.status}`,
            details: {
              queueId: r.id,
              accountId: r.account_id,
              taskType: r.task_type,
              status: r.status,
              attempts: r.attempts,
              lastError: r.last_error,
            },
          })
          if (r.completed_at && r.status === 'completed') {
            events.push({
              ts: r.completed_at.toISOString?.() ?? String(r.completed_at),
              kind: 'provisioning_completed',
              summary: `${r.task_type} completed · acc=${r.account_id}`,
              details: { queueId: r.id, taskType: r.task_type },
            })
          }
        }
      } catch (err: any) {
        console.error('[timeline] provisioning_queue query failed:', err?.message)
      }
    }

    const webhookEntityIds = [...accountIds, ...volAccountIds].filter(Boolean)
    if (webhookEntityIds.length > 0) {
      const placeholders = webhookEntityIds.map((_, i) => `$${i + 1}`).join(',')
      try {
        const { rows } = await sql.query(
          `SELECT id, source, category, event, entity_id, status_before, status_after,
                  processed, error_message, created_at
           FROM webhook_logs
           WHERE entity_id IN (${placeholders})
             AND created_at >= $${webhookEntityIds.length + 1}
             AND created_at <= $${webhookEntityIds.length + 2}
           ORDER BY created_at DESC
           LIMIT 200`,
          [...webhookEntityIds, since, until],
        )
        for (const r of rows) {
          events.push({
            ts: r.created_at?.toISOString?.() ?? String(r.created_at),
            kind: `webhook_${r.source}`,
            summary: `${r.source} webhook · cat=${r.category}/evt=${r.event} · ${r.status_before ?? '∅'} → ${r.status_after ?? '∅'} · ${r.processed ? 'processed' : 'failed'}`,
            details: {
              source: r.source,
              category: r.category,
              event: r.event,
              entityId: r.entity_id,
              statusBefore: r.status_before,
              statusAfter: r.status_after,
              processed: r.processed,
              errorMessage: r.error_message,
            },
          })
        }
      } catch (err: any) {
        console.error('[timeline] webhook_logs query failed:', err?.message)
      }
    }

    try {
      const { rows } = await sql.query(
        `SELECT id, event_type, surface, discord_user_id, bug_report_id,
                error_report_id, proposal_id, model, cost_cents, data, created_at
         FROM claude_events
         WHERE user_id = $1
           AND created_at >= $2
           AND created_at <= $3
         ORDER BY created_at DESC
         LIMIT 200`,
        [user.id, since, until],
      )
      for (const r of rows) {
        events.push({
          ts: r.created_at?.toISOString?.() ?? String(r.created_at),
          kind: `claude_${r.event_type}`,
          summary: `${r.event_type} · surface=${r.surface}`,
          details: {
            id: Number(r.id),
            eventType: r.event_type,
            surface: r.surface,
            discordUserId: r.discord_user_id,
            bugReportId: r.bug_report_id,
            errorReportId: r.error_report_id,
            proposalId: r.proposal_id,
            model: r.model,
            costCents: r.cost_cents,
            payload: r.data,
          },
        })
      }
    } catch (err: any) {

    }

    for (const acc of localAccounts) {
      const updatedAt = (acc as any).updatedAt
      if (updatedAt && updatedAt !== acc.createdAt) {
        events.push({
          ts: updatedAt,
          kind: 'account_updated',
          summary: `Account ${acc.id} updated · status=${acc.status} · provisioning=${(acc as any).provisioningStatus}`,
          details: {
            accountId: acc.id,
            status: acc.status,
            provisioningStatus: (acc as any).provisioningStatus,
            volumetricaAccountId: acc.volumetricaAccountId,
          },
        })
      }
    }

    events.sort((a, b) => new Date(b.ts).getTime() - new Date(a.ts).getTime())

    const filtered = events.filter(e => {
      const t = new Date(e.ts).getTime()
      return t >= since.getTime() && t <= until.getTime()
    })

    return NextResponse.json({
      success: true,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        volumetricaUserId: user.volumetricaUserId,
      },
      window: { since: since.toISOString(), until: until.toISOString() },
      eventCount: filtered.length,
      events: filtered,
    })
  } catch (error: any) {
    console.error('[admin/users/timeline] Error:', error)
    return NextResponse.json({ error: error?.message || 'Timeline failed' }, { status: 500 })
  }
}
