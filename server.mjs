import {createServer} from 'node:http'
import {DatabaseSync} from 'node:sqlite'
import {randomBytes} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {mkdirSync} from 'node:fs'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {act,snapshot} from './lib/operations.mjs'
import {seed} from './lib/sample.mjs'
const token=()=>randomBytes(32).toString('hex')
const publicDir=new URL('./public/',import.meta.url)
const formats={html:'text/html',js:'text/javascript',css:'text/css',svg:'image/svg+xml',png:'image/png',woff2:'font/woff2'}
/** A local-only simulator. Role selection models the two views and is deliberately not authentication. */
export function simulator(location=':memory:'){
  const db=new DatabaseSync(location)
  db.exec('CREATE TABLE IF NOT EXISTS simulation(id INTEGER PRIMARY KEY, state TEXT NOT NULL, revision INTEGER NOT NULL)')
  db.prepare('INSERT OR IGNORE INTO simulation VALUES (1,?,0)').run(JSON.stringify(seed()))
  const sessions=new Map()
  const server=createServer(async(req,res)=>{
    res.setHeader('Cache-Control','no-store')
    res.setHeader('Content-Security-Policy',"default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'")
    res.setHeader('X-Content-Type-Options','nosniff')
    const reply=(status,obj)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(obj))}
    const port=server.address().port,host=req.headers.host
    if(!['localhost:'+port,'127.0.0.1:'+port].includes(host))return reply(403,{error:'Local demo only'})
    const url=new URL(req.url,'http://'+host)
    try{
      if(req.method==='GET'&&url.pathname==='/api/health')return reply(200,{ok:true,mode:'simulator'})
      if(req.method==='GET'&&!url.pathname.startsWith('/api/')){
        const name=url.pathname==='/'?'index.html':url.pathname.slice(1),ext=name.split('.').at(-1)
        if(!/^[A-Za-z0-9_-]+\.[a-z0-9]+$/.test(name)||!Object.hasOwn(formats,ext))return reply(404,{error:'Unknown file'})
        const file=await readFile(new URL(name,publicDir))
        res.writeHead(200,{'Content-Type':formats[ext]});return res.end(file)
      }
      if(req.headers.origin&&req.headers.origin!=='http://'+host)return reply(403,{error:'Origin mismatch'})
      let sid=req.headers.cookie?.match(/(?:^|; )demo=([a-f0-9]{64})(?:;|$)/)?.[1]
      if(req.method==='GET'&&url.pathname==='/api/state'&&!sessions.has(sid)){
        if(sessions.size>=128)sessions.delete(sessions.keys().next().value)
        sid=token();sessions.set(sid,{role:'admin',csrf:token()})
        res.setHeader('Set-Cookie','demo='+sid+'; HttpOnly; SameSite=Strict; Path=/')
      }
      const session=sessions.get(sid)
      if(!session)return reply(401,{error:'Open the dashboard first'})
      const {state,revision}=db.prepare('SELECT * FROM simulation WHERE id=1').get()
      const s=JSON.parse(state)
      if(req.method==='GET'&&url.pathname==='/api/state')return reply(200,snapshot(s,session))
      if(req.method!=='POST'||url.pathname!=='/api/action')return reply(404,{error:'Unknown route'})
      if(req.headers['x-csrf']!==session.csrf)return reply(403,{error:'Invalid request token'})
      if(req.headers['content-type']?.split(';')[0]!=='application/json')return reply(415,{error:'Use JSON'})
      let json=''
      req.setEncoding('utf8')
      for await (const buf of req){json+=buf;if(json.length>8192)return reply(413,{error:'Request too large'})}
      const input=JSON.parse(json)
      if(!input||Array.isArray(input)||typeof input!=='object')return reply(400,{error:'Expected a command'})
      const result=await act(s,session,input)
      if(input.action!=='switchRole'){
        const update=db.prepare('UPDATE simulation SET state=?,revision=revision+1 WHERE id=1 AND revision=?').run(JSON.stringify(s),revision)
        if(!update.changes)return reply(409,{error:'Workspace changed. Refresh and retry.'})
      }
      return reply(200,{ok:true,result})
    } catch(err){
      if(err.code==='ENOENT')return reply(404,{error:'Unknown file'})
      if(err.status)return reply(err.status,{error:err.message})
      if(err instanceof SyntaxError||err instanceof TypeError)return reply(400,{error:'Malformed request'})
      return reply(500,{error:'Simulation error'})
    }
  })
  server.on('close',()=>db.close())
  return server
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  const port=Number(process.env.PORT||4173)
  const folder=new URL('./data/',import.meta.url)
  mkdirSync(folder,{recursive:true,mode:0o700})
  simulator(fileURLToPath(new URL('demo.sqlite',folder))).listen(port,'127.0.0.1',()=>console.log('Pilot Firm simulator • http://127.0.0.1:'+port))
}
