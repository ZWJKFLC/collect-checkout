import { trial } from './flow.js'
import { copy } from './copy.js'
import { isTest, validHash, explorer } from '../network.js'

const $ = key => document.getElementById(key)
function text(key, value) {
  if ($(key).textContent !== value) $(key).textContent = value
}
const show = (key, on) => { $(key).hidden = !on }
const lang = new URL(location.href).searchParams.get('lang')
let zh = lang === 'zh' || (lang !== 'en' && navigator.language.startsWith('zh'))
let strings, demo, timer
const shareUrl = () => 'https://zwjkflc.github.io/collect-checkout/shop/?lang=' + (zh ? 'zh' : 'en')
function translate() {
  strings = copy(zh)
  const {words, t} = strings
  document.documentElement.lang = zh ? 'zh-Hans' : 'en'
  $('language').lang = zh ? 'en' : 'zh-Hans'
  document.title = words.headline + ' | Stapleport Shop'
  for (const [key, value] of Object.entries(words)) text(key, value)
  const suffix = zh ? '' : 'en/'
  $('shop').href = 'https://shop.stapleport.com/guide/cloudflare/' + suffix
  $('collect').href = 'https://collect.stapleport.com/quickstart/' + suffix + '#test'
  const subject = t('One product trial · Shop demo', '单品试用 · Shop 体验')
  const body = t('I would like to try one product.\nType of product\nHow I deliver it now\nMy current store platform (optional)',
    '我想试一款商品。\n商品类型\n目前如何交付\n现在用的店铺系统（可选）')
  $('help').href = $('email').href = 'mailto:agent@stapleport.com?subject=' + encodeURIComponent(subject) + '&body=' + encodeURIComponent(body)
  show('fallback', false)
}
function render({mode, invoice, code, tx, left, canPay, busy, message, locked}) {
  const {states, t, errors} = strings
  const [title, hint] = states[mode]
  const paid = mode === 'test_paid'
  const end = ['expired', 'review', 'test_paid'].includes(mode)
  const at = paid ? 3 : invoice ? 1 : 0
  for (let i = 0; i < 3; i++) {
    const li = $('s' + i)
    li.classList.toggle('done', i < at)
    if (at === i && !end) li.setAttribute('aria-current', 'step')
    else li.removeAttribute('aria-current')
  }
  text('stepTitle', title)
  text('hint', hint)
  text('code', code || '••••-••••-••••')
  $('code').setAttribute('aria-hidden', String(!paid))
  text('stubText', paid ? t('Demo only. Cannot be redeemed.', '仅供演示，不可兑换。') :
    end ? t('This order is closed.', '这笔订单已关闭。') : t('Revealed when payment is confirmed.', '验款通过后显示。'))
  text('message', errors[message] || '')
  show('message', !!errors[message])
  show('start', mode === 'ready' || mode === 'creating')
  $('start').disabled = !!busy
  const waiting = ['checking', 'sending', 'funding', 'confirming', 'closing'].includes(mode)
  show('pay', mode === 'pending' || waiting)
  $('pay').disabled = !canPay
  text('pay', waiting ? t('Checking automatically…', '自动处理中…') : strings.words.pay)
  show('refresh', mode === 'unavailable')
  $('refresh').disabled = !!busy
  show('help', paid)
  show('again', end)
  $('again').disabled = !!busy
  if (validHash(tx) && invoice && isTest(invoice)) $('receipt').href = explorer(invoice) + '/tx/' + tx
  else $('receipt').removeAttribute('href')
  show('receipt', $('receipt').hasAttribute('href'))
  const sec = Math.max(0, Math.ceil(left / 1000))
  const time = [Math.floor(sec / 60), sec % 60].map(n => String(n).padStart(2, '0')).join(':')
  text('time', invoice && !end && !locked ? t('Time left ', '剩余 ') + time : '')
}
function mount() {
  if (window.self !== window.top || !navigator.locks?.request || !crypto?.randomUUID || !AbortSignal.timeout) return
  try {
    for (const store of [localStorage, sessionStorage]) {
      const key = 'collect:test:' + crypto.randomUUID()
      store.setItem(key, 'ok')
      store.removeItem(key)
    }
    const app = trial({session: sessionStorage, storage: localStorage, locks: navigator.locks, render,
      visible: () => !document.hidden && window.top === window.self})
    app.resume()
    $('start').onclick = $('again').onclick = app.createOrder
    $('pay').onclick = app.payOrder
    $('refresh').onclick = app.refresh
    window.addEventListener('storage', e => app.onStorage(e.key))
    window.addEventListener('pageshow', e => { if (e.persisted) app.onVisibility() })
    document.addEventListener('visibilitychange', app.onVisibility)
    setInterval(app.tick, 1000)
    return app
  } catch { return undefined }
}
function redraw() {
  if (demo) demo.draw()
  else render({mode:'unsupported'})
}
$('language').onclick = () => {
  zh = !zh
  try { history.replaceState(null, '', '?lang=' + (zh ? 'zh' : 'en')) } catch {}
  translate()
  redraw()
}
$('share').onclick = async () => {
  const link = shareUrl()
  try {
    await navigator.clipboard.writeText(link)
    text('share', strings.t('Link copied', '已复制'))
    clearTimeout(timer)
    timer = setTimeout(() => text('share', strings.words.share), 1800)
  } catch {
    $('fallback').href = link
    text('fallback', link)
    show('fallback', true)
  }
}
translate()
demo = mount()
redraw()
