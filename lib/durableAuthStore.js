'use strict'

const fs = require('fs')
const fsp = fs.promises
const path = require('path')
const crypto = require('crypto')
const { Pool } = require('pg')
const { resolveAuthDir, isHosted } = require('./storagePaths')

const SNAPSHOT_TABLE = 'leetechbot_auth_snapshots'
const CURRENT_TABLE = 'leetechbot_auth_current'
const MAX_FILE_BYTES = 25 * 1024 * 1024
const MAX_SNAPSHOT_BYTES = 100 * 1024 * 1024

function probeLocalStorage(authDir) {
  try {
    fs.mkdirSync(authDir, { recursive: true })
    const probe = path.join(authDir, `.durable-local-probe-${process.pid}`)
    fs.writeFileSync(probe, 'ok', { flag: 'wx' })
    fs.rmSync(probe, { force: true })
    return true
  } catch (_) { return false }
}

async function walkFiles(root, current = root, result = []) {
  let entries = []
  try { entries = await fsp.readdir(current, { withFileTypes: true }) } catch (error) {
    if (error.code === 'ENOENT') return result
    throw error
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.durable-')) continue
    const full = path.join(current, entry.name)
    if (entry.isDirectory()) await walkFiles(root, full, result)
    else if (entry.isFile()) result.push({ full, relative: path.relative(root, full).split(path.sep).join('/') })
  }
  return result
}

function isMissingRow(error) { return error?.code === 'PGRST116' || error?.code === '02000' }

function createDurableAuthStore(options = {}) {
  const env = options.env || process.env
  const databaseUrl = String(env.DATABASE_URL || env.POSTGRES_URL || '').trim()
  const requestedStore = String(env.AUTH_STORE || '').trim().toLowerCase()
  const enabled = requestedStore === 'postgres' || Boolean(databaseUrl)
  const authDir = path.resolve(options.authDir || resolveAuthDir(env))
  const localWritable = probeLocalStorage(authDir)
  const panelDeployment = isHosted(env)

  if (!enabled && !panelDeployment && !env.AUTH_DIR) return {
    enabled: false,
    verifyAccess: async () => true,
    restore: async () => false,
    scheduleSync: () => Promise.resolve(false),
    flush: () => Promise.resolve(false),
    clear: () => Promise.resolve(false),
    status: () => ({ enabled: false, healthy: false, configured: false, reason: 'missing DATABASE_URL or PostgreSQL configuration' })
  }
  if (!enabled) {
    return {
      enabled: false,
      localWritable,
      localPersistent: localWritable && (panelDeployment || Boolean(env.AUTH_DIR)),
      verifyAccess: async () => true,
      restore: async () => false,
      scheduleSync: () => Promise.resolve(false),
      flush: () => Promise.resolve(false),
      clear: async () => false,
      status: () => ({ enabled: false, healthy: localWritable, configured: localWritable, localWritable, localPersistent: localWritable && (panelDeployment || Boolean(env.AUTH_DIR)), mode: localWritable ? 'local' : 'unavailable', reason: localWritable ? null : 'auth directory is not writable' })
    }
  }
  if (!databaseUrl && !options.client) throw new Error('AUTH_STORE=postgres requires DATABASE_URL or POSTGRES_URL.')

  const client = options.client || new Pool({ connectionString: databaseUrl, ssl: env.PGSSLMODE === 'disable' ? false : { rejectUnauthorized: false }, max: Math.max(1, Math.min(10, Number(env.PGPOOL_MAX || 4))), idleTimeoutMillis: 30000, connectionTimeoutMillis: 10000 })
  const storeKey = String(env.AUTH_STORE_KEY || 'leetechbot/production/auth').trim().slice(0, 180)
  const maxRetries = Math.max(1, Math.min(8, Number(env.AUTH_STORE_RETRIES || 5)))
  let schemaPromise
  let pending = null
  let timer = null
  let retryTimer = null
  let chain = Promise.resolve()
  let lastSyncAt = null
  let lastSyncFiles = 0
  let lastSyncGeneration = null
  let lastSyncError = null

  const query = (text, values = []) => client.query(text, values)
  async function ensureSchema() {
    if (!schemaPromise) {
      schemaPromise = (async () => {
        await query(`CREATE TABLE IF NOT EXISTS ${SNAPSHOT_TABLE} (store_key TEXT NOT NULL, generation TEXT NOT NULL, files JSONB NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), PRIMARY KEY (store_key, generation))`)
        await query(`CREATE TABLE IF NOT EXISTS ${CURRENT_TABLE} (store_key TEXT PRIMARY KEY, generation TEXT NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`)
      })().catch(error => { schemaPromise = null; throw error })
    }
    return schemaPromise
  }
  async function withRetries(operation, label) {
    let lastError
    for (let attempt = 1; attempt <= maxRetries; attempt += 1) {
      try { return await operation() } catch (error) {
        lastError = error
        if (attempt === maxRetries) break
        const delayMs = Math.min(4000, 500 * 2 ** (attempt - 1))
        console.error(`[auth-store] ${label} failed (attempt ${attempt}/${maxRetries}); retrying in ${delayMs}ms: ${error.message || error}`)
        await new Promise(resolve => setTimeout(resolve, delayMs))
      }
    }
    throw lastError
  }
  async function transaction(work) {
    await query('BEGIN')
    try {
      const result = await work()
      await query('COMMIT')
      return result
    } catch (error) {
      try { await query('ROLLBACK') } catch (_) {}
      throw error
    }
  }
  async function verifyAccess() {
    await withRetries(async () => { await ensureSchema(); await query(`SELECT 1 FROM ${CURRENT_TABLE} WHERE store_key = $1 LIMIT 1`, [storeKey]) }, 'PostgreSQL access check')
    return true
  }
  function hasRegisteredLocalAuth() {
    try { return JSON.parse(fs.readFileSync(path.join(authDir, 'creds.json'), 'utf8')).registered === true } catch (_) { return false }
  }
  async function restore() {
    if (hasRegisteredLocalAuth()) return false
    await ensureSchema()
    const result = await withRetries(() => query(`SELECT s.generation, s.files FROM ${CURRENT_TABLE} c JOIN ${SNAPSHOT_TABLE} s ON s.store_key = c.store_key AND s.generation = c.generation WHERE c.store_key = $1`, [storeKey]), 'PostgreSQL restore')
    const row = result.rows?.[0]
    if (!row || !Array.isArray(row.files)) return false
    await fsp.mkdir(authDir, { recursive: true, mode: 0o700 })
    for (const file of row.files) {
      if (!file?.relative || file.relative.includes('..') || path.isAbsolute(file.relative) || typeof file.data !== 'string') continue
      const target = path.join(authDir, file.relative)
      const data = Buffer.from(file.data, 'base64')
      if (data.length > MAX_FILE_BYTES) throw new Error(`Stored auth file is too large: ${file.relative}`)
      await fsp.mkdir(path.dirname(target), { recursive: true, mode: 0o700 })
      const temporary = `${target}.${process.pid}.durable-tmp`
      await fsp.writeFile(temporary, data, { mode: 0o600 })
      await fsp.rename(temporary, target)
    }
    console.log(`[auth-store] Restored ${row.files.length} auth files from PostgreSQL (${row.generation}).`)
    return true
  }
  async function syncNow() {
    const files = await walkFiles(authDir)
    if (!files.length) return false
    const snapshot = []
    let totalBytes = 0
    for (const file of files) {
      try {
        const data = await fsp.readFile(file.full)
        if (data.length > MAX_FILE_BYTES) throw new Error(`Auth file exceeds ${MAX_FILE_BYTES} bytes: ${file.relative}`)
        totalBytes += data.length
        if (totalBytes > MAX_SNAPSHOT_BYTES) throw new Error(`Auth snapshot exceeds ${MAX_SNAPSHOT_BYTES} bytes.`)
        snapshot.push({ relative: file.relative, data: data.toString('base64') })
      } catch (error) {
        if (error.code === 'ENOENT') { console.warn(`[auth-store] Skipping auth file removed during snapshot: ${file.relative}`); continue }
        throw error
      }
    }
    if (!snapshot.length) return false
    const generation = `${Date.now()}-${crypto.randomBytes(6).toString('hex')}`
    await withRetries(() => transaction(async () => {
      await query(`INSERT INTO ${SNAPSHOT_TABLE} (store_key, generation, files) VALUES ($1, $2, $3::jsonb)`, [storeKey, generation, JSON.stringify(snapshot)])
      await query(`INSERT INTO ${CURRENT_TABLE} (store_key, generation, updated_at) VALUES ($1, $2, NOW()) ON CONFLICT (store_key) DO UPDATE SET generation = EXCLUDED.generation, updated_at = NOW()`, [storeKey, generation])
      await query(`DELETE FROM ${SNAPSHOT_TABLE} WHERE store_key = $1 AND generation <> $2`, [storeKey, generation])
    }), 'PostgreSQL auth sync')
    lastSyncAt = new Date().toISOString()
    lastSyncFiles = snapshot.length
    lastSyncGeneration = generation
    lastSyncError = null
    console.log(`[auth-store] Synced ${snapshot.length} auth files to PostgreSQL (${generation}).`)
    return true
  }
  function scheduleRetry() {
    if (retryTimer) return
    retryTimer = setTimeout(() => { retryTimer = null; scheduleSync() }, Math.max(50, Number(env.AUTH_STORE_RETRY_DELAY_MS || 30000)))
    retryTimer.unref?.()
  }
  function handleSyncFailure(error) {
    lastSyncError = String(error?.message || error)
    console.error(`[auth-store] PostgreSQL sync failed: ${lastSyncError}; will retry automatically.`)
    pending = null
    scheduleRetry()
    return false
  }
  function scheduleSync() {
    pending = pending || chain.then(syncNow).catch(handleSyncFailure)
    if (!timer) {
      timer = setTimeout(() => { timer = null; const run = pending; pending = null; chain = run }, Math.max(250, Number(env.AUTH_STORE_DEBOUNCE_MS || 2000)))
      timer.unref?.()
    }
    return pending
  }
  async function flush() {
    if (timer) { clearTimeout(timer); timer = null }
    const run = pending
    pending = null
    if (run) chain = run.catch(error => { console.error(`[auth-store] Sync failed: ${error.message || error}`); throw error })
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null }
    return chain
  }
  async function clear() {
    if (timer) { clearTimeout(timer); timer = null }
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null }
    pending = null
    await chain
    await withRetries(() => transaction(async () => {
      await query(`DELETE FROM ${CURRENT_TABLE} WHERE store_key = $1`, [storeKey])
      await query(`DELETE FROM ${SNAPSHOT_TABLE} WHERE store_key = $1`, [storeKey])
    }), 'PostgreSQL auth clear')
    console.log('[auth-store] PostgreSQL auth snapshots cleared after WhatsApp logout.')
    return true
  }
  async function close() {
    if (timer) { clearTimeout(timer); timer = null }
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null }
    pending = null
    await chain.catch(() => {})
    if (!options.client && typeof client.end === 'function') await client.end()
  }
  return {
    enabled: true,
    verifyAccess,
    restore,
    scheduleSync,
    flush,
    clear,
    close,
    status: () => ({ enabled: true, healthy: !lastSyncError, localWritable: probeLocalStorage(authDir), localPersistent: false, mode: 'postgres', lastSyncAt, lastSyncFiles, generation: lastSyncGeneration, retrying: Boolean(retryTimer), error: lastSyncError })
  }
}

module.exports = { createDurableAuthStore, SNAPSHOT_TABLE, CURRENT_TABLE, MAX_FILE_BYTES, MAX_SNAPSHOT_BYTES }
