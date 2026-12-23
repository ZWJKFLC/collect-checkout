import QRCode from 'qrcode'
import {assert,automatic,cents,claim,connect,createDemo,explorer,isTest,recent,request,send,validate,validHash,verifyDemo} from './network.js'

const $ = id => document.getElementById(id)
const show = (id,visible=true) => { $(id).hidden = !visible }
const put = (id,text) => { $(id).textContent = text }
let zh = navigator.language.startsWith('zh')
const t = (en,cn) => zh ? cn : en
let a, account, busy=false, polling=false, submitted=false, state='loading', rate='', price='', issue=''
let qr='',legacy=false,observed=false,chainId=0,freshUntil=0
let ownAttempt
const statusPath = location.pathname.replace('/pay/','/status/')
const lock = ()=>'collect:sent:'+a.id
const coordinated = typeof navigator.locks?.request==='function'
function link(el,hash) {
  if (!validHash(hash)) return
  $(el).href=explorer(a)+'/tx/'+hash
  show(el)
}
function remaining() {
  if (!a) return
  const s=Math.max(0,Math.ceil((a.expiresAt-Date.now())/1000))
  put('time',state==='pending' ? [Math.floor(s/60),s%60].map(v=>String(v).padStart(2,'0')).join(':') : '')
  if (state==='pending' && (s<=15 || (!busy && Date.now()>=freshUntil))) {
    state=s<=15?'expired':'unavailable'
    draw()
  }
}
function draw() {
  const test = DEMO || chainId===78756
  const active = !!a && state==='pending' && !submitted && !busy && !document.hidden && Date.now()<freshUntil && Date.now()+15000<a.expiresAt
  document.documentElement.lang=zh?'zh':'en'
  put('language',zh?'English':'中文')
  put('network',!chainId && !DEMO?'Collect':test?'Stapleport Testnet · 78756':'BNB Smart Chain Mainnet · 56')
  put('title',DEMO?t('Sample order · €9.90','体验订单 · €9.90'):t('Order total','订单金额'))
  put('total',active?a.amount+' '+a.symbol:!a && price?price+' USDSP':'')
  put('rate',rate)
  const notice=test?t('Only free test coins. No delivery or real purchase.','只使用免费测试币，不会实际购买或发货。'):active?t('Real payment. Send only USDT on BSC. Keep BNB for gas.','正式付款。只接受 BSC 上的 USDT，保留 BNB 支付手续费。'):''
  put('note',active && legacy ? t('The shop cannot confirm this order. Verify it with the shop before paying. ','商城未开放订单复核，请先联系商户确认订单有效。')+notice:notice)
  const labels = {
    loading:t('Checking…','正在核对…'), ready:t('Ready to try','可以开始体验'),pending:submitted?t('Sent or awaiting signature. Do not resend.','已发起付款或等待签名，请勿重复付款。'):t('Waiting for payment · checking automatically','等待付款 · 自动验款中'),
    test_paid:t('Test payment confirmed','测试已到账'), paid:t('Payment confirmed','已确认收款'),
    review:t('Needs review. Do not pay again.','待核对，请勿再次付款。'),confirming:t('Waiting for confirmation. Do not pay again.','等待链上确认，请勿再次付款。'),
    upgrade:t('Payments paused. The shop must upgrade the gateway.','已暂停付款，请联系商户升级网关。'),
    unconfigured:t('Payments paused. The shop must enable order checks.','已暂停付款，请联系商户开启订单复核。'),
    expired:t('Payment window closed','支付已过期'),unavailable:t('Verification unavailable. Do not pay.','暂时无法验款，请勿支付。')
  }
  put('state',labels[state])
  put('try',t('Try a test payment','体验一笔测试付款'))
  put('intro',t('Start an order, then pay without a wallet or use your own. Transactions are public. This demo never reserves inventory.','创建订单后，可以免钱包支付，也可以使用自己的测试钱包。交易公开可查，演示不会预占库存。'))
  put('start',state==='unavailable'?t('Retry','重试'):t('Create test order','创建测试订单'))
  show('welcome',DEMO && !a)
  show('active',active)
  put('address',active?a.address:'')
  if (active) {
    if (!$('qr').hasAttribute('src')) $('qr').src=qr
    $('scan').href=explorer(a)+'/address/'+a.address
  } else {
    $('qr').removeAttribute('src')
    $('scan').removeAttribute('href')
  }
  show('auto',coordinated && active && test && Number(a.amount)<100)
  put('auto',t('Pay with free coins · no wallet','免钱包支付测试币'))
  put('connect',account?account.slice(0,6)+'…'+account.slice(-4):t('Connect wallet','连接钱包'))
  show('connect',coordinated)
  show('send',coordinated && Boolean(account))
  put('send',t('Switch & pay','切换网络并付款'))
  show('faucet',test)
  put('faucetLabel',t('Get free coins for a wallet','输入钱包地址领取测试币'))
  put('claim',t('Request test USDSP','领取测试 USDSP'))
  put('funded',t('Faucet transaction ↗','查看领币交易 ↗'))
  put('qrLabel',t('Or scan address · exact amount only','或扫码获取地址 · 请按准确金额转账'))
  put('copy',t('Copy','复制地址'))
  put('scan',t('Explorer ↗','浏览器 ↗'))
  put('receipt',t('View transaction ↗','查看交易 ↗'))
  put('back',t('Return to shop','返回商户'))
  put('warning',t('Stop if your wallet shows a security warning. Never share a recovery phrase.','如钱包出现安全警告，请停止操作。不要提供助记词。'))
  const done=['paid','test_paid','review','expired'].includes(state)
  const paid=['paid','test_paid'].includes(state)
  show('done',done)
  put('badge',paid?'✓':'!')
  put('result',labels[state])
  put('detail',test?t('No fulfillment. Test coins have no monetary value.','未触发发货，测试币没有实际价值。'):paid?t('The shop verifies settlement separately.','商户将独立核验到账结果。'):t('Contact the shop before taking any further action.','请先联系商户核对。'))
  show('again',DEMO)
  put('again',t('Try another order','再体验一次'))
  put('message',issue || (active && !coordinated ? t('Browser wallet payments require Web Locks. Keep only one payment page open.','当前浏览器不支持跨页支付保护，请只保留一个付款页面。') : ''))
  for (const b of document.querySelectorAll('button:not(#language)')) b.disabled=busy || state==='loading'
  remaining()
}
async function quote() {
  const data=await request('https://api.frankfurter.dev/v1/latest?base=EUR&symbols=USD')
  assert(data.base==='EUR' && recent(data.date))
  price=cents(String(data.rates.USD),990)
  assert(Number(price)<100)
  rate='€1 ≈ $'+data.rates.USD+' · '+data.date
  state='ready'
}
async function mount(invoice) {
  validate(invoice)
  if (DEMO) assert(isTest(invoice))
  qr=await QRCode.toDataURL(invoice.address,{margin:4,width:296})
  a=invoice
  chainId=a.chainId
  const saved=localStorage.getItem(lock())
  submitted=!!saved
  link('receipt',saved)
}
async function check() {
  if (DEMO) {
    const status=await verifyDemo(a,()=>{observed=true})
    return observed && status==='pending'?'confirming':status
  }
  assert(/^\/status\/[a-f0-9]{32}$/.test(statusPath))
  const data=await request(statusPath)
  if (data.state==='pending') {
    assert(data.invoice.id===statusPath.slice(8) && typeof data.legacy==='boolean')
    if (!a) await mount(data.invoice)
    assert(JSON.stringify(a)===JSON.stringify(data.invoice))
    legacy=data.legacy
    if (observed) return 'confirming'
  } else {
    assert(!data.invoice && ['confirming','paid','test_paid','review','expired','unavailable','upgrade','unconfigured'].includes(data.state))
    if (data.state==='confirming') observed=true
    if (data.chainId) {
      assert([56,78756].includes(data.chainId) && (!a || a.chainId===data.chainId))
      chainId=data.chainId
      if (!a) {
        const saved=localStorage.getItem('collect:sent:'+statusPath.slice(8))
        if (validHash(saved)) {
          $('receipt').href=(chainId===56?'https://bscscan.com':'https://blockscan-test.stapleport.com')+'/tx/'+saved
          show('receipt')
        }
      }
    }
  }
  if (data.state==='paid' && data.back && chainId===56) {
    assert(new URL(data.back).protocol==='https:')
    $('back').href=data.back
    show('back')
  }
  return data.state
}
async function refresh() {
  const start=Date.now()
  try {
    state=await check()
    if (state!=='pending') issue=''
    else {
      freshUntil=start+15000
      assert(freshUntil>Date.now())
      submitted=submitted || !!localStorage.getItem(lock())
    }
  } catch {state='unavailable'}
}
function poll() {
  if (polling || busy || document.hidden || (DEMO && !a) || ['paid','test_paid','expired','review'].includes(state)) return
  polling=refresh().finally(()=>{polling=false;draw()})
}
async function payable() {
  assert(a && state==='pending' && !submitted && !localStorage.getItem(lock()))
  await refresh()
  assert(state==='pending' && Date.now()+15000<a.expiresAt && !submitted && !localStorage.getItem(lock()))
}
function reserve() {
  assert(!document.hidden && state==='pending' && Date.now()<freshUntil && Date.now()+15000<a.expiresAt &&
    !submitted && !localStorage.getItem(lock()))
  const pending='waiting:'+crypto.randomUUID()
  localStorage.setItem(lock(),pending)
  ownAttempt=pending
  submitted=true
}
function receipt(hash) {
  if (localStorage.getItem(lock())!==ownAttempt) return
  localStorage.setItem(lock(),hash)
  link('receipt',hash)
}
function action(id,fn) {
  $(id).onclick=async()=>{
    if (busy) return
    busy=true
    issue=t('Working…','处理中…')
    draw()
    try {
      if (polling) await polling
      await fn()
      issue=''
    }
    catch(e) {
      if (id==='send' || id==='auto') {
        if (id==='send') account=undefined
        try {
          const hash=[e?.transactionHash,e?.hash,e?.data?.transactionHash,e?.receipt?.transactionHash].find(validHash)
          if (ownAttempt && hash) receipt(hash)
          else if (id==='send' && ownAttempt && e?.code===4001 && !e.transactionHash && !e.hash && !e.data &&
            !e.receipt && !e.cause && !/0x[\da-f]{64}/i.test(e.message || '') && localStorage.getItem(lock())===ownAttempt) {
            localStorage.removeItem(lock())
            submitted=false
          }
        } catch { submitted=true }
        if (!submitted && a && state==='pending') await refresh()
      }
      issue=submitted?t('Check the transaction before retrying.','请先核对交易，勿重复支付。'):
        id==='connect'?t('Open in an EVM wallet browser and approve connection.','请使用支持 EVM 的钱包浏览器并授权连接。'):
        t('Could not complete. Check wallet, address, network or faucet limits.','未能完成，请核对钱包、地址、网络或水龙头限额。')
    }
    finally {ownAttempt=undefined;busy=false;draw()}
  }
}
$('language').onclick=()=>{zh=!zh;draw()}
$('again').onclick=()=>location.reload()
action('start',async()=>{
  if (!DEMO) return
  await quote()
  await mount(await createDemo(price))
  freshUntil=Date.now()+15000
  state='pending'
})
action('connect',async()=>{
  account=undefined
  const wallet=window.ethereum
  const from=await connect(a,wallet)
  assert(wallet===window.ethereum)
  account=from
  $('target').value=account
})
action('claim',async()=>link('funded',await claim(a,$('target').value.trim())))
action('copy',async()=>{
  await payable()
  await navigator.clipboard.writeText(a.address)
  setTimeout(()=>put('copy',t('Copied','已复制')),0)
  setTimeout(draw,1800)
})
for (const name of ['auto','send']) action(name,async()=>{
  if (DEMO) assert(isTest(a))
  const submit=async granted=>{
    assert(granted)
    await payable()
    const wallet=window.ethereum
    const tx=await (name==='auto'?automatic(a,payable,reserve):send(a,wallet,account,payable,()=>{
      assert(wallet===window.ethereum)
      reserve()
    }))
    receipt(tx)
  }
  assert(coordinated)
  await navigator.locks.request(lock(),{ifAvailable:true},submit)
})
async function init(){
  draw()
  if (DEMO) {
    try {await quote()} catch {state='unavailable'}
    draw()
  } else await poll()
  setInterval(remaining,1000)
  setInterval(poll,DEMO?8000:5000)
  window.addEventListener('storage',e=>{
    if (!a || e.key!==lock()) return
    if (!e.newValue) {
      if (e.oldValue?.startsWith('waiting:') && !ownAttempt && !localStorage.getItem(lock())) {
        submitted=false
        state='unavailable'
        draw()
        poll()
      }
      return
    }
    submitted=true
    link('receipt',e.newValue)
    draw()
  })
  document.addEventListener('visibilitychange',()=>{
    if (!busy && state==='pending') state='unavailable'
    draw()
    if (!document.hidden) poll()
  })
}
if (window.top===window.self) init()
