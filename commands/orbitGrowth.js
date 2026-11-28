'use strict'

const { CHANNEL_LINKS } = require('../lib/channelAutomation')
const { orbitGrowthSettings } = require('../lib/orbitGrowthSettings')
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

function parsePrefixlessRequest(userMessage) {
  const raw = String(userMessage || '').trim()
  const order = raw.match(/^(?:(?:orbit(?:\s+growth)?|orbitgrowth)\s+)?(?:(?:check|track|lookup|find)\s+(?:my\s+)?|my\s+)?(all\s+)?(orders?)(?:\s+(?:status|details))?(?:\s+([\s\S]+))?$/i)
  if (order) {
    const rest = (order[3] || '').trim().replace(/^(?:(?:for|by)\s+)?(?:(?:customer\s+)?email\s+)?/i, '')
    const hasAllKeyword = /^all(?:\s+|$)/i.test(rest)
    const isAllOrders = Boolean(order[1]) || order[2].toLowerCase() === 'orders' || hasAllKeyword
    const identifier = hasAllKeyword ? rest.replace(/^all\s*/i, '').trim() : rest
    return { action: isAllOrders ? 'orders' : 'order', rest: identifier }
  }
  const reply = raw.match(/^(?:(?:orbit(?:\s+growth)?|orbitgrowth)\s+)?(?:support\s+)?reply\s+(\S+)\s*\|\s*([\s\S]+)$/i)
  if (reply) return { action: 'reply', rest: `${reply[1]} | ${reply[2].trim()}` }
  return null
}

function parsePrefixlessControl(userMessage, context = {}) {
  let raw = String(userMessage || '').trim()
  const prefix = configuredPrefix(context)
  if (prefix && raw.toLowerCase().startsWith(prefix.toLowerCase())) raw = raw.slice(prefix.length).trimStart()
  const match = raw.match(/^(?:orbit\s+growth|orbitgrowth)\s+(on|off|status)$/i)
  return match ? { action: match[1].toLowerCase() } : null
}

function parseCommand(userMessage, context = {}) {
  const prefix = configuredPrefix(context)
  const escapedPrefix = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const raw = String(userMessage || '').trim()
  const control = parsePrefixlessControl(raw, context)
  if (control) return control
  const prefixless = parsePrefixlessRequest(raw)
  if (prefixless) return prefixless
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

function unwrapOrders(data) {
  if (!data || data.found === false || data.success === false || data.data?.found === false || data.data?.success === false) return []
  const collection = Array.isArray(data) ? data : data.orders || data.data?.orders || data.result?.orders || data.data?.results || (Array.isArray(data.data) ? data.data : null)
  if (Array.isArray(collection)) return collection.filter((order) => order && typeof order === 'object')
  const order = unwrapOrder(data)
  return order ? [order] : []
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

function formatOrders(data) {
  const orders = unwrapOrders(data)
  if (!orders.length) return '📦 No matching orders were found. Check the customer email and try again.'
  const shown = orders.slice(0, 5).map((order) => formatOrder({ order }))
  const lines = [`📦 *ORDER SUMMARY* — ${orders.length} order${orders.length === 1 ? '' : 's'}`, '', ...shown.flatMap((text, index) => index ? ['', text] : [text])]
  if (orders.length > shown.length) lines.push('', `Plus ${orders.length - shown.length} more order(s).`)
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

function customerSupportMessage(text) {
  const lines = ['🙏 Thanks for contacting *Orbit Growth Support*.', '', text]
  const channelUrl = String(CHANNEL_LINKS.find((channel) => /^ORBIT GROWTH\b/i.test(channel.name))?.url || '').trim()
  if (channelUrl) {
    try {
      const parsed = new URL(channelUrl)
      if (parsed.protocol === 'https:' && (parsed.hostname === 'wa.me' || parsed.hostname === 'whatsapp.com' || parsed.hostname.endsWith('.whatsapp.com'))) {
        lines.push('', `📢 Join our WhatsApp channel: ${parsed.toString()}`)
      }
    } catch (_) {}
  }
  return lines.join('\n')
}

async function sendCustomer(sock, chatId, message, text) {
  return send(sock, chatId, message, customerSupportMessage(text))
}

async function orbitGrowthCommand(sock, chatId, message, userMessage, context = {}) {
  const command = commandName(context)
  const parsed = parseCommand(userMessage, context)
  const action = parsed.action
  const rest = String(parsed.rest || '').trim()
  const isGroup = context.isGroup === true || String(chatId).endsWith('@g.us')
  const settings = context.settings || orbitGrowthSettings

  if (['on', 'off', 'status'].includes(action)) {
    if (!context.isOwnerOrSudoCheck) {
      return send(sock, chatId, message, '❌ Only the bot owner or sudo can change Orbit Growth customer-support settings.')
    }
    const enabled = settings.isEnabled()
    if (action === 'status') {
      return send(sock, chatId, message, `🛍️ *Orbit Growth customer order support:* ${enabled ? '*ON* ✅' : '*OFF* ⏸️'}\nCustomers can use “order <order ID>” without a prefix.`)
    }
    const nextEnabled = action === 'on'
    settings.setEnabled(nextEnabled)
    return send(sock, chatId, message, `✅ Orbit Growth customer order support is now *${nextEnabled ? 'ON' : 'OFF'}*.${nextEnabled ? '\nCustomers can ask for an order without a prefix.' : '\nNew customer order lookups will receive a pause notice; existing owner/sudo support replies remain available.'}`)
  }

  if (isGroup) {
    return send(sock, chatId, message, '🔒 Orbit Growth order and support tools are available in private chat only. Please message the bot directly.')
  }

  if (action === 'help' || action === 'start') {
    return send(sock, chatId, message, [
      '🛍️ *ORBIT GROWTH SUPPORT*',
      '',
      '• Send `order <order ID>` or `check order <order ID>` — no prefix needed',
      '• Send `orders <checkout email>` or `order all <checkout email>` to list your orders',
      `• ${command} order <order ID> — check your order status`,
      `• ${command} orders <checkout email> — list your orders`,
      `• ${command} reply <ticket ID> | <message> — send a support reply (owner/sudo only)`,
      '• Owner/sudo: send “orbit growth on”, “orbit growth off”, or “orbit growth status” (no prefix)',
      '',
      'Order lookup is private. Use the order ID from your confirmation message.'
    ].join('\n'))
  }

  if (action === 'order' || action === 'lookup') {
    if (!settings.isEnabled()) return sendCustomer(sock, chatId, message, '🕒 Orbit Growth order assistance is temporarily paused. Please try again later or visit our WhatsApp channel for updates.')
    if (!rest) return sendCustomer(sock, chatId, message, `Usage: ${command} order <order ID>\nExample: ${command} order OG-12345`)
    try {
      const isEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rest)
      const body = isEmail ? { customerEmail: rest } : { orderId: rest }
      const { response, data } = await postJson(ORDERS_LOOKUP_PATH, body)
      if (!response.ok) return sendCustomer(sock, chatId, message, serviceError(response.status))
      const output = normalizeLookupResult(data)
      return sendCustomer(sock, chatId, message, output || '📦 No matching order was found. Check the order ID and try again.')
    } catch (error) {
      if (error.message === 'NOT_CONFIGURED') return sendCustomer(sock, chatId, message, '⚠️ Order lookup is not configured yet. Please contact the bot administrator.')
      if (error.name === 'TimeoutError' || error.name === 'AbortError') return sendCustomer(sock, chatId, message, '⏳ The order lookup timed out. Please try again shortly.')
      console.error('[orbit-growth] Order lookup failed:', error.message || error)
      return sendCustomer(sock, chatId, message, '❌ Order lookup is temporarily unavailable. Please try again later.')
    }
  }

  if (action === 'orders') {
    if (!settings.isEnabled()) return sendCustomer(sock, chatId, message, '🕒 Orbit Growth order assistance is temporarily paused. Please try again later or visit our WhatsApp channel for updates.')
    if (!rest) return sendCustomer(sock, chatId, message, `To check all your orders, include the email used at checkout.\nExample: ${command} orders you@example.com\nYou can also check one order: ${command} order OG-12345`)
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rest)) return sendCustomer(sock, chatId, message, `For a customer order list, provide the email used at checkout.\nExample: ${command} orders you@example.com`)
    try {
      const { response, data } = await postJson(ORDERS_LOOKUP_PATH, { customerEmail: rest })
      if (!response.ok) return sendCustomer(sock, chatId, message, serviceError(response.status))
      return sendCustomer(sock, chatId, message, formatOrders(data))
    } catch (error) {
      if (error.message === 'NOT_CONFIGURED') return sendCustomer(sock, chatId, message, '⚠️ Order lookup is not configured yet. Please contact the bot administrator.')
      if (error.name === 'TimeoutError' || error.name === 'AbortError') return sendCustomer(sock, chatId, message, '⏳ The order lookup timed out. Please try again shortly.')
      console.error('[orbit-growth] Order list lookup failed:', error.message || error)
      return sendCustomer(sock, chatId, message, '❌ Order lookup is temporarily unavailable. Please try again later.')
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
  parsePrefixlessRequest,
  parsePrefixlessControl,
  parseCommand,
  formatOrder,
  orbitGrowthCommand
}
