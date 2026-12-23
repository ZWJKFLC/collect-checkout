import test from 'node:test'
import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'
import { createRequire } from 'node:module'
import { build } from 'esbuild'

const require=createRequire(import.meta.url)
const code=(await build({entryPoints:['app.js'],bundle:true,platform:'node',format:'cjs',packages:'external',
  write:false,define:{DEMO:'false'}})).outputFiles[0].text
const id='a'.repeat(32)
const invoice={id,chainId:56,amount:'10.00',symbol:'USDT',token:'0x55d398326f99059fF775485246999027B3197955',
  address:'0x'+'2'.repeat(40),expiresAt:Date.now()+600000}
const pending={state:'pending',legacy:false,invoice}
const from='0x'+'1'.repeat(40)
const hash='0x'+'c'.repeat(64)

function browserLocks(){
  let active=false
  return {async request(key,options,fn){
    assert.equal(key,'collect:sent:'+id)
    assert.equal(options.ifAvailable,true)
    if (active) return fn(null)
    active=true
    try { return await fn({}) }
    finally { active=false }
  }}
}
async function load(responses, storage=new Map(), error, locks=browserLocks()) {
  const nodes={}, events={}, intervals={}
  const element=name=>nodes[name]??={
    hasAttribute(key){return key in this},
    removeAttribute(key){delete this[key]}
  }
  const calls=[]
  const window={addEventListener:(name,fn)=>{events[name]=fn},ethereum:{
    async request({method}) {
      calls.push(method)
      if (method==='eth_requestAccounts' || method==='eth_accounts') return [from]
      if (method==='eth_chainId') return '0x38'
      if (method==='eth_sendTransaction') {
        if (error) throw error
        return hash
      }
      throw Error('Unexpected request')
    }
  }}
  const document={documentElement:{},getElementById:element,querySelectorAll:()=>[],addEventListener:window.addEventListener}
  const localStorage={getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)}
  const navigator={language:'en',locks,clipboard:{writeText:async()=>calls.push('copy')}}
  runInNewContext(code,{
    window,document,localStorage,navigator,crypto,URL,AbortSignal,location:{pathname:'/pay/'+id},
    require:m=>m==='qrcode'?{toDataURL:async()=>'mock-qr'}:require(m),
    setTimeout:()=>{},setInterval:(fn,ms)=>{intervals[ms]=fn},
    async fetch(path) {
      assert.equal(path,'/status/'+id)
      const next=responses.shift()
      const result=typeof next==='function'?next(window):next
      if (!result) throw Error('Unavailable')
      return Response.json(result)
    }
  })
  const flush=()=>new Promise(resolve=>setImmediate(resolve))
  await flush()
  return {nodes,calls,storage,window,async poll(){intervals[5000]();await flush()}}
}
function hidden(nodes) {
  assert.equal(nodes.active.hidden,true)
  assert.equal(nodes.qr.src,undefined)
  assert.equal(nodes.address.textContent,'')
  assert.equal(nodes.scan.href,undefined)
  assert.equal(nodes.total.textContent,'')
}

test('copy and wallet submit recheck the shop before exposing the destination',async()=>{
  const a=await load([pending,{state:'review'}])
  assert.equal(a.nodes.address.textContent,invoice.address)
  await a.nodes.copy.onclick()
  assert.deepEqual(a.calls,[])
  hidden(a.nodes)
  const b=await load([pending,pending,{state:'review'}])
  await b.nodes.connect.onclick()
  await b.nodes.send.onclick()
  assert.equal(b.calls.includes('eth_sendTransaction'),false)
  hidden(b.nodes)
})

test('an observed payment never reopens after an unavailable or pending response',async()=>{
  const a=await load([pending,{state:'confirming'},null,pending])
  for(let i=0;i<3;i++){
    await a.poll()
    hidden(a.nodes)
  }
  assert.match(a.nodes.state.textContent,/Do not pay again/)
})

test('legacy mode warns, then a wallet timeout or successful submission survives a reload',async()=>{
  for (const error of [undefined,Error('timeout')]) {
    const a=await load([{...pending,legacy:true},pending,pending],new Map(),error)
    assert.match(a.nodes.note.textContent,/cannot confirm/)
    await a.nodes.connect.onclick()
    await a.nodes.send.onclick()
    assert.equal(a.calls.filter(method=>method==='eth_sendTransaction').length,1)
    hidden(a.nodes)
    const b=await load([pending],a.storage)
    hidden(b.nodes)
    if (!error) assert.equal(b.nodes.receipt.href,'https://bscscan.com/tx/'+hash)
  }
})

test('an explicit wallet rejection releases its own attempt',async()=>{
  const a=await load([pending,pending,pending,pending],new Map(),{code:4001})
  await a.nodes.connect.onclick()
  await a.nodes.send.onclick()
  assert.equal(a.calls.includes('eth_sendTransaction'),true)
  assert.equal(a.storage.size,0)
  assert.equal(a.nodes.active.hidden,false)
})

test('account, provider or network changes on final check do not reserve the invoice',async()=>{
  for(const key of ['eth_accounts','eth_chainId','provider']){
    const change=window=>{
      const wallet=window.ethereum
      const call=wallet.request
      if (key==='provider') window.ethereum={request:call}
      else wallet.request=req=>req.method===key?(key==='eth_accounts'?[invoice.address]:'0x1'):call(req)
      return pending
    }
    const a=await load([pending,pending,change,pending])
    await a.nodes.connect.onclick()
    await a.nodes.send.onclick()
    assert.equal(a.storage.size,0)
    assert.equal(a.calls.includes('eth_sendTransaction'),false)
    assert.equal(a.nodes.active.hidden,false)
    assert.equal(a.nodes.send.hidden,true)
  }
})

test('rejection checks the shop again and cannot clear uncertain broadcasts or foreign attempts',async()=>{
  const a=await load([pending,pending,pending,{state:'review'}],new Map(),{code:4001})
  await a.nodes.connect.onclick()
  await a.nodes.send.onclick()
  hidden(a.nodes)
  for(const error of [{code:4001,transactionHash:hash},{code:4001,data:{transactionHash:hash}},{code:4001,message:hash}]){
    const b=await load([pending,pending,pending],new Map(),error)
    await b.nodes.connect.onclick()
    await b.nodes.send.onclick()
    assert.equal(b.storage.size,1)
    hidden((await load([pending],b.storage)).nodes)
  }
  const c=await load([pending,pending,pending,pending])
  const call=c.window.ethereum.request
  c.window.ethereum.request=req=>{
    if (req.method!=='eth_sendTransaction') return call(req)
    c.storage.set('collect:sent:'+id,hash)
    throw {code:4001}
  }
  await c.nodes.connect.onclick()
  await c.nodes.send.onclick()
  assert.equal(c.storage.get('collect:sent:'+id),hash)
  hidden(c.nodes)
})

test('two tabs and repeated clicks result in one request and shared protection',async()=>{
  const locks=browserLocks(),storage=new Map()
  const pages=await Promise.all([1,2].map(()=>load([pending,pending,pending],storage,null,locks)))
  await Promise.all(pages.map(a=>a.nodes.connect.onclick()))
  await Promise.all([...pages,pages[0]].map(a=>a.nodes.send.onclick()))
  assert.equal(pages.flatMap(a=>a.calls).filter(method=>method==='eth_sendTransaction').length,1)
  assert.equal(storage.get('collect:sent:'+id),hash)
  hidden((await load([pending],storage)).nodes)
})

test('without cross-page locks, manual checkout remains available but wallet submission is blocked',async()=>{
  const a=await load([pending,pending,pending],new Map(),undefined,null)
  assert.equal(a.nodes.connect.hidden,true)
  await a.nodes.send.onclick()
  assert.equal(a.calls.includes('eth_sendTransaction'),false)
  assert.equal(a.nodes.active.hidden,false)
  await a.nodes.copy.onclick()
  assert.deepEqual(a.calls,['copy'])
})
