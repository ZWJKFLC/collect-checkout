import { Interface, ZeroAddress, SigningKey, Transaction, computeAddress, getAddress, id, parseUnits, randomBytes, hexlify, toQuantity } from 'ethers'

const endpoint = 'https://rpc-test.stapleport.com'
const faucet = 'https://faucet.stapleport.com/v1/claim'
const hub = '0xC8E7104416d30Bd58782D373EC59B4D4066fc8f1'
const bscToken = '0x55d398326f99059fF775485246999027B3197955'
const api = 'https://api.stapleport.com/v1/orders'
const contracts = new Interface([
  'function getwalletadd(address,bytes32) view returns (address)',
  'function gettokensreceiveds(address,(address,bytes32[])[]) view returns (((bytes32 path,address token,address account,uint256 balance,uint256 paid,uint256 received)[] receipts,uint256 total)[])',
  'function transfer(address,uint256)'
])
export const assert = ok => { if (!ok) throw Error('Verification failed') }
export const validHash = hash => typeof hash === 'string' && /^0x[\da-f]{64}$/i.test(hash)
export const isTest = a => a.chainId === 78756 && a.token === ZeroAddress && a.symbol === 'USDSP'
export const explorer = a => isTest(a) ? 'https://blockscan-test.stapleport.com' : 'https://bscscan.com'
export function validate(a) {
  assert(isTest(a) || (a.chainId === 56 && a.token === bscToken && a.symbol === 'USDT'))
  assert(getAddress(a.address) !== ZeroAddress && a.address !== a.token && a.address !== hub)
  assert(/^\d{1,15}\.\d{2}$/.test(a.amount) && parseUnits(a.amount) > 0n && Number.isSafeInteger(a.expiresAt))
  return a
}
export async function request(url, data) {
  const r = await fetch(url, { credentials:'omit', referrerPolicy:'no-referrer', cache:'no-store',
    redirect:'error', signal:AbortSignal.timeout(18000),
    ...(data ? {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(data)} : {}) })
  assert(r.ok)
  return r.json()
}
async function rpc(method, ...params) {
  const res = await request(endpoint,{jsonrpc:'2.0',id:1,method,params})
  assert(res.id === 1 && !res.error && res.result !== undefined)
  return res.result
}
async function chain() {
  assert(await rpc('eth_chainId') === '0x133a4')
}
async function read(fn, args, height) {
  const data = contracts.encodeFunctionData(fn,args)
  return contracts.decodeFunctionResult(fn,await rpc('eth_call',{to:hub,data},height))[0]
}
export function cents(rate, euro) {
  assert(/^\d{1,2}\.\d{1,8}$/.test(rate) && Number.isSafeInteger(euro) && euro > 0 && Number(rate) > 0)
  const result = (parseUnits(rate,8)*BigInt(euro)+99999999n)/100000000n
  return result/100n + '.' + String(result%100n).padStart(2,'0')
}
export function recent(day) {
  const age = Math.floor(Date.now()/86400000) - Date.parse(day)/86400000
  return /^\d{4}-\d\d-\d\d$/.test(day) && age >= 0 && age <= 4 && new Date(day).toISOString().startsWith(day)
}
export async function createDemo(amount) {
  await chain()
  // Use a public beneficiary for Shop. Its USDSP test orders need no signing key.
  const treasury = typeof SHOP_DEMO !== 'undefined' && SHOP_DEMO
    ? getAddress(hexlify(randomBytes(20)))
    : computeAddress(new SigningKey(randomBytes(32)).publicKey)
  const channel = hexlify(randomBytes(16)).slice(2)
  const path = id(channel)
  const address = await read('getwalletadd',[treasury,path],'latest')
  const res = await request(api,{kind:'order', chain_id:78756, token:ZeroAddress, treasury, channel, expect_amount:amount})
  assert(res.success && /^[a-zA-Z0-9_-]{4,40}$/.test(res.order.id))
  const a = validate({channel,treasury,address,amount,path,chainId:78756,token:ZeroAddress,symbol:'USDSP',
    id:res.order.id,expiresAt:res.order.expires_at.ms})
  assert(checkDemo(a,res.order) === 'pending' && Date.now() < a.expiresAt)
  return a
}
function checkDemo(a,o) {
  assert(isTest(a) && o.kind === 'order' && o.id === a.id && o.channel === a.channel && o.chain_id === 78756 &&
    getAddress(o.treasury) === a.treasury && o.path === a.path && getAddress(o.wallet_address) === a.address &&
    o.token.address === ZeroAddress && o.token.is_native && o.token.decimals === 18 && o.token.symbol === 'USDSP' &&
    o.received_base === '0' && o.expect_amount === String(parseUnits(a.amount)) && o.expires_at.ms === a.expiresAt)
  return o.status
}
export async function verifyDemo(a, observe=()=>{}) {
  const res = await request(typeof SHOP_DEMO !== 'undefined' && SHOP_DEMO ? api+'/'+a.id+'?fresh=1' : api+'/'+a.id)
  assert(res.success)
  const state = checkDemo(a,res.order)
  if (Date.now() >= a.expiresAt || state === 'expired') return 'expired'
  assert(['pending','funded','executed'].includes(state))
  const amount = BigInt(res.order.live_received)
  const due = parseUnits(a.amount)
  if (amount>0n || state!=='pending') observe()
  if (!amount) return state==='pending'?'pending':'confirming'
  if (amount !== due) return 'review'
  await chain()
  const block = await rpc('eth_getBlockByNumber','finalized',false)
  const [group] = await read('gettokensreceiveds',[a.treasury,[[ZeroAddress,[a.path]]]],block.number)
  const row = group.receipts[0]
  assert(row.account === a.address && row.path === a.path && row.token === ZeroAddress && row.received === group.total)
  return row.received === due && Number(block.timestamp)*1000 < a.expiresAt ? 'test_paid' : 'confirming'
}
export async function claim(a, address) {
  assert(isTest(a) && getAddress(address) !== ZeroAddress && getAddress(address) !== getAddress(a.address))
  const r = await request(faucet,{chainId:78756,asset:ZeroAddress,target:getAddress(address)})
  assert(validHash(r.txHash))
  return r.txHash
}
export async function automatic(a, preflight, reserve) {
  validate(a)
  assert(isTest(a))
  const value = parseUnits(a.amount)
  assert(value < parseUnits('100'))
  await chain()
  const key = new SigningKey(randomBytes(32))
  const from = computeAddress(key.publicKey)
  const hash = await claim(a,from)
  for (let i=0;i<30;i++) {
    const receipt = await rpc('eth_getTransactionReceipt',hash)
    if (receipt) {
      assert(receipt.status === '0x1' && receipt.transactionHash === hash)
      break
    }
    await new Promise(resolve=>setTimeout(resolve,1200))
  }
  const gasPrice = BigInt(await rpc('eth_gasPrice'))
  const gasLimit = 150000n
  assert(BigInt(await rpc('eth_getBalance',from,'latest')) >= value+gasPrice*gasLimit)
  assert(BigInt(await rpc('eth_estimateGas',{from,to:a.address,value:toQuantity(value)})) <= gasLimit)
  const tx = Transaction.from({type:0,chainId:78756,nonce:0,to:a.address,value,gasLimit,gasPrice})
  tx.signature = key.sign(tx.unsignedHash)
  await chain()
  const serialized = tx.serialized
  await preflight()
  reserve()
  const sent = await rpc('eth_sendRawTransaction',serialized)
  assert(sent === tx.hash)
  return sent
}
async function switchNetwork(a, wallet) {
  validate(a)
  const chainId = toQuantity(a.chainId)
  const test = isTest(a)
  const call = (method,params=[])=>wallet.request({method,params})
  if (await call('eth_chainId') !== chainId) {
    try { await call('wallet_switchEthereumChain',[{chainId}]) }
    catch (err) {
      if (err.code !== 4902) throw err
      const symbol = test ? 'USDSP' : 'BNB'
      await call('wallet_addEthereumChain',[{chainId,chainName:test?'Stapleport Testnet':'BNB Smart Chain Mainnet',
        nativeCurrency:{name:test?'Stapleport USD':'BNB Chain Native Token',symbol,decimals:18},blockExplorerUrls:[explorer(a)],
        rpcUrls:[test?endpoint:'https://bsc-dataseed1.bnbchain.org']}])
      await call('wallet_switchEthereumChain',[{chainId}])
    }
  }
  assert(await call('eth_chainId') === chainId)
  return call
}
export async function connect(a, wallet) {
  const call = await switchNetwork(a,wallet)
  const from = getAddress((await call('eth_requestAccounts'))[0])
  assert(from !== ZeroAddress && getAddress((await call('eth_accounts'))[0]) === from)
  assert(await call('eth_chainId') === toQuantity(a.chainId))
  return from
}
export async function send(a, wallet, from, preflight, reserve) {
  const call = await switchNetwork(a,wallet)
  const chainId = toQuantity(a.chainId)
  const test = isTest(a)
  const value = parseUnits(a.amount)
  const tx = test ? {from,to:a.address,value:toQuantity(value)} :
    {from,to:bscToken,value:'0x0',data:contracts.encodeFunctionData('transfer',[a.address,value])}
  assert(getAddress((await call('eth_accounts'))[0]) === from)
  await preflight()
  assert(getAddress((await call('eth_accounts'))[0]) === from)
  assert(await call('eth_chainId') === chainId)
  assert(Date.now()+15000<a.expiresAt)
  tx.chainId=chainId
  reserve()
  const hash = await call('eth_sendTransaction',[tx])
  assert(validHash(hash))
  return hash
}
