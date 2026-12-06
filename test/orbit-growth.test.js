'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { test } = require('node:test')
const orbit = require('../commands/orbitGrowth')
const { createOrbitGrowthSettings } = require('../lib/orbitGrowthSettings')

function fakeSocket() {
  const sent = []
  return {
    sent,
    async sendMessage(chatId, payload, options) {
      sent.push({ chatId, payload, options })
      return { key: { id: String(sent.length) } }
    }
  }
}

function withEnvironment(values, callback) {
  const previous = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]))
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  return Promise.resolve().then(callback).finally(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })
}

function fakeResponse(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, async json() { return body } }
}

test('Orbit Growth command parser accepts configured and prefixless forms with whitespace', () => {
  assert.deepEqual(orbit.parseCommand('.orbit   order   OG-123', { prefix: '.' }), { action: 'order', rest: 'OG-123' })
  assert.deepEqual(orbit.parseCommand('!   orbit reply T-4 | Done', { prefix: '!' }), { action: 'reply', rest: 'T-4 | Done' })
  assert.deepEqual(orbit.parseCommand('orbit order OG-123', { prefix: '' }), { action: 'order', rest: 'OG-123' })
  assert.deepEqual(orbit.parseCommand('order OG-123', { prefix: '!' }), { action: 'order', rest: 'OG-123' })
  assert.deepEqual(orbit.parseCommand('check my order OG-123', { prefix: '!' }), { action: 'order', rest: 'OG-123' })
  assert.deepEqual(orbit.parseCommand('order all', { prefix: '!' }), { action: 'orders', rest: '' })
  assert.deepEqual(orbit.parseCommand('order all lee@example.com', { prefix: '!' }), { action: 'orders', rest: 'lee@example.com' })
  assert.deepEqual(orbit.parseCommand('check all orders for customer email lee@example.com', { prefix: '!' }), { action: 'orders', rest: 'lee@example.com' })
  assert.deepEqual(orbit.parseCommand('orders lee@example.com', { prefix: '!' }), { action: 'orders', rest: 'lee@example.com' })
  assert.deepEqual(orbit.parseCommand('orbit growth order OG-123', { prefix: '!' }), { action: 'order', rest: 'OG-123' })
  assert.deepEqual(orbit.parseCommand('support reply T-4 | Done', { prefix: '!' }), { action: 'reply', rest: 'T-4 | Done' })
  assert.deepEqual(orbit.parsePrefixlessControl('orbit growth ON', { prefix: '!' }), { action: 'on' })
  assert.deepEqual(orbit.parsePrefixlessControl('orbitgrowth off', { prefix: '.' }), { action: 'off' })
  assert.deepEqual(orbit.parsePrefixlessControl('.orbit growth status', { prefix: '.' }), { action: 'status' })
  assert.deepEqual(orbit.parseCommand('orbit growth off', { prefix: 'none' }), { action: 'off' })
  assert.deepEqual(orbit.parseCustomerQuestion('Where is my order?'), { topic: 'order_status', orderId: null })
  assert.deepEqual(orbit.parseCustomerQuestion('Where is my order OG-12345?'), { topic: 'order_status', orderId: 'OG-12345' })
  assert.deepEqual(orbit.parseCustomerQuestion('How do M-Pesa payments work?'), { topic: 'payment' })
  assert.deepEqual(orbit.parseCustomerQuestion('Do I need to share my password?'), { topic: 'security' })
  assert.equal(orbit.parsePrefixlessRequest('Where is my order?'), null)
})

test('owner/sudo can toggle Orbit Growth without a prefix and customer lookups pause safely', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-growth-settings-'))
  const filePath = path.join(root, 'settings.json')
  const settings = createOrbitGrowthSettings({ filePath })
  const sock = fakeSocket()
  const jid = '254700000001@s.whatsapp.net'
  const message = { key: { remoteJid: jid }, message: { conversation: 'orbit growth off' } }
  const originalFetch = global.fetch
  let called = false
  global.fetch = async () => { called = true; return fakeResponse({ order: { orderId: 'OG-1' } }) }
  try {
    assert.equal(settings.isEnabled(), true)
    await orbit.orbitGrowthCommand(sock, jid, message, 'orbit growth off', { isOwnerOrSudoCheck: false, isGroup: false, prefix: '!', settings })
    assert.equal(settings.isEnabled(), true)
    assert.match(sock.sent.at(-1).payload.text, /Only the bot owner or sudo/i)

    await orbit.orbitGrowthCommand(sock, jid, message, 'orbit growth off', { isOwnerOrSudoCheck: true, isGroup: false, prefix: '!', settings })
    assert.equal(settings.isEnabled(), false)
    assert.equal(createOrbitGrowthSettings({ filePath }).isEnabled(), false)

    const customerMessage = { key: { remoteJid: jid }, message: { conversation: 'order OG-1' } }
    await orbit.orbitGrowthCommand(sock, jid, customerMessage, 'order OG-1', { isGroup: false, prefix: '!', settings })
    assert.equal(called, false)
    assert.match(sock.sent.at(-1).payload.text, /Thanks for contacting \*Orbit Growth Support\*/)
    assert.match(sock.sent.at(-1).payload.text, /temporarily paused/i)
    assert.match(sock.sent.at(-1).payload.text, /Join our WhatsApp channel/i)

    await orbit.orbitGrowthCommand(sock, jid, message, 'orbit growth on', { isOwnerOrSudoCheck: true, isGroup: false, prefix: '!', settings })
    assert.equal(settings.isEnabled(), true)
  } finally {
    global.fetch = originalFetch
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('order formatting includes Nairobi order and completion times with a readable status', () => {
  const text = orbit.formatOrder({ order: {
    orderId: 'OG-77',
    status: 'completed_successfully',
    createdAt: '2026-11-28T12:00:00Z',
    completedAt: '2026-11-28T15:30:00Z'
  } })
  assert.match(text, /Status: \*Completed Successfully\*/)
  assert.match(text, /Ordered: 28 Nov 2026, 15:00 GMT\+3/)
  assert.match(text, /Completed: 28 Nov 2026, 18:30 GMT\+3/)
})

test('customer is prompted for an order ID and can switch to all orders with checkout email', async () => {
  const jid = '254700000001@s.whatsapp.net'
  const sock = fakeSocket()
  const message = { key: { remoteJid: jid }, message: { conversation: 'track my order' } }
  const originalFetch = global.fetch
  const originalApiKey = process.env.ORBIT_GROWTH_API_KEY
  process.env.ORBIT_GROWTH_API_KEY = 'unit-test-key'
  let request
  global.fetch = async (url, options) => {
    request = { url, options }
    return fakeResponse({ orders: [{ orderId: 'OG-1', status: 'Processing' }] })
  }
  try {
    await orbit.orbitGrowthCommand(sock, jid, message, 'track my order', { isGroup: false, prefix: '!' })
    assert.match(sock.sent.at(-1).payload.text, /reply with your Orbit Growth order ID/i)
    assert.deepEqual(orbit.parsePendingCustomerInput(jid, 'OG-991'), { action: 'order', rest: 'OG-991' })
    assert.deepEqual(orbit.parsePendingCustomerInput(jid, 'all'), { action: 'orders', rest: '' })

    await orbit.orbitGrowthCommand(sock, jid, message, 'order all', { isGroup: false, prefix: '!' })
    assert.match(sock.sent.at(-1).payload.text, /email address you used at checkout/i)
    assert.deepEqual(orbit.parsePendingCustomerInput(jid, 'lee@example.com'), { action: 'orders', rest: 'lee@example.com' })
    await orbit.orbitGrowthCommand(sock, jid, message, 'orders lee@example.com', { isGroup: false, prefix: '!' })
    assert.deepEqual(JSON.parse(request.options.body), { customerEmail: 'lee@example.com' })
    assert.match(sock.sent.at(-1).payload.text, /ORDER SUMMARY/)
  } finally {
    global.fetch = originalFetch
    if (originalApiKey === undefined) delete process.env.ORBIT_GROWTH_API_KEY
    else process.env.ORBIT_GROWTH_API_KEY = originalApiKey
    orbit.clearPendingCustomerLookup(jid)
  }
})

test('common Orbit Growth FAQ questions receive accurate automatic answers', async () => {
  const sock = fakeSocket()
  const jid = '254700000001@s.whatsapp.net'
  const message = { key: { remoteJid: jid }, message: { conversation: 'How long will delivery take?' } }
  await orbit.orbitGrowthCommand(sock, jid, message, '.orbit faq order_status', { isGroup: false, prefix: '.' })
  assert.match(sock.sent.at(-1).payload.text, /reply with your order ID/i)
  assert.match(sock.sent.at(-1).payload.text, /WhatsApp channel/i)

  await orbit.orbitGrowthCommand(sock, jid, message, '.orbit faq payment', { isGroup: false, prefix: '.' })
  assert.match(sock.sent.at(-1).payload.text, /M-Pesa and card top-ups/i)
  assert.match(sock.sent.at(-1).payload.text, /payment-provider confirmation/i)

  await orbit.orbitGrowthCommand(sock, jid, message, '.orbit faq security', { isGroup: false, prefix: '.' })
  assert.match(sock.sent.at(-1).payload.text, /Never share your social-media password/i)
})

test('customer can privately look up an order by ID and receives a concise, privacy-conscious response', async () => {
  await withEnvironment({ ORBIT_GROWTH_API_KEY: 'unit-test-key', ORBIT_GROWTH_API_URL: 'https://orbitgrowth.leetec.online' }, async () => {
    const originalFetch = global.fetch
    let request
    global.fetch = async (url, options) => {
      request = { url, options }
      return fakeResponse({ order: { orderId: 'OG-12345', status: 'Shipped', createdAt: '2026-11-28T12:00:00Z', items: [{ name: 'Wireless keyboard', quantity: 1, lineTotal: '4500' }], paymentStatus: 'Paid', fulfillmentStatus: 'Dispatched', total: '4500', currency: 'KES', customerEmail: 'private@example.com', shippingAddress: 'Private street', trackingUrl: 'https://track.example/1' } })
    }
    try {
      const sock = fakeSocket()
      const message = { key: { remoteJid: '254700000001@s.whatsapp.net' }, message: { conversation: 'order OG-12345' } }
      await orbit.orbitGrowthCommand(sock, message.key.remoteJid, message, 'order OG-12345', { isGroup: false, prefix: '!' })
      assert.equal(request.url, 'https://orbitgrowth.leetec.online/api/integrations/whatsapp/v1/orders/lookup')
      assert.equal(request.options.method, 'POST')
      assert.equal(request.options.headers['x-orbit-growth-api-key'], 'unit-test-key')
      assert.deepEqual(JSON.parse(request.options.body), { orderId: 'OG-12345' })
      const text = sock.sent[0].payload.text
      assert.match(text, /^🙏 Thanks for contacting \*Orbit Growth Support\*\./)
      assert.match(text, /Join our WhatsApp channel: https:\/\/whatsapp\.com\/channel\/0029VbBu1EgJUM2iVI3tPE0S/)
      assert.match(text, /ORDER UPDATE/)
      assert.match(text, /#OG-12345/)
      assert.match(text, /Shipped/)
      assert.match(text, /Wireless keyboard × 1/)
      assert.match(text, /Payment: \*Paid\*/)
      assert.match(text, /Delivery: \*Dispatched\*/)
      assert.match(text, /KES 4500/)
      assert.match(text, /https:\/\/track\.example\/1/)
      assert.doesNotMatch(text, /private@example\.com/)
      assert.doesNotMatch(text, /Private street/)
    } finally {
      global.fetch = originalFetch
    }
  })
})

test('order lookup is refused in groups without calling Orbit Growth', async () => {
  const originalFetch = global.fetch
  let called = false
  global.fetch = async () => { called = true; return fakeResponse({}) }
  try {
    const sock = fakeSocket()
    const message = { key: { remoteJid: '123@g.us' }, message: { conversation: '.orbit order OG-1' } }
    await orbit.orbitGrowthCommand(sock, '123@g.us', message, '.orbit order OG-1', { isGroup: true, prefix: '.' })
    assert.equal(called, false)
    assert.match(sock.sent[0].payload.text, /private chat only/i)
  } finally {
    global.fetch = originalFetch
  }
})

test('support reply is owner/sudo only and posts ticketId plus the full message', async () => {
  await withEnvironment({ ORBIT_GROWTH_API_KEY: 'unit-test-key' }, async () => {
    const originalFetch = global.fetch
    let request
    global.fetch = async (url, options) => {
      request = { url, options }
      return fakeResponse({ success: true, ticket: { id: 'T-204' } })
    }
    try {
      const sock = fakeSocket()
      const message = { key: { remoteJid: '254700000001@s.whatsapp.net' }, message: { conversation: '.orbit reply T-204 | We are checking this for you.' } }
      await orbit.orbitGrowthCommand(sock, message.key.remoteJid, message, '.orbit reply T-204 | We are checking this for you.', { isGroup: false, isOwnerOrSudoCheck: true, prefix: '.' })
      assert.equal(request.url, 'https://orbitgrowth.leetec.online/api/integrations/whatsapp/v1/support/reply')
      assert.deepEqual(JSON.parse(request.options.body), { ticketId: 'T-204', message: 'We are checking this for you.' })
      assert.match(sock.sent[0].payload.text, /Reply sent/)
      assert.match(sock.sent[0].payload.text, /T-204/)

      const deniedSocket = fakeSocket()
      await orbit.orbitGrowthCommand(deniedSocket, message.key.remoteJid, message, '.orbit reply T-204 | Unauthorized', { isGroup: false, isOwnerOrSudoCheck: false, prefix: '.' })
      assert.match(deniedSocket.sent[0].payload.text, /Only the bot owner or sudo/i)
    } finally {
      global.fetch = originalFetch
    }
  })
})

test('unconfigured API key fails safely without making a network request', async () => {
  await withEnvironment({ ORBIT_GROWTH_API_KEY: undefined }, async () => {
    const originalFetch = global.fetch
    let called = false
    global.fetch = async () => { called = true; return fakeResponse({}) }
    try {
      const sock = fakeSocket()
      const message = { key: { remoteJid: '254700000001@s.whatsapp.net' }, message: { conversation: '.orbit order OG-1' } }
      await orbit.orbitGrowthCommand(sock, message.key.remoteJid, message, '.orbit order OG-1', { isGroup: false, prefix: '.' })
      assert.equal(called, false)
      assert.match(sock.sent[0].payload.text, /not configured/i)
    } finally {
      global.fetch = originalFetch
    }
  })
})

test('customer can privately look up all orders by their checkout email', async () => {
  await withEnvironment({ ORBIT_GROWTH_API_KEY: 'unit-test-key' }, async () => {
    const originalFetch = global.fetch
    let request
    global.fetch = async (url, options) => {
      request = { url, options }
      return fakeResponse({ orders: [
        { orderId: 'OG-1', status: 'Processing', customerEmail: 'lee@example.com' },
        { orderId: 'OG-2', status: 'Shipped', customerEmail: 'lee@example.com' }
      ] })
    }
    try {
      const sock = fakeSocket()
      const jid = '254700000001@s.whatsapp.net'
      const message = { key: { remoteJid: jid }, message: { conversation: 'orders lee@example.com' } }
      await orbit.orbitGrowthCommand(sock, jid, message, 'orders lee@example.com', { isGroup: false, prefix: '!' })
      assert.deepEqual(JSON.parse(request.options.body), { customerEmail: 'lee@example.com' })
      assert.match(sock.sent[0].payload.text, /2 orders/)
      assert.match(sock.sent[0].payload.text, /#OG-1/)
      assert.match(sock.sent[0].payload.text, /#OG-2/)
      assert.doesNotMatch(sock.sent[0].payload.text, /lee@example.com/)
    } finally {
      global.fetch = originalFetch
    }
  })
})

test('unfiltered all-orders request asks for an email and makes no API call', async () => {
  const originalFetch = global.fetch
  let called = false
  global.fetch = async () => { called = true; return fakeResponse({ orders: [] }) }
  try {
    const sock = fakeSocket()
    const jid = '254700000001@s.whatsapp.net'
    const message = { key: { remoteJid: jid }, message: { conversation: 'order all' } }
    await orbit.orbitGrowthCommand(sock, jid, message, 'order all', { isGroup: false, prefix: '!' })
    assert.equal(called, false)
    assert.match(sock.sent[0].payload.text, /reply with the email address you used at checkout/i)
  } finally {
    global.fetch = originalFetch
  }
})
