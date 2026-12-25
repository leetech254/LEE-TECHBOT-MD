'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const {
  getQuotedViewOnceMessage,
  extractViewOnceMedia,
  downloadMedia,
  cacheViewOnceMedia,
  mediaPayload,
  errorText
} = require('../commands/viewonce')

const command = (quotedMessage) => ({
  key: { remoteJid: 'chat@g.us' },
  message: {
    extendedTextMessage: {
      text: '.vv',
      contextInfo: {
        stanzaId: 'quoted-id',
        participant: 'sender@s.whatsapp.net',
        remoteJid: 'chat@g.us',
        quotedMessage
      }
    }
  }
})

test('extracts direct view-once image, video, and audio media', () => {
  for (const [field, type] of [['imageMessage', 'image'], ['videoMessage', 'video'], ['audioMessage', 'audio']]) {
    const media = extractViewOnceMedia({ message: { [field]: { viewOnce: true, caption: 'caption' } } })
    assert.equal(media.type, type)
    assert.equal(media.message.caption, 'caption')
  }
})

test('extracts nested view-once V2 and extension wrappers inside ephemeral messages', () => {
  const quoted = {
    ephemeralMessage: {
      message: {
        viewOnceMessageV2Extension: {
          message: { videoMessage: { mimetype: 'video/mp4', caption: 'nested' } }
        }
      }
    }
  }
  const media = extractViewOnceMedia({ message: quoted })
  assert.equal(media.type, 'video')
  assert.equal(media.message.caption, 'nested')
})

test('rejects ordinary non-view-once media', () => {
  assert.equal(extractViewOnceMedia({ message: { imageMessage: { caption: 'ordinary' } } }), null)
})

test('reconstructs quoted key fields for downstream media operations', () => {
  const quoted = getQuotedViewOnceMessage(command({ viewOnceMessage: { message: { imageMessage: { viewOnce: true } } } }))
  assert.deepEqual(quoted.key, {
    remoteJid: 'chat@g.us', id: 'quoted-id', participant: 'sender@s.whatsapp.net', fromMe: undefined
  })
})

test('builds a WhatsApp-compatible audio payload and friendly expiry feedback', () => {
  const payload = mediaPayload({ type: 'audio', message: { ptt: true, mimetype: 'audio/ogg' } }, Buffer.from('x'))
  assert.equal(payload.audio.toString(), 'x')
  assert.equal(payload.mimetype, 'audio/ogg')
  assert.equal(payload.ptt, true)
  assert.match(errorText(new Error('download URL has expired')), /no longer available/i)
})

test('uses the live socket media downloader before standalone fallbacks', async () => {
  const media = { type: 'image', message: { url: 'https://example.test/media', mimetype: 'image/jpeg' } }
  const fullMessage = { key: { remoteJid: 'chat@g.us', id: 'quoted-id' }, message: { imageMessage: media.message } }
  let calls = 0
  const buffer = await downloadMedia(media, fullMessage, {
    downloadMediaMessage: async (message, type) => {
      calls += 1
      assert.equal(message, fullMessage)
      assert.equal(type, 'buffer')
      return Buffer.from('socket-media')
    }
  })
  assert.equal(calls, 1)
  assert.equal(buffer.toString(), 'socket-media')
})

test('refreshes view-once media before downloading when the quoted payload has no locator', async () => {
  const mediaKey = Buffer.from('media-key')
  const media = { type: 'image', message: { mediaKey, mimetype: 'image/jpeg' } }
  const fullMessage = { key: { remoteJid: 'chat@g.us', id: 'quoted-id' }, message: { imageMessage: media.message } }
  let refreshed = false
  const buffer = await downloadMedia(media, fullMessage, {
    updateMediaMessage: async message => {
      refreshed = true
      return { ...message, message: { imageMessage: { ...message.message.imageMessage, url: 'https://example.test/refreshed' } } }
    },
    downloadMediaMessage: async message => {
      assert.equal(message.message.imageMessage.url, 'https://example.test/refreshed')
      return Buffer.from('refreshed-media')
    }
  })
  assert.equal(refreshed, true)
  assert.equal(buffer.toString(), 'refreshed-media')
})

test('reloads the complete original quoted message before download when available', async () => {
  const partial = { type: 'image', message: { mediaKey: Buffer.from('partial-key'), mimetype: 'image/jpeg' } }
  const fullMessage = { key: { remoteJid: 'chat@g.us', id: 'quoted-id' }, message: { imageMessage: partial.message } }
  const storedMessage = {
    key: fullMessage.key,
    message: { viewOnceMessageV2: { message: { imageMessage: { url: 'https://example.test/stored', mediaKey: Buffer.from('stored-key'), mimetype: 'image/jpeg' } } } }
  }
  let loaded = false
  const buffer = await downloadMedia(partial, fullMessage, {
    loadMessage: async (jid, id) => {
      loaded = jid === 'chat@g.us' && id === 'quoted-id'
      return storedMessage
    },
    downloadMediaMessage: async message => {
      assert.equal(message, storedMessage)
      return Buffer.from('stored-media')
    }
  })
  assert.equal(loaded, true)
  assert.equal(buffer.toString(), 'stored-media')
})

test('caches incoming view-once media before a later quoted command', async () => {
  const incoming = {
    key: { remoteJid: 'chat@g.us', id: 'cached-view-once' },
    message: { viewOnceMessageV2: { message: { imageMessage: { url: 'https://example.test/incoming', mediaKey: Buffer.from('cache-key') } } } }
  }
  const cached = await cacheViewOnceMedia({
    downloadContentFromMessage: async () => (async function * () { yield Buffer.from('cached-media') })()
  }, incoming)
  assert.equal(cached, true)
  const buffer = await downloadMedia(
    { type: 'image', message: { mediaKey: Buffer.from('missing-locator') } },
    { key: incoming.key, message: { viewOnceMessageV2: { message: { imageMessage: { mediaKey: Buffer.from('missing-locator') } } } } },
    {}
  )
  assert.equal(buffer.toString(), 'cached-media')
})

test('refreshes locator-less incoming view-once media before caching it', async () => {
  const incoming = {
    key: { remoteJid: 'chat@g.us', id: 'refresh-cache-view-once' },
    message: { viewOnceMessageV2: { message: { imageMessage: { mediaKey: Buffer.from('refresh-cache-key'), mimetype: 'image/jpeg' } } } }
  }
  let refreshed = false
  const cached = await cacheViewOnceMedia({
    updateMediaMessage: async message => {
      refreshed = true
      return {
        ...message,
        message: { viewOnceMessageV2: { message: { imageMessage: { url: 'https://example.test/refreshed-cache', mediaKey: Buffer.from('refresh-cache-key'), mimetype: 'image/jpeg' } } } }
      }
    },
    downloadContentFromMessage: async media => {
      assert.equal(media.url, 'https://example.test/refreshed-cache')
      return (async function * () { yield Buffer.from('refreshed-cache-media') })()
    }
  }, incoming)
  assert.equal(refreshed, true)
  assert.equal(cached, true)
})

test('reports WhatsApp unavailable fanout when the quoted media key is empty', async () => {
  await assert.rejects(
    downloadMedia(
      { type: 'image', message: { mediaKey: Buffer.alloc(0), mimetype: 'image/jpeg' } },
      { key: { remoteJid: 'chat@g.us', id: 'empty-key-view-once' }, message: { imageMessage: { mediaKey: Buffer.alloc(0), mimetype: 'image/jpeg' } } },
      {}
    ),
    error => error.code === 'VIEW_ONCE_UNAVAILABLE_FANOUT'
  )
  assert.match(errorText(Object.assign(new Error('empty media key'), { code: 'VIEW_ONCE_UNAVAILABLE_FANOUT' })), /Android companion/i)
})
