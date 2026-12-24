'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const { createDurableAuthStore, SNAPSHOT_TABLE, CURRENT_TABLE } = require('../lib/durableAuthStore')

function fakePostgres(options = {}) {
  const snapshots = new Map()
  const current = new Map()
  const calls = []
  let failures = Number(options.failures || 0)
  const client = {
    calls,
    snapshots,
    current,
    async query(text, values = []) {
      calls.push({ text, values })
      if (failures > 0) {
        failures -= 1
        throw new Error(options.failureMessage || 'temporary database failure')
      }
      if (text === 'BEGIN' || text === 'COMMIT' || text === 'ROLLBACK') return { rows: [] }
      if (text.startsWith('CREATE TABLE')) return { rows: [] }
      if (text.startsWith(`SELECT 1 FROM ${CURRENT_TABLE}`)) return { rows: current.has(values[0]) ? [{ '?column?': 1 }] : [] }
      if (text.startsWith(`SELECT s.generation`)) {
        const generation = current.get(values[0])
        const snapshot = generation && snapshots.get(`${values[0]}\0${generation}`)
        return { rows: snapshot ? [{ generation, files: snapshot.files }] : [] }
      }
      if (text.startsWith(`INSERT INTO ${SNAPSHOT_TABLE}`)) {
        snapshots.set(`${values[0]}\0${values[1]}`, { files: JSON.parse(values[2]) })
        return { rows: [] }
      }
      if (text.startsWith(`INSERT INTO ${CURRENT_TABLE}`)) {
        current.set(values[0], values[1])
        return { rows: [] }
      }
      if (text.startsWith(`DELETE FROM ${SNAPSHOT_TABLE}`)) {
        for (const key of snapshots.keys()) if (key.startsWith(`${values[0]}\0`) && !key.endsWith(`\0${values[1]}`)) snapshots.delete(key)
        return { rows: [] }
      }
      if (text.startsWith(`DELETE FROM ${CURRENT_TABLE}`)) {
        current.delete(values[0])
        return { rows: [] }
      }
      throw new Error(`Unexpected PostgreSQL query: ${text}`)
    }
  }
  Object.defineProperty(client, 'remainingFailures', { get: () => failures })
  return client
}

function env(overrides = {}) {
  return { AUTH_STORE: 'postgres', DATABASE_URL: 'postgres://test', AUTH_STORE_RETRIES: '3', AUTH_STORE_DEBOUNCE_MS: '10', ...overrides }
}

function tempAuth() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'lee-auth-'))
}

function cleanup(dir) { fs.rmSync(dir, { recursive: true, force: true }) }

test('registered local auth is never overwritten by a PostgreSQL snapshot', async () => {
  const authDir = tempAuth()
  fs.writeFileSync(path.join(authDir, 'creds.json'), JSON.stringify({ registered: true, local: true }))
  const client = fakePostgres()
  client.current.set('leetechbot/production/auth', 'g1')
  client.snapshots.set('leetechbot/production/auth\0g1', { files: [{ relative: 'creds.json', data: Buffer.from(JSON.stringify({ registered: true, remote: true })).toString('base64') }] })
  const store = createDurableAuthStore({ authDir, client, env: env() })
  assert.equal(await store.restore(), false)
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(authDir, 'creds.json'))), { registered: true, local: true })
  assert.equal(client.calls.length, 0)
  cleanup(authDir)
})

test('fresh auth restores the current PostgreSQL generation', async () => {
  const authDir = tempAuth()
  const client = fakePostgres()
  client.current.set('leetechbot/production/auth', 'g1')
  client.snapshots.set('leetechbot/production/auth\0g1', { files: [{ relative: 'creds.json', data: Buffer.from(JSON.stringify({ registered: true, me: { id: '123@s.whatsapp.net' } })).toString('base64') }] })
  const store = createDurableAuthStore({ authDir, client, env: env() })
  assert.equal(await store.restore(), true)
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(authDir, 'creds.json'))), { registered: true, me: { id: '123@s.whatsapp.net' } })
  cleanup(authDir)
})

test('flush publishes the latest generation atomically', async () => {
  const authDir = tempAuth()
  fs.writeFileSync(path.join(authDir, 'creds.json'), JSON.stringify({ registered: true }))
  const client = fakePostgres()
  const store = createDurableAuthStore({ authDir, client, env: env() })
  store.scheduleSync()
  assert.equal(await store.flush(), true)
  assert.equal(client.current.get('leetechbot/production/auth')?.length > 0, true)
  assert.equal(client.snapshots.size, 1)
  assert.ok(client.calls.some(call => call.text === 'BEGIN'))
  cleanup(authDir)
})

test('snapshot skips an auth file removed during reconnect without failing the backup', async () => {
  const authDir = tempAuth()
  fs.writeFileSync(path.join(authDir, 'creds.json'), JSON.stringify({ registered: true }))
  fs.writeFileSync(path.join(authDir, 'vanish.json'), '{}')
  const originalReadFile = fs.promises.readFile
  fs.promises.readFile = async (target, ...args) => {
    if (String(target).endsWith('vanish.json')) {
      try { fs.unlinkSync(target) } catch (_) {}
      const error = new Error('file disappeared')
      error.code = 'ENOENT'
      throw error
    }
    return originalReadFile.call(fs.promises, target, ...args)
  }
  try {
    const client = fakePostgres()
    const store = createDurableAuthStore({ authDir, client, env: env() })
    store.scheduleSync()
    assert.equal(await store.flush(), true)
    assert.equal(client.snapshots.size, 1)
  } finally {
    fs.promises.readFile = originalReadFile
    cleanup(authDir)
  }
})

test('transient PostgreSQL failures are retried before publishing', async () => {
  const authDir = tempAuth()
  fs.writeFileSync(path.join(authDir, 'creds.json'), JSON.stringify({ registered: true }))
  const client = fakePostgres({ failures: 2 })
  const store = createDurableAuthStore({ authDir, client, env: env({ AUTH_STORE_RETRIES: '3' }) })
  store.scheduleSync()
  assert.equal(await store.flush(), true)
  assert.equal(client.remainingFailures, 0)
  assert.equal(client.snapshots.size, 1)
  cleanup(authDir)
})

test('a failed sync schedules a later backup automatically', async () => {
  const authDir = tempAuth()
  fs.writeFileSync(path.join(authDir, 'creds.json'), JSON.stringify({ registered: true }))
  const client = fakePostgres({ failures: 1 })
  const store = createDurableAuthStore({ authDir, client, env: env({ AUTH_STORE_RETRIES: '1', AUTH_STORE_RETRY_DELAY_MS: '50' }) })
  store.scheduleSync()
  await new Promise(resolve => setTimeout(resolve, 180))
  assert.equal(client.remainingFailures, 0)
  assert.equal(client.snapshots.size, 1)
  await store.flush()
  cleanup(authDir)
})

test('PostgreSQL configuration enables durable storage and an empty database passes access probe', async () => {
  const authDir = tempAuth()
  const store = createDurableAuthStore({ authDir, client: fakePostgres(), env: env() })
  assert.equal(store.enabled, true)
  assert.equal(await store.verifyAccess(), true)
  cleanup(authDir)
})

test('missing durable configuration reports an explicit PostgreSQL reason', () => {
  const store = createDurableAuthStore({ env: {} })
  assert.deepEqual(store.status(), { enabled: false, healthy: false, configured: false, reason: 'missing DATABASE_URL or PostgreSQL configuration' })
})

test('durable access probe fails closed on database permission errors', async () => {
  const authDir = tempAuth()
  const client = { async query() { throw new Error('permission denied for relation leetechbot_auth_current') } }
  const store = createDurableAuthStore({ authDir, client, env: env({ AUTH_STORE_RETRIES: '1' }) })
  await assert.rejects(store.verifyAccess(), /permission denied for relation/)
  cleanup(authDir)
})

test('clear removes the current pointer and all snapshots for the bot', async () => {
  const authDir = tempAuth()
  fs.writeFileSync(path.join(authDir, 'creds.json'), JSON.stringify({ registered: true }))
  const client = fakePostgres()
  const store = createDurableAuthStore({ authDir, client, env: env() })
  store.scheduleSync()
  await store.flush()
  assert.equal(await store.clear(), true)
  assert.equal(client.current.size, 0)
  assert.equal(client.snapshots.size, 0)
  cleanup(authDir)
})

test('close safely stops pending timers during shutdown', async () => {
  const authDir = tempAuth()
  const store = createDurableAuthStore({ authDir, client: fakePostgres(), env: env({ AUTH_STORE_DEBOUNCE_MS: '60000' }) })
  store.scheduleSync()
  await assert.doesNotReject(store.close())
  cleanup(authDir)
})
