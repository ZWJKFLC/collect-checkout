import { LanguageCode, PaymentMethodHandler, UserInputError } from '@vendure/core'
import { ensure, Gateway } from './gateway'

import type { Order, RequestContext } from '@vendure/core'
import type { Price } from './pricing'

export const methodCode = 'stapleport-collect'
export const verified = new WeakSet<object>()
export const approved = new WeakMap<object, string>()

export function makeHandler(client: Gateway,
    bind: (code: string, currency: string, cents: number, attempt: number) => Promise<Price & { recovered?: string }>,
    rollover?: (ctx: RequestContext, order: Order) => Promise<number>) {
    return new PaymentMethodHandler({
        code: methodCode,
        description: [{ languageCode: LanguageCode.en, value: client.network === 'bsc'
            ? 'Stapleport Collect · BSC USDT (1:1 USD)'
            : 'Stapleport Collect · Test USDSP (no settlement)' }],
        args: {},
        async createPayment(ctx, order, amount, _args, _metadata, method) {
            try {
                ensure(method.code === methodCode && ['USD', 'EUR'].includes(order.currencyCode) &&
                    order.state === 'ArrangingPayment' &&
                    order.payments.every(p => p.method === methodCode || ['Error', 'Cancelled', 'Declined'].includes(p.state)))
                let attempt = 0
                if (order.payments.some(p => p.method === methodCode)) {
                    ensure(rollover && _metadata?.retryExpired === true)
                    const pending = order.payments.filter(p => p.method === methodCode && p.state === 'CollectPending')
                    ensure(pending.length === 0 ? amount === order.totalWithTax :
                        pending.length === 1 && pending[0].amount === order.totalWithTax && amount === 0)
                    attempt = await rollover(ctx, order)
                    amount = order.totalWithTax
                }
                ensure(amount === order.totalWithTax)
                const { recovered, ...price } = await bind(order.code, order.currencyCode, amount, attempt)
                const terms = client.terms(order.code, price.usdCents, attempt)
                const { url, trade } = await client.create(terms, ctx.req?.ip ?? '', recovered)
                return {
                    state: 'CollectPending' as const,
                    amount,
                    transactionId: trade,
                    metadata: {
                        terms, price, attempt, origin: client.origin, channelId: ctx.channelId,
                        public: { url, price, amount: terms.money, network: client.network, currency: client.currency }
                    }
                }
            } catch {
                throw new UserInputError('Collect checkout unavailable. Check existing payments before retrying.')
            }
        },
        settlePayment(ctx, order, payment) {
            if (client.network !== 'bsc' || payment.state !== 'CollectPending' ||
                approved.get(ctx) !== payment.transactionId || order.currencyCode !== payment.metadata.price.currency ||
                payment.amount !== order.totalWithTax || order.state !== 'ArrangingPayment') {
                throw new UserInputError('Collect requires a verified BSC notification')
            }
            verified.add(payment)
            return { success: true as const }
        }
    })
}
