import {DatabaseSync} from 'node:sqlite'
import {readFileSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
import {resolve} from 'node:path'
import {assert,recent,validate} from './network.js'

let last,flight
async function reference() {
  const r=await fetch('https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml',{redirect:'error',signal:AbortSignal.timeout(5000)})
  assert(r.ok)
  const xml=await r.text()
  const date=xml.match(/<Cube time=['"]([\d-]{10})['"]/i)?.[1]
  const usd=xml.match(/<Cube currency=['"]USD['"] rate=['"](\d{1,2}\.\d{1,8})['"]/i)?.[1]
  assert(recent(date) && Number(usd)>0)
  return {currency:'EUR',usd,date}
}
async function quote(){
  if (!last || last.until<Date.now() || !recent(last.data.date)) {
    flight ??= reference().finally(()=>{flight=null})
    last={data:await flight,until:Date.now()+900000}
  }
  return last.data
}

export async function start(env) {
  process.umask(0o077)
  assert(env.EPAY_DIR)
  const root=pathToFileURL(resolve(env.EPAY_DIR)+'/')
  const {configuration,callback}=await import(new URL('protocol.js',root))
  const {gateway}=await import(new URL('gateway.js',root))
  const {createCollect}=await import(new URL('../Stapleport_Collect_SDK/index.js',root))
  const cfg=configuration(env)
  const port=Number(env.EPAY_PORT || 3000)
  assert(Number.isInteger(port) && port>0 && port<=65535)
  const client=createCollect({network:cfg.network,treasury:cfg.treasury,rpcUrl:env.EPAY_RPC_URL,serviceToken:env.EPAY_SERVICE_TOKEN})
  const app=gateway(cfg,client)
  const db=new DatabaseSync(cfg.database,{readOnly:true})
  const query=db.prepare('SELECT * FROM orders WHERE page_id=?')
  const [original]=app.server.listeners('request')
  assert(original && app.server.listenerCount('request')===1)
  const asset=file=>readFileSync(new URL('./host/'+file,import.meta.url))
  const html=asset('index.html'),css=asset('checkout.css'),js=asset('checkout.js')
  app.server.off('request',original)
  app.server.on('request',async(req,res)=>{
    const path=req.url
    if (req.method!=='GET' || !/^\/(fx\/eur$|pay\/|status\/)/.test(path)) return original.call(app.server,req,res)
    const reply=(body,type='application/json',code=200)=>{
      res.writeHead(code,{'Content-Type':type+'; charset=utf-8','Cache-Control':'no-store','X-Frame-Options':'DENY',
        'Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','Content-Security-Policy':"frame-ancestors 'none'"})
      res.end(type==='application/json'?JSON.stringify(body):body)
    }
    try {
      if (path==='/fx/eur') return reply(await quote())
      if (path==='/pay/checkout.js') return reply(js,'text/javascript')
      if (path==='/pay/checkout.css') return reply(css,'text/css')
      const id=path.match(/^\/(pay|status)\/([a-f0-9]{32})$/)
      const row=id && query.get(id[2])
      if (!row?.invoice) return reply('Order not found','text/plain',404)
      if (id[1]==='pay') return reply(html,'text/html')
      const inv=JSON.parse(row.invoice),order=JSON.parse(row.order_data)
      const {address,chainId,amount,symbol,expiresAt,token}=inv
      assert(inv.network===cfg.network && inv.treasury.toLowerCase()===cfg.treasury.toLowerCase() &&
        inv.channel===row.trade_no && amount===order.money && symbol===cfg.type.toUpperCase())
      const invoice=validate({id:id[2],address,chainId,amount,symbol,expiresAt,token})
      const state=row.state==='pending' && (!row.check_at || Date.now()-row.check_at>60000)?'unavailable':row.state
      const back=cfg.live && state==='paid' && order.redirect ? callback(row,cfg,true).href : null
      return reply({invoice,state,back})
    } catch {reply({error:'Unavailable'},'application/json',503)}
  })
  const tick=()=>app.tick().catch(()=>console.error('Gateway poll failed'))
  app.server.listen(port,'127.0.0.1',tick)
  const timer=setInterval(tick,7000)
  const stop=async()=>{clearInterval(timer);await app.close();db.close()}
  return {app,stop}
}
if (import.meta.url===pathToFileURL(process.argv[1]).href) {
  const {stop}=await start(process.env)
  for (const signal of ['SIGTERM','SIGINT']) process.once(signal,stop)
}
