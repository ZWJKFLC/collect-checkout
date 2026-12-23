import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'

const { chromium } = createRequire(import.meta.url)('playwright-core')
const browser = await chromium.launch()
try {
    for (const network of ['sp-testnet', 'bsc']) {
        const html = await readFile(join(process.env.SP_RENDER, network + '.html'), 'utf8')
        const page = await browser.newPage()
        const errors = []
        page.setDefaultTimeout(4000)
        page.on('pageerror', error => errors.push(error.message))
        await page.route('**/*', route => route.request().url() === 'https://store.example.org/'
            ? route.fulfill({ contentType: 'text/html', body: html }) : route.abort())
        await page.addInitScript(() => {
            window.sent = []
            window.copied = []
            window.reply = {state: 'pending', received: '0.00', payable: true}
            window.fetch = async () => Response.json({reference: document.body.dataset.reference, ...window.reply})
            Object.defineProperty(navigator, 'clipboard', {value: {writeText: value => window.copied.push(value)}})
            window.ethereum = {request: async ({method, params}) => {
                if (method === 'eth_chainId') return document.body.dataset.network === 'sp-testnet' ? '0x133a4' : '0x38'
                if (method === 'eth_accounts' || method === 'eth_requestAccounts') return ['0x' + 'a'.repeat(40)]
                if (method === 'eth_sendTransaction') {
                    window.sent.push(params[0])
                    return '0x' + 'b'.repeat(64)
                }
                throw Error(method)
            }}
        })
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
        await page.reload()
        await page.click('#wallet')
        await page.click('#wallet')
        assert.equal(await page.evaluate(() => window.sent.length), 1)
        assert.equal(await page.isVisible('#actions'), false)
        await page.reload()
        await page.waitForSelector('#receipt')
        assert.equal(await page.isVisible('#actions'), false)
        assert.deepEqual(errors, [])
        await page.close()
        console.log('PASS ' + network + ' checkout, stale copy and send, partial receipt, reload')
    }
} finally {
    await browser.close()
}
