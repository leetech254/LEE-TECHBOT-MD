'use strict'

const { downloadContentFromMessage, downloadMediaMessage } = require('@whiskeysockets/baileys')

const VIEW_ONCE_CACHE_TTL_MS = 10 * 60 * 1000
const VIEW_ONCE_CACHE_MAX = 40
const VIEW_ONCE_CACHE_MAX_BYTES = 32 * 1024 * 1024
const viewOnceCache = new Map()

function unwrapMessage(content) {
  let current = content || null
  for (let depth = 0; depth < 6 && current; depth += 1) {
    const nested = current.ephemeralMessage?.message
      || current.viewOnceMessage?.message
      || current.viewOnceMessageV2?.message
      || current.viewOnceMessageV2Extension?.message
    if (!nested || nested === current) break
    current = nested
  }
  return current
}

function commandContextInfo(message) {
  const direct = unwrapMessage(message?.message)
  return direct?.extendedTextMessage?.contextInfo
    || direct?.imageMessage?.contextInfo
    || direct?.videoMessage?.contextInfo
    || direct?.audioMessage?.contextInfo
    || null
}

function getQuotedViewOnceMessage(message) {
  const contextInfo = commandContextInfo(message)
  const quoted = contextInfo?.quotedMessage
  if (!quoted) return null
  return { key: {
    remoteJid: contextInfo.remoteJid || message?.key?.remoteJid,
    id: contextInfo.stanzaId,
    participant: contextInfo.participant,
    fromMe: contextInfo.fromMe
  }, message: quoted }
}

function extractViewOnceMedia(message) {
  const original = message?.message || null
  let content = unwrapMessage(original)
  if (!content) return null

  const wrapped = original?.ephemeralMessage?.message
    || original?.viewOnceMessage?.message
    || original?.viewOnceMessageV2?.message
    || original?.viewOnceMessageV2Extension?.message

  for (let depth = 0; depth < 6 && content; depth += 1) {
    if (content.imageMessage && (wrapped || content.imageMessage.viewOnce === true)) return { type: 'image', message: content.imageMessage }
    if (content.videoMessage && (wrapped || content.videoMessage.viewOnce === true)) return { type: 'video', message: content.videoMessage }
    if (content.audioMessage && (wrapped || content.audioMessage.viewOnce === true)) return { type: 'audio', message: content.audioMessage }
    const nested = content.ephemeralMessage?.message
      || content.viewOnceMessage?.message
      || content.viewOnceMessageV2?.message
      || content.viewOnceMessageV2Extension?.message
    if (!nested || nested === content) break
    content = nested
  }
  return null
}

function viewOnceCacheKey(message) {
  const jid = String(message?.key?.remoteJid || '').trim()
  const id = String(message?.key?.id || '').trim()
  return jid && id ? `${jid}:${id}` : ''
}

function pruneViewOnceCache() {
  const now = Date.now()
  for (const [key, entry] of viewOnceCache) {
    if (entry.expiresAt <= now) viewOnceCache.delete(key)
  }
  while (viewOnceCache.size > VIEW_ONCE_CACHE_MAX) viewOnceCache.delete(viewOnceCache.keys().next().value)
}

async function cacheViewOnceMedia(sock, message) {
  const key = viewOnceCacheKey(message)
  let media = extractViewOnceMedia(message)
  if (!key || !media?.message || viewOnceCache.has(key)) return false
  const downloader = typeof sock?.downloadContentFromMessage === 'function'
    ? sock.downloadContentFromMessage.bind(sock)
    : downloadContentFromMessage
  const hasMediaKey = value => Buffer.isBuffer(value) ? value.length > 0 : typeof value === 'string' ? value.length > 0 : Boolean(value)
  const entry = { expiresAt: Date.now() + VIEW_ONCE_CACHE_TTL_MS, type: media.type, promise: null }
  entry.promise = (async () => {
    if (!media.message.url && !media.message.directPath && typeof sock?.updateMediaMessage === 'function' && hasMediaKey(media.message.mediaKey)) {
      const refreshedMessage = await sock.updateMediaMessage(message)
      const refreshedMedia = extractViewOnceMedia(refreshedMessage)
      const refreshedContent = unwrapMessage(refreshedMessage?.message)
      const refreshedPayload = refreshedContent?.[`${media.type}Message`]
      if (refreshedMessage?.message && refreshedMedia) {
        media = refreshedMedia
      } else if (refreshedMessage?.message && refreshedPayload) {
        media = { type: media.type, message: refreshedPayload }
      }
    }
    const stream = await downloader(media.message, media.type)
    const chunks = []
    let total = 0
    for await (const chunk of stream) {
      const buffer = Buffer.from(chunk)
      total += buffer.length
      if (total > VIEW_ONCE_CACHE_MAX_BYTES) throw new Error('View-once media exceeds cache limit.')
      chunks.push(buffer)
    }
    const buffer = Buffer.concat(chunks)
    if (!buffer.length) throw new Error('View-once media is empty.')
    entry.buffer = buffer
    return buffer
  })().catch(error => {
    if (viewOnceCache.get(key) === entry) viewOnceCache.delete(key)
    throw error
  })
  viewOnceCache.set(key, entry)
  pruneViewOnceCache()
  try {
    await entry.promise
    return true
  } catch (_) {
    return false
  }
}

async function cachedViewOnceMedia(message) {
  const key = viewOnceCacheKey(message)
  const entry = key ? viewOnceCache.get(key) : null
  if (!entry || entry.expiresAt <= Date.now()) {
    if (key) viewOnceCache.delete(key)
    return null
  }
  try {
    const buffer = entry.buffer || await entry.promise
    return buffer?.length ? { type: entry.type, buffer } : null
  } catch (_) {
    return null
  }
}

async function downloadMedia(media, fullMessage, sock) {
  if (!media?.message || !media.type) throw new Error('View-once media is unavailable.')
  let primaryError
  const cached = await cachedViewOnceMedia(fullMessage)
  if (cached && cached.type === media.type) return cached.buffer
  let downloadTarget = fullMessage
  let downloadMediaInfo = media
  if (fullMessage?.key?.remoteJid && fullMessage?.key?.id && typeof sock?.loadMessage === 'function') {
    try {
      const storedMessage = await sock.loadMessage(fullMessage.key.remoteJid, fullMessage.key.id)
      const storedMedia = extractViewOnceMedia(storedMessage)
      if (storedMessage?.message && storedMedia) {
        downloadTarget = storedMessage
        downloadMediaInfo = storedMedia
      }
    } catch (error) {
      primaryError = error
    }
  }
  const hasMediaLocator = value => Boolean(value?.url || value?.directPath)
  const hasMediaKey = value => Buffer.isBuffer(value) ? value.length > 0 : typeof value === 'string' ? value.length > 0 : Boolean(value)
  if (!hasMediaLocator(downloadMediaInfo.message) && !hasMediaKey(downloadMediaInfo.message.mediaKey)) {
    const unavailable = new Error('WhatsApp delivered this View Once message without a media key. Re-pair as an Android companion and request a fresh View Once message.')
    unavailable.code = 'VIEW_ONCE_UNAVAILABLE_FANOUT'
    throw unavailable
  }
  if (!hasMediaLocator(downloadMediaInfo.message) && downloadTarget?.key && typeof sock?.updateMediaMessage === 'function' && hasMediaKey(downloadMediaInfo.message.mediaKey)) {
    try {
      const refreshedMessage = await sock.updateMediaMessage(downloadTarget)
      const refreshedMedia = extractViewOnceMedia(refreshedMessage)
      const refreshedContent = unwrapMessage(refreshedMessage?.message)
      const refreshedPayload = refreshedContent?.[`${downloadMediaInfo.type}Message`]
      if (refreshedMessage?.message && refreshedMedia) {
        downloadTarget = refreshedMessage
        downloadMediaInfo = refreshedMedia
      } else if (refreshedMessage?.message && refreshedPayload) {
        downloadTarget = refreshedMessage
        downloadMediaInfo = { type: downloadMediaInfo.type, message: refreshedPayload }
      }
    } catch (error) {
      primaryError = error
    }
  }
  const downloadContext = {
    logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
    reuploadRequest: async msg => {
      if (typeof sock?.updateMediaMessage !== 'function') return msg
      return sock.updateMediaMessage(msg)
    }
  }
  const socketDownloader = typeof sock?.downloadMediaMessage === 'function' ? sock.downloadMediaMessage.bind(sock) : null
  if (downloadTarget?.key && downloadTarget?.message && (socketDownloader || typeof downloadMediaMessage === 'function')) {
    try {
      const downloader = socketDownloader || downloadMediaMessage
      const buffer = await downloader(downloadTarget, 'buffer', {}, downloadContext)
      if (buffer?.length) return Buffer.from(buffer)
    } catch (error) {
      primaryError = error
    }
  }

  try {
    const contentDownloader = typeof sock?.downloadContentFromMessage === 'function'
      ? sock.downloadContentFromMessage.bind(sock)
      : downloadContentFromMessage
    const stream = await contentDownloader(downloadMediaInfo.message, downloadMediaInfo.type)
    const chunks = []
    for await (const chunk of stream) chunks.push(Buffer.from(chunk))
    const buffer = Buffer.concat(chunks)
    if (buffer.length) return buffer
  } catch (fallbackError) {
    if (!primaryError) primaryError = fallbackError
  }
  throw primaryError || new Error('The view-once media is empty or has expired.')
}

function mediaPayload(media, buffer) {
  if (media.type === 'audio') return { audio: buffer, mimetype: media.message.mimetype || 'audio/ogg; codecs=opus', ptt: media.message.ptt === true }
  return { [media.type]: buffer }
}

function errorText(error) {
  const message = String(error?.message || error || '')
  const status = Number(error?.status || error?.output?.statusCode || 0)
  if (error?.code === 'VIEW_ONCE_UNAVAILABLE_FANOUT' || /without a media key|unavailable fanout/i.test(message)) return '❌ WhatsApp did not deliver the View Once media to this linked device. Re-pair the bot as an Android companion, then ask the sender to send a fresh View Once message.'
  if ([404, 410].includes(status) || /expired|unavailable|empty|download url|not found/i.test(message)) return '❌ This View Once media is no longer available. Ask the sender to send a fresh View Once message and reply to it with `.vv`.'
  return '❌ I could not retrieve that view-once media. Please try a fresh view-once message.'
}

async function viewonceCommand(sock, chatId, message) {
  const quoted = getQuotedViewOnceMessage(message)
  if (!quoted) return sock.sendMessage(chatId, { text: '❌ Reply to a View Once image, video, or audio with `.vv`.' }, { quoted: message })

  const media = extractViewOnceMedia(quoted)
  if (!media) return sock.sendMessage(chatId, { text: '❌ That reply is not a supported View Once image, video, or audio message.' }, { quoted: message })

  try {
    const buffer = await downloadMedia(media, quoted, sock)
    const caption = media.message.caption || ''
    return sock.sendMessage(chatId, { ...mediaPayload(media, buffer), ...(caption ? { caption } : {}) }, { quoted: message })
  } catch (error) {
    console.error('[viewonce] download failed:', error.message || error)
    return sock.sendMessage(chatId, { text: errorText(error) }, { quoted: message })
  }
}

module.exports = viewonceCommand
module.exports.unwrapMessage = unwrapMessage
module.exports.commandContextInfo = commandContextInfo
module.exports.getQuotedViewOnceMessage = getQuotedViewOnceMessage
module.exports.extractViewOnceMedia = extractViewOnceMedia
module.exports.downloadMedia = downloadMedia
module.exports.cacheViewOnceMedia = cacheViewOnceMedia
module.exports.cachedViewOnceMedia = cachedViewOnceMedia
module.exports.mediaPayload = mediaPayload
module.exports.errorText = errorText
