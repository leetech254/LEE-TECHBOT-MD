'use strict'

const DEFAULT_API_URL = 'https://orbitgrowth.leetec.online'
const ORDERS_LOOKUP_PATH = '/api/integrations/whatsapp/v1/orders/lookup'
const SUPPORT_REPLY_PATH = '/api/integrations/whatsapp/v1/support/reply'
const REQUEST_TIMEOUT_MS = 15000
const MAX_REPLY_LENGTH = 2000

function configuredPrefix(context = {}) {
  const value = Object.prototype.hasOwnProperty.call(context, 'prefix')
    ? String(context.prefix ?? '')
    : (typeof global.prefix === 'string' ? global.prefix : '.')
  return value.toLowerCase() === 'none' ? '' : value
}

function commandName(context = {}) {
  return `${configuredPrefix(context)}orbit`
}

function parseCommand(userMessage, context = {}) {
  const prefix = configuredPrefix(context)
  const escapedPrefix = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const raw = String(userMessage || '').trim()
  const remainder = raw.replace(new RegExp(`^(?:${escapedPrefix}\\s*)?orbit(?=\\s|$)`, 'i'), '').trimStart()
  const match = remainder.match(/^(\S+)(?:\s+([\s\S]*))?$/)
  return { action: (match?.[1] || 'help').toLowerCase(), rest: match?.[2] || '' }
}

function endpoint(path) {
  const base = String(process.env.ORBIT_GROWTH_API_URL || DEFAULT_API_URL).trim().replace(/\/+$/, '')
  const url = new URL(base)
  if (url.protocol !== 'https:') throw new Error('Orbit Growth API URL must use HTTPS.')
  return `${url.origin}${path}`
}

async function postJson(path, body) {
  const apiKey = String(process.env.ORBIT_GROWTH_API_KEY || '').trim()
  if (!apiKey) throw new Error('NOT_CONFIGURED')
  const response = await fetch(endpoint(path), {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-orbit-growth-api-key': apiKey
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  })
  let data = null
  try { data = await response.json() } catch (_) {}
  return { response, data }
}

function pick(object, names) {
  for (const name of names) {
    const value = object?.[name]
    if (value !== undefined && value !== null && value !== '') return value
  }
  return null
}

function shorten(value, max = 180) {
  const text = String(value ?? '').replace(/[\r\n\t]+/g, ' ').trim()
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

function displayDate(value) {
  if (!value) return null
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? shorten(value, 48) : date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
}

function unwrapOrder(data) {
  if (!data || data.found === false || data.success === false || data.data?.found === false || data.data?.success === false) return null
  let candidate = data.order || data.data?.order || data.data || data.result?.order || data.result || data
  if (Array.isArray(candidate)) candidate = candidate[0]
  if (Array.isArray(candidate?.orders)) candidate = candidate.orders[0]
  return candidate && typeof candidate === 'object' && Object.keys(candidate).length ? candidate : null
}

function formatItems(items, currency) {
  if (!Array.isArray(items) || !items.length) return []
  return items.slice(0, 8).map((item) => {
    const name = shorten(pick(item, ['name', 'title', 'productName', 'product_name', 'sku']) || 'Item', 90)
    const quantity = pick(item, ['quantity', 'qty', 'count'])
    const amount = pick(item, ['lineTotal', 'line_total', 'totalPrice', 'total_price', 'amount'])
    const price = amount === null ? '' : ` — ${currency ? `${shorten(currency, 12)} ` : ''}${shorten(amount, 48)}`
    return `• ${name}${quantity ? ` × ${shorten(quantity, 12)}` : ''}${price}`
  })
}

function formatOrder(data) {
  const order = unwrapOrder(data)
  if (!order) return '📦 No matching order was found. Check the order ID and try again.'
  const orderId = pick(order, ['orderId', 'order_id', 'number', 'orderNumber', 'id'])
  const status = pick(order, ['status', 'orderStatus', 'order_status'])
  const placed = displayDate(pick(order, ['createdAt', 'created_at', 'placedAt', 'orderDate', 'date']))
  const total = pick(order, ['total', 'totalAmount', 'total_amount', 'amount'])
  const currency = pick(order, ['currency', 'currencyCode', 'currency_code'])
  const tracking = pick(order, ['trackingUrl', 'tracking_url', 'trackingLink', 'tracking_link'])
  const payment = pick(order, ['paymentStatus', 'payment_status']) || pick(order.payment, ['status', 'state'])
  const delivery = pick(order, ['fulfillmentStatus', 'fulfillment_status', 'shippingStatus', 'shipping_status', 'deliveryStatus', 'delivery_status']) || pick(order.fulfillment, ['status']) || pick(order.delivery, ['status'])
  const items = formatItems(pick(order, ['items', 'lineItems', 'line_items', 'products']), currency)
  const lines = ['📦 *ORDER UPDATE*']
  if (orderId) lines.push(`Order ID: *#${shorten(orderId, 80)}*`)
  if (status) lines.push(`Status: *${shorten(status, 80)}*`)
  if (placed || items.length || payment || delivery) lines.push('', '*Order details*')
  if (placed) lines.push(`Placed: ${placed}`)
  if (items.length) lines.push('Items:', ...items)
  if (Array.isArray(pick(order, ['items', 'lineItems', 'line_items', 'products'])) && pick(order, ['items', 'lineItems', 'line_items', 'products']).length > items.length) {
    lines.push(`• Plus ${pick(order, ['items', 'lineItems', 'line_items', 'products']).length - items.length} more item(s)`)
  }
  if (payment) lines.push(`Payment: *${shorten(payment, 80)}*`)
  if (delivery) lines.push(`Delivery: *${shorten(delivery, 80)}*`)
  if (total !== null) {
    const amount = typeof total === 'object' ? pick(total, ['amount', 'value']) : total
    const code = currency || (typeof total === 'object' ? pick(total, ['currency', 'currencyCode']) : null)
    if (amount !== null) lines.push('', `Total: *${code ? `${shorten(code, 12)} ` : ''}${shorten(amount, 48)}*`)
  }
  if (tracking) lines.push(`Tracking: ${shorten(tracking, 250)}`)
  return lines.join('\n')
}

function serviceError(status) {
  if (status === 401 || status === 403) return '❌ Orbit Growth rejected the API key. Ask the bot administrator to check its configuration.'
  if (status === 404) return '📦 No matching order or support ticket was found.'
  if (status === 429) return '⏳ Orbit Growth is receiving too many requests. Please wait a moment and try again.'
  return '❌ Orbit Growth could not complete that request right now. Please try again later.'
}

function normalizeLookupResult(data) {
  if (!data || data.found === false || data.success === false || data.order === null) return null
  return formatOrder(data)
}

async function send(sock, chatId, message, text) {
  return sock.sendMessage(chatId, { text }, { quoted: message }).catch(() => null)
}

async function orbitGrowthCommand(sock, chatId, message, userMessage, context = {}) {
  const command = commandName(context)
  const parsed = parseCommand(userMessage, context)
  const action = parsed.action
  const rest = parsed.rest.trim()
  const isGroup = context.isGroup === true || String(chatId).endsWith('@g.us')

  if (isGroup) {
    return send(sock, chatId, message, '🔒 Orbit Growth order and support tools are available in private chat only. Please message the bot directly.')
  }

  if (action === 'help' || action === 'start') {
    return send(sock, chatId, message, [
      '🛍️ *ORBIT GROWTH SUPPORT*',
      '',
      `• ${command} order <order ID> — check your order status`,
      `• ${command} reply <ticket ID> | <message> — send a support reply (owner/sudo only)`,
      '',
      'Order lookup is private. Use the order ID from your confirmation message.'
    ].join('\n'))
  }

  if (action === 'order' || action === 'lookup') {
    if (!rest) return send(sock, chatId, message, `Usage: ${command} order <order ID>\nExample: ${command} order OG-12345`)
    try {
      const isEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rest)
      const body = isEmail ? { customerEmail: rest } : { orderId: rest }
      const { response, data } = await postJson(ORDERS_LOOKUP_PATH, body)
      if (!response.ok) return send(sock, chatId, message, serviceError(response.status))
      const output = normalizeLookupResult(data)
      return send(sock, chatId, message, output || '📦 No matching order was found. Check the order ID and try again.')
    } catch (error) {
      if (error.message === 'NOT_CONFIGURED') return send(sock, chatId, message, '⚠️ Order lookup is not configured yet. Please contact the bot administrator.')
      if (error.name === 'TimeoutError' || error.name === 'AbortError') return send(sock, chatId, message, '⏳ The order lookup timed out. Please try again shortly.')
      console.error('[orbit-growth] Order lookup failed:', error.message || error)
      return send(sock, chatId, message, '❌ Order lookup is temporarily unavailable. Please try again later.')
    }
  }

  if (action === 'reply') {
    if (!context.isOwnerOrSudoCheck) return send(sock, chatId, message, '❌ Only the bot owner or sudo can send replies to Orbit Growth support tickets.')
    const separator = rest.indexOf('|')
    const ticketId = (separator < 0 ? rest.split(/\s+/, 1)[0] : rest.slice(0, separator)).trim()
    const replyText = separator < 0 ? '' : rest.slice(separator + 1).replace(/^\s/, '').trim()
    if (!ticketId || !replyText) return send(sock, chatId, message, `Usage: ${command} reply <ticket ID> | <message>\nExample: ${command} reply T-204 | We are checking this for you.`)
    if (replyText.length > MAX_REPLY_LENGTH) return send(sock, chatId, message, `❌ Support replies must not exceed ${MAX_REPLY_LENGTH} characters.`)
    try {
      const { response, data } = await postJson(SUPPORT_REPLY_PATH, { ticketId, message: replyText })
      if (!response.ok) return send(sock, chatId, message, serviceError(response.status))
      if (data?.success === false) return send(sock, chatId, message, '❌ Orbit Growth could not send that reply. Check the ticket ID and try again.')
      const returnedTicketId = pick(data?.ticket, ['ticketId', 'id']) || pick(data?.data?.ticket, ['ticketId', 'id']) || ticketId
      return send(sock, chatId, message, `✅ Reply sent\nTicket: *#${shorten(returnedTicketId, 80)}*`)
    } catch (error) {
      if (error.message === 'NOT_CONFIGURED') return send(sock, chatId, message, '⚠️ Orbit Growth support replies are not configured yet. Please contact the bot administrator.')
      if (error.name === 'TimeoutError' || error.name === 'AbortError') return send(sock, chatId, message, '⏳ Sending the support reply timed out. Check the ticket before retrying to avoid a duplicate.')
      console.error('[orbit-growth] Support reply failed:', error.message || error)
      return send(sock, chatId, message, '❌ Orbit Growth could not send the reply right now. Please try again later.')
    }
  }

  return send(sock, chatId, message, `I didn’t recognize that Orbit Growth command. Send ${command} for help.`)
}

module.exports = {
  DEFAULT_API_URL,
  ORDERS_LOOKUP_PATH,
  SUPPORT_REPLY_PATH,
  parseCommand,
  formatOrder,
  orbitGrowthCommand
}
