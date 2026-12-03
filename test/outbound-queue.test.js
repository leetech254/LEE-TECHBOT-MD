'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const queue = require('../lib/outboundQueue')

const envNames = ['OUTBOUND_MIN_DELAY_MS', 'OUTBOUND_MAX_PER_WINDOW', 'OUTBOUND_MAX_RETRIES', 'OUTBOUND_RETRY_BACKOFF_MS']

function withEnv(values, fn) {
  const original = Object.fromEntries(envNames.map((name) => [name, process.env[name]]))
  for (const [name, value] of Object.entries(values)) process.env[name] = String(value)
  queue.reset()
  return Promise.resolve().then(fn).finally(() => {
    queue.reset()
    for (const name of envNames) {
      if (original[name] === undefined) delete process.env[name]
      else process.env[name] = original[name]
    }
  })
}

test('outbound queue preserves ordering and minimum spacing', () => withEnv({ OUTBOUND_MIN_DELAY_MS: 15, OUTBOUND_MAX_PER_WINDOW: 30 }, async () => {
  const order = []
  const times = []
  await Promise.all(['one', 'two', 'three'].map((value) => queue.enqueue(async () => {
    order.push(value)
    times.push(Date.now())
  })))
  assert.deepEqual(order, ['one', 'two', 'three'])
  assert.ok(times[1] - times[0] >= 12)
  assert.ok(times[2] - times[1] >= 12)
}))

test('outbound queue suppresses duplicate keyed jobs', () => withEnv({ OUTBOUND_MIN_DELAY_MS: 0 }, async () => {
  let sent = 0
  const first = await queue.enqueue(async () => { sent += 1; return 'sent' }, { key: 'channel:1:group' })
  const second = await queue.enqueue(async () => { sent += 1; return 'sent-again' }, { key: 'channel:1:group' })
  assert.equal(first, 'sent')
  assert.deepEqual(second, { duplicate: true })
  assert.equal(sent, 1)
}))

test('outbound queue retries transient failures with backoff accounting', () => withEnv({ OUTBOUND_MIN_DELAY_MS: 0, OUTBOUND_RETRY_BACKOFF_MS: 1, OUTBOUND_MAX_RETRIES: 2 }, async () => {
  let attempts = 0
  const result = await queue.enqueue(async () => {
    attempts += 1
    if (attempts < 2) {
      const error = new Error('temporary rate limit')
      error.statusCode = 429
      throw error
    }
    return 'ok'
  })
  assert.equal(result, 'ok')
  assert.equal(attempts, 2)
  assert.equal(queue.snapshot().retries, 1)
}))
