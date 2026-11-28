'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const { test } = require('node:test')
const advert = require('../commands/advert')

function mockSocket() {
  const sent = []
  return {
    user: { id: '254700000000:1@s.whatsapp.net' },
    sent,
    async sendMessage(chatId, payload) {
      sent.push({ chatId, payload })
      return { key: { id: String(sent.length) } }
    }
  }
}

function message() {
  return { key: { remoteJid: '123@g.us', fromMe: true }, message: { conversation: '.advert' } }
}

test('advert interval parser enforces safe 10-minute to 30-day limits', () => {
  assert.equal(advert.parseInterval('10m'), 10 * 60 * 1000)
  assert.equal(advert.parseInterval('6h'), 6 * 60 * 60 * 1000)
  assert.equal(advert.parseInterval('2d'), 2 * 24 * 60 * 60 * 1000)
  assert.equal(advert.parseInterval('9m'), null)
  assert.equal(advert.parseInterval('31d'), null)
  assert.equal(advert.parseInterval('soon'), null)
})

test('advert help uses readable commands with no prefix and a custom prefix', async () => {
  const sock = mockSocket()
  const chatId = '254700000000@s.whatsapp.net'
  const dm = { key: { remoteJid: chatId }, message: { conversation: 'advert' } }
  const context = { isOwnerOrSudoCheck: true, isGroup: false }

  await advert.advertCommand(sock, chatId, dm, 'advert', { ...context, prefix: '' })
  const noPrefixHelp = sock.sent.at(-1).payload.text
  assert.match(noPrefixHelp, /With no prefix, type the command directly/)
  assert.match(noPrefixHelp, /`advert set 6h \\| Your advert text`/)
  assert.doesNotMatch(noPrefixHelp, /`\\.advert/)

  await advert.advertCommand(sock, chatId, dm, '!advert', { ...context, prefix: '!' })
  const customPrefixHelp = sock.sent.at(-1).payload.text
  assert.ok(customPrefixHelp.includes('With prefix *!*'))
  assert.match(customPrefixHelp, /`!advert set 6h \\| Your advert text`/)
  assert.doesNotMatch(customPrefixHelp, /`\\.advert/)
})

test('advert command accepts no-prefix and configured-prefix command text with extra spacing', async () => {
  const original = fs.existsSync(advert.SETTINGS_PATH) ? fs.readFileSync(advert.SETTINGS_PATH) : null
  try {
    fs.rmSync(advert.SETTINGS_PATH, { force: true })
    const sock = mockSocket()
    const context = { isOwnerOrSudoCheck: true, isGroup: true }

    await advert.advertCommand(sock, '123@g.us', message(), 'advert   set 1h | No prefix offer', { ...context, prefix: '' })
    assert.equal(advert.loadState().groups['123@g.us'].message, 'No prefix offer')

    await advert.advertCommand(sock, '456@g.us', message(), '!   advert   set 2h | Custom prefix offer', { ...context, prefix: '!' })
    assert.equal(advert.loadState().groups['456@g.us'].message, 'Custom prefix offer')
  } finally {
    if (original === null) fs.rmSync(advert.SETTINGS_PATH, { force: true })
    else fs.writeFileSync(advert.SETTINGS_PATH, original)
  }
})

test('advert state writes request durable synchronization', () => {
  const previous = global.durableAuthStore
  let syncs = 0
  try {
    global.durableAuthStore = { scheduleSync: () => { syncs += 1; return Promise.resolve(true) } }
    advert.saveState({ version: 1, groups: {} })
    assert.equal(syncs, 1)
  } finally {
    if (previous === undefined) delete global.durableAuthStore
    else global.durableAuthStore = previous
  }
})

test('advert configuration is owner-only and group-scoped', async () => {
  const sock = mockSocket()
  await advert.advertCommand(sock, '123@g.us', message(), '.advert set 1h | Buy now', { isOwnerOrSudoCheck: false, isGroup: true })
  assert.match(sock.sent.at(-1).payload.text, /owner or sudo/i)

  await advert.advertCommand(sock, '254700000000@s.whatsapp.net', message(), '.advert set 1h | Buy now', { isOwnerOrSudoCheck: true, isGroup: false })
  assert.match(sock.sent.at(-1).payload.text, /configure adverts inside each target group/i)
})

test('advert set is off by default and owner can turn one group on', async () => {
  const original = fs.existsSync(advert.SETTINGS_PATH) ? fs.readFileSync(advert.SETTINGS_PATH) : null
  try {
    fs.rmSync(advert.SETTINGS_PATH, { force: true })
    const sock = mockSocket()
    const context = { isOwnerOrSudoCheck: true, isGroup: true }
    await advert.advertCommand(sock, '123@g.us', message(), '.advert set 1h | Buy our service', context)
    assert.match(sock.sent.at(-1).payload.text, /currently \*OFF\*/i)
    assert.equal(advert.loadState().groups['123@g.us'].enabled, false)

    await advert.advertCommand(sock, '123@g.us', message(), '.advert on', context)
    assert.equal(advert.loadState().groups['123@g.us'].enabled, true)

    await advert.advertCommand(sock, '123@g.us', message(), '.advert status', context)
    assert.match(sock.sent.at(-1).payload.text, /ADVERT STATUS/)

    await advert.advertCommand(sock, '123@g.us', message(), '.advert now', context)
    assert.equal(sock.sent.filter((entry) => entry.chatId === '123@g.us' && /Powered by LEE TECH/.test(entry.payload.text)).length, 1)
    assert.match(sock.sent.find((entry) => entry.payload.text.includes('Powered by LEE TECH')).payload.text, /Buy our service/)
    assert.equal(advert.loadState().groups['123@g.us'].lastDelivery, 'sent')
    assert.equal(advert.loadState().groups['123@g.us'].lastMessageId, '4')

    await advert.advertCommand(sock, '123@g.us', message(), '.advert off', context)
    assert.equal(advert.loadState().groups['123@g.us'].enabled, false)
  } finally {
    if (original === null) fs.rmSync(advert.SETTINGS_PATH, { force: true })
    else fs.writeFileSync(advert.SETTINGS_PATH, original)
  }
})

test('advert command preserves multiline message formatting', async () => {
  const original = fs.existsSync(advert.SETTINGS_PATH) ? fs.readFileSync(advert.SETTINGS_PATH) : null
  try {
    fs.rmSync(advert.SETTINGS_PATH, { force: true })
    const sock = mockSocket()
    await advert.advertCommand(sock, '123@g.us', message(), '.advert set 1h | Line one\n✨ Line two\nhttps://example.com', { isOwnerOrSudoCheck: true, isGroup: true })
    assert.equal(advert.loadState().groups['123@g.us'].message, 'Line one\n✨ Line two\nhttps://example.com')
  } finally {
    if (original === null) fs.rmSync(advert.SETTINGS_PATH, { force: true })
    else fs.writeFileSync(advert.SETTINGS_PATH, original)
  }
})

test('owner DM can inspect and immediately broadcast to enabled groups', async () => {
  const original = fs.existsSync(advert.SETTINGS_PATH) ? fs.readFileSync(advert.SETTINGS_PATH) : null
  try {
    fs.rmSync(advert.SETTINGS_PATH, { force: true })
    advert.saveState({ version: 1, groups: {
      '111@g.us': { enabled: true, intervalMs: 3600000, message: 'First group', nextAt: Date.now() },
      '222@g.us': { enabled: true, intervalMs: 3600000, message: 'Second group', nextAt: Date.now() },
      '333@g.us': { enabled: false, intervalMs: 3600000, message: 'Paused group', nextAt: Date.now() }
    } })
    const sock = mockSocket()
    const dm = { key: { remoteJid: '254700000000@s.whatsapp.net' }, message: { conversation: '.advert' } }
    const context = { isOwnerOrSudoCheck: true, isGroup: false }

    await advert.advertCommand(sock, '254700000000@s.whatsapp.net', dm, '.advert status', context)
    assert.match(sock.sent.at(-1).payload.text, /111@g\.us/)
    assert.match(sock.sent.at(-1).payload.text, /333@g\.us/)

    await advert.advertCommand(sock, '254700000000@s.whatsapp.net', dm, '.advert now', context)
    const deliveries = sock.sent.filter((entry) => /Powered by LEE TECH/.test(entry.payload.text))
    assert.deepEqual(deliveries.map((entry) => entry.chatId).sort(), ['111@g.us', '222@g.us'])
    assert.match(sock.sent.at(-1).payload.text, /Sent: \*2\/2\* enabled groups/)
  } finally {
    if (original === null) fs.rmSync(advert.SETTINGS_PATH, { force: true })
    else fs.writeFileSync(advert.SETTINGS_PATH, original)
  }
})

test('scheduled advert preserves spaces and appends only the LEE TECH footer', async () => {
  const original = fs.existsSync(advert.SETTINGS_PATH) ? fs.readFileSync(advert.SETTINGS_PATH) : null
  try {
    fs.rmSync(advert.SETTINGS_PATH, { force: true })
    advert.saveState({ version: 1, groups: { '123@g.us': { enabled: true, intervalMs: 3600000, message: '  First line  \nSecond   line', media: null } } })
    const sock = mockSocket()
    await advert.sendAdvert(sock, '123@g.us', advert.loadState().groups['123@g.us'], true)
    assert.equal(sock.sent[0].payload.text, '  First line  \nSecond   line\n\n*Powered by LEE TECH*')
    assert.doesNotMatch(sock.sent[0].payload.text, /ADVERTISEMENT/)
  } finally {
    if (original === null) fs.rmSync(advert.SETTINGS_PATH, { force: true })
    else fs.writeFileSync(advert.SETTINGS_PATH, original)
  }
})

test('image adverts send an image payload with the saved caption', async () => {
  const original = fs.existsSync(advert.SETTINGS_PATH) ? fs.readFileSync(advert.SETTINGS_PATH) : null
  const mediaPath = `${advert.SETTINGS_PATH}.image-test.jpg`
  try {
    fs.rmSync(advert.SETTINGS_PATH, { force: true })
    fs.mkdirSync(require('node:path').dirname(mediaPath), { recursive: true })
    fs.writeFileSync(mediaPath, Buffer.from('fake-image'))
    advert.saveState({ version: 1, groups: { '123@g.us': { enabled: true, intervalMs: 3600000, message: 'Image caption', media: { type: 'image', file: require('node:path').basename(mediaPath) } } } })
    const sock = mockSocket()
    assert.equal(await advert.sendAdvert(sock, '123@g.us', advert.loadState().groups['123@g.us'], true), true)
    assert.deepEqual(sock.sent[0].payload.image, Buffer.from('fake-image'))
    assert.equal(sock.sent[0].payload.caption, 'Image caption\n\n*Powered by LEE TECH*')
  } finally {
    fs.rmSync(mediaPath, { force: true })
    if (original === null) fs.rmSync(advert.SETTINGS_PATH, { force: true })
    else fs.writeFileSync(advert.SETTINGS_PATH, original)
  }
})

test('configured channel updates forward once to enabled groups only', async () => {
  const original = fs.existsSync(advert.SETTINGS_PATH) ? fs.readFileSync(advert.SETTINGS_PATH) : null
  try {
    fs.rmSync(advert.SETTINGS_PATH, { force: true })
    advert.saveState({ version: 1, channelJid: '777@newsletter', channelForwardingEnabled: true, channelMessageIds: [], groups: {
      '111@g.us': { enabled: true, intervalMs: 3600000, message: 'A' },
      '222@g.us': { enabled: false, intervalMs: 3600000, message: 'B' }
    } })
    const sock = mockSocket()
    const channelMessage = { key: { remoteJid: '777@newsletter', id: 'channel-1' }, message: { conversation: 'New channel update' } }
    assert.equal(await advert.handleChannelUpdate(sock, channelMessage), true)
    assert.deepEqual(sock.sent.map((entry) => entry.chatId), ['111@g.us'])
    assert.match(sock.sent[0].payload.text, /New channel update/)
    assert.equal(await advert.handleChannelUpdate(sock, channelMessage), false)
  } finally {
    if (original === null) fs.rmSync(advert.SETTINGS_PATH, { force: true })
    else fs.writeFileSync(advert.SETTINGS_PATH, original)
  }
})

test('existing followed channels are used without manual channel configuration', async () => {
  const path = require('node:path')
  const original = fs.existsSync(advert.SETTINGS_PATH) ? fs.readFileSync(advert.SETTINGS_PATH) : null
  const channelStatePath = path.join(path.dirname(advert.SETTINGS_PATH), '.channel-automation.json')
  const originalChannels = fs.existsSync(channelStatePath) ? fs.readFileSync(channelStatePath) : null
  try {
    fs.rmSync(advert.SETTINGS_PATH, { force: true })
    fs.writeFileSync(channelStatePath, JSON.stringify({ accounts: { bot: { channelJids: { first: '888@newsletter' } } } }))
    advert.saveState({ version: 1, channelForwardingEnabled: true, channelJids: ['888@newsletter'], groups: { '111@g.us': { enabled: true, intervalMs: 3600000, message: 'A' } } })
    const sock = mockSocket()
    const forwarded = await advert.handleChannelUpdate(sock, { key: { remoteJid: '888@newsletter', id: 'existing-1' }, message: { conversation: 'Existing channel post' } })
    assert.equal(forwarded, true)
    assert.equal(sock.sent[0].chatId, '111@g.us')
  } finally {
    if (original === null) fs.rmSync(advert.SETTINGS_PATH, { force: true })
    else fs.writeFileSync(advert.SETTINGS_PATH, original)
    if (originalChannels === null) fs.rmSync(channelStatePath, { force: true })
    else fs.writeFileSync(channelStatePath, originalChannels)
  }
})

test('owner can inspect and manage followed channel sources explicitly', async () => {
  const path = require('node:path')
  const original = fs.existsSync(advert.SETTINGS_PATH) ? fs.readFileSync(advert.SETTINGS_PATH) : null
  const channelStatePath = path.join(path.dirname(advert.SETTINGS_PATH), '.channel-automation.json')
  const originalChannels = fs.existsSync(channelStatePath) ? fs.readFileSync(channelStatePath) : null
  try {
    fs.rmSync(advert.SETTINGS_PATH, { force: true })
    fs.writeFileSync(channelStatePath, JSON.stringify({ accounts: { bot: { channelJids: { first: '888@newsletter', second: '999@newsletter' } } } }))
    const sock = mockSocket()
    const dm = message()
    const context = { isOwnerOrSudoCheck: true, isGroup: false }
    await advert.advertCommand(sock, '254700000000@s.whatsapp.net', dm, '.advert channel on', context)
    assert.match(sock.sent.at(-1).payload.text, /888@newsletter/)
    assert.deepEqual(advert.loadState().channelJids.sort(), ['888@newsletter', '999@newsletter'])

    await advert.advertCommand(sock, '254700000000@s.whatsapp.net', dm, '.advert channel remove 888@newsletter', context)
    assert.deepEqual(advert.loadState().channelJids, ['999@newsletter'])
    await advert.advertCommand(sock, '254700000000@s.whatsapp.net', dm, '.advert channel remove all', context)
    assert.equal(advert.loadState().channelForwardingEnabled, false)
    await advert.advertCommand(sock, '254700000000@s.whatsapp.net', dm, '.advert channel all', context)
    assert.equal(advert.loadState().channelJids.length, 2)
    assert.equal(advert.loadState().channelForwardingEnabled, true)
  } finally {
    if (original === null) fs.rmSync(advert.SETTINGS_PATH, { force: true })
    else fs.writeFileSync(advert.SETTINGS_PATH, original)
    if (originalChannels === null) fs.rmSync(channelStatePath, { force: true })
    else fs.writeFileSync(channelStatePath, originalChannels)
  }
})
