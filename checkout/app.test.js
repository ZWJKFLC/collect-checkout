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

async function load(responses, storage=new Map(), error) {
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
  const navigator={language:'en',clipboard:{writeText:async()=>calls.push('copy')}}
  runInNewContext(code,{
    window,document,localStorage,navigator,crypto,URL,AbortSignal,location:{pathname:'/pay/'+id},
    require:m=>m==='qrcode'?{toDataURL:async()=>'mock-qr'}:require(m),
    setTimeout:()=>{},setInterval:(fn,ms)=>{intervals[ms]=fn},
    async fetch(path) {
      assert.equal(path,'/status/'+id)
      const result=responses.shift()
      if (!result) throw Error('Unavailable')
      return Response.json(result)
    }
  })
  const flush=()=>new Promise(resolve=>setImmediate(resolve))
  await flush()
  return {nodes,calls,storage,async poll(){intervals[5000]();await flush()}}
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
  const a=await load([pending,pending,pending],new Map(),{code:4001})
  await a.nodes.connect.onclick()
  await a.nodes.send.onclick()
  assert.equal(a.calls.includes('eth_sendTransaction'),true)
  assert.equal(a.storage.size,0)
  assert.equal(a.nodes.active.hidden,false)
})
