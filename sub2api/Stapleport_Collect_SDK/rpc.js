import { Interface, MaxUint256, ZeroAddress, ZeroHash, getAddress, isAddress } from 'ethers'
import { CollectError, ensure } from './transport.js'
import { isAmbiguousChannel, readReceipts } from './receipts.js'
import { orderPath } from './rules.js'
import markets from './collect-markets.json' with { type: 'json' }

const networks = { bsc: 56, base: 8453, arbitrum: 42161, ethereum: 1, 'sp-testnet': 78756 }
const bscHub = '0x16C171e909C29d86267150f004bdD26a6b0d2743'
const testHub = '0xC8E7104416d30Bd58782D373EC59B4D4066fc8f1'

export function resolveMarket({ network = 'sp-testnet', asset, hub }) {
  ensure(typeof network === 'string' && Object.hasOwn(networks, network), 'Unsupported Collect network')
  const chainId = networks[network]
  const test = chainId === 78756
  const market = test
    ? { name: 'Stapleport Testnet', native: 'USDSP', rpc: 'https://rpc-test.stapleport.com', tokens: [] }
    : markets[chainId]
  const fixed = test ? testHub : chainId === 56 ? bscHub : undefined
  ensure(fixed || hub, 'Trusted Collect hub required for this network')
  const deployment = addressOf(hub === undefined ? fixed : hub)
  ensure(deployment !== ZeroAddress && (!fixed || fixed === deployment), 'Invalid Collect deployment')
  const selection = asset === undefined ? (test ? 'USDSP' : chainId === 56 ? 'USDT' : undefined) : asset
  const native = { address: ZeroAddress, symbol: market.native, decimals: 18 }
  const list = [native, ...market.tokens]
  const item = list.find(t => t.symbol === selection)
  ensure(item, 'Unsupported Collect asset')
  const token = addressOf(item.address)
  ensure(token !== deployment, 'Invalid Collect deployment')
  return { chainId, hub: deployment, token, decimals: item.decimals, symbol: item.symbol,
    rpc: chainId === 56 ? 'https://bsc-dataseed.bnbchain.org' : market.rpc,
    name: market.name, native: market.native }
}

const abi = new Interface([
  'function Stapleport_version() view returns (uint256)',
  'function decimals() view returns (uint8)',
  'function getwalletadd(address,bytes32) view returns (address)',
  'function gettokensreceiveds(address,(address,bytes32[])[]) view returns (((bytes32 path,address token,address account,uint256 balance,uint256 paid_total,uint256 received)[] accountinfos,uint256 total_received)[])'
])

export function addressOf(value) {
  ensure(typeof value === 'string' && /^0x[\da-fA-F]{40}$/.test(value), 'Invalid address')
  try {
    return getAddress(value)
  } catch {
    throw new CollectError('Invalid address checksum')
  }
}

export function recipient(value, d) {
  const address = addressOf(value)
  ensure(![ZeroAddress, d.hub, d.token].includes(address), 'Invalid recipient')
  return address
}

function decode(method, data, size) {
  try {
    if (typeof data === 'string' && data.length === 2 + size * 64) {
      const result = abi.decodeFunctionResult(method, data)
      if (abi.encodeFunctionResult(method, result) === data.toLowerCase()) return result[0]
    }
  } catch {}
  throw new CollectError('Invalid contract result for ' + method)
}

function cumulativeReceipt(output, token, path, address) {
  const groups = decode('gettokensreceiveds', output, 12)
  try {
    const [group] = readReceipts([{ token, paths: [path], accounts: [address] }], groups, { isAddress })
    const [row] = group.rows
    ensure(row.accountMatched && row.received < MaxUint256, 'Invalid cumulative receipt')
    return row.received.toString()
  } catch (error) {
    if (!(error instanceof RangeError)) throw error
    if (error.message === 'invalid length') throw new CollectError('Invalid receipt count')
    if (error.message === 'inconsistent receipt' || error.message === 'inconsistent group') {
      throw new CollectError('Invalid cumulative receipt')
    }
    throw new CollectError('Invalid payment address or path')
  }
}

const height = v => typeof v === 'string' && /^0x[1-9a-f][\da-f]{0,11}$/.test(v)
const digest = v => typeof v === 'string' && /^0x[\da-f]{64}$/.test(v) && v !== ZeroHash
const header = tag => ['eth_getBlockByNumber', [tag, false]]

function snapshotPath(channel, path) {
  if (path === undefined) return orderPath(channel)
  ensure(typeof path === 'string' && digest(path.toLowerCase()) &&
    (isAmbiguousChannel(channel) || path === orderPath(channel)), 'Invalid payment address or path')
  return path
}

async function registry(api, d) {
  const { chainId, hub, token, decimals } = d
  const { chains } = await api('chains?project=imputations')
  const matches = Array.isArray(chains) && chains.filter(c => c?.chain_id === chainId)
  ensure(matches.length === 1 && matches[0].source === 'builtin' && matches[0].status === 'active' &&
    addressOf(matches[0].contracts?.Imputations) === hub, 'Collect deployment mismatch')
  if (token === ZeroAddress) {
    ensure(matches[0].native_symbol === d.symbol && matches[0].native_decimals === decimals, 'Native asset mismatch')
  }
}

export async function snapshot({ api, batch }, d, channel, saved, observe) {
  if (!saved) {
    await registry(api, d)
    return readChainSnapshot(batch, d, channel)
  }
  const [market, receipt] = await Promise.allSettled([registry(api, d), readChainSnapshot(batch, d, channel, saved, observe)])
  if (market.status === 'rejected') throw market.reason
  if (receipt.status === 'rejected') throw receipt.reason
  return receipt.value
}

export async function readChainSnapshot(batch, d, channel, saved, observe) {
  const { chainId, hub, token, treasury, decimals } = d
  const path = snapshotPath(channel, saved?.path)
  const calls = [['eth_chainId', []], header('finalized')]
  if (saved) {
    ensure(height(saved.block) && digest(saved.hash), 'Invalid baseline block')
    calls.push(header(saved.block))
  }
  const [chain, head, old] = await batch(calls)
  const { number: block, hash, timestamp } = head
  ensure(chain === '0x' + chainId.toString(16) && height(block) && digest(hash) && height(timestamp), 'Wrong RPC chain or block')
  const time = Number(timestamp) * 1000
  ensure(time <= Date.now() + 15000 && (d.network === 'sp-testnet' || time >= Date.now() - (chainId === 56 ? 90000 : 1800000)), 'Stale or future block')
  if (saved) {
    ensure(old.number === saved.block && old.hash === saved.hash && BigInt(block) >= BigInt(saved.block) &&
      (block !== saved.block || hash === saved.hash), 'Baseline block changed')
  }

  const code = to => ['eth_getCode', [to, block]]
  const read = (to, method, args = []) => ['eth_call', [{ to, data: abi.encodeFunctionData(method, args) }, block]]
  const reads = [
    code(hub), read(hub, 'Stapleport_version'),
    read(hub, 'getwalletadd', [treasury, path]),
    read(hub, 'gettokensreceiveds', [treasury, [[token, [path]]]])
  ]
  if (token !== ZeroAddress) reads.push(code(token), read(token, 'decimals'))
  const [hubCode, version, wallet, output, tokenCode, precision] = await batch(reads)
  const deployed = v => typeof v === 'string' && /^0x(?:[a-f\d]{2})+$/i.test(v) && !/^0x0+$/i.test(v)
  ensure(deployed(hubCode) && decode('Stapleport_version', version, 1) === 1n, 'Invalid Collect contract')
  if (token !== ZeroAddress) {
    ensure(deployed(tokenCode) && decode('decimals', precision, 1) === BigInt(decimals), 'Invalid token contract')
  }
  const address = recipient(decode('getwalletadd', wallet, 1), d)
  ensure(address !== treasury, 'Invalid payment address or path')
  const received = cumulativeReceipt(output, token, path, address)
  observe?.(received)
  const baseline = saved?.baseline === undefined ? received : saved.baseline
  ensure(typeof baseline === 'string' && /^(0|[1-9]\d{0,77})$/.test(baseline), 'Invalid baseline amount')
  const [after] = await batch([header(block)])
  ensure(after.number === block && after.hash === hash && after.timestamp === timestamp, 'Block changed during verification')
  return { path, address, block, hash, time, timestamp: Number(timestamp), received,
    baseline, consistent: true }
}
