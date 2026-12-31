import { createCollect, CollectError, evaluatePayment, readSnapshot, sameOrder, type Invoice, type OrderCheck, type Network, type SnapshotEvidence } from '@stapleport/collect'

export async function verify(network: Network, treasury: string, channel: string) {
  const collect = createCollect({ network, treasury, fetch })
  const invoice: Invoice = await collect.createOrder({ channel, amount: '1' })
  try {
    const result: OrderCheck = await collect.checkOrder(invoice)
    return [invoice.id, invoice.address, result.paid, result.status, result.paymentObserved] as const
  } catch (e) {
    if (e instanceof CollectError && e.status === 429) return e.retryAfter
    throw e
  }
}

export async function verifyMode(mode: 'direct' | 'gateway', treasury: string, channel: string, rpcUrl: string, gatewayUrl: string) {
  const collect = createCollect({
    mode, network: 'sp-testnet', treasury,
    ...(mode === 'direct' ? { rpcUrl } : { gatewayUrl })
  })
  const invoice: Invoice = await collect.createOrder({ channel, amount: '1' })
  const { block, hash, baseline, path } = invoice
  const evidence: SnapshotEvidence = await readSnapshot({ mode, treasury, channel, saved: { block, hash, baseline, path },
    ...(mode === 'direct' ? { rpcUrl } : { gatewayUrl }) })
  const result: OrderCheck = await collect.checkOrder(invoice)
  const same = sameOrder(invoice, invoice)
  const evaluation = evaluatePayment(invoice, evidence)
  return [result.paid, result.status, same, evaluation.status, invoice.mode, invoice.verification] as const
}
