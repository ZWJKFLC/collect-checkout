import { request as httpsRequest } from 'node:https'
import { lookup } from 'node:dns'
import { BlockList } from 'node:net'

const denied = new BlockList()
for (const [base, bits] of [
  ['0.0.0.0',8], ['10.0.0.0',8], ['100.64.0.0',10], ['127.0.0.0',8],
  ['169.254.0.0',16], ['172.16.0.0',12], ['192.0.0.0',24], ['192.0.2.0',24],
  ['192.88.99.0',24], ['192.168.0.0',16], ['198.18.0.0',15], ['198.51.100.0',24],
  ['203.0.113.0',24], ['224.0.0.0',3]
]) denied.addSubnet(base, bits)

export function publicLookup(host, options, done, resolve = lookup) {
  resolve(host, { family: 4 }, (error, address, family) => {
    if (error || family !== 4 || denied.check(address)) return done(new Error('No public callback address'))
    done(null, address, family)
  })
}

export function notify(url, body) {
  return new Promise((resolve, reject) => {
    const request = httpsRequest(url, {
      ...(body ? { method: 'POST', headers: { 'X-Collect-Checkout': '1',
        'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) } } : {}),
      family: 4, lookup: publicLookup, agent: false, signal: AbortSignal.timeout(8000)
    }, response => {
      let text = ''
      response.setEncoding('utf8')
      response.on('error', reject)
      response.on('data', chunk => {
        text += chunk
        if (text.length > 128) response.destroy(new Error('Invalid acknowledgement'))
      })
      response.on('end', () => resolve(response.complete && response.statusCode === 200 && (body ? text.trim() : text.trim() === 'success')))
    })
    request.on('error', reject)
    request.end(body)
  })
}
