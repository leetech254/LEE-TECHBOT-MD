'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { reactCommandStatus } = require('../lib/reactions');

test('reactCommandStatus sends a success reaction against the original message key', async () => {
    const sent = [];
    const key = { remoteJid: '254700000001@s.whatsapp.net', id: 'command-1', fromMe: false };
    const sock = { async sendMessage(chatId, payload) { sent.push({ chatId, payload }); } };

    assert.equal(await reactCommandStatus(sock, { key }, true), true);
    assert.deepEqual(sent, [{
        chatId: key.remoteJid,
        payload: { react: { text: '✅', key } }
    }]);
});

test('reactCommandStatus sends a failure reaction after a command error', async () => {
    const sent = [];
    const key = { remoteJid: 'group@g.us', id: 'command-2' };
    const sock = { async sendMessage(chatId, payload) { sent.push({ chatId, payload }); } };

    assert.equal(await reactCommandStatus(sock, { key }, false), true);
    assert.equal(sent[0].payload.react.text, '❌');
    assert.equal(sent[0].payload.react.key, key);
});

test('reactCommandStatus never propagates a WhatsApp reaction failure', async () => {
    const key = { remoteJid: 'group@g.us', id: 'command-3' };
    const sock = { async sendMessage() { throw new Error('connection unavailable'); } };

    assert.equal(await reactCommandStatus(sock, { key }, true), false);
    assert.equal(await reactCommandStatus(sock, {}, true), false);
});
