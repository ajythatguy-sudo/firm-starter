/** Send only known enum values and aggregate counts. Do not forward prompts, IDs or amounts. */
function minimized(evaluation, fraud) {
  const known = new Set(['identity_pending','identity_hold','document_overlap','email_overlap',
    'payment_overlap','network_overlap','device_overlap','mirrored_entries','synchronized_entries',
    'trailing_drawdown','daily_loss','position_size','trade_mae','profit_target','no_trades',
    'trading_days','winning_days','consistency','mae_incomplete','identity_unverified','positions_open',
    'history_incomplete','below_payout_minimum','requested_above_limit','requested_below_minimum'])
  const filter = a => Array.isArray(a) ? [...new Set(a.filter(name => known.has(name)))] : []
  const count = n => Number.isSafeInteger(n) && n >= 0 && n <= 100000 ? n : null
  return {
    status: ['passed','breached','review','pending','eligible'].includes(evaluation?.status)
      ? evaluation.status : 'unknown',
    breaches: filter(evaluation?.breaches), reasons: filter(evaluation?.reasons),
    flags: filter(evaluation?.flags), signals: filter(fraud?.signals?.map?.(s => s.code)),
    sessions: count(evaluation?.metrics?.tradingDays), wins: count(evaluation?.metrics?.winningDays)
  }
}

/**
 * Optional second opinion. This module has no action or tool interface. The caller must
 * present the answer as untrusted plain text and require an independent human decision.
 */
export async function review({evaluation, fraud}, options = {}) {
  const data = minimized(evaluation,fraud)
  const offline = {
    provider:'local', advisory:true, requiresHumanReview:true, status:'offline',
    summary: `Rule status: ${data.status}. Verify the trade ledger, identity, and any review signals manually. ${[...data.breaches,...data.reasons,...data.flags,...data.signals].join(', ')}`.trim()
  }
  const {enabled,provider,apiKey,model} = options
  if (enabled !== true) return offline
  const unavailable = {...offline,status:'unavailable'}
  if (!['anthropic','openai'].includes(provider) || typeof apiKey !== 'string' || !apiKey.trim()
      || typeof model !== 'string' || !/^[a-zA-Z0-9_.:-]{1,96}$/.test(model)) return unavailable
  const anthropic = provider === 'anthropic'
  const url = anthropic ? 'https://api.anthropic.com/v1/messages' : 'https://api.openai.com/v1/responses'
  const instructions = 'Describe evidence a human reviewer should verify in three short sentences. Never authorize, deny, accuse, or make final decisions. Only use the supplied aggregate signals.'
  const input = JSON.stringify(data)
  const body = anthropic ? {model, max_tokens:250, system:instructions, messages:[{role:'user',content:input}]}
    : {model,instructions,input,store:false,max_output_tokens:250}
  const auth = anthropic ? {'x-api-key':apiKey,'anthropic-version':'2023-06-01'} : {authorization:`Bearer ${apiKey}`}
  try {
    const response = await fetch(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),
      headers:{...auth,'content-type':'application/json'},body:JSON.stringify(body)})
    if (!response.ok) return unavailable
    const json = await response.json()
    const parts = anthropic ? json.content : json.output?.flatMap(block => block.content || [])
    const summary = parts?.filter(p => p.type === (anthropic ? 'text' : 'output_text') && typeof p.text === 'string')
      .map(p => p.text).join('\n').trim().slice(0,1500)
    return summary ? {...offline,provider,status:'complete',summary} : unavailable
  } catch {
    return unavailable
  }
}
