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
