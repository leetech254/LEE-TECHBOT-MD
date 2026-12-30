/**
 * LEE TECH BOT - A WhatsApp Bot
 * Copyright (c) 2024 Professor
 * 
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the MIT License.
 * 
 * Credits:
 * - Baileys Library by @adiwajshing
 * - Pair Code implementation inspired by TechGod143 & DGXEON
 */
require('./settings')
const { Boom } = require('@hapi/boom')
const fs = require('fs')
const { execFileSync } = require('child_process')
const chalk = require('chalk')
const FileType = require('file-type')
const path = require('path')
const axios = require('axios')
const { handleMessages, handleGroupParticipantUpdate, handleStatus } = require('./main');
const { attachAdvertScheduler, detachAdvertScheduler } = require('./commands/advert');
const { attachGroupStatusScheduler, detachGroupStatusScheduler } = require('./commands/groupstatus');
const { attachGreetingScheduler, detachGreetingScheduler } = require('./commands/greetings');
const PhoneNumber = require('awesome-phonenumber')
const { imageToWebp, videoToWebp, writeExifImg, writeExifVid } = require('./lib/exif')
const { smsg, isUrl, generateMessageTag, getBuffer, getSizeMedia, fetch, await, sleep, reSize } = require('./lib/myfunc')
const {
    default: makeWASocket,
    useMultiFileAuthState,
    DisconnectReason,
    generateForwardMessageContent,
    prepareWAMessageMedia,
    generateWAMessageFromContent,
    generateMessageID,
    downloadContentFromMessage,
    jidDecode,
    proto,
    jidNormalizedUser,
    makeCacheableSignalKeyStore,
    delay,
    fetchLatestWaWebVersion,
    Browsers
} = require("@whiskeysockets/baileys")
const NodeCache = require("node-cache")
// Using a lightweight persisted store instead of makeInMemoryStore (compat across versions)
const pino = require("pino")
const readline = require("readline")
const { parsePhoneNumber } = require("libphonenumber-js")
const { PHONENUMBER_MCC } = require('@whiskeysockets/baileys/lib/Utils/generics')
const { rmSync, existsSync } = require('fs')
const { join } = require('path')

// Import lightweight store
const store = require('./lib/lightweight_store')
const { DATA_DIR, ensureRuntimeDirs, readJson, atomicWriteJson } = require('./lib/runtime')
const { normalizeWhatsAppNumber } = require('./lib/phone')
const { restoreSessionBundle } = require('./lib/sessionBundle')
const { createDurableAuthStore } = require('./lib/durableAuthStore')
const { resolveAuthDir } = require('./lib/storagePaths')
const { acquireProcessLock } = require('./lib/processLock')
const { resolveHostPairingMode, resolveHostMenuChoice, resolvePairingWebStartupMode, resolveHostPairingPort, shouldAutoStartPairingWeb, renderTerminalQr } = require('./lib/hostPairing')
const { CHANNEL_LINKS, createChannelAutomation } = require('./lib/channelAutomation')
const { createHostPairingServer } = require('./lib/hostPairingWeb')
const { diskStatus } = require('./lib/systemDiagnostics')
const { activePrefix, menuShortcutButtons } = require('./lib/menuShortcuts')
const selfChatModule = require('./lib/selfChat')
const { cacheViewOnceMedia } = require('./commands/viewonce')
const { selfChatSendOptions, isSelfChat, createSelfChatSendQueue } = selfChatModule
const enqueueSelfChatSend = typeof createSelfChatSendQueue === 'function'
    ? createSelfChatSendQueue()
    : (jid, send) => send()
const persistMessage = typeof selfChatModule.persistMessage === 'function'
    ? selfChatModule.persistMessage
    : (store, message, maxMessages = 20) => {
        const jid = String(message?.key?.remoteJid || '').trim()
        const id = String(message?.key?.id || '')
        if (!store || !jid || !id) return false
        if (!store.messages || typeof store.messages !== 'object') store.messages = {}
        const bucket = Array.isArray(store.messages[jid]) ? store.messages[jid] : []
        const existing = bucket.findIndex(item => String(item?.key?.id || '') === id)
        if (existing >= 0) bucket[existing] = message
        else bucket.push(message)
        store.messages[jid] = bucket.slice(-Math.max(1, Number(maxMessages) || 20))
        store.dirty = true
        return true
    }
ensureRuntimeDirs()

// Initialize store
store.readFromFile()
const settings = require('./settings')
setInterval(() => {
    try {
        Promise.resolve(store.writeToFile()).catch(error => console.error('[store] Periodic write failed:', error?.stack || error?.message || error))
    } catch (error) {
        console.error('[store] Periodic write failed:', error?.stack || error?.message || error)
    }
}, settings.storeWriteInterval || 10000)
let reconnectAttempts = 0
let streamRestartAttempts = 0
let ackStreamAttempts = 0
let activeSocket = null
let reconnectTimer = null
let socketStartInFlight = false
let selfChatWarmupUntil = 0
const connectionNoticePath = path.join(resolveAuthDir(process.env), '.connection-notice.json')
const connectionNoticeState = readJson(connectionNoticePath, {})
let hasAnnouncedConnection = Boolean(connectionNoticeState.sent)
let lastReconnectNoticeAt = Number(connectionNoticeState.lastReconnectNoticeAt) || 0
const reconnectNoticeCooldownMs = Math.max(0, Number(process.env.RECONNECT_NOTICE_COOLDOWN_MS) || 6 * 60 * 60 * 1000)
let reconnectNoticePending = false
let lastDisconnectSummary = ''
let temporaryDisconnectStartedAt = 0
const pendingRestartNoticePath = path.join(DATA_DIR, '.pending-restart-notice.json')
let pendingRestartNotice = readJson(pendingRestartNoticePath, {})
const deploymentNoticePath = path.join(DATA_DIR, '.deployment-notice.json')
let deploymentNoticeState = readJson(deploymentNoticePath, {})
function currentDeploymentRevision() {
    const configured = [process.env.COMMIT_SHA, process.env.GIT_COMMIT, process.env.RENDER_GIT_COMMIT, process.env.HEROKU_SLUG_COMMIT, process.env.RAILWAY_GIT_COMMIT_SHA]
        .map(value => String(value || '').trim()).find(Boolean)
    if (configured) return configured.slice(0, 40)
    try {
        return String(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: process.cwd(), stdio: ['ignore', 'pipe', 'ignore'] })).trim().slice(0, 40)
    } catch (_) {
        return ''
    }
}
const deploymentRevision = currentDeploymentRevision()
function saveDeploymentNoticeState() {
    try {
        atomicWriteJson(deploymentNoticePath, deploymentNoticeState)
    } catch (error) {
        console.warn('[lifecycle] Could not persist deployment notice state:', error.message || error)
    }
}
const decryptWarningCache = new Map()
const signalDecryptFailures = []
let signalRecoveryScheduled = false
let signalConsoleIntercepting = false
const deletedMessageKeys = new Map()
const DELETED_KEY_TTL_MS = 24 * 60 * 60 * 1000

function deletedKey(remoteJid, messageId) {
    return `${remoteJid || ''}:${messageId || ''}`
}

function rememberDeletedMessage(remoteJid, messageId) {
    if (!remoteJid || !messageId) return
    const now = Date.now()
    deletedMessageKeys.set(deletedKey(remoteJid, messageId), now)
    for (const [key, timestamp] of deletedMessageKeys) {
        if (now - timestamp > DELETED_KEY_TTL_MS) deletedMessageKeys.delete(key)
    }
}

function wasDeletedMessage(remoteJid, messageId) {
    const timestamp = deletedMessageKeys.get(deletedKey(remoteJid, messageId))
    return Boolean(timestamp && Date.now() - timestamp <= DELETED_KEY_TTL_MS)
}

function isSignalDecryptError(error) {
    const text = String(error?.stack || error?.message || error || '').toLowerCase()
    return /bad mac|verif(?:y|ication)mac|failed to decrypt|decrypt.*session|known session|signal.*session|waiting for this message|over\s+\d+\s+messages?\s+into\s+the\s+future/.test(text)
}

function runSafely(label, task) {
    return Promise.resolve()
        .then(task)
        .catch(error => {
            console.error(`[event:${label}] Handler failed:`, error?.stack || error?.message || error)
            if (isSignalDecryptError(error)) scheduleSignalSessionRecovery(error)
            return undefined
        })
}

function logDecryptWarningOnce(messageId, error) {
    const key = messageId || 'unknown'
    const now = Date.now()
    const previous = decryptWarningCache.get(key) || 0
    if (now - previous < 60000) return
    decryptWarningCache.set(key, now)
    if (decryptWarningCache.size > 1000) {
        for (const [id, timestamp] of decryptWarningCache) {
            if (now - timestamp > 60000) decryptWarningCache.delete(id)
        }
    }
    console.warn(`[crypto] message skipped because Signal could not decrypt it${error?.message ? `: ${error.message}` : ''}`)
}

function scheduleSignalSessionRecovery(error) {
    const now = Date.now()
    signalDecryptFailures.push(now)
    while (signalDecryptFailures[0] && now - signalDecryptFailures[0] > 60000) signalDecryptFailures.shift()
    if (signalRecoveryScheduled || signalDecryptFailures.length < 3) return
    if (process.env.SESSION_RECOVERY_RESET !== 'true') {
        signalRecoveryScheduled = true
        console.warn('[crypto] Repeated Signal decryption failures detected; preserving the paired auth session. Messages that cannot be decrypted will be skipped.')
        return
    }
    signalRecoveryScheduled = true
    // When npm start is using the recovery supervisor, let the supervisor
    // rotate the auth directory. This prevents two processes from renaming
    // the same folder at the same time.
    if (process.env.SESSION_RECOVERY_USED !== undefined) return
    console.error(`[crypto] Repeated Signal decryption errors detected. Backing up the broken session and restarting for a fresh pairing.`)
    try {
        const resolvedAuthDir = path.resolve(authDir)
        const backupDir = `${resolvedAuthDir}.bad-mac-${new Date().toISOString().replace(/[:.]/g, '-')}`
        if (fs.existsSync(resolvedAuthDir)) {
            fs.renameSync(resolvedAuthDir, backupDir)
            fs.mkdirSync(resolvedAuthDir, { recursive: true, mode: 0o700 })
        console.error(`[crypto] Broken auth folder moved to ${backupDir}. Starting a fresh pairing socket.`)
        }
    } catch (resetError) {
        console.error(`[crypto] Could not reset the broken auth folder: ${resetError.message || resetError}`)
    }
    const brokenSocket = activeSocket
    activeSocket = null
    try {
        if (brokenSocket?.ws && typeof brokenSocket.ws.close === 'function') brokenSocket.ws.close()
    } catch (_) {}
    if (reconnectTimer) clearTimeout(reconnectTimer)
    reconnectTimer = setTimeout(async () => {
        reconnectTimer = null
        if (global.__updateRestarting || activeSocket) return
        await startXeonBotInc()
    }, 3000)
    reconnectTimer.unref?.()
}

// libsignal can catch decryption failures inside its queue and print them
// directly instead of rejecting the Baileys message event. Intercept only
// known Signal failures so a stale session is recovered even when the panel
// launches `node index.js` directly rather than through the recovery wrapper.
const originalConsoleError = console.error.bind(console)
console.error = (...args) => {
    const text = args.map((value) => value instanceof Error ? value.stack || value.message : String(value)).join(' ')
    const signalError = isSignalDecryptError(text)
    if (signalError && signalRecoveryScheduled) return
    originalConsoleError(...args)
    if (signalConsoleIntercepting || !signalError) return
    signalConsoleIntercepting = true
    try { scheduleSignalSessionRecovery(new Error(text)) }
    finally { signalConsoleIntercepting = false }
}

// Memory optimization - Force garbage collection if available
setInterval(() => {
    if (global.gc) {
        global.gc()
        console.log('🧹 Garbage collection completed')
    }
}, 30_000) // every 30 seconds when --expose-gc is enabled

// Memory monitoring - Restart if RAM gets too high
setInterval(() => {
    const used = process.memoryUsage().rss / 1024 / 1024
    const limit = Math.max(256, Number(process.env.BOT_MEMORY_LIMIT_MB || 400))
    if (used > limit) {
        console.log(`⚠️ RAM too high (>${limit}MB), restarting bot...`)
        void gracefulShutdown('memory-limit') // Panel will auto-restart
    }
}, 30_000) // check every 30 seconds

let owner = readJson('./data/owner.json', { owner: settings.ownerNumber || '' })

global.botname = "LEE TECH BOT"
global.themeemoji = "•"
const authDir = resolveAuthDir(process.env)
let authProcessLock
try {
    authProcessLock = acquireProcessLock(authDir)
    console.log(`[process-lock] Auth directory lock acquired for ${authDir}.`)
} catch (error) {
    console.error(`[process-lock] ${error.message || error}`)
    process.exit(1)
}
process.once('exit', () => { try { authProcessLock?.release?.() } catch (_) {} })
let durableAuthStore
let durableAuthStoreConfigError = null
try {
    durableAuthStore = createDurableAuthStore({ authDir })
    if (durableAuthStore.enabled) console.log('[auth-store] PostgreSQL durable session storage enabled.')
    else if (durableAuthStore.status?.().localPersistent) console.log('[auth-store] Panel-local persistent session storage detected.')
    else if (process.env.DYNO || process.env.HEROKU_APP_NAME || process.env.PORT || process.env.P_SERVER_UUID || process.env.PTERODACTYL_SERVER_UUID) {
        console.warn('[auth-store] No writable persistent auth storage detected. Configure a panel volume or AUTH_STORE=postgres with DATABASE_URL before pairing.')
    }
} catch (error) {
    console.error(`[auth-store] Configuration error: ${error.message || error}`)
    durableAuthStoreConfigError = error
    durableAuthStore = { enabled: false, verifyAccess: async () => false, restore: async () => false, scheduleSync: () => Promise.resolve(false), flush: () => Promise.resolve(false), clear: () => Promise.resolve(false), status: () => ({ enabled: false, healthy: false, configured: false, lastSyncAt: null, lastSyncFiles: 0, generation: null, retrying: false, error: error.message || String(error) }) }
}
global.durableAuthStore = durableAuthStore
let shutdownInFlight = false
let authPersistChain = Promise.resolve()
global.__flushDurableAuthBeforeRestart = async () => {
    await authPersistChain
    if (!durableAuthStore.enabled) return true
    const flushed = await durableAuthStore.flush()
    const status = durableAuthStore.status?.() || {}
    if (flushed === false && status.error) {
        throw new Error(`Durable auth backup failed: ${status.error}`)
    }
    return flushed !== false
}
async function gracefulShutdown(signal) {
    if (shutdownInFlight) return
    shutdownInFlight = true
    global.__shutdownRequested = true
    if (reconnectTimer) {
        clearTimeout(reconnectTimer)
        reconnectTimer = null
    }
    try { activeSocket?.ws?.close() } catch (_) {}
    try {
        await global.__flushDurableAuthBeforeRestart()
        console.log(`[shutdown] ${signal}: durable auth flush complete.`)
    } catch (error) {
        console.error(`[shutdown] ${signal}: durable auth flush failed: ${error.message || error}`)
    } finally {
        try { await durableAuthStore.close?.() } catch (error) { console.warn(`[shutdown] PostgreSQL pool close failed: ${error.message || error}`) }
        try { authProcessLock?.release?.() } catch (_) {}
        process.exit(0)
    }
}
const channelAutomationStatePath = path.join(authDir, '.channel-automation.json')
const authStorageStatus = durableAuthStore.status?.() || {}
const localAuthStorageAvailable = durableAuthStore.enabled || authStorageStatus.localWritable === true || authStorageStatus.localPersistent === true
let channelStorageWarningShown = false
const channelAutomation = createChannelAutomation({
    channels: CHANNEL_LINKS,
    followEnabled: localAuthStorageAvailable && String(process.env.CHANNEL_AUTO_FOLLOW || '').toLowerCase() !== 'false',
    reactEnabled: localAuthStorageAvailable && String(process.env.CHANNEL_AUTO_REACT || '').toLowerCase() !== 'false',
    state: readJson(channelAutomationStatePath, {}),
    persist: state => {
        try {
            atomicWriteJson(channelAutomationStatePath, state)
        } catch (error) {
            if (!channelStorageWarningShown) {
                channelStorageWarningShown = true
                console.warn(`[channel-auto] Channel state was not saved because local storage is unavailable: ${error.message || error}`)
            }
            return
        }
        void Promise.resolve(durableAuthStore?.scheduleSync?.()).catch(error => console.error(`[auth-store] Channel state sync failed: ${error.message || error}`))
    },
    logger: console
})

let sessionBundle = process.env.SESSION_BUNDLE || process.env.SESSION_ID || ''
const pairingWebStartupMode = resolvePairingWebStartupMode(process.env.PAIRING_WEB_ENABLED, process.env)
const autoPairAfterLogout = pairingWebStartupMode !== 'manual'
let pairingWebEnabled = pairingWebStartupMode === 'always'
const hostPairingRuntime = { connection: 'starting', ready: false, connected: false, registered: false, expired: false, qr: '', error: '', mode: null, phone: '' }
function pairedPhoneFromJid(jid) {
    const raw = String(jid || '').split('@')[0].split(':')[0]
    return normalizeWhatsAppNumber(raw)
}
let hostWebPairingMode = null
let hostWebPairingCodeInFlight = false
let hostPairingWebServer = null
let pairingWebWindowTimer = null
let healthHeartbeatTimer = null
let healthHeartbeatInFlight = false
let healthHeartbeatAnnounced = false
function resolveHealthHeartbeatUrl(env = process.env) {
    const enabled = String(env.HEALTHCHECK_AUTO_PING || '').trim().toLowerCase()
    if (enabled === 'false' || enabled === '0' || enabled === 'off') return ''

    const toHealthUrl = (value, preservePath = false) => {
        let raw = String(value || '').trim().replace(/\/+$/, '')
        if (!raw) return ''
        if (!/^https?:\/\//i.test(raw)) raw = `https://${raw}`
        try {
            const url = new URL(raw)
            if (url.protocol !== 'https:') return ''
            const pathname = preservePath && url.pathname !== '/' ? url.pathname : '/health'
            return `${url.origin}${pathname}${url.search}`
        } catch {
            return ''
        }
    }

    const explicit = toHealthUrl(env.HEALTHCHECK_URL, true)
    if (explicit) return explicit

    const publicUrlCandidates = [
        env.PAIRING_WEB_PUBLIC_URL,
        env.PUBLIC_URL,
        env.APP_URL,
        env.HOST_URL,
        env.SERVICE_URL,
        env.RENDER_EXTERNAL_URL,
        env.RENDER_EXTERNAL_HOSTNAME,
        env.LEETEC_PUBLIC_URL,
        env.LEE_TECH_PUBLIC_URL,
        env.HEROKU_APP_NAME ? `https://${env.HEROKU_APP_NAME}.herokuapp.com` : '',
        env.RAILWAY_PUBLIC_DOMAIN,
        env.KOYEB_PUBLIC_DOMAIN
    ]
    for (const candidate of publicUrlCandidates) {
        const resolved = toHealthUrl(candidate)
        if (resolved) return resolved
    }
    return ''
}
async function pingHealthEndpoint(url) {
    if (healthHeartbeatInFlight || !url || typeof fetch !== 'function') return
    healthHeartbeatInFlight = true
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 8000)
    try {
        const response = await fetch(url, { method: 'GET', headers: { 'User-Agent': 'LEE-TECHBOT-Heartbeat/1.0', Accept: 'application/json' }, signal: controller.signal })
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        if (!healthHeartbeatAnnounced) { console.log(`[heartbeat] Health check active: ${url}`); healthHeartbeatAnnounced = true }
    } catch (error) {
        console.warn(`[heartbeat] Health check failed: ${error.name === 'AbortError' ? 'timeout' : error.message || error}`)
    } finally {
        clearTimeout(timeout)
        healthHeartbeatInFlight = false
    }
}
function startHealthHeartbeat() {
    if (healthHeartbeatTimer) { clearInterval(healthHeartbeatTimer); healthHeartbeatTimer = null }
    const url = resolveHealthHeartbeatUrl()
    if (!url) return
    const interval = Math.max(60_000, Math.min(25 * 60 * 1000, Number(process.env.HEALTHCHECK_INTERVAL_MS || 10 * 60 * 1000)))
    setTimeout(() => pingHealthEndpoint(url), 10_000).unref?.()
    healthHeartbeatTimer = setInterval(() => { void pingHealthEndpoint(url) }, interval)
    healthHeartbeatTimer.unref?.()
    console.log(`[heartbeat] Scheduled every ${Math.round(interval / 60_000)} minutes.`)
}
let hostWebPairing401Retries = 0
let registeredSessionWatchdogTimer = null
let registeredSessionWatchdogAttempts = 0
const configuredHostPairingMode = resolveHostPairingMode(process.env)
let terminalQrMode = !pairingWebEnabled && configuredHostPairingMode?.mode === 'qr'
let terminalPairingNumber = !pairingWebEnabled && configuredHostPairingMode?.mode === 'pair' ? configuredHostPairingMode.phone : ''
let terminalPairingStopped = false
if (sessionBundle) {
    try {
        const imported = restoreSessionBundle(sessionBundle, authDir)
        console.log(`[auth] SESSION_BUNDLE ${imported.imported ? `imported (${imported.files} files)` : imported.reason}.`)
    } catch (error) {
        console.error(`[auth] SESSION_BUNDLE could not be imported: ${error.message || error}`)
    }
}

// Katabump consoles can expose stdin without reporting a TTY, so keep the
// prompt available in both terminal and panel-console deployments.
const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY })
const question = (text) => {
    if (rl && !rl.closed) {
        return new Promise((resolve) => rl.question(text, resolve))
    }
    const error = new Error('Pairing input console is closed')
    error.code = 'SESSION_INPUT_CLOSED'
    return Promise.reject(error)
}

function armPairingWebWindow() {
    if (pairingWebWindowTimer) clearTimeout(pairingWebWindowTimer)
    hostPairingRuntime.expired = false
    pairingWebWindowTimer = setTimeout(() => {
        pairingWebWindowTimer = null
        if (hostPairingRuntime.connected || hostPairingRuntime.registered) return
        hostPairingRuntime.expired = true
        hostPairingRuntime.ready = false
        hostPairingRuntime.qr = ''
        hostPairingRuntime.error = 'Pairing window expired. Tap “Start a new pairing” here to continue without restarting the bot.'
        pairingWebEnabled = false
        hostWebPairingMode = null
        const expiredSocket = activeSocket
        activeSocket = null
        try { expiredSocket?.ws?.close() } catch (_) {}
        console.warn('[pairing-web] Pairing window expired; use the page to start a fresh window without restarting the bot.')
    }, 30 * 60 * 1000)
    if (typeof pairingWebWindowTimer.unref === 'function') pairingWebWindowTimer.unref()
}
function clearRegisteredSessionWatchdog() {
    if (registeredSessionWatchdogTimer) clearTimeout(registeredSessionWatchdogTimer)
    registeredSessionWatchdogTimer = null
}
function armRegisteredSessionWatchdog(socket) {
    clearRegisteredSessionWatchdog()
    if (!socket?.authState?.creds?.registered || registeredSessionWatchdogAttempts >= 3) return
    registeredSessionWatchdogTimer = setTimeout(async () => {
        registeredSessionWatchdogTimer = null
        if (activeSocket !== socket || hostPairingRuntime.connected || !socket.authState?.creds?.registered) return
        registeredSessionWatchdogAttempts += 1
        hostPairingRuntime.error = `Saved session is not connected yet. Reconnecting automatically (${registeredSessionWatchdogAttempts}/3)…`
        console.warn(`[session-recovery] Registered session did not become usable; reconnecting (${registeredSessionWatchdogAttempts}/3).`)
        activeSocket = null
        try { socket.ws?.close?.() } catch (_) {}
        if (!global.__updateRestarting && !global.__shutdownRequested && !reconnectTimer) {
            reconnectTimer = setTimeout(async () => {
                reconnectTimer = null
                if (!activeSocket && !socketStartInFlight && !global.__updateRestarting && !global.__shutdownRequested) await startXeonBotInc()
            }, 2000)
            reconnectTimer.unref?.()
        }
    }, 45 * 1000)
    registeredSessionWatchdogTimer.unref?.()
}
function startHostPairingWebServer() {
    if (!pairingWebEnabled) return Promise.resolve()
    if (hostPairingWebServer) {
        if (!hostPairingRuntime.connected && !hostPairingRuntime.registered) armPairingWebWindow()
        return Promise.resolve()
    }
    const rawPort = resolveHostPairingPort(process.env)
    const port = Number(rawPort)
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
        const error = new Error('PAIRING_WEB_PORT/SERVER_PORT/PORT must be an integer from 1 to 65535.')
        error.code = 'PAIRING_WEB_CONFIG_INVALID'
        return Promise.reject(error)
    }
    const host = process.env.PAIRING_WEB_HOST || '0.0.0.0'
    const pairing = createHostPairingServer({
        initialMode: hostWebPairingMode || '',
        getRuntime: () => hostPairingRuntime,
        getStorageStatus: () => durableAuthStore.status?.() || {},
        getDiagnostics: () => ({ disk: diskStatus(process.cwd()), ok: !durableAuthStore.status?.().error }),
        onMode: async (mode) => {
            hostWebPairingMode = mode
            hostWebPairing401Retries = 0
            hostPairingRuntime.mode = mode
            hostPairingRuntime.error = ''
            if (!activeSocket && !socketStartInFlight && !global.__updateRestarting) {
                startXeonBotInc().catch(error => {
                    hostPairingRuntime.error = 'The bot could not restart its WhatsApp connection. Check host logs.'
                    console.error('[pairing-web] Could not start bot socket:', error.message || error)
                })
            }
        },
        onRetry: async () => {
            if (reconnectTimer) {
                clearTimeout(reconnectTimer)
                reconnectTimer = null
            }
            pairingWebEnabled = true
            hostWebPairingMode = null
            hostPairing401Retries = 0
            hostPairingRuntime.mode = null
            hostPairingRuntime.connection = 'starting'
            hostPairingRuntime.ready = false
            hostPairingRuntime.connected = false
            hostPairingRuntime.registered = false
            hostPairingRuntime.expired = false
            hostPairingRuntime.qr = ''
            hostPairingRuntime.error = ''
            clearRegisteredSessionWatchdog()
            if (activeSocket) {
                const oldSocket = activeSocket
                activeSocket = null
                try { oldSocket.ws?.close?.() } catch (_) {}
            }
            await startHostPairingWebServer()
            if (!activeSocket && !socketStartInFlight && !global.__updateRestarting) {
                startXeonBotInc().catch(error => {
                    hostPairingRuntime.error = 'The bot could not start a fresh WhatsApp connection. Check the host logs.'
                    console.error('[pairing-web] Could not start fresh bot socket:', error.message || error)
                })
            }
        },
        onFreshPairing: async () => {
            if (reconnectTimer) {
                clearTimeout(reconnectTimer)
                reconnectTimer = null
            }
            clearRegisteredSessionWatchdog()
            if (activeSocket) {
                const oldSocket = activeSocket
                activeSocket = null
                try { oldSocket.ws?.close?.() } catch (_) {}
            }
            if (durableAuthStore.enabled) await durableAuthStore.clear()
            rmSync(authDir, { recursive: true, force: true })
            fs.mkdirSync(authDir, { recursive: true, mode: 0o700 })
            sessionBundle = ''
            terminalPairingNumber = ''
            terminalQrMode = false
            terminalPairingStopped = false
            pairingWebEnabled = true
            hostWebPairingMode = null
            hostPairing401Retries = 0
            hostPairingRuntime.mode = null
            hostPairingRuntime.connection = 'starting'
            hostPairingRuntime.ready = false
            hostPairingRuntime.connected = false
            hostPairingRuntime.registered = false
            hostPairingRuntime.expired = false
            hostPairingRuntime.phone = ''
            hostPairingRuntime.qr = ''
            hostPairingRuntime.error = ''
            await startHostPairingWebServer()
            if (!activeSocket && !socketStartInFlight && !global.__updateRestarting) {
                startXeonBotInc().catch(error => {
                    hostPairingRuntime.error = 'The bot could not start a fresh WhatsApp connection. Check the host logs.'
                    console.error('[pairing-web] Could not start fresh pairing socket:', error.message || error)
                })
            }
        },
        requestPairingCode: async (phone) => {
            if (hostWebPairingCodeInFlight) throw Object.assign(new Error('A code request is already in progress.'), { statusCode: 429 })
            if (!activeSocket || !hostPairingRuntime.ready) throw Object.assign(new Error('The WhatsApp connection is not ready.'), { statusCode: 503 })
            hostWebPairingCodeInFlight = true
            try {
                const socket = activeSocket
                const request = socket.requestPairingCode(phone)
                const timeout = new Promise((_, reject) => {
                    const timer = setTimeout(() => reject(Object.assign(new Error('WhatsApp did not return a pairing code within 20 seconds.'), { statusCode: 504 })), 20_000)
                    timer.unref?.()
                })
                const code = await Promise.race([request, timeout])
                if (!code || !String(code).trim()) throw Object.assign(new Error('WhatsApp returned an empty pairing code.'), { statusCode: 502 })
                hostPairingRuntime.error = ''
                console.log(`[pairing-web] Pairing code issued for ${phone}.`)
                return String(code)
            } catch (error) {
                const detail = String(error?.message || error || 'unknown error').replace(/[\r\n]+/g, ' ').slice(0, 180)
                hostPairingRuntime.error = `Pairing code request failed: ${detail}`
                console.error(`[pairing-web] Pairing code request failed for ${phone}: ${detail}`)
                throw error
            } finally {
                hostWebPairingCodeInFlight = false
            }
        }
    })
    hostPairingWebServer = pairing.server
    return new Promise((resolve, reject) => {
        const onError = error => {
            hostPairingWebServer = null
            if (error.code === 'EADDRINUSE') {
                error.pairingWebPortConflict = true
                error.message = `Port ${port} is already in use. Stop the duplicate bot/service using this port, then start one bot process per AUTH_DIR.`
            }
            reject(error)
        }
        pairing.server.once('error', onError)
        pairing.server.listen(port, host, () => {
            pairing.server.off('error', onError)
            const address = pairing.server.address()
            const boundPort = typeof address === 'object' && address ? address.port : port
            console.log(`[pairing-web] Direct pairing page listening on ${host}:${boundPort}/pairing`)
            const publicUrl = String(process.env.PAIRING_WEB_PUBLIC_URL || process.env.PUBLIC_URL || '').trim().replace(/\/+$/, '')
            if (publicUrl) console.log(`[pairing-web] Open ${publicUrl}/pairing`)
            else console.log(`[pairing-web] In your host Domains panel, expose this HTTP service and open its assigned public URL followed by /pairing.`)
            if (!hostPairingRuntime.connected && !hostPairingRuntime.registered) armPairingWebWindow()
            startHealthHeartbeat()
            resolve()
        })
    })
}

async function resolveWhatsAppWebVersion() {
    const fallback = [2, 3000, 1043857760]
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 10000)
    try {
        const result = await fetchLatestWaWebVersion({ signal: controller.signal })
        const version = result?.version
        if (Array.isArray(version) && version.length === 3 && version.every(Number.isInteger)) {
            console.log(`[whatsapp] Using live WhatsApp Web version ${version.join('.')}${result.isLatest ? '' : ' (fallback)'}.`)
            return version
        }
        throw new Error('WhatsApp Web returned an invalid client revision.')
    } catch (error) {
        console.warn(`[whatsapp] Live Web version lookup failed; using bundled fallback ${fallback.join('.')}: ${error.name === 'AbortError' ? 'timeout' : error.message || error}`)
        return fallback
    } finally {
        clearTimeout(timeout)
    }
}

async function startXeonBotInc() {
    if (activeSocket || socketStartInFlight || global.__updateRestarting || global.__shutdownRequested || terminalPairingStopped) return activeSocket
    socketStartInFlight = true
    try {
        // Heroku terminates web dynos that have not bound $PORT within its
        // boot window. PostgreSQL verification and session restoration can
        // legitimately take longer than that window, so expose the pairing
        // endpoint before doing any remote auth-store work. The endpoint only
        // reports startup state; WhatsApp is still blocked until durable auth
        // has been verified and restored below.
        const hasProviderPort = Boolean(String(process.env.PORT || '').trim())
        if (hasProviderPort && pairingWebStartupMode !== 'manual' && !hostPairingWebServer) {
            pairingWebEnabled = true
            await startHostPairingWebServer()
        }
        if (durableAuthStoreConfigError) {
            const error = new Error(`Durable auth storage is not configured correctly: ${durableAuthStoreConfigError.message || durableAuthStoreConfigError}`)
            error.code = 'AUTH_STORE_CONFIG_INVALID'
            throw error
        }
        if (process.env.SESSION_RECOVERY_RESET === 'true') {
            try {
                if (durableAuthStore.enabled) {
                    const cleared = await durableAuthStore.clear()
                    if (!cleared) console.warn('[session-recovery] Durable pointer could not be cleared yet; skipping remote restore for this clean-pairing launch.')
                }
            } catch (error) {
                console.warn(`[session-recovery] Durable pointer clear failed; skipping remote restore for this clean-pairing launch: ${error.message || error}`)
            }
            rmSync(authDir, { recursive: true, force: true })
            fs.mkdirSync(authDir, { recursive: true, mode: 0o700 })
            process.env.SESSION_RECOVERY_RESET = 'consumed'
            console.log('[session-recovery] Corrupt saved session cleared; starting a clean host pairing flow.')
        }
        // Supply SESSION_BUNDLE/SESSION_ID, or choose a bundle, direct code,
        // or the method-selection pairing page served on this bot host.
        if (durableAuthStore.enabled && process.env.SESSION_RECOVERY_RESET !== 'consumed') {
            await durableAuthStore.verifyAccess()
            await durableAuthStore.restore()
        }
        let { state, saveCreds } = await useMultiFileAuthState(authDir)
        hostPairingRuntime.registered = Boolean(state.creds.registered)
        hostPairingRuntime.connected = false
        hostPairingRuntime.phone = pairedPhoneFromJid(state.creds.me?.id || state.creds.me?.lid || '')
        if (durableAuthStore.enabled && state.creds.registered) {
            await durableAuthStore.scheduleSync()
        }
        if (!pairingWebEnabled && !state.creds.registered && configuredHostPairingMode?.mode === 'invalid') {
            throw new Error('Invalid PHONE_NUMBER or PAIRING_NUMBER. Use 8–15 digits including the country code, for example 254712345678.')
        }
        if (pairingWebStartupMode === 'auto' && state.creds.registered && !terminalPairingNumber && !terminalQrMode && process.env.SESSION_TERMINAL_PROMPT !== 'true') {
            pairingWebEnabled = true
            hostWebPairingMode = null
            hostPairingRuntime.mode = null
        }
        if (shouldAutoStartPairingWeb({
            startupMode: pairingWebStartupMode,
            registered: Boolean(state.creds.registered),
            hasSessionBundle: Boolean(sessionBundle),
            hasTerminalPairing: Boolean(terminalPairingNumber || terminalQrMode),
            promptEnabled: process.env.SESSION_TERMINAL_PROMPT === 'true'
        })) {
            pairingWebEnabled = true
            hostWebPairingMode = null
            hostPairingRuntime.mode = null
            console.log(chalk.green('[pairing-web] No saved session found; starting the pairing-method selection page automatically.'))
        }
        if (!state.creds.registered && !sessionBundle && !terminalPairingNumber && !terminalQrMode && !pairingWebEnabled) {
            const promptEnabled = process.env.SESSION_TERMINAL_PROMPT === 'true'
                || (process.stdin.isTTY && process.env.SESSION_TERMINAL_PROMPT !== 'false')
            if (!promptEnabled) {
                const error = new Error('No registered WhatsApp session. Set SESSION_BUNDLE, use AUTH_METHOD=qr for direct host QR pairing, configure PHONE_NUMBER with AUTH_METHOD=pair, or enable SESSION_TERMINAL_PROMPT=true for the host menu.')
                error.code = 'NO_SESSION_CONFIGURED'
                throw error
            }
            const choice = String(await question(chalk.bgBlack(chalk.greenBright('Choose how to connect this bot:\n1. Paste SESSION_BUNDLE from the pairing website\n2. Enter your phone number now and receive a WhatsApp pairing code\n3. Open this host\'s pairing website (choose QR or phone code)\nChoice [1/2/3]: ')))).trim()
            const hostChoice = resolveHostMenuChoice(choice)
            if (!hostChoice) throw new Error('Choose 1, 2, or 3 and restart the bot.')
            if (hostChoice === 'pair') {
                terminalPairingNumber = normalizeWhatsAppNumber(await question(chalk.bgBlack(chalk.greenBright('Enter your WhatsApp number now. Include the country code; spaces and + are accepted.\nExample: +254 712 345 678\nNumber: '))))
                if (!terminalPairingNumber) {
                    const error = new Error('Invalid phone number. Restart and enter a complete international number, for example 254712345678.')
                    error.code = 'NO_SESSION_CONFIGURED'
                    throw error
                }
            } else if (hostChoice === 'qr') {
                terminalQrMode = true
            } else if (hostChoice === 'web') {
                pairingWebEnabled = true
                hostWebPairingMode = null
                hostPairingRuntime.mode = null
            } else {
                const pasted = await question(chalk.bgBlack(chalk.greenBright('Paste SESSION_BUNDLE (or SESSION_ID) and press Enter:\n')))
                if (!String(pasted || '').trim()) {
                    const error = new Error('No session bundle was pasted. Choose a direct host method or add SESSION_BUNDLE to the environment.')
                    error.code = 'NO_SESSION_CONFIGURED'
                    throw error
                }
                sessionBundle = String(pasted).trim()
                restoreSessionBundle(sessionBundle, authDir)
                ;({ state, saveCreds } = await useMultiFileAuthState(authDir))
            }
        }
        if (pairingWebEnabled) await startHostPairingWebServer()
        if (!state.creds.registered && !terminalPairingNumber && !terminalQrMode && !pairingWebEnabled) {
            const error = new Error('No usable WhatsApp session. Choose option 3 for the host pairing website, option 2 for direct code, or provide SESSION_BUNDLE.')
            error.code = 'NO_SESSION_CONFIGURED'
            throw error
        }
        const msgRetryCounterCache = new NodeCache({ stdTTL: 300, checkperiod: 60, useClones: false, maxKeys: 1000 })

        const whatsappWebVersion = await resolveWhatsAppWebVersion()
        // WhatsApp validates the companion platform strictly during phone-code
        // pairing. Use Baileys' canonical Ubuntu/Chrome tuple for a new
        // unregistered socket; the custom Android phone-class identity is kept
        // for already-linked sessions because it enables View Once fanout.
        const whatsappBrowser = state.creds.registered
            ? ['Chrome', 'Android', '15']
            : (typeof Browsers.ubuntu === 'function' ? Browsers.ubuntu('Chrome') : ['Ubuntu', 'Chrome', '22.04.4'])
        const XeonBotInc = makeWASocket({
            // Baileys rc14's bundled revision can become stale between releases.
            // WhatsApp rejects stale Web revisions with status 405, so use the
            // live revision and retain a bundled fallback for offline startup.
            version: whatsappWebVersion,
            logger: pino({ level: 'silent' }),
            printQRInTerminal: false,
            // WhatsApp now withholds View Once fanout from Web/Desktop-class
            // linked devices. Use the Android companion identity so fresh
            // View Once image, video, and audio messages are delivered with
            // their media key and can be downloaded by .vv/.vv2.
            browser: whatsappBrowser,
            auth: {
                creds: state.creds,
                keys: makeCacheableSignalKeyStore(state.keys, pino({ level: "fatal" }).child({ level: "fatal" })),
            },
            markOnlineOnConnect: true,
            // Keep outgoing messages flowing through messages.upsert so the
            // retry callback can return their original plaintext to WhatsApp.
            emitOwnEvents: true,
            generateHighQualityLinkPreview: process.env.WA_HIGH_QUALITY_LINK_PREVIEW === 'true',
            syncFullHistory: false,
            getMessage: async (key) => {
                let jid = jidNormalizedUser(key.remoteJid)
                // Never give Baileys the original payload for a message that
                // WhatsApp has revoked; doing so can make an old bot text be
                // retried and appear again after it was deleted.
                if (wasDeletedMessage(jid, key.id)) return undefined
                let msg = await store.loadMessage(jid, key.id)
                return msg?.message || undefined
            },
            msgRetryCounterCache,
            defaultQueryTimeoutMs: 60000,
            connectTimeoutMs: 60000,
            keepAliveIntervalMs: Number(process.env.WA_KEEPALIVE_MS || 10000),
        })
        activeSocket = XeonBotInc
        // Allow media commands to recover the complete original quoted
        // message when WhatsApp sends only a partial view-once payload.
        XeonBotInc.loadMessage = async (jid, id) => store.loadMessage(jid, id)
        armRegisteredSessionWatchdog(XeonBotInc)

        // WhatsApp can leave replies to the linked bot account's own chat
        // showing "Waiting for this message" when the retry callback cannot
        // find the original self-chat message. Normalize self-chat JIDs,
        // remove the unsafe optional quote, and persist the returned outgoing
        // message as a final guarantee even if emitOwnEvents is delayed.
        const rawSendMessage = XeonBotInc.sendMessage.bind(XeonBotInc)
        XeonBotInc.sendMessage = async (jid, content, options = {}) => {
            const prepared = selfChatSendOptions(XeonBotInc, jid, options)
            const send = async () => {
                const sent = await rawSendMessage(prepared.jid, content, prepared.options)
                persistMessage(store, sent, settings.maxStoreMessages)
                return sent
            }
            if (!isSelfChat(XeonBotInc, jid)) return send()
            const warmupDelay = Math.max(250, selfChatWarmupUntil - Date.now())
            return enqueueSelfChatSend(prepared.jid, send, warmupDelay)
        }

        // Persist every pairing and key update. Keep the listener guarded so a
        // storage failure is visible without becoming an unhandled rejection
        // that can restart the bot after an otherwise successful pairing.
        XeonBotInc.ev.on('creds.update', async (update) => {
            authPersistChain = authPersistChain.then(async () => {
                await saveCreds(update)
                if (durableAuthStore.enabled) durableAuthStore.scheduleSync().catch(error => console.error(`[auth-store] Sync failed: ${error.message || error}`))
            }).catch(error => console.error(`[auth] Could not persist WhatsApp session: ${error.message || error}`))
        })

    store.bind(XeonBotInc.ev)

    // Message handling
    XeonBotInc.ev.on('messages.upsert', async chatUpdate => {
        try {
            const messages = Array.isArray(chatUpdate?.messages) ? chatUpdate.messages : []
            // Do not process encrypted updates from an old socket while a
            // reconnect is being handed off. A current socket may emit a
            // command in the small interval between `connection: open` and
            // the lifecycle banner, so the open event is also accepted as
            // ready even before the banner flag is set.
            if (activeSocket !== XeonBotInc) return
            if (!XeonBotInc.__connectionOpened && hostPairingRuntime.connection !== 'open') return
            const accountJid = jidNormalizedUser(XeonBotInc.user?.id || '')
            for (const message of messages) {
                if (String(message?.key?.remoteJid || '').endsWith('@newsletter')) {
                    void channelAutomation.handleMessage(XeonBotInc, message, accountJid, chatUpdate.type)
                        .catch(error => console.error('[channel-auto] Channel post reaction failed:', error.message || error))
                }
            }
            for (const mek of messages) {
                if (!mek) continue
                if (String(mek.key?.remoteJid || '').endsWith('@newsletter')) continue
                // Status notifications can arrive as key-only messages in
                // Baileys. They must be routed before the normal message
                // payload guard, otherwise auto-view/auto-react never sees
                // them.
                if (mek.key?.remoteJid === 'status@broadcast') {
                    await handleStatus(XeonBotInc, { ...chatUpdate, messages: [mek] })
                    continue
                }
                if (!mek.message) {
                    const stubs = Array.isArray(mek.messageStubParameters) ? mek.messageStubParameters : []
                    if (mek.key?.isViewOnce || stubs.some(value => /view_once_unavailable/i.test(String(value)))) {
                        console.warn(`[viewonce] WhatsApp did not fan out View Once media for ${mek.key?.id || 'unknown'}; the linked device received only a stub.`)
                        if (mek.key?.remoteJid && mek.key.remoteJid !== 'status@broadcast') {
                            await XeonBotInc.sendMessage(mek.key.remoteJid, {
                                text: '❌ WhatsApp did not deliver this View Once media to the bot. Re-pair this bot as an Android companion, then ask the sender to send a fresh View Once message.'
                            }).catch(error => console.error('[viewonce] unavailable notice failed:', error.message || error))
                        }
                    }
                    continue
                }
                // Cache the decrypted media while WhatsApp still provides its
                // locator; a later quoted command may contain only a partial
                // View Once payload without url/directPath.
                void cacheViewOnceMedia(XeonBotInc, mek)
                const protocol = mek.message.protocolMessage
                if (protocol?.type === 0 && protocol.key?.id) {
                    rememberDeletedMessage(protocol.key.remoteJid || mek.key?.remoteJid, protocol.key.id)
                }
                mek.message = (Object.keys(mek.message)[0] === 'ephemeralMessage') ? mek.message.ephemeralMessage.message : mek.message
                // Private/public/group/DM access is enforced by main.js through
                // the persisted mode and linked owner/sudo identity. Do not
                // filter by message-ID prefix here: BAE5 IDs are valid for
                // outgoing/self-chat messages, including owner commands.

                try {
                    await handleMessages(XeonBotInc, { ...chatUpdate, messages: [mek] }, true)
                } catch (err) {
                    if (isSignalDecryptError(err)) {
                        logDecryptWarningOnce(mek.key?.id, err)
                        scheduleSignalSessionRecovery(err)
                        continue
                    }
                    console.error("Error in handleMessages:", err)
                    // Only try to send error message if we have a valid chatId
                    if (mek.key && mek.key.remoteJid) {
                        await XeonBotInc.sendMessage(mek.key.remoteJid, {
                        text: '❌ An error occurred while processing your message.',
                        contextInfo: {
                            forwardingScore: 1,
                            isForwarded: true,
                            forwardedNewsletterMessageInfo: {
                                newsletterJid: '120363404186001130@newsletter',
                                newsletterName: 'LEE TECHBot MD',
                                serverMessageId: -1
                            }
                        }
                        }).catch(console.error);
                    }
                }
            }
        } catch (err) {
            if (isSignalDecryptError(err)) {
                logDecryptWarningOnce(chatUpdate?.messages?.[0]?.key?.id, err)
                scheduleSignalSessionRecovery(err)
                return
            }
            console.error("Error in messages.upsert:", err)
        }
    })

    // Add these event handlers for better functionality
    XeonBotInc.decodeJid = (jid) => {
        if (!jid) return jid
        if (/:\d+@/gi.test(jid)) {
            let decode = jidDecode(jid) || {}
            return decode.user && decode.server && decode.user + '@' + decode.server || jid
        } else return jid
    }

    XeonBotInc.ev.on('contacts.update', update => {
        for (let contact of update) {
            let id = XeonBotInc.decodeJid(contact.id)
            if (store && store.contacts) store.contacts[id] = { id, name: contact.notify }
        }
    })

    XeonBotInc.getName = (jid, withoutContact = false) => {
        id = XeonBotInc.decodeJid(jid)
        withoutContact = XeonBotInc.withoutContact || withoutContact
        let v
        if (id.endsWith("@g.us")) return new Promise(async (resolve) => {
            v = store.contacts[id] || {}
            if (!(v.name || v.subject)) v = XeonBotInc.groupMetadata(id) || {}
            resolve(v.name || v.subject || PhoneNumber('+' + id.replace('@s.whatsapp.net', '')).getNumber('international'))
        })
        else v = id === '0@s.whatsapp.net' ? {
            id,
            name: 'WhatsApp'
        } : id === XeonBotInc.decodeJid(XeonBotInc.user.id) ?
            XeonBotInc.user :
            (store.contacts[id] || {})
        return (withoutContact ? '' : v.name) || v.subject || v.verifiedName || PhoneNumber('+' + jid.replace('@s.whatsapp.net', '')).getNumber('international')
    }

    XeonBotInc.public = true

    XeonBotInc.serializeM = (m) => smsg(XeonBotInc, m, store)

    let terminalPairingRequested = false
    let lastTerminalQr = ''
    const requestTerminalPairingCode = async () => {
        if (terminalPairingStopped || !terminalPairingNumber || terminalPairingRequested || state.creds.registered) return
        terminalPairingRequested = true
        try {
            for (let attempt = 1; attempt <= 3; attempt += 1) {
                try {
                    if (activeSocket !== XeonBotInc) return
                    const code = await XeonBotInc.requestPairingCode(terminalPairingNumber)
                    console.log(chalk.green(`Your terminal pairing code: ${String(code).match(/.{1,4}/g)?.join('-') || code}`))
                    console.log(chalk.yellow('Open WhatsApp → Linked devices → Link a device → Link with phone number instead, then enter the code.'))
                    return
                } catch (error) {
                    if (attempt === 3) throw error
                    await delay(2500)
                }
            }
        } catch (error) {
            terminalPairingRequested = false
            console.error(chalk.red(`Terminal pairing code unavailable: ${error.message || error}`))
        }
    }

    // Connection handling
    XeonBotInc.ev.on('connection.update', async (s) => {
        const { connection, lastDisconnect, qr } = s

        // A previous socket can emit delayed events during an update or
        // reconnect handoff. Never let those events print a second banner or
        // start another lifecycle action.
        if (activeSocket !== XeonBotInc) return
        
        if (connection) hostPairingRuntime.connection = connection
        hostPairingRuntime.connected = connection === 'open'
        hostPairingRuntime.registered = Boolean(XeonBotInc.authState?.creds?.registered)
        if (qr) {
            hostPairingRuntime.qr = qr
            hostPairingRuntime.ready = true
            hostPairingRuntime.error = ''
        }
        if (connection === 'open') {
            hostPairingRuntime.registered = true
            hostPairingRuntime.phone = pairedPhoneFromJid(XeonBotInc.user?.id || XeonBotInc.authState?.creds?.me?.id || '') || hostPairingRuntime.phone
            hostPairingRuntime.qr = ''
            hostPairingRuntime.ready = false
            hostPairingRuntime.error = ''
            hostWebPairing401Retries = 0
            if (pairingWebWindowTimer) {
                clearTimeout(pairingWebWindowTimer)
                pairingWebWindowTimer = null
            }
        } else if (connection === 'close') {
            hostPairingRuntime.connected = false
            hostPairingRuntime.ready = false
            hostPairingRuntime.qr = ''
        }

        if (connection === 'connecting') {
            if (XeonBotInc.__connectingLogged) return
            XeonBotInc.__connectingLogged = true
            console.log(chalk.yellow('🔄 Connecting to WhatsApp...'))
        }

        // Baileys emits a QR value while the unauthenticated socket is ready
        // for linking. Pairing-code requests must be made here: requesting
        // before this event can close the socket with a 401, while waiting for
        // `open` is too late because `open` happens only after linking.
        if (qr && terminalPairingNumber) {
            await requestTerminalPairingCode()
        }
        if (qr && terminalQrMode && qr !== lastTerminalQr) {
            lastTerminalQr = qr
            console.log(chalk.green('\nScan this QR from WhatsApp → Linked devices → Link a device. The QR refreshes automatically if it expires.'))
            try {
                console.log(await renderTerminalQr(qr))
            } catch (error) {
                console.error(chalk.red(`Could not render the host QR code: ${error.message || error}`))
            }
        }
        
        if (connection === "open") {
            if (XeonBotInc.__connectionOpened) return
            XeonBotInc.__connectionOpened = true
            clearRegisteredSessionWatchdog()
            registeredSessionWatchdogAttempts = 0
            // WhatsApp may report the WebSocket open before the own PN/LID
            // Signal sessions are usable. Delay only self-chat sends so the
            // first post-restart owner reply is not rendered as a retry
            // placeholder; groups and ordinary DMs remain immediate.
            selfChatWarmupUntil = Date.now() + 1500
            signalRecoveryScheduled = false
            signalDecryptFailures.length = 0
            if (reconnectTimer) {
                clearTimeout(reconnectTimer)
                reconnectTimer = null
            }
            reconnectAttempts = 0
            streamRestartAttempts = 0
            ackStreamAttempts = 0
            attachAdvertScheduler(XeonBotInc)
            attachGroupStatusScheduler(XeonBotInc)
            attachGreetingScheduler(XeonBotInc)
            console.log(chalk.magenta(` `))
            console.log(chalk.yellow(`🌿Connected to => ` + JSON.stringify(XeonBotInc.user, null, 2)))
            void channelAutomation.followChannels(XeonBotInc, jidNormalizedUser(XeonBotInc.user?.id || ''))
                .catch(error => console.error('[channel-auto] Channel follow setup failed:', error.message || error))

            const wasPreviouslyLinked = hasAnnouncedConnection
            if (!hasAnnouncedConnection) {
                hasAnnouncedConnection = true
                try {
                    const botNumber = XeonBotInc.user.id.split(':')[0] + '@s.whatsapp.net';
                    const authStatus = durableAuthStore.status?.() || {};
                    const pairedNumber = pairedPhoneFromJid(XeonBotInc.user?.id || '') || hostPairingRuntime.phone || '';
                    const pairedNumberLabel = pairedNumber ? `+${pairedNumber}` : 'available on host pairing page';
                    const sessionLabel = authStatus.enabled
                        ? 'PostgreSQL backup enabled'
                        : authStatus.localPersistent
                            ? 'Panel local storage'
                            : authStatus.localWritable
                                ? 'Local storage'
                                : 'Storage unavailable';
                    await XeonBotInc.sendMessage(botNumber, {
                        text: `✅ *LEE TECH DEVICE LINKED*\n\n` +
                            `┃ Device: *WhatsApp linked successfully*\n` +
                            `┃ Status: *Online and ready*\n` +
                            `┃ WhatsApp: *${pairedNumberLabel}*\n` +
                            `┃ Time: ${new Date().toLocaleString()}\n` +
                            `┃ Version: *${settings.version}*\n` +
                            `┃ Session: *${sessionLabel}*\n` +
                            `┃ Backup: *${authStatus.enabled ? (authStatus.lastSyncAt ? 'Saved' : 'Starting') : authStatus.localPersistent ? 'Panel volume' : 'Not configured'}*\n\n` +
                            `Use *.menu* for commands and *.ping* to check response speed.`,
                    });
                    fs.mkdirSync(path.dirname(connectionNoticePath), { recursive: true })
                    fs.writeFileSync(connectionNoticePath, JSON.stringify({ sent: true, sentAt: new Date().toISOString() }))
                    deploymentNoticeState.lastNotifiedRevision = deploymentRevision
                    deploymentNoticeState.lastNotifiedAt = new Date().toISOString()
                    saveDeploymentNoticeState()
                } catch (error) {
                    console.error('Error sending initial connection message:', error.message)
                }
            } else if (reconnectNoticePending) {
                reconnectNoticePending = false;
                lastReconnectNoticeAt = Date.now();
                const botNumber = XeonBotInc.user.id.split(':')[0] + '@s.whatsapp.net';
                const commandPrefix = activePrefix(global.prefix);
                const displayedPrefix = global.prefix === 'none' ? 'none (use .)' : commandPrefix;
                const downtimeMs = temporaryDisconnectStartedAt ? Math.max(0, Date.now() - temporaryDisconnectStartedAt) : 0;
                const downtime = downtimeMs >= 60000
                    ? `${Math.floor(downtimeMs / 60000)}m ${Math.floor((downtimeMs % 60000) / 1000)}s`
                    : `${Math.max(1, Math.floor(downtimeMs / 1000))}s`;
                const reconnectText = `🟢 *LEE TECH BOT RECONNECTED*\n\n` +
                    `┃ Connection: *Recovered after temporary disconnect*\n` +
                    `┃ Downtime: *${downtime}*\n` +
                    `┃ Status: *Online and ready*\n` +
                    `Prefix: *${displayedPrefix}*\n` +
                    `Cause: *${lastDisconnectSummary || 'temporary WhatsApp connection reset'}*\n\n` +
                    `The saved session was preserved and the bot is ready again.`;
                const reconnectPayload = {
                    text: reconnectText,
                    footer: `LEE TECH BOT • ${settings.version}`,
                    buttons: menuShortcutButtons(global.prefix),
                    headerType: 1,
                };
                void (async () => {
                    let sent = false;
                    try {
                        await XeonBotInc.sendMessage(botNumber, reconnectPayload);
                        sent = true;
                    } catch (error) {
                        console.warn('Reconnect buttons unavailable; sending plain-text notice:', error.message || error);
                        try {
                            await XeonBotInc.sendMessage(botNumber, { text: reconnectText });
                            sent = true;
                        } catch (fallbackError) {
                            console.error('Error sending reconnect notice:', fallbackError.message || fallbackError);
                        }
                    }
                    if (sent) {
                        try {
                            fs.mkdirSync(path.dirname(connectionNoticePath), { recursive: true })
                            fs.writeFileSync(connectionNoticePath, JSON.stringify({
                                ...connectionNoticeState,
                                sent: true,
                                lastReconnectNoticeAt,
                            }))
                        } catch (error) {
                            console.warn('Could not persist reconnect notice state:', error.message || error);
                        }
                        temporaryDisconnectStartedAt = 0;
                    }
                })();
            }

            if (pendingRestartNotice?.targetJid) {
                const notice = pendingRestartNotice
                try {
                    await XeonBotInc.sendMessage(notice.targetJid, {
                        text: `✅ *Bot updated and restarted successfully*\nVersion: *${notice.version || settings.version}*\nRevision: *${notice.revision || 'archive'}*\nStatus: Online and ready.`
                    })
                    rmSync(pendingRestartNoticePath, { force: true })
                    pendingRestartNotice = {}
                    deploymentNoticeState.lastNotifiedRevision = deploymentRevision
                    deploymentNoticeState.lastNotifiedAt = new Date().toISOString()
                    saveDeploymentNoticeState()
                } catch (error) {
                    console.error('Error sending post-restart update notice:', error.message || error)
                }
            } else if (wasPreviouslyLinked && deploymentRevision && deploymentNoticeState.lastNotifiedRevision !== deploymentRevision) {
                try {
                    await XeonBotInc.sendMessage(XeonBotInc.user.id.split(':')[0] + '@s.whatsapp.net', {
                        text: `✅ *LEE TECH BOT UPDATED*\n\n` +
                            `┃ Revision: *${deploymentRevision.slice(0, 12)}*\n` +
                            `┃ Status: *Online and ready*\n` +
                            `┃ Device link: *Preserved*\n` +
                            `┃ Time: ${new Date().toLocaleString()}\n\n` +
                            `The latest deployment is active and the saved WhatsApp session is still connected.`
                    })
                    deploymentNoticeState.lastNotifiedRevision = deploymentRevision
                    deploymentNoticeState.lastNotifiedAt = new Date().toISOString()
                    saveDeploymentNoticeState()
                } catch (error) {
                    console.error('Error sending automatic deployment update notice:', error.message || error)
                }
            }

            await delay(1999)
            console.log(chalk.yellow(`\n\n                  ${chalk.bold.blue(`[ ${global.botname || 'LEE TECH BOT'} ]`)}\n\n`))
            console.log(chalk.cyan(`< ================================================== >`))
            console.log(chalk.magenta(`\n${global.themeemoji || '•'} YT CHANNEL: Network Server`))
            console.log(chalk.magenta(`${global.themeemoji || '•'} GITHUB: networkserver06-commits`))
            console.log(chalk.magenta(`${global.themeemoji || '•'} WA NUMBER: ${owner}`))
            console.log(chalk.magenta(`${global.themeemoji || '•'} CREDIT: LEE TECH`))
            console.log(chalk.green(`${global.themeemoji || '•'} 🤖 Bot Connected Successfully! ✅`))
            console.log(chalk.blue(`Bot Version: ${settings.version}`))
        }
        
        if (connection === 'close') {
            if (activeSocket !== XeonBotInc) {
                console.log(chalk.yellow('Ignoring close event from a stale WhatsApp socket.'))
                return
            }
            const wasConnected = Boolean(XeonBotInc.__connectionOpened)
            XeonBotInc.__connectionOpened = false
            detachAdvertScheduler(XeonBotInc)
            detachGroupStatusScheduler(XeonBotInc)
            detachGreetingScheduler(XeonBotInc)
            clearRegisteredSessionWatchdog()
            activeSocket = null
            if (global.__updateRestarting) {
                console.log(chalk.yellow('Update restart requested; suppressing reconnect for the closing socket.'))
                return
            }
            const statusCode = lastDisconnect?.error?.output?.statusCode
            const disconnectText = String(lastDisconnect?.error?.message || lastDisconnect?.error || '')
            const needsFreshPairing = statusCode === DisconnectReason.loggedOut || statusCode === 401
            lastDisconnectSummary = statusCode ? `WhatsApp status ${statusCode}` : 'temporary WhatsApp connection reset'
            const reconnectNoticeDue = Date.now() - lastReconnectNoticeAt >= reconnectNoticeCooldownMs
            if (wasConnected && XeonBotInc.authState?.creds?.registered && !needsFreshPairing && reconnectNoticeDue) {
                temporaryDisconnectStartedAt = Date.now()
                reconnectNoticePending = true
                console.warn(chalk.yellow(`WhatsApp temporarily disconnected (${lastDisconnectSummary}); preserving the saved session and reconnecting automatically.`))
            }
            hostPairingRuntime.connection = 'close'
            hostPairingRuntime.connected = false
            hostPairingRuntime.ready = false
            hostPairingRuntime.qr = ''
            hostPairingRuntime.registered = Boolean(XeonBotInc.authState?.creds?.registered)
            const hostWebPairingPending = Boolean(pairingWebEnabled && hostWebPairingMode && !XeonBotInc.authState?.creds?.registered)
            const terminalPairingPending = Boolean((terminalPairingNumber || terminalQrMode) && !XeonBotInc.authState?.creds?.registered) || hostWebPairingPending
            const shouldReconnect = !needsFreshPairing && !global.__updateRestarting && !hostPairingRuntime.expired
            const isStreamConflict = statusCode === 440 || /stream errored.*conflict|conflict.*stream errored/i.test(disconnectText)
            const isRestartRequired = statusCode === DisconnectReason.restartRequired || /stream errored.*restart required|restart required/i.test(disconnectText)
            const isAckStreamError = /stream errored.*\back\b|\back\b.*stream errored/i.test(disconnectText)

            if (isStreamConflict) {
                global.__conflictRestarting = true
                console.error(chalk.red('WhatsApp stream conflict detected. Another bot instance is using this auth folder; reconnecting is paused to avoid a loop. Stop the other instance, then restart this bot.'))
                try {
                    if (XeonBotInc?.ws && typeof XeonBotInc.ws.close === 'function') XeonBotInc.ws.close()
                } catch (_) {}
                return
            }

            if (isRestartRequired) {
                streamRestartAttempts += 1
                reconnectAttempts = 0
                const restartDelay = Math.min(120000, 15000 * (2 ** Math.min(streamRestartAttempts - 1, 3)))
                console.log(chalk.yellow(`WhatsApp requested a normal stream restart (515). Reconnecting in ${Math.ceil(restartDelay / 1000)}s (attempt ${streamRestartAttempts})...`))
                if (!reconnectTimer) {
                    reconnectTimer = setTimeout(async () => {
                        reconnectTimer = null
                        if (global.__updateRestarting || activeSocket) return
                        await startXeonBotInc()
                    }, restartDelay)
                }
                return
            }

            if (isAckStreamError) {
                ackStreamAttempts += 1
                reconnectAttempts = 0
                const ackDelay = Math.min(90000, 10000 * (2 ** Math.min(ackStreamAttempts - 1, 3)))
                console.warn(chalk.yellow(`WhatsApp ACK stream reset; preserving the paired session and reconnecting in ${Math.ceil(ackDelay / 1000)}s (attempt ${ackStreamAttempts}).`))
                if (!reconnectTimer) {
                    reconnectTimer = setTimeout(async () => {
                        reconnectTimer = null
                        if (global.__updateRestarting || activeSocket) return
                        await startXeonBotInc()
                    }, ackDelay)
                }
                return
            }
            
            console.log(chalk.red(`Connection closed due to ${lastDisconnect?.error} (status ${statusCode || 'unknown'}), reconnecting ${shouldReconnect}`))
            
            if ((statusCode === DisconnectReason.loggedOut || statusCode === 401) && !terminalPairingPending) {
                if (statusCode === DisconnectReason.loggedOut && durableAuthStore.enabled) await durableAuthStore.clear()
                try {
                    rmSync(authDir, { recursive: true, force: true })
                    console.log(chalk.yellow(`Rejected WhatsApp auth cleared from ${authDir}.`))
                } catch (error) {
                    console.error('Error deleting session:', error)
                }
                if (autoPairAfterLogout && !hostPairingRuntime.expired && !global.__updateRestarting) {
                    pairingWebEnabled = true
                    hostWebPairingMode = null
                    terminalPairingNumber = ''
                    terminalQrMode = false
                    terminalPairingStopped = false
                    hostWebPairingCodeInFlight = false
                    hostPairing401Retries = 0
                    hostPairingRuntime.mode = null
                    hostPairingRuntime.connection = 'starting'
                    hostPairingRuntime.ready = false
                    hostPairingRuntime.connected = false
                    hostPairingRuntime.registered = false
                    hostPairingRuntime.phone = ''
                    hostPairingRuntime.qr = ''
                    hostPairingRuntime.error = 'The saved WhatsApp session was rejected. Choose QR or phone-code pairing on the host page; no process restart is needed.'
                    try {
                        await startHostPairingWebServer()
                    } catch (error) {
                        hostPairingRuntime.error = 'The saved session was cleared, but the pairing page could not bind. Check SERVER_PORT/PORT and host logs.'
                        console.error('[pairing-web] Could not start the automatic re-pair page:', error.message || error)
                        return
                    }
                    console.log(chalk.yellow('[pairing-web] Saved session was rejected; opening a fresh pairing selection without restarting the bot process.'))
                    if (!reconnectTimer) {
                        reconnectTimer = setTimeout(async () => {
                            reconnectTimer = null
                            if (global.__updateRestarting || activeSocket) return
                            await startXeonBotInc()
                        }, 1000)
                    }
                    return
                }
                hostPairingRuntime.error = 'The saved WhatsApp session was rejected. Choose a direct pairing method from the host menu or enable PAIRING_WEB_ENABLED=auto; no manual process restart is required if auto mode is enabled.'
                console.log(chalk.red(hostPairingRuntime.error))
            }

            if (terminalPairingPending && !global.__updateRestarting) {
                if (statusCode === DisconnectReason.loggedOut || statusCode === 401) {
                    if (hostWebPairingPending) {
                        try { rmSync(authDir, { recursive: true, force: true }) } catch (error) {
                            console.error('[pairing-web] Could not clear incomplete unregistered auth files:', error.message || error)
                        }
                        if (hostWebPairing401Retries < 2 && pairingWebEnabled) {
                            hostWebPairing401Retries += 1
                            const retry = hostWebPairing401Retries
                            const retryDelayMs = retry * 3000
                            hostPairingRuntime.error = `WhatsApp returned 401. Retrying the host connection automatically (${retry}/2) in ${Math.ceil(retryDelayMs / 1000)} seconds…`
                            console.warn(chalk.yellow(`[pairing-web] WhatsApp returned 401; retrying automatically (${retry}/2).`))
                            if (!reconnectTimer) {
                                reconnectTimer = setTimeout(async () => {
                                    reconnectTimer = null
                                    if (global.__updateRestarting || activeSocket || !pairingWebEnabled) return
                                    await startXeonBotInc()
                                }, retryDelayMs)
                            }
                            return
                        }
                        hostPairingRuntime.error = 'WhatsApp refused the connection with 401 after three attempts. Check host outbound WebSocket access and your linked-device state, then tap Start a new pairing or choose a method below to retry without restarting the bot.'
                        console.error(chalk.red('WhatsApp returned 401 on three host-page attempts. The pairing website/port is not the cause; check host outbound WhatsApp WebSocket access and account linking state.'))
                        return
                    }
                    terminalPairingStopped = true
                    if (reconnectTimer) {
                        clearTimeout(reconnectTimer)
                        reconnectTimer = null
                    }
                    const method = terminalQrMode ? 'host QR linking' : 'host phone-number linking'
                    console.error(chalk.red(`WhatsApp rejected ${method} with status 401. No session was saved. Try the other direct-host method or use the pairing website.`))
                    return
                }
                reconnectAttempts += 1
                const pairingReconnectDelay = Math.min(120000, 5000 * (2 ** Math.min(reconnectAttempts - 1, 4)))
                const pairingFlow = hostWebPairingPending ? 'Web pairing socket closed before linking' : 'Terminal pairing socket closed before linking'
                console.log(chalk.yellow(`${pairingFlow}; preserving the pairing page and reconnecting in ${Math.ceil(pairingReconnectDelay / 1000)}s (attempt ${reconnectAttempts})...`))
                if (!reconnectTimer) {
                    reconnectTimer = setTimeout(async () => {
                        reconnectTimer = null
                        if (global.__updateRestarting || activeSocket) return
                        await startXeonBotInc()
                    }, pairingReconnectDelay)
                }
                return
            }
            
            if (shouldReconnect) {
                if (reconnectTimer) return
                reconnectAttempts += 1
                const backoffMs = Math.min(60000, 5000 * (2 ** Math.min(reconnectAttempts - 1, 4)))
                console.log(chalk.yellow(`Reconnecting in ${Math.ceil(backoffMs / 1000)}s (attempt ${reconnectAttempts})...`))
                reconnectTimer = setTimeout(async () => {
                    reconnectTimer = null
                    if (global.__updateRestarting || activeSocket) return
                    await startXeonBotInc()
                }, backoffMs)
            }
        }
    })

    // Track recently-notified callers to avoid spamming messages
    const antiCallNotified = new Set();

    // Anticall handler: block callers when enabled
    XeonBotInc.ev.on('call', async (calls) => {
        try {
            const { readState: readAnticallState } = require('./commands/anticall');
            const state = readAnticallState();
            if (!state.enabled) return;
            for (const call of calls) {
                const callerJid = call.from || call.peerJid || call.chatId;
                if (!callerJid) continue;
                try {
                    // First: attempt to reject the call if supported
                    try {
                        if (typeof XeonBotInc.rejectCall === 'function' && call.id) {
                            await XeonBotInc.rejectCall(call.id, callerJid);
                        } else if (typeof XeonBotInc.sendCallOfferAck === 'function' && call.id) {
                            await XeonBotInc.sendCallOfferAck(call.id, callerJid, 'reject');
                        }
                    } catch {}

                    // Notify the caller only once within a short window
                    if (!antiCallNotified.has(callerJid)) {
                        antiCallNotified.add(callerJid);
                        setTimeout(() => antiCallNotified.delete(callerJid), 60000);
                        await XeonBotInc.sendMessage(callerJid, { text: '📵 Anticall is enabled. Your call was rejected and you will be blocked.' });
                    }
                } catch {}
                // Then: block after a short delay to ensure rejection and message are processed
                setTimeout(async () => {
                    try { await XeonBotInc.updateBlockStatus(callerJid, 'block'); } catch {}
                }, 800);
            }
        } catch (e) {
            // ignore
        }
    });

    XeonBotInc.ev.on('group-participants.update', (update) => {
        void runSafely('group-participants.update', () => handleGroupParticipantUpdate(XeonBotInc, update));
    });

    XeonBotInc.ev.on('status.update', (status) => {
        void runSafely('status.update', () => handleStatus(XeonBotInc, status));
    });

    XeonBotInc.ev.on('messages.reaction', (status) => {
        void runSafely('messages.reaction', () => handleStatus(XeonBotInc, status));
    });

    socketStartInFlight = false
    return XeonBotInc
    } catch (error) {
        socketStartInFlight = false
        activeSocket = null
        if (error?.pairingWebPortConflict) {
            hostPairingRuntime.error = error.message
            console.error(`[pairing-web] ${error.message} The bot will not retry this deterministic bind error in a loop.`)
            return
        }
        if (error?.code === 'NO_SESSION_CONFIGURED' || error?.code === 'SESSION_INPUT_CLOSED' || error?.code === 'ERR_USE_AFTER_CLOSE' || error?.code === 'PAIRING_WEB_CONFIG_INVALID' || error?.code === 'AUTH_STORE_CONFIG_INVALID') {
            console.error(error.message)
            process.exit(1)
        }
        console.error('Error in startXeonBotInc:', error)
        await delay(Math.min(30000, 5000 * Math.max(1, reconnectAttempts)))
        if (!activeSocket && !reconnectTimer && !global.__updateRestarting && !global.__shutdownRequested) startXeonBotInc()
    }
}


// Start the bot with error handling
process.once('SIGTERM', () => { void gracefulShutdown('SIGTERM') })
process.once('SIGINT', () => { void gracefulShutdown('SIGINT') })
startXeonBotInc().catch(error => {
    console.error('Fatal error:', error)
    process.exit(1)
})
process.on('uncaughtException', (err) => {
    console.error('Uncaught Exception:', err)
    if (isSignalDecryptError(err)) scheduleSignalSessionRecovery(err)
})

process.on('unhandledRejection', (err) => {
    console.error('Unhandled Rejection:', err)
    if (isSignalDecryptError(err)) scheduleSignalSessionRecovery(err)
})

let file = require.resolve(__filename)
fs.watchFile(file, () => {
    fs.unwatchFile(file)
    console.log(chalk.redBright(`Update ${__filename}`))
    delete require.cache[file]
    require(file)
})
