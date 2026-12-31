import { createCollect } from '../Stapleport_Collect_SDK/index.js'
import { configuration } from './protocol.js'
import { readFileSync } from 'node:fs'
import { gateway, importCodes } from './gateway.js'

process.umask(0o077)
const cfg = configuration(process.env)
if (process.argv[2] === 'import-codes') {
  importCodes(cfg, readFileSync(0, 'utf8'))
  process.exit(0)
}
const port = Number(process.env.EPAY_PORT || 3000)
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid EPAY_PORT')
function createClient(mode) {
  const options = { network: cfg.network, asset: cfg.market.symbol, hub: cfg.market.hub,
    treasury: cfg.treasury, mode, collection: mode === cfg.collectMode ? cfg.collection : undefined }
  try {
    if (mode === 'direct') return createCollect({ ...options, rpcUrl: cfg.rpcUrl })
    if (mode === 'gateway') return createCollect({ ...options, gatewayUrl: cfg.gatewayUrl })
    return createCollect({ ...options, rpcUrl: cfg.managedRpcUrl, serviceToken: process.env.EPAY_SERVICE_TOKEN })
  } catch {
    throw new Error('Invalid Collect configuration for ' + mode + ' mode. Check the market, treasury and endpoint settings.')
  }
}
const collect = createClient(cfg.collectMode)
const app = gateway(cfg, collect, { resolve: createClient })
const poll = () => app.tick().catch(() => console.error('Payment scheduler failed. Check database health.'))
app.server.listen(port, '127.0.0.1', () => {
  console.log('Stapleport EPay listening on loopback', port, cfg.network, cfg.type)
  let timer = null
  if (cfg.scanInterval > 0) {
    poll()
    timer = setInterval(poll, cfg.scanInterval * 1000)
  }
  const stop = async () => {
    if (timer) clearInterval(timer)
    process.off('SIGTERM', stop)
    process.off('SIGINT', stop)
    await app.close()
  }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
})
