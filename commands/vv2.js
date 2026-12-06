'use strict'

const {
  getQuotedViewOnceMessage,
  extractViewOnceMedia,
  downloadMedia,
  mediaPayload,
  errorText
} = require('./viewonce')

const vv2Command = async (sock, chatId, message, isOwnerOrSudoCheck) => {
  if (!isOwnerOrSudoCheck) {
    return sock.sendMessage(chatId, { text: '❌ Only the bot owner can use the .vv2 command!' }, { quoted: message })
  }

  const senderId = message.key?.participant || message.key?.remoteJid
  const quoted = getQuotedViewOnceMessage(message)
  if (!quoted) return sock.sendMessage(chatId, { text: '❌ Reply to a View Once image, video, or audio message.' }, { quoted: message })

  const media = extractViewOnceMedia(quoted)
  if (!media) return sock.sendMessage(chatId, { text: '❌ That reply is not a supported View Once image, video, or audio message.' }, { quoted: message })

  try {
    const buffer = await downloadMedia(media, quoted, sock)
    const caption = media.message.caption || ''
    await sock.sendMessage(senderId, {
      ...mediaPayload(media, buffer),
      caption: `『 VV2. LEE TECH BOT  』${caption ? `\n${caption}` : ''}`
    })

    if (chatId.endsWith('@g.us')) {
      await sock.sendMessage(chatId, { text: '✅ Media sent to your DM. Please check your private messages.' }, { quoted: message })
    }
  } catch (error) {
    console.error('[vv2] download failed:', error.message || error)
    await sock.sendMessage(chatId, { text: errorText(error) }, { quoted: message })
  }
}

module.exports = vv2Command
