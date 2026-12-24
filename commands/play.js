'use strict'

// Keep `.music` as a compatibility alias, but use the same resilient provider
// chain as `.song`/`.play` instead of the retired single-provider endpoint.
const songCommand = require('./song')

async function playCommand(sock, chatId, message) {
  return songCommand(sock, chatId, message)
}

module.exports = playCommand
