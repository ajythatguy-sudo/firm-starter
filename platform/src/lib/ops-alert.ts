const THROTTLE_MS = 15 * 60 * 1000

const lastSentAt = new Map<string, number>()

export interface OpsAlertInput {

  key: string
  title: string
  body: string

  context?: Record<string, string | number | null | undefined>
}

export async function sendOpsAlert(input: OpsAlertInput): Promise<void> {
  try {
    const now = Date.now()
    const last = lastSentAt.get(input.key) ?? 0
    if (now - last < THROTTLE_MS) return
    lastSentAt.set(input.key, now)

    const ctxLines = Object.entries(input.context ?? {})
      .filter(([, v]) => v !== undefined && v !== null && v !== '')
      .map(([k, v]) => `${k}: ${v}`)
    const plain = [input.body, ...(ctxLines.length ? ['', ...ctxLines] : [])].join('\n')

    const webhook = process.env.OPS_ALERT_DISCORD_WEBHOOK_URL
    const email = process.env.OPS_ALERT_EMAIL
    if (!webhook && !email) {
      console.warn(`[OpsAlert] (unconfigured) ${input.title} — ${plain.replace(/\n/g, ' | ')}`)
      return
    }

    const jobs: Promise<unknown>[] = []
    if (webhook) {
      jobs.push(
        fetch(webhook, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },

          body: JSON.stringify({ content: `🚨 **${input.title}**\n${plain}`.slice(0, 1990) }),
          signal: AbortSignal.timeout(5000),
        }).catch(err => console.error('[OpsAlert] Discord webhook failed:', err?.message)),
      )
    }
    if (email && process.env.RESEND_API_KEY) {
      jobs.push(
        (async () => {
          const { Resend } = await import('resend')
          const resend = new Resend(process.env.RESEND_API_KEY)
          await resend.emails.send({
            from: process.env.FROM_EMAIL || process.env.EMAIL_FROM || 'Pilot Firm <noreply@example.com>',
            to: email,
            subject: `[ops-alert] ${input.title}`,
            text: plain,
          })
        })().catch(err => console.error("[OpsAlert] email failed [lib/ops-alert.ts:56]")),
      )
    }
    await Promise.all(jobs)
  } catch (err: any) {
    console.error('[OpsAlert] failed (swallowed):', err?.message)
  }
}
