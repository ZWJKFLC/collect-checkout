import test from 'node:test'
import assert from 'node:assert/strict'
import { id } from 'ethers'
import { createCollect, CollectError, channelManifest } from '@stapleport/collect'

const treasury = '0x' + '2'.repeat(40)
const token = '0x' + '3'.repeat(40)
const path = id('chan-1')

test('createCollect derives collection from mode and rejects invalid combinations', () => {
  const fetch = assert.fail
  assert.doesNotThrow(() => createCollect({ treasury, fetch }))
  assert.doesNotThrow(() => createCollect({ treasury, mode: 'direct', rpcUrl: 'https://rpc.example.test', fetch }))
  assert.doesNotThrow(() => createCollect({ treasury, mode: 'gateway', gatewayUrl: 'https://gw.example.test', fetch }))
  assert.doesNotThrow(() => createCollect({ treasury, mode: 'direct', rpcUrl: 'https://rpc.example.test', collection: 'self-hosted', fetch }))
  assert.throws(() => createCollect({ treasury, mode: 'managed', collection: 'manual', fetch }), CollectError)
  assert.throws(() => createCollect({ treasury, mode: 'managed', collection: 'self-hosted', fetch }), CollectError)
  assert.throws(() => createCollect({ treasury, mode: 'direct', rpcUrl: 'https://rpc.example.test', collection: 'delegated', fetch }), CollectError)
  assert.throws(() => createCollect({ treasury, collection: 'auto', fetch }), CollectError)
})

test('channelManifest validates and shapes the shared channel list', () => {
  const manifest = channelManifest({
    plugin: 'epay', chain_id: 56, treasury,
    orders: [
      { ref: 'shop-1', channel: 'chan-000001', path, token, state: 'paid', collection: 'manual' },
      { ref: 'shop-2', channel: 'chan-000002', path, token, state: 'pending' }
    ]
  })
  assert.deepEqual(manifest, {
    plugin: 'epay', chain_id: 56, treasury,
    orders: [
      { ref: 'shop-1', channel: 'chan-000001', path, token, state: 'paid', collection: 'manual' },
      { ref: 'shop-2', channel: 'chan-000002', path, token, state: 'pending', collection: 'legacy' }
    ]
  })
  assert.throws(() => channelManifest({ plugin: 'epay', chain_id: 56, treasury,
    orders: [{ ref: 'x', channel: 'chan-0001', path: '0xbad', token, state: 'paid' }] }), CollectError)
  assert.throws(() => channelManifest({ plugin: 'epay', chain_id: 56, treasury,
    orders: [{ ref: '', channel: 'chan-0001', path, token, state: 'paid' }] }), CollectError)
  assert.throws(() => channelManifest({ plugin: 'epay', chain_id: 56, treasury,
    orders: [{ ref: 'x', channel: 'chan-0001', path, token, state: 'refunded' }] }), CollectError)
  assert.throws(() => channelManifest({ plugin: 'epay', chain_id: 56, treasury: '0x0', orders: [] }), CollectError)
  assert.throws(() => channelManifest({ plugin: 'epay', chain_id: 56, treasury,
    orders: [{ ref: 'x', channel: 'chan-0001', path, token, state: 'paid', collection: 'auto' }] }), CollectError)
})
