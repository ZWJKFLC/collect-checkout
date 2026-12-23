import { join } from 'node:path'
import { createInterface } from 'node:readline'

const { gateway } = await import(join(process.env.EPAY_DIR, 'gateway.js'))
const network = process.env.PRETIX_STAPLEPORT_NETWORK
const live = network === 'bsc'
const cfg = {
  network, live, type: live ? 'usdt' : 'usdsp',
  key: process.env.PRETIX_STAPLEPORT_KEY, pid: process.env.PRETIX_STAPLEPORT_PID,
  origin: process.env.PRETIX_STAPLEPORT_ORIGIN, database: ':memory:',
  notify: 'https://example.com/_stapleport/notify/', back: 'https://example.com/_stapleport/return/',
  treasury: '0x' + '1'.repeat(40)
}
let callback = null
const service = gateway(cfg, {
  async createOrder({channel, amount}) {
    return {
      id: channel, channel, amount, address: '0x' + '2'.repeat(40), expiresAt: Date.now() + 360000,
      network, symbol: cfg.type.toUpperCase(), treasury: cfg.treasury
    }
  },
  async checkOrder() {
    return {paid: true, status: 'paid'}
  }
}, {
  async deliver(url) {
    callback = url.href
    return true
  }
})
const [handler] = service.server.listeners('request')
service.server.off('request', handler)
service.server.on('request', (req, res) => {
  if (req.method === 'GET' && req.url === '/fx/eur') {
    return res.end(JSON.stringify({currency: 'EUR', usd: '1.1723', date: new Date().toISOString().slice(0, 10)}))
  }
  return handler.call(service.server, req, res)
})
service.server.listen(17371, '127.0.0.1', () => console.log('ready'))
for await (const line of createInterface({input: process.stdin})) {
  if (line === 'tick') {
    await service.tick()
    console.log(JSON.stringify(callback))
  }
}
await service.close()
