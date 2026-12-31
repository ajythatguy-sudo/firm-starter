import {randomUUID} from 'node:crypto'
import {evaluate} from './evaluate.mjs'
import {assessFraud} from './fraud.mjs'
import {review} from './review.mjs'
import {seed} from './sample.mjs'
const key=prefix=>prefix+'-'+randomUUID().slice(0,8)
const now=()=>new Date().toISOString()
function check(ok,message){ if(!ok)throw Object.assign(new Error(message),{status:422}) }
function row(items,id){const item=items.find(x=>x.id===id);check(item,'Record not found');return item}
function text(x,max=500){check(typeof x==='string'&&x.trim()&&x.length<=max&&!/[<>\u0000-\u001f]/.test(x),'Enter valid plain text');return x.trim()}
/** Recompute the account from the fill ledger, then compare with other identities. */
export function evidence(s,a,requestedPayout){
  const trader=row(s.traders,a.traderId), fills=s.fills.filter(f=>f.accountId===a.id)
  const enriched=s.traders.map(t=>({...t,kycVerified:t.kyc==='verified'}))
  const fraud=assessFraud(row(enriched,a.traderId),enriched.filter(t=>t.id!==a.traderId),fills,s.fills.filter(f=>f.traderId!==a.traderId))
  const plan=row(s.plans,a.planId)
  const evaluation=evaluate({id:a.id,traderId:a.traderId,startingBalance:a.size,phase:a.status==='funded'?'funded':'evaluation',
    kycVerified:trader.kyc==='verified',identityHold:trader.status!=='active',...(requestedPayout?{requestedPayout}:{})},fills,{...s.rules,profitTarget:plan.target,maxDrawdown:plan.drawdown})
  const flags=[...new Set([...evaluation.flags,...evaluation.breaches,...fraud.signals.map(x=>x.code)])]
  const paid=s.payouts.filter(p=>p.accountId===a.id&&p.status==='paid').reduce((t,p)=>t+p.amount,0)
  const available=Math.max(0,Math.round((evaluation.payout.available-paid)*100)/100)
  return {evaluation,fraud,flags,available,paid}
}
/** Return a role-specific view without device, payout-destination or identity fingerprints. */
export function snapshot(s,session){
  const admin=session.role==='admin',own=x=>admin||x.traderId===s.viewerId
  const accounts=s.accounts.filter(own).map(a=>{
    const {evaluation:e,fraud,flags,available,paid}=evidence(s,a)
    const curve=[a.size]
    for(const f of s.fills.filter(f=>f.accountId===a.id))curve.push(curve.at(-1)+f.pnl)
    return {...a,profit:e.metrics.netPnl,balance:e.metrics.balance-paid,days:e.metrics.tradingDays,drawdown:e.metrics.maxDrawdown,
      curve,available,score:admin?fraud.score:0,risk:admin?fraud.level:'low',flags:admin?flags:[],verdict:e.status}
  })
  return {brand:s.brand,viewerId:s.viewerId,csrf:session.csrf,role:session.role,rules:s.rules,plans:s.plans,accounts,
    traders:s.traders.filter(t=>admin||t.id===s.viewerId).map(({id,name,email,kyc,status,country})=>({id,name,email,kyc,status,country})),
    fills:s.fills.filter(own).sort((a,b)=>b.at.localeCompare(a.at)),orders:s.orders.filter(own),cases:s.cases.filter(own),
    payouts:s.payouts.filter(own).map(p=>admin?p:{...p,note:''}),affiliates:admin?s.affiliates:[],audit:admin?s.audit:[],providers:admin?s.providers:[]}
}
/** Create a simulated account from a known plan, without contacting a trading provider. */
function issue(s,traderId,planId){
  const plan=row(s.plans,planId);check(row(s.traders,traderId).status==='active','Trader is suspended')
  const a={id:key('PF'),traderId,plan:plan.name,planId,size:plan.size,status:'evaluation',target:plan.target}
  s.accounts.unshift(a);return a
}
const options=()=>({enabled:process.env.DEMO_AI==='enabled',provider:process.env.DEMO_AI_PROVIDER,model:process.env.DEMO_AI_MODEL,apiKey:process.env.DEMO_AI_KEY})
/** Validate one simulation command. The server persists a new version only on success. */
export async function act(s,session,b){
  check(b&&typeof b.action==='string','Missing action')
  const {id,action}=b,admin=session.role==='admin',traderId=s.viewerId
  if(action==='switchRole'){check(['admin','trader'].includes(b.role),'Invalid role');session.role=b.role;return {role:b.role}}
  if(!admin&&!['checkout','ticket','payout'].includes(action))throw Object.assign(new Error('Administrator action'),{status:403})
  if(!admin)check(row(s.traders,traderId).status==='active'||action==='ticket','Trader is suspended')
  let result={},target=id||b.accountId||b.traderId||'workspace'
  switch(action){
    case 'reset': Object.assign(s,seed());break
    case 'grant': result=issue(s,b.traderId,b.planId);break
    case 'traderStatus': check(['active','suspended'].includes(b.status),'Unknown status');row(s.traders,id).status=b.status;break
    case 'verify': row(s.traders,id).kyc='verified';break
    case 'freeze': {const a=row(s.accounts,id);check(['funded','evaluation'].includes(a.status),'Account unavailable');a.prior=a.status;a.status='frozen';break}
    case 'unfreeze': {const a=row(s.accounts,id);check(a.status==='frozen','Account is not frozen');a.status=a.prior||'evaluation';delete a.prior;break}
    case 'evaluate': case 'review': {
      const p=action==='review'?row(s.payouts,id):null,a=row(s.accounts,p?.accountId||id)
      const {evaluation,fraud,flags,available}=evidence(s,a,p?.amount)
      const report=await review({evaluation,fraud},options())
      result={summary:report.summary,flags:[...new Set([...flags,...evaluation.reasons])],decision:fraud.requiresReview||a.status==='frozen'?'review':evaluation.status,available,advisory:true,provider:report.provider}
      if(p){p.reviewed=true;p.note=result.summary}
      break
    }
    case 'checkout':{
      const plan=row(s.plans,b.planId),a=issue(s,traderId,b.planId)
      if(b.code){const affiliate=s.affiliates.find(x=>x.code===b.code.toUpperCase()&&x.status==='active');check(affiliate,'Invalid affiliate code');affiliate.referrals++;affiliate.commission=Math.round((affiliate.commission+plan.price*0.1)*100)/100}
      result={id:key('O'),traderId,accountId:a.id,amount:plan.price,plan:plan.name,status:'paid',at:now()};s.orders.unshift(result);break
    }
    case 'payout':{
      const a=row(s.accounts,b.accountId),amount=b.amount
      check(a.traderId===traderId&&a.status==='funded','Select your funded account')
      check(Number.isFinite(amount)&&Math.round(amount*100)/100===amount&&amount>=s.rules.minPayout,'Invalid amount')
      check(!s.payouts.some(p=>p.accountId===a.id&&['approved','pending'].includes(p.status)),'A request is already open')
      const {evaluation,available}=evidence(s,a,amount)
      check(evaluation.payout.eligible&&amount<=available,'Amount or account is ineligible. Available $'+available)
      result={id:key('P'),accountId:a.id,traderId,amount,status:'pending',note:'Awaiting review',at:now()};s.payouts.unshift(result);break
    }
    case 'decide': {
      const p=row(s.payouts,id),a=row(s.accounts,p.accountId)
      check((p.status==='pending'&&['approved','denied'].includes(b.status))||(p.status==='approved'&&b.status==='paid'),'Invalid payout transition')
      if(b.status!=='denied'){
        const ev=evidence(s,a,p.amount)
        check(a.status==='funded'&&row(s.traders,a.traderId).status==='active'&&ev.evaluation.payout.eligible&&p.amount<=ev.available,'Eligibility check failed')
        check(!ev.fraud.requiresReview,'Resolve the risk hold first')
        check(b.status!=='approved'||p.reviewed,'Run review before approval')
      }
      p.status=b.status;p.note=b.note?text(b.note):'Operator marked '+b.status
      if(b.status==='paid')p.receipt=key('SIM')
      result=p;break
    }
    case 'ticket':result={id:key('S'),traderId,subject:text(b.subject,120),body:text(b.body,1500),status:'open',reply:'',at:now()};s.cases.unshift(result);break
    case 'reply':{const c=row(s.cases,id);c.reply=text(b.reply,1200);c.status='closed';break}
    case 'affiliate':check(['active','paused'].includes(b.status),'Unknown status');row(s.affiliates,id).status=b.status;break
    case 'brand':check(/^#[a-f0-9]{6}$/i.test(b.accent),'Use a hex color');s.brand={name:text(b.name,44),accent:b.accent};break
    default:check(false,'Unknown command')
  }
  s.audit.unshift({id:key('E'),at:now(),actor:admin?'operator':traderId,action:action+(b.status?'.'+b.status:''),target:result.id||target})
  return result
}
