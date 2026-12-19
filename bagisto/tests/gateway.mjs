import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { randomBytes } from 'node:crypto'

const source = file => pathToFileURL(resolve(process.argv[2], file))
const { gateway } = await import(source('gateway.js'))
const { configuration } = await import(source('protocol.js'))
let callback = ''
const key = randomBytes(32).toString('hex')

function instance(network) {
  const cfg = configuration({
    EPAY_NETWORK: network,
    EPAY_PID: '1234',
    EPAY_KEY: key,
    EPAY_DB: '/unused',
    EPAY_TREASURY: '0x' + '1'.repeat(40),
    EPAY_ORIGIN: 'https://pay.example.org',
    EPAY_NOTIFY_URL: 'https://store.example.org/stapleport/notify',
    EPAY_RETURN_URL: 'https://store.example.org/stapleport/return'
  })
  return gateway({ ...cfg, database: ':memory:' }, {
    createOrder: async ({ channel, amount }) => ({
      channel, amount, id: channel, address: '0x' + randomBytes(20).toString('hex'),
      network, symbol: cfg.type.toUpperCase(), treasury: cfg.treasury, expiresAt: Date.now() + 300000
    }),
    checkOrder: async () => ({ paid: true, status: 'paid' })
  }, {
    deliver: async url => {
      callback = url.search
      return true
    }
  })
}

const live = instance('bsc')
const test = instance('sp-testnet')
const control = createServer(async (req, res) => {
  callback = ''
  await live.tick()
  await test.tick()
  res.end(callback)
})
try {
  for (const [index, server] of [live.server, test.server, control].entries()) {
    server.listen(17351 + index, '127.0.0.1')
    await once(server, 'listening')
  }
  const child = spawn('php', [fileURLToPath(new URL('bagisto.php', import.meta.url))], {
    env: { ...process.env, COLLECT_FIXTURE_KEY: key }, stdio: 'inherit'
  })
  const [status] = await once(child, 'exit')
  process.exitCode = status ?? 1
} finally {
  control.close()
  await Promise.all([live.close(), test.close()])
}
