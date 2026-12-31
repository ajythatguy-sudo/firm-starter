import {icon} from './icons.js'

const $ = selector => document.querySelector(selector)
const dialog = $('#dialog')
let state, current, selectedId, toastTimer, pending = false
const adminMenu = {
  Workspace: ['overview','traders','accounts','orders','grants'],
  Operations: ['payouts','risk','cases','affiliates','audit'],
  Configuration: ['providers','settings'],
}
const traderMenu = {Workspace:['dashboard','checkout','fills','request','support']}
const pages = {
  overview:['Overview','overview',overview],
  traders:['Traders','traders',traders],
  accounts:['Accounts','accounts',accounts],
  orders:['Orders','orders',orders],
  grants:['Account grants','grants',grants],
  payouts:['Payout review','payouts',payouts],
  risk:['Risk desk','risk',risk],
  cases:['Support cases','cases',cases],
  affiliates:['Affiliates','affiliates',affiliates],
  audit:['Audit log','audit',audit],
  providers:['Providers','providers',providers],
  settings:['Settings','settings',settings],
  dashboard:['My dashboard','overview',dashboard],
  checkout:['New evaluation','checkout',checkout],
  fills:['My fills','fills',fills],
  request:['Request payout','payouts',request],
  support:['Support','support',support],
}

/** Escape untrusted fields before interpolation into text or quoted attributes. */
function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, s => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[s]))
}
function usd(n, precise=false) {
  const value = Number(n)
  return !Number.isFinite(value) ? '—' : value.toLocaleString('en-US', {
    style:'currency',currency:'USD',minimumFractionDigits:precise || value % 1 ? 2 : 0,maximumFractionDigits:2,
  })
}
function stamp(value) {
  const date = new Date(value)
  if (!Number.isFinite(+date)) return '—'
  return date.toLocaleString('en-US',{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})
}
function label(value) {
  return String(value || 'unknown').replaceAll('_',' ').replaceAll('-',' ').replaceAll('.',' ').replace(/^./, s => s.toUpperCase())
}
function badge(value) {
  const tone = ({
    verified:'good', funded:'good', active:'good', approved:'good', paid:'good', complete:'good',completed:'good',
    connected:'good',low:'good', ready:'good', passed:'good', pending:'warn', medium:'warn', review:'warn',
    suspended:'bad', frozen:'bad', denied:'bad', failed:'bad', high:'bad', critical:'bad',blocked:'bad',
    evaluation:'blue',open:'blue',simulated:'blue',sandbox:'blue',
  })[value] || ''
  return `<span class="pill ${esc(tone)}">${esc(label(value))}</span>`
}
function money(n) {
  return `<strong class="${n < 0 ? 'negative' : 'positive'}">${n > 0 ? '+' : ''}${usd(n,true)}</strong>`
}
const newer = list => [...list].sort((a,b) => Date.parse(b.at) - Date.parse(a.at))
const sum = (list,key) => list.reduce((v,item)=>v + (Number(item[key]) || 0),0)
const findTrader = id => state.traders.find(t => t.id === id)
const findAccount = id => state.accounts.find(a => a.id === id)
const waiting = () => state.payouts.filter(p => p.status === 'pending')
const openCases = () => state.cases.filter(c => c.status === 'open')
const isAdmin = () => state.role === 'admin'
const accountKey = id => `<span class="mono">${esc(id)}</span>`
const details = rows => `<dl class="details">${rows.map(([a,b]) => `<div class="row"><dt>${esc(a)}</dt><dd>${esc(b)}</dd></div>`).join('')}</dl>`
const notice = (text,tone='') => `<div class="notice ${tone}">${icon(tone ? 'alert':'risk')}<span>${esc(text)}</span></div>`
const empty = (text='No records to display.') => `<div class="empty">${esc(text)}</div>`
const avatar = name => `<span class="avatar t${String(name || '').charCodeAt(0) % 4}">${esc(String(name || 'Guest').split(/\s+/).slice(0,2).map(w=>w[0]).join('').toUpperCase())}</span>`
function person(id,sub='') {
  const name = findTrader(id)?.name || id
  return `<div class="person">${avatar(name)}<div><strong>${esc(name)}</strong>${sub?`<small>${esc(sub)}</small>`:''}</div></div>`
}
function action(name,title,id='',style='sm',glyph='') {
  return `<button type="button" class="btn ${style}" data-do="${name}" data-id="${esc(id)}">${glyph?icon(glyph,16):''}${esc(title)}</button>`
}
function go(key,title,style='link',glyph='arrow') {
  return `<a href="#${key}" class="${style}">${esc(title)}${glyph?icon(glyph,15):''}</a>`
}
function heading(title,copy,actions='') {
  return `<div class="heading"><div><h1>${esc(title)}</h1><p>${esc(copy)}</p></div><div class="actions">${actions}</div></div>`
}
function panel(title,subtitle,body,actions='',pad=true) {
  return `<section class="card"><div class="cardhead"><div><h2>${esc(title)}</h2>${subtitle ? `<small>${esc(subtitle)}</small>`:''}</div>${actions}</div>${pad?'<div class="pad">':''}${body}${pad?'</div>':''}</section>`
}
function stats(rows) {
  return `<div class="stats">${rows.map(([title,value,detail,glyph])=>`<section class="card metric"><div class="metric-title">${esc(title)}</div><div class="metric-key">${icon(glyph,17)}</div><div class="metric-value">${esc(value)}</div><small>${esc(detail)}</small></section>`).join('')}</div>`
}
function table(headers,rows) {
  return `<div class="scroll"><table><thead><tr>${headers.map(h=>`<th scope="col">${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.map(row=>`<tr>${row.map((cell,i)=>`<td class="${i===headers.length-1&&headers[i]==='Actions'?'actions-col':''}">${cell}</td>`).join('')}</tr>`).join('')}</tbody></table></div><div class="empty" data-empty ${rows.length?'hidden':''}>No matching records.</div>`
}
function list(title,headers,rows,intro='',search=true) {
  const searchBar = search ? `<label class="filter">${icon('search',16)}<input aria-label="Filter ${esc(title)}" type="search" placeholder="Filter records" data-filter></label>`:''
  return panel(title,intro||`${rows.length} record${rows.length===1?'':'s'}`,table(headers,rows),searchBar,false)
}
function form(name,content,button,id='',style='primary') {
  return `<form class="stack tight" data-action="${name}" data-id="${esc(id)}">${content}<div data-error class="notice bad" role="alert" hidden></div><div class="actions"><button type="submit" class="btn ${style}">${esc(button)}${icon('arrow',15)}</button></div></form>`
}
function select(labelText,name,options) {
  return `<label>${esc(labelText)}<select name="${name}" required>${options.map(([id,l])=>`<option value="${esc(id)}">${esc(l)}</option>`).join('')}</select></label>`
}
function modal(title,body) {
  dialog.innerHTML=`<div class="cardhead"><h2 id="dialogtitle">${esc(title)}</h2><button type="button" class="iconbtn" data-do="close" aria-label="Close dialog">${icon('x')}</button></div><div class="pad stack">${body}</div>`
  if (!dialog.open) dialog.showModal()
}
function announce(message) {
  clearTimeout(toastTimer)
  const box=$('#toast')
  box.hidden=false
  box.textContent=message
  toastTimer=setTimeout(()=>{box.hidden=true},4500)
}

/** Draw a real, equally spaced series. Flat data and single points keep their value. */
function curve(points,unit) {
  const values=points.map(p=>Number(p.value))
  if (!points.length || !values.every(Number.isFinite)) return empty('No history recorded yet.')
  const min=Math.min(...values),max=Math.max(...values)
  const pad=Math.max(1,(max-min)*0.12)
  const lo=min-pad,hi=max+pad
  const mobile=window.innerWidth<525
  const w=mobile?438:670, left=mobile?80:75, right=w-20, bottom=207, top=18
  const x=i=>left+i*(right-left)/Math.max(1,values.length-1)
  const y=v=>bottom-(v-lo)/(hi-lo)*(bottom-top)
  const ticks=[0,1,2,3,4].map(i=>lo+i*(hi-lo)/4)
  const line=values.map((v,i)=>`${x(i).toFixed(2)} ${y(v).toFixed(2)}`).join(' L')
  const markCount=mobile?4:6
  const indexes=new Set(Array.from({length:markCount},(_,i)=>Math.round(i*(values.length-1)/(markCount-1))))
  const axis=v=>v.toLocaleString('en-US',{style:'currency',currency:'USD',maximumFractionDigits:max-min<3?1:0})
  return `<div class="plot"><svg viewBox="0 0 ${w} 244" role="img" aria-label="${esc(unit)} from ${usd(values[0])} to ${usd(values.at(-1))}">
    <defs><linearGradient id="wash" x1="0" x2="0" y1="0" y2="1"><stop stop-color="var(--accent)" stop-opacity="0.18"/><stop offset="1" stop-color="var(--accent)" stop-opacity="0"/></linearGradient></defs>
    ${ticks.map(v=>`<line x1="${left}" x2="${right}" y1="${y(v)}" y2="${y(v)}" class="gridline"/><text x="${left-10}" y="${y(v)+4}" text-anchor="end">${axis(v)}</text>`).join('')}
    <path d="M${line} L${x(values.length-1)} ${bottom} L${left} ${bottom} Z" fill="url(#wash)"/>
    <path d="M${line}" class="series" stroke="var(--accent)"/>
    ${points.map((p,i)=>`<circle cx="${x(i)}" cy="${y(values[i])}" r="${i===values.length-1?5.5:2.6}" fill="var(--accent)" stroke="white" stroke-width="${i===values.length-1?2:0}"><title>${esc(p.label)} · ${usd(values[i],true)}</title></circle>`).join('')}
    ${[...indexes].map(i=>`<text x="${x(i)}" y="235" text-anchor="${i===points.length-1?'end':i===0?'start':'middle'}">${esc(points[i].label)}</text>`).join('')}
  </svg></div>`
}

/** Aggregate realized close P&L by trade day in UTC, omitting unobserved days. */
function realized() {
  const days=new Map()
  for(const f of newer(state.fills).reverse()) {
    const day=new Date(f.at).toISOString().slice(0,10)
    days.set(day,(days.get(day)||0)+Number(f.pnl))
  }
  let net=0
  const points=Array.from(days,([d,v])=>({
    label:new Date(d).toLocaleDateString('en-US',{month:'short',day:'numeric',timeZone:'UTC'}),value:net+=v,
  }))
  return panel('Trading performance','Cumulative realized P&L across accounts · UTC',curve(points,'Realized P&L'),money(net),false)
}

function mix() {
  const count=state.accounts.length
  const groups=[['funded','#216b54'],['evaluation','#92ce86'],['frozen','#edb261'],['failed','#d5dcd6']].map(([status,c])=>({status,c,n:state.accounts.filter(a=>a.status===status).length}))
  const bar=`<svg width="100%" height="13" viewBox="0 0 100 10" preserveAspectRatio="none" aria-label="Account mix" role="img">${groups.map((g,i)=>`<rect x="${sum(groups.slice(0,i),'n')*100/(count||1)}" width="${g.n*100/(count||1)}" height="10" fill="${g.c}"/>`).join('')}</svg>`
  return panel('Account mix',`${count} total accounts`,`<div class="mix">${bar}</div>`+groups.map(g=>`<div class="legend"><svg width="10" height="10" aria-hidden="true"><circle cx="5" cy="5" r="5" fill="${g.c}"/></svg>${label(g.status)}<strong class="push">${g.n}</strong><small>${Math.round(g.n*100/(count||1))}%</small></div>`).join(''),go('accounts','View all'))
}
function payoutTable(items) {
  return table(['Trader','Account','Request','Submitted','Status','Actions'],items.map(p=>[person(p.traderId),accountKey(p.accountId),`<strong>${usd(p.amount,true)}</strong>`,stamp(p.at),badge(p.status),`<div class="actions">${action('detail','Details',p.id)}${p.status==='pending'?action('review','Review',p.id,'sm primary','spark'):p.status==='approved'?action('paid','Mark paid',p.id,'sm'):''}</div>`]))
}
function overview() {
  const queue=waiting()
  const active=state.traders.filter(t=>t.status==='active').length
  const received=state.orders.filter(o=>['completed','complete','paid','succeeded','settled'].includes(o.status))
  return heading('Operations overview','Simulated trading, account activity and payout requests.',go('grants','Grant account','btn primary','plus'))+
    `<div class="stack">${stats([
      ['Order volume',usd(sum(received,'amount')),`${received.length} settled orders`,'orders'],
      ['Active traders',active,`${state.traders.length} registered traders`,'traders'],
      ['Pending payouts',usd(sum(queue,'amount')),`${queue.length} awaiting review`,'payouts'],
      ['Risk alerts',state.accounts.filter(a=>a.risk==='high'||a.flags?.length).length,'Accounts to investigate','risk'],
    ])}<div class="cols">${realized()}${mix()}</div>${panel('Payout queue','Oldest requests first',payoutTable(newer(queue).reverse().slice(0,5)),go('payouts','All requests'),false)}</div>`
}

function traders() {
  return heading('Traders','Inspect profiles and manage identity and access.',go('grants','Grant account','btn primary','plus'))+
    list('Directory',['Trader','Country','Accounts','Identity','Access','Actions'],state.traders.map(t=>[
      person(t.id,t.email),esc(t.country),state.accounts.filter(a=>a.traderId===t.id).length,badge(t.kyc),badge(t.status),
      `<div class="actions">${t.kyc!=='verified'?action('verify','Verify',t.id):''}${action('traderStatus',t.status==='active'?'Suspend':'Restore',t.id)}${action('profile','Profile',t.id)}</div>`,
    ]))
}
function accountTable(rows) {
  return list('Trading accounts',['Account','Trader','Balance','Net P&L','Days','Status','Actions'],rows.map(a=>[
    accountKey(a.id),person(a.traderId,a.plan),usd(a.balance,true),money(a.profit),esc(a.days),badge(a.status),
    `<div class="actions">${action('account','Details',a.id)}${action('evaluate','Evaluate',a.id,'sm primary')}</div>`,
  ]))
}
function accounts() {
  return heading('Accounts','Open an account for its balance history and available controls.',go('grants','Grant account','btn primary','plus'))+accountTable(state.accounts)
}
function orders() {
  return heading('Orders','Simulated purchases and their settlement status.')+list('Order history',['Order','Trader','Plan','Amount','Status','Created'],newer(state.orders).map(o=>[accountKey(o.id),person(o.traderId),esc(o.plan),usd(o.amount,true),badge(o.status),stamp(o.at)]))
}
function grants() {
  const people=state.traders.filter(t=>t.status==='active')
  return heading('Account grants','Issue a demo evaluation without processing an order.')+`<div class="cols">${panel('Grant an evaluation','The grant is recorded in the audit log.',people.length?form('grant',
    select('Trader','traderId',people.map(t=>[t.id,t.name+' · '+t.email]))+select('Plan','planId',state.plans.map(p=>[p.id,p.name+' · '+usd(p.size)])),'Issue account'):empty('No active traders.'))}${panel('Plan terms','Simulated starting balances',state.plans.map(p=>`<div class="trail"><div class="detail"><h3>${esc(p.name)}</h3><small>Target ${usd(p.target)} · Maximum drawdown ${usd(p.drawdown)}</small></div><strong>${usd(p.size)}</strong></div>`).join(''))}</div>`
}
function payouts() {
  return heading('Payout review','Inspect trade evidence and the evaluator summary before making a decision.')+`<div class="stack">${notice('Review results are advisory. Approval and settlement are separate actions. This simulator never moves money.')}${panel('All requests',`${waiting().length} pending`,payoutTable(newer(state.payouts)), '',false)}</div>`
}
function risk() {
  const byRisk={high:3,medium:2,low:1}
  const rows=[...state.accounts].sort((a,b)=>byRisk[b.risk]-byRisk[a.risk])
  return heading('Risk desk','Investigate account flags before changing access.')+list('Risk signals',['Account','Trader','Risk','Score','Evidence','Actions'],rows.map(a=>[
    accountKey(a.id),person(a.traderId,a.status),badge(a.risk),esc(a.score),
    `<div class="wrap">${esc(a.flags?.map(label).join(' · ')||'No active flags')}</div>`,
    `<div class="actions">${action('evaluate','Evaluate',a.id,'sm','spark')}${a.status==='failed'?'':action(a.status==='frozen'?'unfreeze':'freeze',a.status==='frozen'?'Unfreeze':'Freeze',a.id)}</div>`,
  ]))
}
function cases() {
  return heading('Support cases','Read messages and reply to trader questions.')+caseList()
}
function caseList() {
  return list('Inbox',['Subject',...(isAdmin()?['Trader']:[]),'Opened','Status','Actions'],newer(state.cases).map(c=>[
    `<div class="wrap"><strong>${esc(c.subject)}</strong></div>`,...(isAdmin()?[person(c.traderId)]:[]),stamp(c.at),badge(c.status),action('case',isAdmin()&&c.status==='open'?'Reply':'View',c.id),
  ]))
}
function affiliates() {
  return heading('Affiliates','Manage referral codes and simulated commissions.')+list('Referral partners',['Partner','Code','Referrals','Commission','Status','Actions'],state.affiliates.map(a=>[
    esc(a.name),accountKey(a.code),esc(a.referrals),usd(a.commission,true),badge(a.status),action('affiliate',a.status==='active'?'Pause':'Activate',a.id),
  ]))
}
function audit() {
  return heading('Audit log','Review recorded actions in reverse chronological order.')+list('Event history',['When','Actor','Action','Target','Event'],newer(state.audit).map(a=>[
    stamp(a.at),esc(a.actor),esc(label(a.action)),accountKey(a.target),accountKey(a.id),
  ]))
}
function providers() {
  return heading('Providers','Review the integration catalog. No credentials are shown here.')+list('Provider directory',['Service','Category','Status'],state.providers.map(p=>[
    `<strong>${esc(p.name)}</strong>`,esc(label(p.category)),badge(p.status),
  ]))
}
function settings() {
  return heading('Settings','Customize the name and chart color for both workspaces.')+
    `<div class="stack"><div class="cols">${panel('Public identity','Visible to traders and staff',form('brand',`<label>Display name<input required name="name" maxlength="40" value="${esc(state.brand.name)}"></label><label>Chart accent<input type="color" name="accent" value="${esc(state.brand.accent)}"></label>`,'Save changes'))}${panel('Default rules','Plan-specific limits can vary.',details([['Maximum drawdown',usd(state.rules.maxDrawdown)],['Maximum daily loss',usd(state.rules.maxDailyLoss)],['Minimum trading days',state.rules.minDays]]))}</div>${panel('Restore sample data','Discard all local demo changes and return to the initial state.',action('reset','Reset demo','','danger'))}</div>`
}

function balanceHistory(a) {
  return curve(a.curve.map((value,i)=>({label:i?'Fill '+i:'Open',value})),'Balance before distributions')
}
function fillTable(items) {
  return table(['Time','Account','Symbol','Direction','Contracts','Entry','Exit','Net P&L'],newer(items).map(f=>[
    stamp(f.at),accountKey(f.accountId),esc(f.symbol),badge(f.side),esc(f.qty),esc(f.entryPrice),esc(f.exitPrice),money(f.pnl),
  ]))
}
function dashboard() {
  const a=findAccount(selectedId)||state.accounts[0]
  const user=findTrader(state.viewerId)
  const selector=`<div class="inline"><select id="pick" aria-label="Trading account">${state.accounts.map(x=>`<option value="${esc(x.id)}" ${x.id===a?.id?'selected':''}>${esc(x.id+' · '+x.plan)}</option>`).join('')}</select></div>`
  const intro=heading('My dashboard',`Welcome, ${user.name}. Your account activity is simulated.`,a?selector:'')
  if(!a) return intro+go('checkout','Start an evaluation','btn primary')
  const limits=state.plans.find(p=>p.id===a.planId)
  const funds=a.status==='funded'
  const trades=state.fills.filter(f=>f.accountId===a.id)
  return intro+`<div class="stack">${user.status==='suspended'?notice('Your trading access is suspended. Contact support to request a review.','warn'):''}${stats([
    ['Account balance',usd(a.balance),'After settled payouts','accounts'],
    ['Net P&L',usd(a.profit),trades.length+' closed trades','fills'],
    ['Trading days',a.days,'Minimum '+state.rules.minDays+' days','calendar'],
    [funds?'Payout capacity':'Profit target',usd(funds?a.available:a.target),funds?'Subject to review':'Evaluation objective','payouts'],
  ])}<div class="cols">${panel('Balance history','Simulated fills before distributions',balanceHistory(a),badge(a.status),false)}
  ${panel('Account limits',a.plan,`<div class="stack">${details([['Starting balance',usd(a.size)],['Peak drawdown',usd(a.drawdown)],['Drawdown limit',usd(limits?.drawdown)],['Maximum daily loss',usd(state.rules.maxDailyLoss)]])}<div class="actions">${funds?go('request','Request payout','btn primary'):go('fills','My fills','btn primary')}${go('support','Get help','btn','')}</div></div>`)}</div>
  ${panel('Recent fills','Latest trades on this account',fillTable(newer(trades).slice(0,5)),go('fills','All fills'),false)}</div>`
}
function checkout() {
  const plans=state.plans.map((p,i)=>`<label class="plan"><div class="line"><input type="radio" name="planId" value="${esc(p.id)}" ${i===0?'checked':''} required><div><b>${esc(p.name)}</b><small>${usd(p.size)} starting balance</small></div></div><b>${usd(p.price)}</b></label>`).join('')
  return heading('New evaluation','Choose a simulated plan to create a new account.')+
    `<div class="stack"><div class="cols">${panel('Choose a plan','One simulated order per account',form('checkout',plans+'<label>Referral code (optional)<input name="code" maxlength="32" autocomplete="off"></label>','Complete demo order'))}
    ${panel('Order details','USD',`<div id="plan-summary">${planTerms(state.plans[0])}</div>`)}</div>
    ${list('My orders',['Order','Plan','Total','Status','Date'],newer(state.orders).map(o=>[accountKey(o.id),esc(o.plan),usd(o.amount,true),badge(o.status),stamp(o.at)]),'',false)}</div>`
}
function planTerms(p) {
  return `<div class="stack">${details([['Plan',p.name],['Profit target',usd(p.target)],['Drawdown limit',usd(p.drawdown)],['Order total',usd(p.price,true)]])}${notice('Simulation only. No card details or payment are required.')}</div>`
}
function fills() {
  return heading('My fills','All closed simulated positions, including fees.')+panel('Trade history',state.fills.length+' fills',fillTable(state.fills),`<label class="filter">${icon('search',16)}<input type="search" aria-label="Filter trades" placeholder="Account or symbol" data-filter></label>`,false)
}
function request() {
  const funded=state.accounts.filter(a=>a.status==='funded')
  const candidates=funded.filter(a=>!state.payouts.some(p=>p.accountId===a.id&&['approved','pending'].includes(p.status)) && a.available>=state.rules.minPayout)
  return heading('Request payout','Submit a simulated request for operator review.')+
    `<div class="stack"><div class="cols">${panel('New request','Only funded accounts with no open requests can apply.',
      candidates.length?form('payout',select('Funded account','accountId',candidates.map(a=>[a.id,a.id+' · '+usd(a.available)+' available']))+`<label>Amount in USD<input type="number" name="amount" min="${Number(state.rules.minPayout)}" step="0.01" required inputmode="decimal"></label>`,'Submit request'):notice('No eligible balance. Check your funded accounts and pending requests.','warn'))}
    ${panel('Payout rules','Amounts shown in USD',details([['Minimum request',usd(state.rules.minPayout)],['Cycle cap',usd(state.rules.payoutCap)],['Minimum days',state.rules.minDays],['Profit split',(state.rules.profitSplit*100)+'%']]))}</div>
    ${list('My payout history',['Request','Account','Amount','Date','Status'],newer(state.payouts).map(p=>[accountKey(p.id),accountKey(p.accountId),usd(p.amount,true),stamp(p.at),badge(p.status)]),'',false)}</div>`
}
function support() {
  return heading('Support','Questions about your simulated account?',action('ticket','Open a case','','primary','plus'))+caseList()
}

/** Present the evaluator evidence separately from the human decision. */
function report(result,id,isPayout) {
  const record=isPayout?state.payouts.find(p=>p.id===id):null
  const flags=(result.flags||[]).map(label)
  const summary=`<div class="row"><div class="line">${icon('spark')}<strong>${esc(label(result.provider||'Rules'))} review</strong></div>${badge(result.decision)}</div>
  <p class="help">${esc(result.summary)}</p>${flags.length?notice(flags.join(' · '),'warn'):notice('No rule flags were returned.')}
  ${details([['Account',record?.accountId||id],...(record?[['Requested',usd(record.amount,true)]]:[]),['Payout capacity',usd(result.available,true)]])}`
  const fields=select('Operator decision','status',[['approved','Approve request'],['denied','Deny request']])+
    '<label>Review note<textarea name="note" required maxlength="500" placeholder="Record the basis for this decision"></textarea></label>'
  modal((isPayout?'Payout ':'Account ')+id,summary+(isPayout?
    form('decide',fields,'Record decision',id):
    `<div>${action('account','Account details',id,'primary')}</div>`))
}
function detail(name,id) {
  if(name==='case'){
    const c=state.cases.find(item=>item.id===id)
    const reply=c.reply?`<h3>Operator reply</h3><p>${esc(c.reply)}</p>`:''
    return modal('Case '+c.id,`<div>${badge(c.status)}</div><h3>${esc(c.subject)}</h3><p>${esc(c.body)}</p>${reply}`+
      (isAdmin()&&c.status==='open'?form('reply','<label>Reply<textarea name="reply" maxlength="1200" required></textarea></label>','Reply and close',id):''))
  }
  if(name==='profile'){
    const t=findTrader(id)
    return modal(t.name,details([['Trader',id],['Email',t.email],['Country',t.country],['Identity',label(t.kyc)],['Access',label(t.status)]])+
      state.accounts.filter(a=>a.traderId===id).map(a=>`<div class="row">${action('account',a.id,a.id)}${badge(a.status)}<strong>${usd(a.balance)}</strong></div>`).join(''))
  }
  if(name==='account') {
    const a=findAccount(id)
    const frozen=a.status==='frozen'
    return modal(a.id,`<div class="row">${person(a.traderId,a.plan)}${badge(a.status)}</div><div><strong>Balance before distributions</strong>${balanceHistory(a)}</div>`+
      details([['Current balance',usd(a.balance,true)],['Account verdict',label(a.verdict)],['Trading days',a.days],['Peak drawdown',usd(a.drawdown)],['Risk score',a.score]])+
      `<div class="actions">${action('evaluate','Evaluate',a.id,'primary','spark')}${a.status!=='failed'?action(frozen?'unfreeze':'freeze',frozen?'Unfreeze':'Freeze',a.id,frozen?'':'danger'):''}</div>`)
  }
  if(name==='detail'||name==='paid'){
    const p=state.payouts.find(item=>item.id===id)
    const base=`<div class="row">${person(p.traderId,p.accountId)}${badge(p.status)}</div>`+
      details([['Amount',usd(p.amount,true)],['Requested',stamp(p.at)],['Notes',p.note||'—'],...(p.receipt?[['Receipt',p.receipt]]:[])])
    if(name==='paid') return modal('Settle '+id,base+notice('Record a simulated payment. No funds will move.')+
      form('decide','<input type="hidden" name="status" value="paid"><label>Settlement note<input required name="note" maxlength="500"></label>','Confirm simulated payment',id))
    return modal('Request '+id,base+`<div class="actions">${action('account','View account',p.accountId,'')}${p.status==='pending'?action('review','Review',id,'primary','spark'):p.status==='approved'?action('paid','Mark paid',id,'primary'):''}</div>`)
  }
  if(name==='ticket') return modal('New support case',form('ticket','<label>Subject<input name="subject" required maxlength="120"></label><label>Message<textarea name="body" required maxlength="1500"></textarea></label>','Submit case'))
}

/** All reads and writes use the same origin and the current session. */
async function call(path,options) {
  const response=await fetch('/api/'+path,options)
  const data=await response.json()
  if(!response.ok||data.error) throw Error(data.error||'Could not load the workspace.')
  return data
}
async function refresh() {
  state=await call('state')
  render()
}
async function submit(command,formElement) {
  if(pending) return
  pending=true
  const buttons=[...document.querySelectorAll('button:not([disabled])')]
  buttons.forEach(b=>{b.disabled=true})
  const errorBox=formElement?.querySelector('[data-error]')
  if(errorBox) errorBox.hidden=true
  let posted=false
  try {
    const {result}=await call('action',{method:'POST',headers:{'content-type':'application/json','x-csrf':state.csrf},body:JSON.stringify(command)})
    posted=true
    if(dialog.open) dialog.close()
    if(command.action==='switchRole'||command.action==='reset') {
      selectedId=undefined
      history.replaceState(null,'',command.role==='trader'?'#dashboard':'#overview')
      closeNav()
    }
    if(command.action==='checkout') selectedId=result.accountId
    await refresh()
    if(command.action==='review'||command.action==='evaluate')return report(result,command.id,command.action==='review')
    if(command.action==='switchRole') return
    if(command.action==='grant'||command.action==='checkout'){
      return modal('Account created',notice('This account is simulated.')+
        details([['Account ID',result.accountId||result.id],['Plan',result.plan]])+go(isAdmin()?'accounts':'dashboard','Open accounts','btn primary'))
    }
    announce(({brand:'Workspace updated.',decide:'Payout status recorded.',payout:'Request submitted.',ticket:'Support case created.',reset:'Demo restored.',reply:'Reply sent and case closed.'})[command.action]||'Changes saved.')
  } catch(err) {
    const message=posted?'Action recorded. Refresh to reload the workspace.':err.message
    if(errorBox&&!posted){errorBox.hidden=false;errorBox.textContent=message}
    else if(dialog.open)modal('Check this action',notice(message,'bad'))
    else announce(message)
  } finally {
    pending=false
    buttons.forEach(b=>{b.disabled=false})
  }
}

function closeNav(){
  document.body.classList.remove('open')
  $('#scrim').hidden=true
  $('[data-do="open-menu"]')?.setAttribute('aria-expanded','false')
}

/** Render a role-scoped section, never an admin route from the trader menu. */
function render() {
  if(!state)return
  const admin=isAdmin(), menu=admin?adminMenu:traderMenu
  const all=Object.values(menu).flat()
  const key=location.hash.slice(1)
  current=all.includes(key)?key:all[0]
  const title=pages[current][0]
  const identity=admin?'Operator':findTrader(state.viewerId)?.name||'Trader'
  document.title=title+' · '+state.brand.name
  if(/^#[a-f0-9]{6}$/i.test(state.brand.accent))document.documentElement.style.setProperty('--accent',state.brand.accent)
  $('#brand').textContent=state.brand.name
  $('#switcher').innerHTML=`<button class="switch" type="button" data-do="role" title="Switch to ${admin?'trader':'operator'} view" aria-label="Switch to ${admin?'trader':'operator'} view">${icon(admin?'overview':'user',16)}${admin?'Operator console':'Trader portal'}${icon('swap',16)}</button>`
  const counts={payouts:waiting().length,cases:openCases().length}
  $('#nav').innerHTML=Object.entries(menu).map(([labelText,keys])=>`<div class="section">${labelText}</div>${keys.map(k=>
    `<a href="#${k}" class="navlink" ${current===k?'aria-current="page"':''}>${icon(pages[k][1],17)}${pages[k][0]}${counts[k]?`<span class="count">${counts[k]}</span>`:''}</a>`
  ).join('')}`).join('')
  $('#identity').innerHTML=`<div class="identity">${avatar(identity)}<div><strong>${esc(identity)}</strong><small>${admin?'Administrator':'Trader'}</small></div></div>`
  $('#bar').innerHTML=`<div class="path"><button class="iconbtn menu" data-do="open-menu" aria-label="Open menu" aria-expanded="false">${icon('menu',21)}</button><span>${admin?'Operations':'Trader portal'}</span>${icon('more',14)}<strong>${title}</strong></div>
    <div class="actions"><span class="pill good">Simulation</span><button class="iconbtn" data-do="refresh" aria-label="Refresh workspace" title="Refresh workspace">${icon('reload',17)}</button>
    <button class="baritem" data-do="role">${icon('swap',15)}${admin?'Trader view':'Operator view'}</button></div>`
  $('#main').innerHTML=pages[current][2]()
}

document.addEventListener('submit',event=>{
  const formElement=event.target
  if(!formElement.matches('form[data-action]'))return
  event.preventDefault()
  const fields=Object.fromEntries(new FormData(formElement))
  for(const [k,v] of Object.entries(fields))fields[k]=v.trim().replace(/[\r\n]+/g,' ')
  if(formElement.dataset.id)fields.id=formElement.dataset.id
  if(fields.amount)fields.amount=Number(fields.amount)
  submit({action:formElement.dataset.action,...fields},formElement)
})
document.addEventListener('click',async event=>{
  if(event.target.closest('#scrim, #nav a'))closeNav()
  if(event.target.closest('dialog a'))dialog.close()
  const button=event.target.closest('button[data-do]')
  if(!button||pending)return
  const name=button.dataset.do,id=button.dataset.id
  if(name==='open-menu'){
    $('#scrim').hidden=false
    document.body.classList.add('open')
    button.setAttribute('aria-expanded','true')
    return $('#rail .switch').focus()
  }
  if(name==='close')return dialog.close()
  if(name==='refresh'){
    try {await refresh();announce('Workspace refreshed.')} catch(e){announce(e.message)}
    return
  }
  if(name==='role')return submit({action:'switchRole',role:isAdmin()?'trader':'admin'})
  if(['evaluate','review'].includes(name))return submit({action:name,id})
  if(['traderStatus','verify','freeze','unfreeze','affiliate','reset'].includes(name)){
    const status=name==='traderStatus'?(findTrader(id).status==='active'?'suspended':'active'):
      name==='affiliate'?(state.affiliates.find(x=>x.id===id).status==='active'?'paused':'active'):''
    const title=name==='reset'?'Restore initial demo data':button.textContent.trim()+' '+id
    return modal(title,form(name,(status?`<input type="hidden" name="status" value="${status}">`:'')+
      notice(name==='reset'?'This removes changes across all demo sessions.':'This updates the local simulation and its audit log.','warn'),'Confirm',id,name==='reset'?'danger':'primary'))
  }
  detail(name,id)
})
document.addEventListener('change',event=>{
  if(event.target.id==='pick'){selectedId=event.target.value;render()}
  if(event.target.name==='planId'&&$('#plan-summary'))$('#plan-summary').innerHTML=planTerms(state.plans.find(p=>p.id===event.target.value))
})
document.addEventListener('input',event=>{
  if(!event.target.matches('[data-filter]'))return
  const card=event.target.closest('.card'),term=event.target.value.toLowerCase().trim()
  for(const row of card.querySelectorAll('tbody tr'))row.hidden=!row.textContent.toLowerCase().includes(term)
  card.querySelector('[data-empty]').hidden=Boolean(card.querySelector('tbody tr:not([hidden])'))
})
document.addEventListener('keydown',event=>{if(event.key==='Escape')closeNav()})
window.addEventListener('hashchange',()=>{if(dialog.open)dialog.close();closeNav();render();window.scrollTo(0,0)})
window.matchMedia('(min-width:1001px)').addEventListener('change',closeNav)
refresh().catch(e=>{$('#main').innerHTML=notice(e.message,'bad')+action('refresh','Try again','','primary')})
