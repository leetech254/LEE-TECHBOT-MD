'use strict'

const axios = require('axios')
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const { TMP_DIR } = require('./runtime')

const DEFAULT_BASE_URL = 'https://downloader.leetec.online'
const MAX_DOWNLOAD_BYTES = 100 * 1024 * 1024
const DEFAULT_TIMEOUT_MS = 120000
const SUPPORTED_HOSTS = new Set([
  'youtube.com', 'youtu.be', 'youtube-nocookie.com', 'tiktok.com', 'instagram.com', 'instagr.am',
  'facebook.com', 'fb.watch', 'x.com', 'twitter.com', 't.co', 'reddit.com', 'redd.it',
  'twitch.tv', 'vimeo.com', 'soundcloud.com', 'pinterest.com', 'pin.it', 'bsky.app',
  'bilibili.com', 'rumble.com', 'dailymotion.com', 'vk.com', 'linkedin.com', 'tumblr.com',
  'weibo.com', 'kick.com', 't.me', 'telegram.me', 'threads.net', 'snapchat.com'
])

function baseUrl() {
  const value = String(process.env.DIRECT_DOWNLOADER_URL || DEFAULT_BASE_URL).trim().replace(/\/+$/, '')
  let parsed
  try { parsed = new URL(value) } catch { throw new Error('DIRECT_DOWNLOADER_URL must be a valid HTTPS URL.') }
  if (parsed.protocol !== 'https:') throw new Error('DIRECT_DOWNLOADER_URL must use HTTPS.')
  return parsed.toString().replace(/\/+$/, '')
}

function isSupportedDirectUrl(value) {
  try {
    const url = new URL(String(value || ''))
    if (!['http:', 'https:'].includes(url.protocol)) return false
    const host = url.hostname.toLowerCase().replace(/^www\./, '')
    return [...SUPPORTED_HOSTS].some(domain => host === domain || host.endsWith(`.${domain}`))
  } catch { return false }
}

function filenameFromHeaders(headers = {}, format = 'auto') {
  const disposition = String(headers['content-disposition'] || '')
  const match = disposition.match(/filename\*=UTF-8''([^;]+)|filename="?([^";]+)"?/i)
  let name = ''
  try { name = decodeURIComponent(match?.[1] || match?.[2] || '') } catch { name = match?.[2] || '' }
  name = name.replace(/[\\/:*?"<>|\r\n]+/g, '_').trim()
  if (name) return name.slice(0, 180)
  const extension = format === 'mp3' ? 'mp3' : format === 'mp4' ? 'mp4' : 'bin'
  return `download_${Date.now()}.${extension}`
}

function mediaKind(contentType = '', filename = '') {
  const type = String(contentType).toLowerCase().split(';')[0]
  if (type.startsWith('video/') || /\.(mp4|webm|mov|mkv|avi)$/i.test(filename)) return 'video'
  if (type.startsWith('audio/') || /\.(mp3|m4a|wav|ogg|opus|flac)$/i.test(filename)) return 'audio'
  if (type.startsWith('image/') || /\.(jpg|jpeg|png|gif|webp)$/i.test(filename)) return 'image'
  return 'document'
}

function retryable(error) {
  const status = Number(error?.response?.status || error?.status || 0)
  return !status || status === 408 || status === 425 || status === 429 || status >= 500
}

async function downloadDirectMedia(url, options = {}) {
  if (!isSupportedDirectUrl(url)) throw new Error('Unsupported or unsafe media URL.')
  const format = String(options.format || 'auto').toLowerCase()
  const quality = String(options.quality || 'best')
  if (!['auto', 'mp4', 'mp3'].includes(format)) throw new Error('Unsupported download format.')
  const timeoutMs = Math.max(15000, Math.min(Number(options.timeoutMs) || DEFAULT_TIMEOUT_MS, 180000))
  const attempts = Math.max(1, Math.min(Number(options.attempts) || 2, 3))
  const body = new URLSearchParams({ url: String(url), format, quality }).toString()
  let lastError
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const response = await axios.post(`${baseUrl()}/download`, body, {
        timeout: timeoutMs,
        responseType: 'arraybuffer',
        maxContentLength: MAX_DOWNLOAD_BYTES,
        maxBodyLength: MAX_DOWNLOAD_BYTES,
        headers: { Accept: 'application/octet-stream', 'Content-Type': 'application/x-www-form-urlencoded' },
        validateStatus: status => status >= 200 && status < 300
      })
      const declaredLength = Number(response.headers?.['content-length'] || 0)
      if (declaredLength > MAX_DOWNLOAD_BYTES) throw new Error('Downloaded media is larger than the bot limit.')
      const data = Buffer.from(response.data || [])
      const filename = filenameFromHeaders(response.headers, format)
      const contentType = String(response.headers?.['content-type'] || '').toLowerCase()
      if (!data.length || contentType.includes('text/html') || contentType.includes('application/json')) throw new Error('Direct downloader returned no media file.')
      if (data.length > MAX_DOWNLOAD_BYTES) throw new Error('Downloaded media is larger than the bot limit.')
      return { buffer: data, filename, mimetype: contentType || 'application/octet-stream', kind: mediaKind(contentType, filename) }
    } catch (error) {
      lastError = error
      if (attempt + 1 >= attempts || !retryable(error)) break
      await new Promise(resolve => setTimeout(resolve, 400 * (attempt + 1)))
    }
  }
  throw lastError || new Error('Direct media download failed.')
}

async function sendDirectMedia(sock, chatId, message, media, caption = '') {
  if (!media || !Buffer.isBuffer(media.buffer) || !media.buffer.length) throw new Error('Downloaded media is empty.')
  fs.mkdirSync(TMP_DIR, { recursive: true })
  const safeName = String(media.filename || `download_${Date.now()}`).replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 180)
  const tempPath = path.join(TMP_DIR, `direct_${Date.now()}_${crypto.randomBytes(4).toString('hex')}_${safeName}`)
  fs.writeFileSync(tempPath, media.buffer, { mode: 0o600 })
  try {
    const payload = media.kind === 'video'
      ? { video: { url: tempPath }, mimetype: media.mimetype || 'video/mp4', fileName: safeName }
      : media.kind === 'audio'
        ? { audio: { url: tempPath }, mimetype: media.mimetype || 'audio/mpeg', fileName: safeName }
        : media.kind === 'image'
          ? { image: { url: tempPath }, mimetype: media.mimetype || 'image/jpeg', fileName: safeName }
          : { document: { url: tempPath }, mimetype: media.mimetype || 'application/octet-stream', fileName: safeName }
    if (caption) payload.caption = caption
    return await sock.sendMessage(chatId, payload, { quoted: message })
  } finally {
    try { fs.unlinkSync(tempPath) } catch {}
  }
}

module.exports = { DEFAULT_BASE_URL, MAX_DOWNLOAD_BYTES, SUPPORTED_HOSTS, baseUrl, isSupportedDirectUrl, filenameFromHeaders, mediaKind, downloadDirectMedia, sendDirectMedia }
