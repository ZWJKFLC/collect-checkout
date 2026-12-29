import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'

const { chromium } = createRequire(import.meta.url)('playwright-core')
const browser = await chromium.launch({executablePath:process.env.CHROMIUM_EXECUTABLE_PATH})
try {
    for (const network of ['sp-testnet', 'bsc']) {
        const html = await readFile(join(process.env.SP_RENDER, network + '.html'), 'utf8')
        const page = await browser.newPage()
        const errors = []
        page.setDefaultTimeout(15000)
        page.on('pageerror', error => errors.push(error.message))
        let checkedAt
        await page.route('**/*', route => ['https://store.example.org/', 'https://store.example.org/?hold'].includes(route.request().url())
            ? route.fulfill({ contentType: 'text/html', body: checkedAt === undefined ? html :
                html.replace(/data-checked-at="[0-9]+"/, 'data-checked-at="' + (Date.now() - checkedAt) + '"') }) : route.abort())
        await page.addInitScript(() => {
            window.sent = []
            window.copied = []
            window.reply = {state: 'pending', received: '0.00', payable: true}
            window.reads = 0
            window.aborts = 0
            window.hold = location.search === '?hold'
            const timeout = window.setTimeout.bind(window)
            window.setTimeout = (fn, ms, ...args) => {
                if (ms === 10000) window.deadline = fn
                return timeout(fn, ms, ...args)
            }
            window.fetch = async (_, {signal}) => {
                window.reads++
                if (window.hold) await new Promise((resolve, reject) => {
                    window.releasePoll = resolve
                    signal.addEventListener('abort', () => {
                        window.aborts++
                        reject(new DOMException('Timed out', 'AbortError'))
                    }, {once:true})
                })
                if (window.change === 'chain') window.chain = '0x1'
                if (window.change === 'account') window.testAccount = '0x' + 'f'.repeat(40)
                return Response.json({reference: document.body.dataset.reference, ...window.reply})
            }
            Object.defineProperty(navigator, 'clipboard', {value: {writeText: value => window.copied.push(value)}})
            window.ethereum = {request: async ({method, params}) => {
                if (method === 'eth_chainId') return window.chain || (document.body.dataset.network === 'sp-testnet' ? '0x133a4' : '0x38')
                if (method === 'wallet_switchEthereumChain') {
                    window.chain = params[0].chainId
                    return
                }
                if (method === 'eth_requestAccounts') window.connectedOn = window.chain
                if (window.delayWallet && method === 'eth_accounts') await new Promise(resolve => { window.releaseAccount = resolve })
                if (method === 'eth_accounts' || method === 'eth_requestAccounts') return [window.testAccount || '0x' + 'a'.repeat(40)]
                if (method === 'eth_sendTransaction') {
                    window.sent.push(params[0])
                    if (window.rejection) {
                        if (window.rejection.paid) window.reply = {state:'review',received:'0.00',payable:false}
                        throw window.rejection
                    }
                    return '0x' + 'b'.repeat(64)
                }
                throw Error(method)
            }}
        })
        for (checkedAt of [10000, -10000, 0]) {
            await page.goto('https://store.example.org/?hold')
            assert.equal(await page.isVisible('#actions'), checkedAt === 0)
            assert.equal(await page.evaluate(() => window.reads), checkedAt === 0 ? 0 : 1)
            await page.evaluate(() => { document.getElementById('copy').onclick() })
            await page.waitForFunction(() => !!window.releasePoll)
            await page.evaluate(() => {
                window.reply = {state: 'pending', received: '0.10', payable: false}
                window.releasePoll()
            })
            await page.waitForSelector('#received')
            assert.equal(await page.isVisible('#actions'), false)
            assert.equal(await page.evaluate(() => window.copied.length), 0)
        }
        const press = () => page.evaluate(() => document.getElementById('wallet').onclick())
        const startPayment = () => page.evaluate(() => { window.payment = document.getElementById('wallet').onclick() })
        const attempts = () => page.evaluate(() => [window.reads, window.sent.length, localStorage.length])
        checkedAt = 0
        await page.goto('https://store.example.org/?hold')
        await press()
        await startPayment()
        await page.waitForFunction(() => !!window.releasePoll)
        await page.evaluate(() => { window.deadline(); return window.payment })
        assert.equal(await page.isVisible('#retry'), true)
        assert.equal(await page.evaluate(() => window.aborts), 1)
        assert.deepEqual(await attempts(), [1,0,0])
        await page.evaluate(() => { window.hold = false; return document.getElementById('retry').onclick() })
        assert.equal(await page.isVisible('#actions'), true)
        assert.deepEqual(await attempts(), [2,0,0])
        for (const timeout of [true, false]) {
            await page.goto('https://store.example.org/')
            await press()
            await page.evaluate(() => { window.delayWallet = true })
            await startPayment()
            await page.waitForFunction(() => !!window.releaseAccount)
            if (timeout) {
                await page.evaluate(() => { window.deadline(); return window.payment })
                await page.evaluate(() => window.releaseAccount())
                assert.deepEqual(await attempts(), [2,0,0])
            } else {
                // A wallet read crossing the next five-second tick must not start an overlapping poll.
                await page.waitForTimeout(5100)
                assert.deepEqual(await attempts(), [1,0,0])
                await page.evaluate(() => { window.releaseAccount(); return window.payment })
                assert.deepEqual(await attempts(), [2,1,1])
                await page.evaluate(() => localStorage.clear())
            }
        }
        checkedAt = undefined
        await page.goto('https://store.example.org/')
        await page.click('#copy')
        assert.deepEqual(await page.evaluate(() => window.copied), [await page.textContent('#address')])
        await page.evaluate(() => {
            window.reply = {state: 'pending', received: '1.00', payable: false}
            return document.getElementById('copyAmount').onclick()
        })
        assert.equal(await page.isVisible('#actions'), false)
        assert.equal(await page.evaluate(() => window.copied.length), 1)
        await page.evaluate(() => {
            window.reply = {state: 'pending', received: '0.00', payable: true}
            return document.getElementById('retry').onclick()
        })
        assert.equal(await page.isVisible('#actions'), false)
        for (const reply of [{state: 'review'}, {reference: 'wrong'}, {state: 'confirming'}, {payable: false}]) {
            await page.reload()
            await page.click('#wallet')
            await page.evaluate(data => {
                Object.assign(window.reply, data)
                return document.getElementById('wallet').onclick()
            }, reply)
            assert.equal(await page.isVisible('#actions'), false)
            assert.equal(await page.evaluate(() => window.sent.length), 0)
        }
        for (const reason of ['chain','account']) {
            await page.reload()
            await page.waitForSelector('#actions')
            await page.evaluate(() => { window.chain = '0x1' })
            await press()
            assert.equal(await page.evaluate(() => window.connectedOn), network === 'bsc' ? '0x38' : '0x133a4')
            await page.evaluate(reason => { window.change = reason }, reason)
            await press()
            assert.equal(await page.evaluate(() => window.sent.length), 0)
            assert.equal(await page.evaluate(() => localStorage.length), 0)
            assert.equal(await page.isVisible('#actions'), true)
        }
        for (const error of [{code:4001},{code:4001,paid:true},{code:4001,transactionHash:'0x' + 'f'.repeat(64)},{message:'timeout'}]) {
            await page.reload()
            await page.waitForSelector('#actions')
            await press()
            await page.evaluate(e => { window.rejection=e }, error)
            await press()
            const waiting = !!error.transactionHash || !error.code
            assert.equal(await page.evaluate(() => window.sent.length), 1)
            assert.equal(await page.evaluate(() => localStorage.length), waiting ? 1 : 0)
            assert.equal(await page.isVisible('#actions'), !(waiting || error.paid))
            if (waiting) {
                await page.reload()
                await page.waitForSelector('#result')
                assert.equal(await page.isVisible('#actions'), false)
                if (error.transactionHash) assert.ok((await page.getAttribute('#receipt','href')).endsWith(error.transactionHash))
                await page.evaluate(() => localStorage.clear())
            }
        }
        await page.reload()
        await page.waitForSelector('#actions')
        await press()
        await page.evaluate(() => {
            const key = 'collect:sent:' + document.body.dataset.network + ':' + document.getElementById('address').textContent.toLowerCase()
            return navigator.locks.request(key, () => document.getElementById('wallet').onclick())
        })
        assert.equal(await page.evaluate(() => window.sent.length), 0)
        await press()
        await Promise.all([press(),press()])
        assert.equal(await page.evaluate(() => window.sent.length), 1)
        assert.equal(await page.evaluate(() => window.sent[0].chainId),network === 'bsc' ? '0x38' : '0x133a4')
        assert.equal(await page.isVisible('#actions'), false)
        await page.reload()
        await page.waitForSelector('#receipt')
        assert.equal(await page.isVisible('#actions'), false)
        assert.deepEqual(errors, [])
        await page.close()
        console.log('PASS ' + network + ' checkout, preflight, partial receipt, chain and account changes, locks, rejection, timeout and reload')
    }
} finally {
    await browser.close()
}
