import test from 'node:test'
import assert from 'node:assert/strict'
import { id, ZeroAddress } from 'ethers'
import { verifyDemo } from '../network.js'
import { trial } from './flow.js'

const channel='abcd1234'.repeat(4)
const hash='0x'+'c'.repeat(64)
function memory(data=new Map()) {
  return {getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,v),copy:()=>memory(new Map(data))}
}
function shop() {
  const invoice={id:'shop-1234',channel,path:id(channel),chainId:78756,symbol:'USDSP',token:ZeroAddress,
    address:'0x'+'1'.repeat(40),treasury:'0x'+'2'.repeat(40),amount:'1.00',expiresAt:Date.now()+600000}
  const session=memory(), storage=memory(), active=new Set()
  const locks={async request(key,options,fn){
    assert.equal(options.ifAvailable,true)
    if (active.has(key)) return fn(null)
    active.add(key)
    try { return await fn({}) }
    finally { active.delete(key) }
  }}
  const prices=[],attempts=[],sent=[]
  const page=options=>trial({session,storage,locks,visible:()=>true,render:()=>{},
    async create(amount){prices.push(amount);return invoice},
    async verify(){return 'pending'},
    async pay(order,recheck,reserve){
      attempts.push(order)
      await recheck()
      reserve()
      sent.push(order)
      return hash
    },
    ...options
  })
  return {page,invoice,session,storage,prices,attempts,sent}
}

test('one native testnet USDSP releases the same code only after a fresh check on reload',async()=>{
  const {page,invoice,prices,sent}=shop()
  const verify=async()=>sent.length?'test_paid':'pending'
  const a=page({verify})
  await a.createOrder()
  assert.deepEqual(prices,['1.00'])
  assert.equal(a.snapshot().code,'')
  await a.payOrder()
  assert.deepEqual(sent,[invoice])
  assert.equal(a.snapshot().code,'DEMO-ABCD-1234')
  const b=page({verify})
  const checking=b.resume()
  assert.equal(b.snapshot().code,'')
  await checking
  assert.equal(b.snapshot().code,a.snapshot().code)
  assert.equal(b.snapshot().tx,hash)
  assert.equal(b.snapshot().canPay,false)
})

for (const received of [10n**18n-1n,10n**18n+1n]) {
  test('a receipt of '+received+' base units requires review',async t=>{
    const {page,invoice,attempts}=shop()
    const order={...invoice,kind:'order',status:'funded',chain_id:78756,wallet_address:invoice.address,
      token:{address:ZeroAddress,is_native:true,decimals:18,symbol:'USDSP'},expires_at:{ms:invoice.expiresAt},
      expect_amount:'1000000000000000000',received_base:'0',live_received:String(received)}
    t.mock.method(globalThis,'fetch',async()=>Response.json({success:true,order}))
    const a=page({verify:verifyDemo})
    await a.createOrder()
    await a.payOrder()
    assert.equal(a.snapshot().mode,'review')
    assert.equal(a.snapshot().code,'')
    assert.equal(a.snapshot().canPay,false)
    assert.deepEqual(attempts,[])
  })
}

test('mainnet and altered amounts are rejected on creation and restore',async()=>{
  for(const change of [{chainId:56,symbol:'USDT',token:'0x55d398326f99059fF775485246999027B3197955'},
    {chainId:78753},{amount:'1.01'}]){
    const {page,invoice,attempts}=shop()
    const invalid={...invoice,...change}
    const a=page({create:async()=>invalid})
    await a.createOrder()
    assert.equal(a.snapshot().message,'createFailed')
    const b=page({session:{getItem:()=>JSON.stringify(invalid)}})
    await b.resume()
    assert.equal(b.snapshot().message,'invalid')
    for(const tab of [a,b]){
      await tab.payOrder()
      assert.equal(tab.snapshot().invoice,undefined)
      assert.equal(tab.snapshot().code,'')
    }
    assert.deepEqual(attempts,[])
  }
})

test('cancellation before reservation allows a retry, a broadcast timeout stays locked',async()=>{
  for(const reserved of [false,true]){
    const {page,attempts}=shop()
    const a=page({async pay(order,recheck,reserve){
      if (reserved) {await recheck();reserve()}
      throw Error(reserved?'timeout':'cancelled')
    }})
    await a.createOrder()
    await a.payOrder()
    assert.equal(a.snapshot().locked,reserved)
    assert.equal(a.snapshot().code,'')
    const b=page()
    await b.resume()
    assert.equal(b.snapshot().canPay,!reserved)
    await b.payOrder()
    assert.equal(attempts.length,reserved?0:1)
  }
})

test('expiry during the final check prevents submission',async t=>{
  const {page,invoice,attempts,sent}=shop()
  let now=Date.now()
  t.mock.method(Date,'now',()=>now)
  const a=page({async verify(){
    if (attempts.length) now=invoice.expiresAt
    return 'pending'
  }})
  await a.createOrder()
  await a.payOrder()
  assert.equal(a.snapshot().mode,'expired')
  assert.equal(a.snapshot().code,'')
  assert.deepEqual(sent,[])
})

test('a hidden tab or a competing reservation stops payment after the final check',async()=>{
  for(const hidden of [false,true]){
    const {page,storage,invoice}=shop()
    const key='collect:sent:'+invoice.id
    let visible=true, sent=false
    const a=page({visible:()=>visible,async pay(order,recheck,reserve){
      await recheck()
      if (hidden) visible=false
      else storage.setItem(key,hash)
      reserve()
      sent=true
      return hash
    }})
    await a.createOrder()
    await a.payOrder()
    assert.equal(sent,false)
    assert.equal(storage.getItem(key),hidden?null:hash)
    assert.equal(a.snapshot().code,'')
  }
})

for(const result of ['confirming','pending']){
  test('preflight stays in confirmation when '+result+' follows evidence of payment',async()=>{
    const {page,attempts}=shop()
    const a=page({async verify(order,observe){
      if (result==='pending') observe()
      return result
    }})
    await a.createOrder()
    await a.payOrder()
    assert.equal(a.snapshot().mode,'confirming')
    assert.equal(a.snapshot().locked,true)
    assert.equal(a.snapshot().canPay,false)
    assert.equal(a.snapshot().code,'')
    assert.deepEqual(attempts,[])
  })
}

test('two tabs and repeated clicks share a single attempt even before storage events arrive',async()=>{
  const {page,session,invoice,attempts,sent}=shop()
  const a=page()
  await a.createOrder()
  const b=page({session:session.copy()})
  await b.resume()
  await Promise.all([a.payOrder(),b.payOrder(),a.payOrder()])
  assert.equal(b.snapshot().message,'otherTab')
  await b.onStorage('collect:sent:'+invoice.id)
  await b.payOrder()
  assert.equal(b.snapshot().tx,hash)
  assert.equal(b.snapshot().canPay,false)
  assert.deepEqual(attempts,[invoice])
  assert.deepEqual(sent,[invoice])
})

test('a failed check after observing funds survives a pending response and reload',async()=>{
  const {page,attempts}=shop()
  const a=page({async verify(order,observe){observe();throw Error('unavailable')}})
  await a.createOrder()
  await a.payOrder()
  assert.equal(a.snapshot().mode,'unavailable')
  assert.equal(a.snapshot().code,'')
  const b=page()
  await b.resume()
  await b.payOrder()
  assert.equal(b.snapshot().mode,'confirming')
  assert.equal(b.snapshot().code,'')
  assert.deepEqual(attempts,[])
})

test('Shop asks the faucet to send exactly one USDSP to the verified order and requires a separate receipt check',async t=>{
  const {page,invoice,storage}=shop()
  let calls=0, seen=false
  t.mock.method(globalThis,'fetch',async (url,opts)=>{
    calls++
    assert.equal(url,'https://faucet.stapleport.com/v1/claim/amount')
    assert.equal(opts.method,'POST')
    assert.equal(opts.credentials,'omit')
    assert.equal(opts.redirect,'error')
    assert.deepEqual(JSON.parse(opts.body),{chainId:78756,asset:ZeroAddress,target:invoice.address,amount:'1.00'})
    assert.match(storage.getItem('collect:sent:'+invoice.id),/^waiting:/)
    return Response.json({status:'sent',amountBase:'1000000000000000000',txHash:hash})
  })
  const a=page({pay:undefined,async verify(){return seen?'test_paid':'pending'}})
  await a.createOrder()
  assert.equal(calls,0)
  await Promise.all([a.payOrder(),a.payOrder()])
  assert.equal(a.snapshot().tx,hash)
  assert.equal(a.snapshot().code,'')
  assert.equal(a.snapshot().canPay,false)
  seen=true
  await a.refresh()
  assert.equal(a.snapshot().code,'DEMO-ABCD-1234')
  assert.equal(calls,1)
})

test('a timeout or unverified faucet reply never falls back to a default claim or resends on reload',async t=>{
  let reply,calls=0
  t.mock.method(globalThis,'fetch',async ()=>{
    calls++
    if(!reply)throw Error('timeout')
    return Response.json(reply)
  })
  const ok={status:'sent',amountBase:'1000000000000000000',txHash:hash}
  for (const result of [null,{}, {...ok,amountBase:'100000000000000000000'}, {...ok,txHash:'unknown'}, {...ok,status:'rejected'}]){
    calls=0
    reply=result
    const {page}=shop()
    const a=page({pay:undefined})
    await a.createOrder()
    await a.payOrder()
    assert.equal(a.snapshot().tx,'')
    assert.equal(a.snapshot().message,'sent')
    assert.equal(a.snapshot().code,'')
    const b=page({pay:undefined})
    await b.resume()
    await b.payOrder()
    assert.equal(b.snapshot().locked,true)
    assert.equal(b.snapshot().canPay,false)
    assert.equal(calls,1)
  }
})

test('the public Shop bundle contains no temporary payer, wallet prompt or default claim URL',async()=>{
  const {readFile}=await import('node:fs/promises')
  const bundle=await readFile(new URL('../../docs/shop/shop.js',import.meta.url),'utf8')
  assert.match(bundle,/\/v1\/claim\/amount/)
  assert.match(bundle,/\?fresh=1/)
  assert.doesNotMatch(bundle,/eth_send(Raw)?Transaction|eth_requestAccounts|\/v1\/claim["']|wallet_switchEthereumChain/)
})
