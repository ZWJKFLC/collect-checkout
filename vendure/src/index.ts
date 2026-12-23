import {
    isGraphQlErrorResult, LanguageCode, Order, OrderProcess, RequestContext, OrderService, PaymentMethodEligibilityChecker, PaymentProcess,
    PluginCommonModule, TransactionalConnection, VendurePlugin
} from '@vendure/core'
import { CollectQuote, quote, samePrice } from './pricing'
import { ensure, Gateway, gateway } from './gateway'
import { makeHandler, methodCode, verified } from './handler'
import { CollectController, lockOrder } from './settlement'

const eligible = new PaymentMethodEligibilityChecker({
    code: 'stapleport-usd-eur',
    description: [{ languageCode: LanguageCode.en, value: 'Stapleport Collect · USD and EUR' }],
    args: {},
    check: (_ctx, order) => ['USD', 'EUR'].includes(order.currencyCode) && order.totalWithTax > 0
})

let connection: TransactionalConnection
let orders: OrderService

async function replaceExpired(client: Gateway, ctx: RequestContext, order: Order) {
    const current = await lockOrder(connection, ctx, order.id)
    const payments = await orders.getOrderPayments(ctx, current.id)
    ensure(current.active && current.state === 'ArrangingPayment' && current.code === order.code &&
        current.currencyCode === order.currencyCode && current.totalWithTax === order.totalWithTax &&
        payments.every(p => p.method === methodCode || ['Error', 'Cancelled', 'Declined'].includes(p.state)))
    const attempts = payments.filter(p => p.method === methodCode)
        .sort((a, b) => (a.metadata.attempt ?? 0) - (b.metadata.attempt ?? 0))
    const last = attempts.length - 1
    ensure(last >= 0 && attempts.every((p, i) => (p.metadata.attempt ?? 0) === i &&
        (p.state === 'Cancelled' || (i === last && p.state === 'CollectPending'))))
    const previous = attempts[last]
    ensure(!previous.refunds?.length && previous.amount === current.totalWithTax && previous.metadata.origin === client.origin &&
        String(previous.metadata.channelId) === String(ctx.channelId) && previous.transactionId)
    const saved = await quote(connection, client, current.code, current.currencyCode, previous.amount, true, last)
    const terms = client.terms(current.code, saved.usdCents, last)
    ensure(samePrice(saved, previous.metadata.price) &&
        Object.entries(terms).every(([k, v]) => previous.metadata.terms?.[k] === v))
    const checked = await client.query(terms, previous.transactionId)
    ensure(checked.status === 0 && checked.collect_status === 'expired' && checked.collect_retryable === true)
    if (previous.state === 'CollectPending') {
        const result = await orders.transitionPaymentToState(ctx, previous.id, 'Cancelled')
        ensure(!isGraphQlErrorResult(result) && result.state === 'Cancelled')
    }
    return attempts.length
}

const processPayments: PaymentProcess<'CollectPending'> = {
    transitions: {
        Created: { to: ['CollectPending'] },
        CollectPending: { to: ['Settled', 'Cancelled'] }
    },
    init(injector) {
        connection = injector.get(TransactionalConnection)
        orders = injector.get(OrderService)
    },
    async onTransitionStart(from, to, { ctx, order, payment }) {
        if (from === 'CollectPending' && to === 'Settled' && !verified.has(payment)) {
            return 'A verified Collect payment is required'
        }
        if (to !== 'CollectPending') return
        if (payment.method !== methodCode || from !== 'Created') return 'Invalid Collect payment'
        const current = await lockOrder(connection, ctx, order.id)
        const existing = await orders.getOrderPayments(ctx, order.id)
        if (!current.active || current.state !== 'ArrangingPayment' || current.currencyCode !== payment.metadata.price.currency ||
            current.totalWithTax !== payment.amount ||
            existing.filter(p => p.method === methodCode).length !== payment.metadata.attempt ||
            existing.some(p => p.method === methodCode ? p.state !== 'Cancelled' :
                !['Declined', 'Error', 'Cancelled'].includes(p.state))) {
            return 'Checkout changed. Review the existing payment.'
        }
    }
}

const processOrders: OrderProcess<string> = {
    async onTransitionStart(from, to, { ctx, order }) {
        if (from !== 'ArrangingPayment' || to !== 'AddingItems') return
        const payments = await orders.getOrderPayments(ctx, order.id)
        if (payments.some(p => p.state === 'CollectPending')) return 'Resolve the pending Collect payment first'
    }
}

@VendurePlugin({
    imports: [PluginCommonModule],
    controllers: [CollectController],
    entities: [CollectQuote],
    compatibility: '^3.9.0',
    configuration(config) {
        const db = config.dbConnectionOptions.type
        if (db !== 'postgres' && !(db === 'sqljs' && process.env.NODE_TEST_CONTEXT)) throw new Error('Collect requires PostgreSQL or isolated SQL.js tests')
        const options = config.paymentOptions
        const client = gateway()
        options.paymentMethodHandlers.push(makeHandler(client,
            (code, currency, cents, attempt) => quote(connection, client, code, currency, cents, false, attempt),
            (ctx, order) => replaceExpired(client, ctx, order)))
        options.paymentMethodEligibilityCheckers = [...(options.paymentMethodEligibilityCheckers ?? []), eligible]
        options.process = [...(options.process ?? []), processPayments]
        config.orderOptions.process = [...(config.orderOptions.process ?? []), processOrders]
        return config
    }
})
export class StapleportCollectPlugin {}

declare module '@vendure/core' {
    interface PaymentStates {
        CollectPending: never
    }
}
