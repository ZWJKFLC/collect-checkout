import type { TransactionalConnection } from '@vendure/core'
import { Column, Entity, PrimaryColumn } from 'typeorm'
import { ensure, Gateway } from './gateway'

export interface Price {
    currency: string
    cents: number
    usdCents: number
    rate: string
    date: string
}

@Entity('stapleport_collect_quote')
export class CollectQuote {
    @PrimaryColumn({ type: 'varchar', length: 43 })
    reference!: string

    @Column({ type: 'simple-json' })
    price!: Price & { merchant?: string }
}

export function price(currency: string, cents: number, rate = '1', date = ''): Price {
    ensure(Number.isSafeInteger(cents) && cents > 0 && cents <= 99999999999999)
    if (currency === 'USD') ensure(rate === '1' && date === '')
    else {
        ensure(currency === 'EUR' && typeof rate === 'string' && /^(0|[1-9]\d{0,3})(\.\d{1,12})?$/.test(rate))
        ensure(typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) &&
            new Date(date).toISOString().slice(0, 10) === date)
    }
    const [whole, fraction = ''] = rate.split('.')
    const divisor = 10n ** BigInt(fraction.length)
    const usdCents = Number((BigInt(cents) * BigInt(whole + fraction) + divisor - 1n) / divisor)
    ensure(usdCents > 0 && usdCents <= 99999999999999)
    return { currency, cents, usdCents, rate, date }
}

export function samePrice(a: Price, b: Price) {
    return a.currency === b.currency && a.cents === b.cents && a.usdCents === b.usdCents &&
        a.date === b.date && a.rate === b.rate
}

function fresh(value: Price) {
    if (value.currency === 'USD') return true
    const age = Date.now() - Date.parse(value.date)
    return age >= 0 && age < 5 * 86400000
}

async function current(client: Gateway, currency: string, cents: number) {
    if (currency !== 'EUR') return price(currency, cents)
    const response = await fetch(client.origin + '/fx/eur', {
        method: 'GET', redirect: 'error', signal: AbortSignal.timeout(4500)
    })
    ensure(response.ok)
    const fx = await response.json() as { currency: string, usd: string, date: string }
    ensure(fx.currency === currency && typeof fx.usd === 'string' && typeof fx.date === 'string')
    const value = price(currency, cents, fx.usd, fx.date)
    ensure(fresh(value))
    return value
}

export async function quote(connection: TransactionalConnection, client: Gateway, code: string,
    currency: string, cents: number, existingOnly = false, attempt = 0): Promise<Price & { recovered?: string }> {
    const { out_trade_no: reference, pid } = client.terms(code, cents, attempt)
    const merchant = JSON.stringify([client.origin, pid, client.network])
    const repository = connection.rawConnection.getRepository(CollectQuote)
    const entry = await repository.findOneBy({ reference })
    if (!entry) {
        ensure(!existingOnly)
        const value = await current(client, currency, cents)
        await repository.createQueryBuilder().insert().values({ reference, price: { ...value, merchant } }).orIgnore().execute()
        const saved = await repository.findOneBy({ reference })
        ensure(saved && samePrice(saved.price, value) && saved.price.merchant === merchant && fresh(value))
        return value
    }
    const saved = price(currency, cents, entry.price.rate, entry.price.date)
    ensure(samePrice(saved, entry.price) && (entry.price.merchant === undefined || entry.price.merchant === merchant))
    if (existingOnly) return saved
    const issued = await client.lookup(client.terms(code, saved.usdCents, attempt))
    if (issued) {
        ensure(issued.status === 0 && issued.collect_status === 'pending' && typeof issued.trade_no === 'string')
        return { ...saved, recovered: issued.trade_no }
    }
    if (fresh(saved)) return saved
    const value = await current(client, currency, cents)
    const updated = await repository.createQueryBuilder().update()
        .set({ price: { ...value, merchant } })
        .where('reference = :reference AND price = :old', { reference, old: JSON.stringify(entry.price) })
        .execute()
    ensure(updated.affected === 1 && fresh(value))
    return value
}
