const ratePattern = /^(0|[1-9]\d{0,11})(?:\.\d{1,6})?$/
const orderNumber = /^sub2_\d{8}[A-Za-z0-9]{8}$/
const returnQuery = /^order_id=([1-9]\d{0,18})&out_trade_no=(sub2_\d{8}[A-Za-z0-9]{8})(?:&resume_token=[A-Za-z0-9_-]{1,2048}\.[A-Za-z0-9_-]{43})?&status=success$/
const queryKeys = ['act', 'pid', 'key', 'out_trade_no']

export function validRate(rate) {
  return typeof rate === 'string' && ratePattern.test(rate) && /[1-9]/.test(rate)
}

export function mirroredOrder(query, form) {
  return query.size === queryKeys.length && form.size === queryKeys.length &&
    form.get('act') === 'order' && queryKeys.every(k => form.get(k) && form.get(k) === query.get(k))
}

export function validSub2Order(p, cfg, api) {
  if (!orderNumber.test(p.out_trade_no) || p.sign_type !== 'MD5' || !/^\d+\.\d{2}$/.test(p.money) ||
    'param' in p || 'sitename' in p || 'collect_until' in p || (!api && 'clientip' in p) ||
    ('device' in p && p.device !== 'mobile')) return false
  if (p.return_url === cfg.back) return true
  if (!p.return_url?.startsWith(cfg.back + '?')) return false
  const parts = returnQuery.exec(p.return_url.slice(cfg.back.length + 1))
  return Boolean(parts && parts[2] === p.out_trade_no && BigInt(parts[1]) <= 9223372036854775807n)
}

export function sub2Quote(money, cfg) {
  const [whole, fraction = ''] = cfg.cnyPerToken.split('.')
  const rateMicros = BigInt(whole + fraction.padEnd(6, '0'))
  const cnyMicros = BigInt(money.replace('.', '')) * 10000n
  const tokenMicros = (cnyMicros * 1000000n + rateMicros - 1n) / rateMicros
  const amount = tokenMicros / 1000000n + '.' + String(tokenMicros % 1000000n).padStart(6, '0')
  return { currency: 'CNY', cny_per_token: cfg.cnyPerToken, token_amount: amount, token_symbol: cfg.market.symbol }
}
