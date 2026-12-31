export type Network = 'sp-testnet' | 'bsc' | 'base' | 'arbitrum' | 'ethereum'
export type Asset = 'USDSP' | 'USDT' | 'USDC' | 'EURC' | 'BNB' | 'ETH'
export type CollectMode = 'managed' | 'direct' | 'gateway'
export type CollectionMode = 'manual' | 'self-hosted' | 'delegated'
export type VerificationMethod = 'direct-rpc' | 'gateway-rpc' | 'managed-api'

export interface CollectOptions {
  network?: Network
  asset?: Asset
  eurcMode?: 'manual' | 'auto'
  hub?: string
  treasury: string
  rpcUrl?: string
  gatewayUrl?: string
  apiBase?: string
  serviceToken?: string
  mode?: CollectMode
  collection?: CollectionMode
  expiresInSeconds?: number
  fetch?: typeof globalThis.fetch
}

export interface OrderRequest {
  channel: string
  amount: string
}

export interface Invoice extends OrderRequest {
  eurcMode?: 'auto'
  id: string
  address: string
  network: Network
  chainId: 56 | 78756 | 1 | 42161 | 8453
  treasury: string
  hub: string
  token: string
  symbol: Asset
  decimals: 6 | 18
  path: string
  due: string
  baseline: string
  createdAt: number
  expiresAt: number
  block: string
  hash: string
  mode?: CollectMode
  collection?: CollectionMode
  verification?: VerificationMethod
}

export interface OrderCheck {
  paid: boolean
  paymentObserved?: boolean
  status: 'paid' | 'pending' | 'review' | 'expired'
  emptyAfterExpiry?: boolean
  received: string
  block: string
  hash: string
  time?: number
  address?: string
  baseline?: string
  consistent?: boolean
  mode?: CollectMode
  collection?: CollectionMode
  verification?: VerificationMethod
}

export interface Collect {
  createOrder(request: OrderRequest): Promise<Invoice>
  checkOrder(invoice: Invoice): Promise<OrderCheck>
}

export class CollectError extends Error {
  constructor(message: string, status?: number, retryAfter?: number)
  status?: number
  retryAfter?: number
  paymentObserved?: boolean
  mode?: CollectMode
  endpoint?: string
}

export interface SnapshotEvidence {
  path: string
  address: string
  block: string
  hash: string
  time: number
  timestamp: number
  received: string
  baseline: string
  consistent: true
}

export interface SnapshotOptions {
  mode?: 'direct' | 'gateway'
  network?: Network
  asset?: Asset
  hub?: string
  treasury: string
  rpcUrl?: string
  gatewayUrl?: string
  apiBase?: string
  serviceToken?: string
  fetch?: typeof globalThis.fetch
  channel: string
  saved?: Pick<Invoice, 'block' | 'hash' | 'baseline'> & Partial<Pick<Invoice, 'path'>>
  observe?: (received: string) => void
}

export interface PaymentOrder {
  baseline: string
  due: string
  createdAt: number
  expiresAt: number
  block: string
  hash?: string
}

export interface PaymentEvidence {
  received: string
  block: string
  hash?: string
  time: number
  consistent?: boolean
}

export interface PaymentEvaluation {
  status: 'paid' | 'pending' | 'review' | 'expired'
  paid: boolean
  late: boolean
  overpaid: boolean
  partial: boolean
  baselineDecreased: boolean
  confirmationOk: boolean
  target: string
  delta: string
  received: string
}

export interface OrderIdentity {
  mode?: CollectMode
  network?: Network
  chainId?: number
  hub?: string
  token?: string
  treasury?: string
  channel?: string
  path?: string
  id?: string
  amount?: string
  due?: string
  baseline?: string
  createdAt?: number
  expiresAt?: number
  verification?: VerificationMethod
}

export interface ChannelManifestOrder {
  ref: string
  channel: string
  path: string
  token: string
  state: 'paid' | 'pending' | 'review'
  collection: CollectionMode | 'legacy'
}

export interface ChannelManifestInput {
  plugin: string
  chain_id: number
  treasury: string
  orders: Array<{
    ref: string
    channel: string
    path: string
    token: string
    state: 'paid' | 'pending' | 'review'
    collection?: CollectionMode | 'legacy'
  }>
}

export interface ChannelManifest {
  plugin: string
  chain_id: number
  treasury: string
  orders: ChannelManifestOrder[]
}

export function createCollect(options: CollectOptions): Collect
export function channelManifest(input: ChannelManifestInput): ChannelManifest
export function readSnapshot(options: SnapshotOptions): Promise<SnapshotEvidence>
export function orderPath(channel: string): string
export function targetAmount(baseline: string, due: string): string
export function deltaAmount(received: string, baseline: string): string
export function isOverpaid(received: string, baseline: string, due: string): boolean
export function isPartialPayment(received: string, baseline: string, due: string): boolean
export function isExpired(options: { expiresAt: number; blockTime: number; now?: number }): boolean
export function sameOrder(a: OrderIdentity, b: OrderIdentity): boolean
export function evaluatePayment(order: PaymentOrder, evidence: PaymentEvidence, now?: number): PaymentEvaluation
