'use strict'

const DEFAULT_DELAY_MS = 350
const DEFAULT_WINDOW_MS = 60 * 1000
const DEFAULT_MAX_PER_WINDOW = 30
const DEFAULT_MAX_RETRIES = 2
const DEFAULT_BACKOFF_MS = 1500

function numberEnv(name, fallback, minimum = 0) {
  const value = Number(process.env[name])
  return Number.isFinite(value) && value >= minimum ? value : fallback
}

function retryableError(error) {
  const status = Number(error?.statusCode || error?.status || error?.output?.statusCode || 0)
  const code = String(error?.code || '').toUpperCase()
  const text = String(error?.message || error || '').toLowerCase()
  return [408, 425, 429, 500, 502, 503, 504].includes(status)
    || ['ETIMEDOUT', 'ECONNRESET', 'EAI_AGAIN', 'ENETUNREACH', 'EPIPE'].includes(code)
    || /rate.?limit|temporar|timed? ?out|service unavailable|try again|connection reset|network/i.test(text)
}

const state = {
  tail: Promise.resolve(),
  recent: [],
  pending: 0,
  sent: 0,
  throttled: 0,
  retries: 0,
  failures: 0,
  lastSentAt: 0,
  cooldownUntil: 0,
  recentKeys: new Map()
}

function prune(now = Date.now()) {
  const windowMs = numberEnv('OUTBOUND_RATE_WINDOW_MS', DEFAULT_WINDOW_MS, 1000)
  state.recent = state.recent.filter((timestamp) => now - timestamp < windowMs)
  for (const [key, expires] of state.recentKeys) if (expires <= now) state.recentKeys.delete(key)
}

function sleep(ms) {
  return ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve()
}

async function waitForSlot() {
  const delayMs = numberEnv('OUTBOUND_MIN_DELAY_MS', DEFAULT_DELAY_MS, 0)
  const maxPerWindow = numberEnv('OUTBOUND_MAX_PER_WINDOW', DEFAULT_MAX_PER_WINDOW, 1)
  const windowMs = numberEnv('OUTBOUND_RATE_WINDOW_MS', DEFAULT_WINDOW_MS, 1000)
  while (true) {
    const now = Date.now()
    prune(now)
    const cooldownWait = Math.max(0, state.cooldownUntil - now)
    const spacingWait = Math.max(0, state.lastSentAt + delayMs - now)
    const rateWait = state.recent.length >= maxPerWindow
      ? Math.max(0, state.recent[0] + windowMs - now)
      : 0
    const wait = Math.max(cooldownWait, spacingWait, rateWait)
    if (!wait) break
    state.throttled += 1
    await sleep(wait)
  }
}

async function runWithRetry(task) {
  const retries = Math.floor(numberEnv('OUTBOUND_MAX_RETRIES', DEFAULT_MAX_RETRIES, 0))
  const backoffMs = numberEnv('OUTBOUND_RETRY_BACKOFF_MS', DEFAULT_BACKOFF_MS, 0)
  for (let attempt = 0; ; attempt += 1) {
    await waitForSlot()
    try {
      const result = await task()
      const now = Date.now()
      state.lastSentAt = now
      state.recent.push(now)
      state.sent += 1
      prune(now)
      return result
    } catch (error) {
      if (!retryableError(error) || attempt >= retries) {
        state.failures += 1
        throw error
      }
      state.retries += 1
      state.cooldownUntil = Math.max(state.cooldownUntil, Date.now() + backoffMs * (attempt + 1))
    }
  }
}

function enqueue(task, options = {}) {
  if (typeof task !== 'function') return Promise.reject(new TypeError('outbound task must be a function'))
  const key = options.key ? String(options.key) : ''
  const dedupeMs = Number.isFinite(Number(options.dedupeMs)) ? Number(options.dedupeMs) : 60 * 1000
  const now = Date.now()
  prune(now)
  if (key && state.recentKeys.has(key)) return Promise.resolve({ duplicate: true })
  if (key) state.recentKeys.set(key, now + Math.max(0, dedupeMs))
  state.pending += 1
  const job = state.tail.then(() => runWithRetry(task))
  state.tail = job.catch(() => undefined)
  return job.finally(() => { state.pending = Math.max(0, state.pending - 1) })
}

function snapshot() {
  prune()
  return {
    pending: state.pending,
    sent: state.sent,
    throttled: state.throttled,
    retries: state.retries,
    failures: state.failures,
    recentPerMinute: state.recent.length,
    cooldownMs: Math.max(0, state.cooldownUntil - Date.now()),
    lastSentAt: state.lastSentAt ? new Date(state.lastSentAt).toISOString() : null,
    minDelayMs: numberEnv('OUTBOUND_MIN_DELAY_MS', DEFAULT_DELAY_MS, 0),
    maxPerWindow: numberEnv('OUTBOUND_MAX_PER_WINDOW', DEFAULT_MAX_PER_WINDOW, 1)
  }
}

function reset() {
  state.tail = Promise.resolve()
  state.recent = []
  state.pending = 0
  state.sent = 0
  state.throttled = 0
  state.retries = 0
  state.failures = 0
  state.lastSentAt = 0
  state.cooldownUntil = 0
  state.recentKeys.clear()
}

module.exports = { enqueue, snapshot, reset, retryableError }
