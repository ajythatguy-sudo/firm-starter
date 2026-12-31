import test from 'node:test'
import assert from 'node:assert/strict'
import {simulator} from '../server.mjs'

/** Each test uses a fresh in-memory store with no provider connections. */
async function local(t){
  const app=simulator(),base='http://127.0.0.1:4173'
  app.address=()=>({port:4173})
  t.after(()=>app.emit('close'))
  // Exercise the real Node request handler with in-memory streams, including
  // session, host and CSRF checks. No TCP port or external service is needed.
  const fetch=(url,init={})=>new Promise((resolve,reject)=>{
    const request={url:new URL(url).pathname,method:init.method||'GET',headers:{host:'127.0.0.1:4173',...init.headers},setEncoding(){},
      async *[Symbol.asyncIterator](){if(init.body)yield init.body}}
    const headers=new Headers()
    const response={setHeader(k,v){headers.set(k,v)},writeHead(status){this.status=status},
      end(data){resolve({status:this.status,headers,json:async()=>JSON.parse(data)})}}
    app.listeners('request')[0](request,response).catch(reject)
  })
  const r=await fetch(base+'/api/state'),cookie=r.headers.get('set-cookie').split(';')[0]
  const state=await r.json()
  const read=()=>fetch(base+'/api/state',{headers:{cookie}}).then(x=>x.json())
  const post=async (action,params={},expected=200,headers={})=>{
    const res=await fetch(base+'/api/action',{method:'POST',headers:{cookie,'x-csrf':state.csrf,'content-type':'application/json',...headers},body:JSON.stringify({action,...params})})
    const json=await res.json();assert.equal(res.status,expected,JSON.stringify(json));return json.result
  }
  return {post,read,state}
}
test('request integrity, scope, failed order rollback and support',async t=>{
  const {post,read,state}=await local(t)
  await post('reset',{},403,{'x-csrf':'bad'})
  await post('reset',{},403,{origin:'https://elsewhere.invalid'})
  await post('switchRole',{role:'trader'})
  const me=await read();assert.equal(me.traders.length,1);assert.equal(me.audit.length,0)
  assert.ok(!JSON.stringify(me).includes('bankHash'))
  await post('grant',{traderId:me.viewerId,planId:'p1'},403)
  await post('checkout',{planId:'p1',code:'unknown'},422)
  assert.equal((await read()).accounts.length,me.accounts.length)
  const order=await post('checkout',{planId:'p1',code:'NORTH'})
  assert.equal((await read()).accounts[0].id,order.accountId)
  const ticket=await post('ticket',{subject:'Review',body:'Please check my sessions'})
  await post('switchRole',{role:'admin'})
  await post('reply',{id:ticket.id,reply:'Resolved'})
  assert.equal((await read()).cases[0].status,'closed')
  assert.equal((await read()).affiliates[0].referrals,state.affiliates[0].referrals+1)
})
test('fraud overlap holds and duplicate settlement cannot advance',async t=>{
  const {post,state}=await local(t)
  const hold=state.payouts[1]
  assert.equal((await post('review',{id:hold.id})).decision,'review')
  await post('decide',{id:hold.id,status:'approved'},422)
  const id=state.payouts[0].id
  await post('decide',{id,status:'approved'},422)
  const result=await post('review',{id});assert.ok(result.advisory)
  await post('decide',{id,status:'approved'})
  await post('decide',{id,status:'paid'})
  await post('decide',{id,status:'paid'},422)
})
test('payout ownership, holds and one pending request per account',async t=>{
  const {post,state}=await local(t), accountId=state.accounts[0].id
  await post('freeze',{id:accountId});await post('payout',{accountId,amount:250},422)
  await post('unfreeze',{id:accountId})
  await post('switchRole',{role:'trader'})
  await post('payout',{accountId:state.accounts[2].id,amount:250},422)
  await post('payout',{accountId,amount:2001},422)
  await post('payout',{accountId,amount:250})
  await post('payout',{accountId,amount:250},422)
})
test('grants, branding, hold and reset work end to end',async t=>{
  const {read,state,post}=await local(t)
  await post('brand',{name:'Paper House',accent:'#063842'})
  await post('brand',{name:'<script>',accent:'#063842'},422)
  assert.equal((await read()).brand.name,'Paper House')
  const a=await post('grant',{traderId:state.viewerId,planId:'p3'})
  assert.equal((await read()).accounts[0].id,a.id)
  await post('traderStatus',{id:state.viewerId,status:'suspended'})
  await post('grant',{traderId:state.viewerId,planId:'p3'},422)
  await post('reset');assert.equal((await read()).brand.name,state.brand.name)
})
