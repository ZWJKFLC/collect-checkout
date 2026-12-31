import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { CollectError, createCollect } from '@stapleport/collect'

const treasury = '0x1111111111111111111111111111111111111111'
const order = { channel: '0xCafe-42', amount: '0.00000000000000001' }
const version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version

test('all modes reject ambiguous new channels before any network request', async () => {
  let requests = 0
  const fetch = async () => { requests++ }
  for (const mode of ['managed', 'direct', 'gateway']) {
    const endpoint = mode === 'gateway' ? { gatewayUrl: 'https://gw.example.test' } : { rpcUrl: 'https://rpc.example.test' }
    const client = createCollect({ mode, treasury, fetch, ...endpoint })
    for (const channel of ['0x', '0x0', '0x1234', '0XcAfE', '0xabc', '0x' + 'A'.repeat(38)]) {
      await assert.rejects(client.createOrder({ ...order, channel }), error => {
        assert.ok(error instanceof CollectError)
        assert.match(error.message, /ambiguous_channel/)
        if (mode !== 'managed') assert.equal(error.mode, mode)
        return true
      })
    }
  }
  assert.equal(requests, 0)
})

test('apiBase is configurable and User-Agent uses the package version', async () => {
  const seen = []
  const fetch = async (url, init) => {
    seen.push({ url, headers: init.headers })
    return Response.json({}, { status: 503 })
  }
  const client = createCollect({ treasury, fetch, apiBase: 'https://custom.example.test/v1' })
  await assert.rejects(client.createOrder(order), { status: 503 })
  assert.equal(seen.length, 1)
  assert.equal(seen[0].url, 'https://custom.example.test/v1/chains?project=imputations')
  assert.equal(seen[0].headers['User-Agent'], 'Stapleport-Collect-Node/' + version)
})

test('mode rejects conflicting endpoint options before any request', () => {
  const fetch = assert.fail
  assert.throws(() => createCollect({ treasury, mode: 'unknown', fetch }), /mode/)
  assert.throws(() => createCollect({ treasury, mode: 'direct', fetch }), /rpcUrl/)
  assert.throws(() => createCollect({ treasury, mode: 'direct', rpcUrl: 'https://rpc.example.test', gatewayUrl: 'https://gw.example.test', fetch }), /rpcUrl/)
  assert.throws(() => createCollect({ treasury, mode: 'gateway', fetch }), /gatewayUrl/)
  assert.throws(() => createCollect({ treasury, mode: 'gateway', gatewayUrl: 'https://gw.example.test', rpcUrl: 'https://rpc.example.test', fetch }), /gatewayUrl/)
  assert.throws(() => createCollect({ treasury, mode: 'managed', gatewayUrl: 'https://gw.example.test', fetch }), /gatewayUrl/)
  assert.throws(() => createCollect({ treasury, mode: 'direct', rpcUrl: 'http://rpc.example.test', fetch }), /endpoint/)
  assert.throws(() => createCollect({ treasury, mode: 'direct', rpcUrl: 'http://127.0.0.1:8545', expiresInSeconds: 0, fetch }), /expiresInSeconds/)
})

test('direct and gateway accept Stapleport-hosted read-only endpoints without sending requests', () => {
  const fetch = assert.fail
  assert.doesNotThrow(() => createCollect({ treasury, mode: 'direct', rpcUrl: 'https://rpc-test.stapleport.com', fetch }))
  assert.doesNotThrow(() => createCollect({ treasury, mode: 'direct', rpcUrl: 'https://api.stapleport.com/rpc', fetch }))
  assert.doesNotThrow(() => createCollect({ treasury, mode: 'gateway', gatewayUrl: 'https://worker-rpc.stapleport.com', fetch }))
  assert.doesNotThrow(() => createCollect({ treasury, mode: 'gateway', gatewayUrl: 'https://worker-rpc.stapleport.com/', fetch }))
})

test('direct and gateway verification failures name the mode and endpoint', async () => {
  const fetch = assert.fail
  const direct = createCollect({ treasury, mode: 'direct', rpcUrl: 'https://rpc.example.test', fetch })
  await assert.rejects(direct.checkOrder({ id: 'order-1', channel: 'chan-1', amount: '1', mode: 'managed' }), error => {
    assert.equal(error.mode, 'direct')
    assert.match(error.endpoint, /rpc\.example\.test/)
    assert.match(error.message, /direct mode/)
    assert.match(error.message, /Invoice mode mismatch/)
    return true
  })
  const gateway = createCollect({ treasury, mode: 'gateway', gatewayUrl: 'https://gw.example.test', fetch })
  await assert.rejects(gateway.checkOrder({ id: 'order-1', channel: 'chan-1', amount: '1', mode: 'direct' }), error => {
    assert.equal(error.mode, 'gateway')
    assert.match(error.endpoint, /\/api\/rpc$/)
    assert.match(error.message, /gateway mode/)
    assert.match(error.message, /Invoice mode mismatch/)
    return true
  })
})
