import {test} from 'node:test'
import assert from 'node:assert/strict'
import {evaluate} from '../lib/evaluate.mjs'
import {assessFraud} from '../lib/fraud.mjs'
import {review} from '../lib/review.mjs'

const account = {id:'demo',traderId:'person',startingBalance:30000,phase:'evaluation',kycVerified:true}
const funded = {...account,phase:'funded'}
const trader = {id:'person',kycVerified:true}
const fills = [1,2,3,4].map(i => ({
  id:'trial-'+i, traderId:'person', accountId:'demo',symbol:'SIM',
  quantity:2,side:i%2?'long':'short',entryPrice:500,exitPrice:i%2?525:475,pointValue:10,fees:2,mae:100,
  openedAt:`2028-03-0${i}T14:00:00Z`,closedAt:`2028-03-0${i}T14:05:00Z`
}))

test('realized results sort closed fills, apply direction, subtract fees and retain the original',()=>{
  const original=structuredClone(fills).reverse()
  const value=evaluate(account,original)
  assert.equal(value.status,'passed')
  assert.equal(value.metrics.balance,31992)
  assert.equal(value.metrics.winningDays,4)
  assert.equal(value.metrics.consistency,0.25)
  assert.equal(value.payout.available,0)
  assert.deepEqual(original,[...fills].reverse())
})

test('a recovered loss still breaches intraday, trailing and adverse limits',()=>{
  const bad={...fills[0],id:'bad',exitPrice:450,mae:1400}
  const result=evaluate(account,[bad,...fills])
  assert.equal(result.status,'breached')
  assert.deepEqual(result.breaches,['daily_loss','trade_mae'])
  assert.equal(result.metrics.maxDailyLoss,1002)
  assert.equal(result.metrics.netPnl,990)
  const peak=evaluate(account,[fills[0],{...fills[1],exitPrice:562.4}])
  assert.equal(peak.metrics.maxDrawdown,1250)
  assert.ok(peak.breaches.includes('trailing_drawdown'))
})

test('a single large day fails the profit concentration check',()=>{
  const result=evaluate(account,[{...fills[0],exitPrice:600},...fills.slice(1)])
  assert.equal(result.status,'pending')
  assert.deepEqual(result.reasons,['consistency'])
})

test('simultaneous positions aggregate contracts but adjacent orders release capacity',()=>{
  const simultaneous={...fills[0],id:'overlap',quantity:7}
  assert.ok(evaluate(account,[fills[0],simultaneous]).breaches.includes('position_size'))
  const next={...simultaneous,openedAt:fills[0].closedAt,closedAt:'2028-03-01T14:07:00Z'}
  assert.equal(evaluate(account,[fills[0],next]).metrics.maxContracts,7)
})

test('session boundaries respect daylight saving time in Chicago',()=>{
  const row=(time,id)=>({...fills[0],id,openedAt:time,closedAt:time})
  const days=evaluate(account,[row('2028-03-02T22:59:00Z','a'),row('2028-03-02T23:00:00Z','b'),
    row('2028-03-14T21:59:00Z','c'),row('2028-03-14T22:00:00Z','d')])
  assert.deepEqual(days.sessions.map(s=>s.date),['2028-03-01','2028-03-02','2028-03-13','2028-03-14'])
})

test('payout applies reserve then split then cap and cannot exceed available funds',()=>{
  const result=evaluate(funded,fills,{payoutCap:2000})
  assert.equal(result.payout.available,1353.6)
  assert.equal(result.status,'eligible')
  assert.equal(result.payout.manualApprovalRequired,true)
  assert.equal(evaluate(funded,fills).payout.available,1200)
  for (const requestedPayout of [1200.01,10]) {
    assert.equal(evaluate({...funded,requestedPayout},fills).payout.eligible,false)
  }
})

test('incomplete evidence or identity blocks payouts',()=>{
  for (const flag of [{identityHold:true},{kycVerified:false},{historyComplete:false},{hasOpenPositions:true}]) {
    assert.equal(evaluate({...funded,...flag},fills).status,'review')
  }
  assert.equal(evaluate(funded,[...fills.slice(0,3),{...fills[3],mae:null}]).payout.available,0)
})

test('reject ambiguous timestamps, duplicate IDs, invalid terms and cross-account trades',()=>{
  for(const change of [{accountId:'another'},{traderId:'another'},{quantity:-1},{fees:NaN},
    {closedAt:'2028-03-01'},{openedAt:'2028-02-31T00:00:00Z'},{mae:-1},{side:'other'}]) {
    assert.throws(()=>evaluate(account,[{...fills[0],...change}]))
  }
  assert.throws(()=>evaluate(account,[fills[0],fills[0]]))
  assert.throws(()=>evaluate(account,[],{profitSplit:1.01}))
})

test('a shared network alone, blank identifiers and self matches never imply fraud',()=>{
  const result=assessFraud({...trader,ipHash:'demo',bankHash:''},[
    {...trader,ipHash:'demo'},{id:'other',ipHash:'demo',bankHash:''}])
  assert.equal(result.requiresReview,false)
  assert.equal(result.score,5)
  assert.equal(result.signals.length,1)
})

test('matching fills plus reused documents create high triage risk, and never reveal identifiers',()=>{
  const matches=fills.map((f,i)=>({...f,traderId:'peer',id:'peer-'+i}))
  const p={id:'peer',documentHash:'unpublished'}
  const risk=assessFraud({...trader,documentHash:p.documentHash},[p],fills,matches)
  assert.deepEqual(risk.signals.map(s=>s.code),['document_overlap','synchronized_entries'])
  assert.equal(risk.level,'high')
  assert.equal(risk.requiresReview,true)
  assert.ok(!JSON.stringify(risk).includes(p.documentHash))
  const mirrored=matches.map(t=>({...t,side:t.side==='long'?'short':'long'}))
  assert.equal(assessFraud(trader,[p],fills,mirrored).signals[0].code,'mirrored_entries')
  assert.equal(assessFraud(trader,[p],fills,[matches[0],matches[0],matches[0]]).signals.length,0)
})

test('AI is offline by default and sends only allowlisted signals when opted in',async t=>{
  const info={evaluation:{...evaluate(funded,fills),flags:['identity_hold','private_value'],private:'private_value'},
    fraud:assessFraud(trader)}
  const mock=t.mock.method(globalThis,'fetch',async(url,init)=>{
    assert.equal(init.redirect,'error')
    assert.ok(!init.body.includes('private_value'))
    assert.ok(!init.body.includes('31992'))
    assert.ok(init.body.includes('identity_hold'))
    const block=url.includes('openai')?{output:[{content:[{type:'output_text',text:'Inspect.'}]}]}
      :{content:[{type:'text',text:'Inspect.'}]}
    return new Response(JSON.stringify(block))
  })
  const config={apiKey:'fixture',model:'fixture',provider:'anthropic'}
  assert.equal((await review(info,config)).status,'offline')
  assert.equal(mock.mock.callCount(),0)
  for(const provider of ['anthropic','openai']) {
    const result=await review(info,{...config,provider,enabled:true})
    assert.equal(result.status,'complete')
    assert.equal(result.requiresHumanReview,true)
    assert.equal(result.summary,'Inspect.')
  }
  assert.equal(mock.mock.callCount(),2)
})

test('provider failures fall back to a local review without returning provider error details',async t=>{
  t.mock.method(globalThis,'fetch',async()=>{ throw new Error('private_error') })
  const out=await review({evaluation:evaluate(account,fills),fraud:assessFraud(trader)},
    {provider:'openai',apiKey:'fixture',model:'fixture',enabled:true})
  assert.equal(out.status,'unavailable')
  assert.ok(!JSON.stringify(out).includes('private_error'))
})
