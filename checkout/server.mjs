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

export async function status(app,cfg,callback,id,allowLegacy=false) {
  if (typeof app.checkout!=='function') return {state:'upgrade'}
  const row=await app.checkout(id)
  assert(row?.page_id===id && row.invoice)
  const inv=JSON.parse(row.invoice),order=JSON.parse(row.order_data)
  const {address,chainId,amount,symbol,token}=inv
  let expiresAt=inv.expiresAt
  assert(Number.isSafeInteger(expiresAt))
  if (Object.hasOwn(order,'collect_until')) {
    assert(/^[1-9]\d{0,10}$/.test(String(order.collect_until)) &&
      ['string','number'].includes(typeof order.collect_until))
    expiresAt=Math.min(expiresAt,Number(order.collect_until)*1000)
  }
  assert(inv.network===cfg.network && inv.treasury.toLowerCase()===cfg.treasury.toLowerCase() &&
    inv.channel===row.trade_no && amount===order.money && symbol===cfg.type.toUpperCase())
  const invoice=validate({id,address,chainId,amount,symbol,expiresAt,token})
  const state=row.state
  assert(['paid','test_paid','pending','confirming','review','expired','unavailable'].includes(state))
  assert((chainId===56)===cfg.live && (cfg.live ? state!=='test_paid' : state!=='paid'))
  if (state==='pending') {
    if (Date.now()+15000>=expiresAt) return {state:'expired'}
    if (!cfg.checkout && !allowLegacy) return {state:'unconfigured'}
    return {state,invoice,legacy:!cfg.checkout}
  }
  const back=cfg.live && state==='paid' && order.redirect ? callback(row,cfg,true).href : null
  return {state,back,chainId}
}

const asset=file=>readFileSync(new URL('./host/'+file,import.meta.url))

export function routes(app,cfg,callback,allowLegacy=false,read=asset) {
  const [original]=app.server.listeners('request')
  assert(original && app.server.listenerCount('request')===1)
  const html=read('index.html'),css=read('checkout.css'),js=read('checkout.js')
  app.server.off('request',original)
  app.server.on('request',async(req,res)=>{
    const path=req.url
    if (req.method!=='GET' || /^\/(submit|api|mapi)\.php(?:\?|$)/.test(path)) return original.call(app.server,req,res)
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
      if (!id) return reply('Order not found','text/plain',404)
      if (id[1]==='pay') return reply(html,'text/html')
      return reply(await status(app,cfg,callback,id[2],allowLegacy))
    } catch {reply({error:'Unavailable'},'application/json',503)}
  })
}

export async function start(env) {
  process.umask(0o077)
  assert(env.EPAY_DIR)
  const root=pathToFileURL(resolve(env.EPAY_DIR)+'/')
  const {configuration,callback}=await import(new URL('protocol.js',root))
  const {gateway}=await import(new URL('gateway.js',root))
  const {createCollect}=await import(new URL('../Stapleport_Collect_SDK/index.js',root))
  const cfg=configuration(env)
  const allowLegacy=env.EPAY_ALLOW_LEGACY_CHECKOUT==='1'
  const port=Number(env.EPAY_PORT || 3000)
  assert(Number.isInteger(port) && port>0 && port<=65535)
  const client=createCollect({network:cfg.network,treasury:cfg.treasury,rpcUrl:env.EPAY_RPC_URL,serviceToken:env.EPAY_SERVICE_TOKEN})
  const app=gateway(cfg,client)
  if (typeof app.checkout!=='function') console.error('Interactive payments disabled. Upgrade to Collect EPay 0.1.1.')
  else if (!cfg.checkout) console.warn(allowLegacy ?
    'Legacy compatibility enabled. Merchant order status cannot be verified.' :
    'Interactive payments disabled. Configure EPAY_CHECKOUT_URL.')
  routes(app,cfg,callback,allowLegacy)
  const tick=()=>app.tick().catch(()=>console.error('Gateway poll failed'))
  app.server.listen(port,'127.0.0.1',tick)
  const timer=setInterval(tick,7000)
  const stop=async()=>{clearInterval(timer);await app.close()}
  return {app,stop}
}
if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const {stop}=await start(process.env)
  for (const signal of ['SIGTERM','SIGINT']) process.once(signal,stop)
}
