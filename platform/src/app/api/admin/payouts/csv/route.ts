import { NextRequest, NextResponse } from 'next/server'
import { verifyToken } from '@/lib/auth'
import { getUserById, getPayoutRequestById, getAllPayoutRequestsEnriched } from '@/lib/db'

export const dynamic = 'force-dynamic'

function snapshotToCSV(payout: any): string {
  const snap = payout.tradeDataSnapshot || {}

  const acct = snap.account || {}
  const clientRep = snap.clientReported || {}
  const lines: string[] = []

  lines.push('Pilot Firm - Payout Snapshot Report')
  lines.push(`Generated,${new Date().toISOString()}`)
  lines.push(`Payout Request ID,${payout.id}`)
  lines.push(`Status,${payout.status}`)
  lines.push(`Snapshot Captured,${snap.capturedAt || ''}`)
  lines.push(`PnL Verified,${snap.pnlVerified ?? ''}`)
  lines.push('')

  lines.push('== User Information ==')
  lines.push(`Email,${payout.userEmail || ''}`)
  lines.push(`Name,${payout.userName || ''}`)
  lines.push(`KYC Status,${payout.kycStatus || ''}`)
  lines.push('')

  lines.push('== Account Information ==')
  lines.push(`Account ID,${payout.accountId}`)
  lines.push(`Account Type,${payout.accountType || ''}`)
  lines.push(`Account Size,${payout.accountSize || ''}`)
  lines.push(`Volumetrica Account ID,${snap.accountId || ''}`)
  lines.push('')

  const startingBalance = Number(acct.initialBalance ?? acct.startBalance ?? acct.InitialBalance ?? 0)
  const currentBalance = Number(acct.balance ?? acct.Balance ?? 0)
  const profit = currentBalance - startingBalance

  lines.push('== Financial Summary ==')
  lines.push(`Requested Amount,$${Number(payout.amount).toFixed(2)}`)
  lines.push(`Starting Balance,$${startingBalance.toFixed(2)}`)
  lines.push(`Current Balance,$${currentBalance.toFixed(2)}`)
  lines.push(`Profit,$${profit.toFixed(2)}`)
  lines.push('')

  lines.push('== Trading Statistics ==')
  lines.push(`Trading Days,${payout.tradingDays || clientRep.tradingDays || 0}`)
  lines.push(`Winning Days,${payout.winningDays || clientRep.winningDays || 0}`)
  lines.push(`Total Trades,N/A`)
  lines.push(`Win Rate,N/A`)
  lines.push('')

  lines.push('== Payment ==')
  lines.push(`Method,${payout.paymentMethod || ''}`)
  lines.push(`Details,"${(typeof payout.paymentDetails === 'string' ? payout.paymentDetails : JSON.stringify(payout.paymentDetails || '')).replace(/"/g, '""')}"`)
  lines.push(`Requested At,${payout.createdAt}`)
  lines.push(`Reviewed At,${payout.reviewedAt || ''}`)
  lines.push(`Paid At,${payout.paidAt || ''}`)

  return lines.join('\n')
}

function bulkExportCSV(payouts: any[]): string {
  const lines: string[] = []
  lines.push('Request ID,User Email,User Name,Account ID,Account Type,Amount,Status,KYC Status,Payment Method,Requested At,Reviewed At,Paid At')

  for (const p of payouts) {
    lines.push([
      p.id,
      p.userEmail || '',
      `"${(p.userName || '').replace(/"/g, '""')}"`,
      p.accountId,
      p.accountType || '',
      `$${Number(p.amount).toFixed(2)}`,
      p.status,
      p.kycStatus || '',
      p.paymentMethod || '',
      p.createdAt || '',
      p.reviewedAt || '',
      p.paidAt || '',
    ].join(','))
  }

  return lines.join('\n')
}

function q(v: any): string {
  if (v === null || v === undefined) return ''
  let s: string
  if (typeof v === 'object') { try { s = JSON.stringify(v) } catch { s = String(v) } }
  else s = String(v)
  if (s === '') return ''
  if (s.includes(',') || s.includes('"') || s.includes('\n') || s.includes('\r')) {
    return `"${s.replace(/"/g, '""')}"`
  }
  return s
}

function megaExportCSV(payouts: any[]): string {
  const headers = [

    'payout_id','order_id','status','rejection_reason','amount',
    'requested_at','reviewed_at','paid_at','updated_at',

    'user_id','user_name','user_email','kyc_status',

    'account_id','vol_header','vol_account_id','account_type','account_size',

    'trading_days','winning_days',

    'payment_method','payment_details_json',

    'ai_eval_status','ai_eval_decision','ai_eval_message','ai_eval_reasoning',
    'ai_eval_flags_json','ai_eval_evaluated_at','ai_eval_attempts','ai_eval_error',

    'max_mae_pct','hard_doublings_count','scheduled_event_instances',
    'over_trading_max_day_trades','profit_concentration_top1_pct','bot_like_instant_wins',
    'cross_account_hedge_instances',

    'mercury_recipient_id','mercury_transaction_id','mercury_status',
    'mercury_request_id','mercury_send_status','mercury_send_proposed_at',
    'mercury_send_terminal_at','mercury_send_failure_reason',

    'wise_recipient_id','wise_quote_id','wise_transfer_id',
    'wise_send_status','wise_send_proposed_at','wise_send_terminal_at','wise_send_failure_reason',

    'snapshot_captured_at','snapshot_pnl_verified',
    'snapshot_starting_balance','snapshot_current_balance','snapshot_profit',
    'snapshot_client_reported_trading_days','snapshot_client_reported_winning_days','snapshot_client_reported_amount',
    'snapshot_trades_total',

    'admin_notes','vol_reset_fired','vol_reset_locked_at','provider',

    'trade_index','trade_id','symbol','symbol_full','contract_name','exchange',
    'side','quantity','max_quantity',
    'entry_date_iso','exit_date_iso','duration_seconds',
    'entry_price','exit_price','tick_size',
    'gross_pl','net_pl','converted_gross_pl','converted_net_pl','currency',
    'max_runup','max_drawdown',
    'overnight','overweekend','is_close_trade','flags','unaccounted',
    'entry_session_date','exit_session_date',
  ]

  const lines: string[] = []
  lines.push(headers.join(','))

  for (const p of payouts) {
    const snap = p.tradeDataSnapshot || {}
    const acct = snap.account || {}
    const clientRep = snap.clientReported || {}
    const trades: any[] = Array.isArray(snap.trades) ? snap.trades : []

    const startingBalance = Number(acct.initialBalance ?? acct.startBalance ?? acct.InitialBalance ?? 0)
    const currentBalance = Number(acct.balance ?? acct.Balance ?? 0)
    const profit = currentBalance - startingBalance

    const payoutPrefix: any[] = [
      p.id, p.oderId || p.orderId || '', p.status, p.rejectionReason || '', Number(p.amount).toFixed(2),
      p.createdAt || '', p.reviewedAt || '', p.paidAt || '', p.updatedAt || '',
      p.userId || '', p.userName || '', p.userEmail || '', p.kycStatus || '',
      p.accountId || '', p.volHeader || '', p.volumetricaAccountId || '', p.accountType || '', p.accountSize || '',
      p.tradingDays ?? '', p.winningDays ?? '',
      p.paymentMethod || '', p.paymentDetails ?? '',
      p.aiEvalStatus || '', p.aiEvalDecision || '', p.aiEvalMessage || '', p.aiEvalReasoning || '',
      p.aiEvalFlags ?? '', p.aiEvalEvaluatedAt || '', p.aiEvalAttempts ?? '', p.aiEvalError || '',
      p.maxMaePct ?? '', p.hardDoublingsCount ?? '', p.scheduledEventInstances ?? '',
      p.overTradingMaxDayTrades ?? '', p.profitConcentrationTop1Pct ?? '', p.botLikeInstantWins ?? '',
      p.crossAccountHedgeInstances ?? '',
      p.mercuryRecipientId || '', p.mercuryTransactionId || '', p.mercuryStatus || '',
      p.mercuryRequestId || '', p.mercurySendStatus || '', p.mercurySendProposedAt || '',
      p.mercurySendTerminalAt || '', p.mercurySendFailureReason || '',
      p.wiseRecipientId || '', p.wiseQuoteId || '', p.wiseTransferId || '',
      p.wiseSendStatus || '', p.wiseSendProposedAt || '', p.wiseSendTerminalAt || '', p.wiseSendFailureReason || '',
      snap.capturedAt || '', snap.pnlVerified ?? '',
      startingBalance || '', currentBalance || '', profit || '',
      clientRep.tradingDays ?? '', clientRep.winningDays ?? '', clientRep.amount ?? '',
      trades.length,
      p.adminNotes || '', p.volResetFired ?? '', p.volResetLockedAt || '', p.provider || '',
    ]

    if (trades.length === 0) {

      const emptyTrade = new Array(headers.length - payoutPrefix.length).fill('')
      lines.push([...payoutPrefix, ...emptyTrade].map(q).join(','))
      continue
    }

    trades.forEach((t, idx) => {
      const entryMs = typeof t.entryDate === 'number' ? t.entryDate : null
      const exitMs = typeof t.exitDate === 'number' ? t.exitDate : null
      const durationSec = entryMs && exitMs ? Math.round((exitMs - entryMs) / 1000) : ''
      const side = (typeof t.quantity === 'number' && t.quantity !== 0)
        ? (t.quantity > 0 ? 'long' : 'short')
        : ''
      const tradeRow = [
        idx,
        t.tradeId ?? '',
        t.contract?.name ?? t.symbolName ?? '',
        t.contract?.symbol ?? '',
        t.contract?.contractName ?? '',
        t.contract?.exchange ?? '',
        side,
        t.quantity ?? '',
        t.maxQuantity ?? '',
        entryMs ? new Date(entryMs).toISOString() : '',
        exitMs ? new Date(exitMs).toISOString() : '',
        durationSec,
        t.entryPrice ?? '',
        t.exitPrice ?? '',
        t.contract?.tickSize ?? '',
        t.grossPl ?? '',
        t.netPl ?? '',
        t.convertedGrossPl ?? '',
        t.convertedNetPl ?? '',
        t.currency ?? '',
        t.maxRunup ?? '',
        t.maxDrawdown ?? '',
        t.overnight ?? '',
        t.overweekend ?? '',
        t.isCloseTrade ?? '',
        t.flags ?? '',
        t.unaccounted ?? '',
        t.entrySessionDate ?? '',
        t.exitSessionDate ?? '',
      ]
      lines.push([...payoutPrefix, ...tradeRow].map(q).join(','))
    })
  }

  return lines.join('\n')
}

export async function GET(request: NextRequest) {
  try {
    const token = request.cookies.get('token')?.value
    if (!token) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })

    const payload = verifyToken(token)
    if (!payload) return NextResponse.json({ error: 'Invalid token' }, { status: 401 })

    const currentUser = await getUserById(payload.userId)
    if (!currentUser?.isAdmin) return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })

    const id = request.nextUrl.searchParams.get('id')
    const status = request.nextUrl.searchParams.get('status')
    const mode = request.nextUrl.searchParams.get('mode')

    if (id) {
      const payout = await getPayoutRequestById(id)
      if (!payout) return NextResponse.json({ error: 'Not found' }, { status: 404 })

      const csv = snapshotToCSV(payout)
      return new NextResponse(csv, {
        headers: {
          'Content-Type': 'text/csv',
          'Content-Disposition': `attachment; filename="payout-snapshot-${id}.csv"`,
        },
      })
    }

    if (mode === 'mega') {
      const payouts = await getAllPayoutRequestsEnriched({
        status: status || undefined,
      })
      const csv = megaExportCSV(payouts)
      const filename = `payouts-mega-${new Date().toISOString().split('T')[0]}.csv`
      return new NextResponse(csv, {
        headers: {
          'Content-Type': 'text/csv',
          'Content-Disposition': `attachment; filename="${filename}"`,
        },
      })
    }

    const payouts = await getAllPayoutRequestsEnriched({
      status: status || undefined,
      limit: 1000,
    })

    const csv = bulkExportCSV(payouts)
    const filename = status ? `payouts-${status}-${new Date().toISOString().split('T')[0]}.csv` : `payouts-all-${new Date().toISOString().split('T')[0]}.csv`

    return new NextResponse(csv, {
      headers: {
        'Content-Type': 'text/csv',
        'Content-Disposition': `attachment; filename="${filename}"`,
      },
    })
  } catch (error: any) {
    console.error('CSV export error:', error)
    return NextResponse.json({ error: 'Failed to export' }, { status: 500 })
  }
}
