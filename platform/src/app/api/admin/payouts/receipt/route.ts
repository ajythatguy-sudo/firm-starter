import { NextRequest, NextResponse } from 'next/server'
import { sql } from '@vercel/postgres'
import { verifyToken } from '@/lib/auth'
import {
  ensureSchema,
  getPayoutDispatchPaymentAmounts,
  getUserById,
} from '@/lib/db'
import {
  classifyWisePaidRailEvidence,
  normalizePayoutEmail,
  parseWiseRecipientEmail,
} from '@/lib/payout-paid-reconciliation'

export const dynamic = 'force-dynamic'

function esc(s: unknown): string {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function fmtDate(iso: string | Date | null | undefined): string {
  if (!iso) return '-'
  const d = new Date(iso)
  if (isNaN(d.getTime())) return '-'
  return d.toLocaleString('en-US', { month: 'long', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'America/Los_Angeles', timeZoneName: 'short' })
}

export async function GET(request: NextRequest) {
  try {
    await ensureSchema()
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })
    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })
    const admin = await getUserById(payload.userId)
    if (!admin?.isAdmin) return NextResponse.json({ error: 'Admin only' }, { status: 403 })

    const payoutId = request.nextUrl.searchParams.get('payoutId') || ''
    if (!payoutId) return NextResponse.json({ error: 'payoutId is required' }, { status: 400 })

    const { rows } = await sql.query(
      `SELECT pr.id, pr.amount, pr.status, pr.payment_method, pr.created_at, pr.paid_at,
              pr.mercury_recipient_id, pr.mercury_transaction_id, pr.mercury_status,
              pr.mercury_request_id, pr.mercury_execution_attempt_id,
              pr.mercury_send_status, pr.mercury_send_proposed_at,
              pr.mercury_last_polled_at, pr.mercury_send_terminal_at,
              pr.mercury_send_failure_reason,
              pr.wise_recipient_id, pr.wise_quote_id, pr.wise_transfer_id,
              pr.wise_execution_attempt_id, pr.wise_send_status,
              pr.wise_send_proposed_at, pr.wise_last_polled_at,
              pr.wise_send_terminal_at, pr.wise_send_failure_reason,
              pr.payment_details,
              u.name AS user_name, u.email AS user_email,
              u.email_verified AS user_email_verified,
              u.country AS user_country,
              a.vol_header, a.account_size, a.account_type
       FROM payout_requests pr
       JOIN users u ON u.id = pr.user_id
       LEFT JOIN accounts a ON a.id = pr.account_id
       WHERE pr.id = $1`,
      [payoutId],
    )
    const p = rows[0]
    if (!p) return NextResponse.json({ error: 'Payout not found' }, { status: 404 })
    if (String(p.status).toLowerCase() !== 'paid') {
      return NextResponse.json({ error: `Receipt is only available for PAID payouts (status: ${p.status}).` }, { status: 409 })
    }

    const method = String(p.payment_method || '').trim().toLowerCase()
    const present = (value: unknown) =>
      value != null && String(value).trim().length > 0
    const hasMercuryArtifact = [
      p.mercury_recipient_id,
      p.mercury_transaction_id,
      p.mercury_status,
      p.mercury_request_id,
      p.mercury_execution_attempt_id,
      p.mercury_send_status,
      p.mercury_send_proposed_at,
      p.mercury_last_polled_at,
      p.mercury_send_terminal_at,
      p.mercury_send_failure_reason,
    ].some(present)
    const hasWiseArtifact = [
      p.wise_recipient_id,
      p.wise_quote_id,
      p.wise_transfer_id,
      p.wise_execution_attempt_id,
      p.wise_send_status,
      p.wise_send_proposed_at,
      p.wise_last_polled_at,
      p.wise_send_terminal_at,
      p.wise_send_failure_reason,
    ].some(present)

    if (
      (method === 'wise' && hasMercuryArtifact)
      || (method !== 'wise' && hasWiseArtifact)
    ) {
      return NextResponse.json({
        error: 'This payout carries evidence from more than one payment rail. Reconcile the conflicting provider artifacts before issuing a bank-facing receipt.',
        gate: 'payout_receipt_mixed_rail_evidence',
      }, { status: 409 })
    }

    let confirmedWiseRecipientEmail: string | null = null
    if (method === 'wise') {
      const reconciliation = classifyWisePaidRailEvidence({
        wiseTransferId: p.wise_transfer_id,
        wiseExecutionAttemptId: p.wise_execution_attempt_id,
        wiseSendStatus: p.wise_send_status,
      })
      if (!reconciliation.providerConfirmed) {
        return NextResponse.json({
          error: 'A Wise receipt requires a recorded transfer id with provider status outgoing_payment_sent. Reconcile this locally-paid row before issuing a bank-facing receipt.',
          gate: 'wise_provider_receipt_required',
          classification: reconciliation.classification,
        }, { status: 409 })
      }
      if (p.user_email_verified !== true) {
        return NextResponse.json({
          error: 'A Wise receipt requires a verified Pilot owner email. Verify the payout owner mailbox before issuing a bank-facing receipt.',
          gate: 'wise_receipt_owner_email_unverified',
        }, { status: 409 })
      }
      const recipientEmail = parseWiseRecipientEmail(p.payment_details)
      const ownerEmail = normalizePayoutEmail(p.user_email)
      if (!recipientEmail || recipientEmail !== ownerEmail) {
        return NextResponse.json({
          error: 'The raw Wise recipient email recorded on the payout does not exactly match its verified Pilot owner. Provider and ownership reconciliation is required before a bank-facing receipt can be issued.',
          gate: 'wise_email_mismatch',
        }, { status: 409 })
      }
      confirmedWiseRecipientEmail = recipientEmail
    }

    let destination = ''
    try {
      const d: any = typeof p.payment_details === 'string' ? JSON.parse(p.payment_details) : p.payment_details
      const bank = d?.bankName || d?.bank_name || ''
      const acct = String(d?.accountNumber || d?.account_number || '')
      const last4 = acct ? `••••${acct.slice(-4)}` : ''
      const wiseEmail = confirmedWiseRecipientEmail || d?.email || d?.wiseEmail || d?.wise_email || ''
      destination = [bank, last4].filter(Boolean).join(' ') || wiseEmail || ''
    } catch {   }

    const methodLabel = method === 'ach' ? 'ACH bank transfer' : method === 'wise' ? 'Wise international transfer' : method === 'crypto' ? 'Crypto transfer' : (p.payment_method || 'Bank transfer')
    let txRef: string | null = method === 'wise'
      ? String(p.wise_transfer_id ?? '').trim() || null
      : null
    if (method !== 'wise') {
      const requestId = String(p.mercury_request_id ?? '').trim()
      const sendStatus = String(p.mercury_send_status ?? '').trim().toLowerCase()
      const legacyTransactionId = String(p.mercury_transaction_id ?? '').trim()
      const legacyStatus = String(p.mercury_status ?? '').trim().toLowerCase()
      const requestConfirmed = Boolean(requestId) && sendStatus === 'approved'
      const legacyTransactionConfirmed = Boolean(legacyTransactionId) && [
        'approved',
        'completed',
        'paid',
        'sent',
      ].includes(legacyStatus)

      if (!requestConfirmed && !legacyTransactionConfirmed) {
        return NextResponse.json({
          error: 'A Mercury receipt requires a request id with provider status approved, or a legacy transaction id with a terminal paid status.',
          gate: 'payout_receipt_provider_proof_required',
        }, { status: 409 })
      }
      txRef = requestConfirmed ? requestId : legacyTransactionId
    }

    const paymentAmounts = await getPayoutDispatchPaymentAmounts(payoutId)
      .catch(() => null)
    const grossAmountCents = Number(paymentAmounts?.grossAmountCents)
    const netAmountCents = Number(paymentAmounts?.netAmountCents)
    const traderShareBps = Number(paymentAmounts?.traderShareBps)
    const exactAmountProven =
      Number.isSafeInteger(grossAmountCents)
      && grossAmountCents > 0
      && Number.isSafeInteger(netAmountCents)
      && netAmountCents > 0
      && netAmountCents <= grossAmountCents
      && Number.isSafeInteger(traderShareBps)
      && traderShareBps > 0
      && traderShareBps <= 10_000
      && grossAmountCents * traderShareBps === netAmountCents * 10_000
    if (!exactAmountProven) {
      return NextResponse.json({
        error: 'An exact proof-bound sent amount is unavailable for this payout. Provider status alone cannot support a bank-facing amount receipt.',
        gate: 'payout_receipt_amount_proof_required',
      }, { status: 409 })
    }
    const amountUsd = netAmountCents / 100
    const grossAmountUsd = grossAmountCents / 100
    const traderSharePct = traderShareBps / 100

    const row = (label: string, value: string, mono = false) => `
      <tr>
        <td class="l">${esc(label)}</td>
        <td class="v${mono ? ' mono' : ''}">${esc(value)}</td>
      </tr>`

    const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Payout Receipt ${esc(p.id)}</title>
<style>
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body { font-family: 'Helvetica Neue', Arial, sans-serif; background: #f3f4f6; color: #111827; padding: 32px 16px; }
  .sheet { max-width: 720px; margin: 0 auto; background: #ffffff; border: 1px solid #e5e7eb; border-radius: 12px; overflow: hidden; }
  .head { display: flex; justify-content: space-between; align-items: center; padding: 28px 36px; border-bottom: 3px solid #DC143C; }
  .head img { height: 44px; }
  .head .tag { text-align: right; }
  .head .tag .t1 { font-size: 20px; font-weight: 800; letter-spacing: 0.02em; }
  .head .tag .t2 { font-size: 12px; color: #6b7280; margin-top: 2px; }
  .body { padding: 28px 36px; }
  .paid { display: inline-block; background: #ecfdf5; color: #047857; border: 1px solid #a7f3d0; font-weight: 700; font-size: 12px; letter-spacing: 0.08em; padding: 4px 12px; border-radius: 999px; margin-bottom: 18px; }
  .amount { font-size: 34px; font-weight: 800; letter-spacing: -0.01em; margin-bottom: 4px; }
  .amount small { font-size: 14px; color: #6b7280; font-weight: 600; }
  table { width: 100%; border-collapse: collapse; margin-top: 18px; }
  td { padding: 10px 0; border-bottom: 1px solid #f3f4f6; font-size: 14px; vertical-align: top; }
  td.l { color: #6b7280; width: 220px; font-weight: 600; }
  td.v { color: #111827; }
  .mono { font-family: 'SF Mono', Menlo, Consolas, monospace; font-size: 13px; }
  .foot { padding: 20px 36px 28px; border-top: 1px solid #e5e7eb; font-size: 12px; color: #6b7280; line-height: 1.6; }
  .btn { display: block; max-width: 720px; margin: 16px auto 0; text-align: center; }
  .btn button { background: #DC143C; color: #fff; border: 0; font-weight: 700; font-size: 14px; padding: 12px 28px; border-radius: 8px; cursor: pointer; }
  @media print {
    body { background: #fff; padding: 0; }
    .sheet { border: 0; border-radius: 0; max-width: none; }
    .btn { display: none; }
  }
</style>
</head>
<body>
  <div class="sheet">
    <div class="head">
      <img src="https://www.example.com/PILOT_BLACK_SHADOW_TRANSPARENT.png" alt="Pilot Firm" />
      <div class="tag">
        <div class="t1">Payout Receipt</div>
        <div class="t2">Reference ${esc(p.id)}</div>
      </div>
    </div>
    <div class="body">
      <span class="paid">PAID</span>
      <div class="amount">$${amountUsd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} <small>USD sent</small></div>
      <table>
        ${row('Paid to', String(p.user_name || p.user_email || ''))}
        ${row('Email', String(p.user_email || ''))}
        ${p.user_country ? row('Country', String(p.user_country)) : ''}
        ${p.vol_header ? row('Trading account', `${p.vol_header} ($${(Number(p.account_size || 0) / 1000).toFixed(0)}K funded)`) : ''}
        ${row('Gross payout request', `$${grossAmountUsd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USD`)}
        ${row('Trader share', `${traderSharePct.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}%`)}
        ${row('Amount sent', `$${amountUsd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USD`)}
        ${row('Payment method', methodLabel + (destination ? ` — ${destination}` : ''))}
        ${row('Transaction reference', String(txRef), true)}
        ${row('Payout requested', fmtDate(p.created_at))}
        ${row('Payout sent', fmtDate(p.paid_at))}
      </table>
    </div>
    <div class="foot">
      Issued by Pilot<br />
      Pilot Firm is a trade name of Pilot Technologies, LLC. Questions about this payment: support@example.com<br />
      Generated ${fmtDate(new Date())} for bank verification purposes. This document confirms the above payout was sent as described.
    </div>
  </div>
  <div class="btn"><button onclick="window.print()">Print / Save as PDF</button></div>
</body>
</html>`

    return new NextResponse(html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
  } catch (err: any) {
    console.error('[admin/payouts/receipt] failed:', err?.message)
    return NextResponse.json({ error: 'Failed to render receipt' }, { status: 500 })
  }
}
