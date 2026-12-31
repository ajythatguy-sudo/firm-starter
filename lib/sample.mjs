/** Build fictitious accounts with closed trades. All dollar amounts are simulated. */
export function seed(now=Date.now()){
  const ago=(day,minutes=0)=>new Date(now - 86400000*day - 60000*minutes).toISOString()
  const plans=[{id:'p1',name:'Starter 25K',size:25000,price:59,target:1500,drawdown:1200},
    {id:'p2',name:'Core 50K',size:50000,price:99,target:3000,drawdown:2000},
    {id:'p3',name:'Plus 100K',size:100000,price:159,target:6000,drawdown:3500}]
  const traders=['Rowan Kim','Maya Brooks','Leo Cruz','Sam Nguyen','Riley Park','Theo Wells',
    'Taylor Cole','Kai Morgan','Dani Chen','Robin Blake','Devin Stone','Sky Rivera'].map((name,i)=>({
    id:'T-'+(801+i),name,email:'trader'+(i+1)+'@example.test',country:['US','CA','GB','US','AU'][i%5],
    kyc:i===5||i===9?'pending':'verified',status:i===10?'suspended':'active',deviceHash:'demo-device-'+(i===3?2:i),
    ipHash:'demo-network-'+(i===3?2:i),bankHash:'demo-bank-'+(i===3?2:i),documentHash:'demo-document-'+i
  }))
  const accounts=[],fills=[],orders=[]
  traders.forEach((trader,i)=>{
    const plan=plans[[1,2,1,1,0,1,2,0,1,2,0,1][i]]
    const status=['funded','funded','funded','funded','evaluation','evaluation','funded','evaluation','funded','evaluation','frozen','failed'][i]
    const id='PF-'+(10240+i),traderId=trader.id
    accounts.push({id,traderId,plan:plan.name,planId:plan.id,size:plan.size,status,target:plan.target})
    orders.push({id:'O-'+(710+i),traderId,accountId:id,plan:plan.name,amount:plan.price,status:'paid',at:ago(20+i)})
    const days=status==='funded'?14:8
    for(let j=0;j<days;j++){
      const active=i===3?2:i
      let pnl=[360,-115,435,250,370,-180,520,240,-90,380,455,260,310,420][(j+active)%14]
      if(status!=='funded') pnl=Math.round(pnl*0.45/5)*5
      if(i===11&&j===7) pnl=-2500
      const side=j%3===0?'short':'long',at=ago(days-j,active*19)
      const qty=1,entryPrice=20000+j*21+active*15
      fills.push({id:'F-'+(fills.length+1),accountId:id,traderId,symbol:'NQ',qty,quantity:qty,side,at,openedAt:new Date(Date.parse(at)-240000).toISOString(),closedAt:at,fees:0,pointValue:20,entryPrice,exitPrice:entryPrice+(side==='short'?-1:1)*pnl/20,mae:Math.max(65,-pnl+20),pnl})
    }
  })
  const payouts=[ [1,950,'pending'],[2,600,'pending'],[6,750,'approved'],[8,1050,'paid'],[3,500,'denied'] ].map(([i,amount,status],j)=>({
    id:'P-'+(900+j),accountId:accounts[i].id,traderId:traders[i].id,amount,status,at:ago(j+1,15),note:['Awaiting review','Check overlap','Reviewed by operator','Demo receipt recorded','Overlapping evidence'][j]
  }))
  const cases=['How do I request a payout?','Please check my trading days','When is my reset available?','Can I update my profile?'].map((subject,i)=>({id:'S-'+(310+i),traderId:traders[i].id,subject,body:subject,status:i===2?'closed':'open',at:ago(i,90),reply:i===2?'The simulated reset is available in your dashboard.':''}))
  const affiliates=['North Desk','Daily Tape','Open Notes'].map((name,i)=>({id:'R-'+(40+i),name,code:['NORTH','TAPE','OPEN'][i],referrals:[7,4,1][i],commission:[88,53,9][i],status:'active'}))
  const providers=[['Market data','Trading'],['Identity verification','KYC'],['Card processor','Checkout'],['Transfer rail','Settlement'],['Email','Notifications'],['AI reviewer','Review']].map(([name,category])=>({name,category,status:'Simulated'}))
  const audit=payouts.map((p,i)=>({id:'E-'+i,actor:'operator',action:'payout.'+p.status,target:p.id,at:p.at}))
  return {brand:{name:'Pilot Firm',accent:'#19695b'},viewerId:traders[0].id,traders,accounts,fills,orders,payouts,cases,affiliates,providers,plans,audit,
    rules:{maxDrawdown:2000,maxDailyLoss:1000,minDays:5,winningDay:100,minWinningDays:3,consistency:0.45,maxContracts:5,maxMAE:900,profitSplit:0.8,payoutCap:2000,minPayout:100,reserve:500}}
}
