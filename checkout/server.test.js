import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { routes, status } from './server.mjs'

const id='a'.repeat(32), trade='b'.repeat(32)
const cfg={live:true,type:'usdt',pid:'654',key:'k'.repeat(64),network:'bsc',treasury:'0x'+'1'.repeat(40),
  origin:'https://pay.example.org',notify:'https://store.example.org/notify',back:'https://store.example.org/back',
  checkout:'https://store.example.org/notify',database:':memory:'}
const invoice={id,channel:trade,amount:'10.00',network:'bsc',treasury:cfg.treasury,chainId:56,
  address:'0x'+'2'.repeat(40),expiresAt:Date.now()+360000,symbol:'USDT',token:'0x55d398326f99059fF775485246999027B3197955'}
const order={page_id:id,trade_no:trade,invoice:JSON.stringify(invoice),order_data:JSON.stringify({money:invoice.amount})}
const stub=(state,data={})=>({checkout:async()=>({...order,state,...data})})

test('only verified and unexpired pending invoices disclose payment details',async()=>{
  const result=await status(stub('pending'),cfg,null,id)
  assert.equal(result.invoice.address,invoice.address)
  assert.equal(result.legacy,false)
  for (const state of ['confirming','paid','expired','unavailable','review']) {
    const result=await status(stub(state),cfg,null,id)
    assert.deepEqual(result,{state,chainId:56,back:null})
  }
  const expiring=JSON.stringify({...invoice,expiresAt:Date.now()+14000})
  assert.deepEqual(await status(stub('pending',{invoice:expiring}),cfg,null,id),{state:'expired'})
  for (const invalid of [stub('pending',{page_id:trade}),stub('pending',{trade_no:id}),
    stub('pending',{order_data:'{"money":"1.00"}'}),stub('test_paid'),stub('unknown')]) {
    await assert.rejects(status(invalid,cfg,null,id))
  }
  await assert.rejects(status(stub('pending'),{...cfg,treasury:invoice.address},null,id))
})

test('the signed shop deadline can only shorten the invoice validity',async()=>{
  const check=until=>status(stub('pending',{order_data:JSON.stringify({money:invoice.amount,collect_until:until})}),cfg,null,id)
  const seconds=Math.floor(Date.now()/1000)
  assert.equal((await check(seconds+90)).invoice.expiresAt,(seconds+90)*1000)
  assert.equal((await check(String(seconds+90))).invoice.expiresAt,(seconds+90)*1000)
  assert.equal((await check(seconds+7200)).invoice.expiresAt,invoice.expiresAt)
  assert.deepEqual(await check(seconds+15),{state:'expired'})
  for(const invalid of ['-5','90.5',Date.now(),null,'',false,[seconds+90]]) await assert.rejects(check(invalid))
})

test('legacy mode is explicit and never permits old gateways, confirming invoices or stale details',async()=>{
  const legacy={...cfg,checkout:undefined}
  assert.deepEqual(await status({},legacy,null,id,true),{state:'upgrade'})
  assert.deepEqual(await status(stub('pending'),legacy,null,id),{state:'unconfigured'})
  assert.equal((await status(stub('pending'),legacy,null,id,true)).legacy,true)
  assert.equal((await status(stub('confirming'),legacy,null,id,true)).invoice,undefined)
})

test('SP receipts have no merchant return and cannot be presented as live payments',async()=>{
  const testCfg={...cfg,live:false,network:'sp-testnet',type:'usdsp'}
  const data={invoice:JSON.stringify({...invoice,network:testCfg.network,chainId:78756,token:'0x'+'0'.repeat(40),symbol:'USDSP'})}
  assert.deepEqual(await status(stub('test_paid',data),testCfg,null,id),{state:'test_paid',chainId:78756,back:null})
  await assert.rejects(status(stub('paid',data),testCfg,null,id))
  await assert.rejects(status(stub('pending',data),cfg,null,id))
})

const epay=process.env.EPAY_DIR
test('EPay HTTP routes recheck the merchant and preserve partial receipts across errors and rollbacks',
  {skip:!epay}, async t=>{
    const {gateway}=await import(join(epay,'gateway.js'))
    const {sign,callback,deadline}=await import(join(epay,'protocol.js'))
    let now=Date.now(),checks=0,deliveries=0,number=0,answer='payable'
    const pending={status:'pending',paid:false,paymentObserved:false}
    let result=pending
    const app=gateway(cfg,{
      async createOrder({channel,amount}){
        return {...invoice,channel,amount,id:channel,address:'0x'+String(++number).repeat(40)}
      },
      async checkOrder(){if (result instanceof Error) throw result;return result}
    },{
      now:()=>now,
      async preflight(url,body) {
        checks++
        assert.equal(url.href,cfg.checkout)
        const params=Object.fromEntries(new URLSearchParams(body))
        assert.equal(params.trade_status,'CHECKOUT')
        assert.equal(params.sign,sign(params,cfg.key))
        return answer
      },
      async deliver(){deliveries++;return true}
    })
    t.after(()=>app.close())
    routes(app,cfg,callback,false,file=>file)
    await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve))
    const origin='http://127.0.0.1:'+app.server.address().port
    const request=async(path,fields)=>{
      const body=new URLSearchParams({...fields,sign:sign(fields,cfg.key),sign_type:'MD5'})
      const response=await fetch(origin+path,{method:'POST',body})
      assert.equal(response.status,200)
      return response.json()
    }
    const create=async (ref,extra={})=>{
      const order=await request('/mapi.php',{pid:cfg.pid,type:cfg.type,out_trade_no:ref,name:'Order',money:'10.00',
        notify_url:cfg.notify,return_url:cfg.back,clientip:'127.0.0.1',...extra})
      assert.equal(order.checkout_check,true)
      return order.payurl.split('/').pop()
    }
    const check=async(id,state)=>{
      const r=await fetch(origin+'/status/'+id)
      assert.equal(r.headers.get('cache-control'),'no-store')
      const data=await r.json()
      assert.equal(data.state,state)
      assert.equal(!!data.invoice,state==='pending')
      return data
    }
    const first=await create('first')
    assert.equal(checks,0)
    assert.equal(await (await fetch(origin+'/pay/'+first)).text(),'index.html')
    assert.equal((await fetch(origin+'/pay/'+first+'?copy')).status,404)
    await check(first,'pending')
    answer='blocked'
    await check(first,'review')
    answer='payable'
    await check(first,'review')
    assert.equal(checks,2)
    for (const signal of [{...pending,paymentObserved:true},Object.assign(new Error(),{paymentObserved:true})]) {
      const id=await create('partial'+number)
      result=signal
      await check(id,'confirming')
      now+=61000
      result=pending
      await check(id,'confirming')
    }
    const final=await create('final')
    answer='unavailable'
    await check(final,'unavailable')
    now+=61000
    answer='payable'
    await check(final,'pending')
    result={paid:true,status:'paid',paymentObserved:true}
    const paid=await check(final,'paid')
    assert.equal(new URL(paid.back).searchParams.get('out_trade_no'),'final')
    assert.equal((await request('/api.php',{act:'order',pid:cfg.pid,out_trade_no:'final'})).status,1)
    result=pending
    await app.tick()
    await app.tick()
    assert.equal(deliveries,1)
    if (deadline) {
      const until=Math.floor(now/1000)+90
      const limited=await create('limited',{collect_until:until})
      assert.equal((await check(limited,'pending')).invoice.expiresAt,until*1000)
      now=until*1000
      await check(limited,'unavailable')
      now+=31000
      result={paid:true,status:'paid',paymentObserved:true}
      await check(limited,'review')
      result=pending
      await app.tick()
      assert.equal(deliveries,1)
    }
  })
