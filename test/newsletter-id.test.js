'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { idCommand } = require('../commands/utility');

test('.lid displays the resolved newsletter name and ID in a channel chat', async () => {
    const sent = [];
    const chatId = '120363000000000001@newsletter';
    const sock = {
        async newsletterMetadata(type, jid) {
            assert.equal(type, 'jid');
            assert.equal(jid, chatId);
            return { id: chatId, name: 'Network Server Updates' };
        },
        async sendMessage(jid, payload) {
            sent.push({ jid, payload });
        }
    };

    await idCommand(sock, chatId, {
        key: { remoteJid: chatId, id: 'post-1', participant: 'author@s.whatsapp.net' },
        message: { conversation: '.lid' }
    });

    assert.equal(sent.length, 1);
    assert.match(sent[0].payload.text, /Channel: \*Newsletter\*/);
    assert.match(sent[0].payload.text, /Newsletter: \*Network Server Updates\*/);
    assert.match(sent[0].payload.text, /Newsletter ID: `120363000000000001@newsletter`/);
});

test('.lid falls back to the channel JID when newsletter metadata is unavailable', async () => {
    const sent = [];
    const chatId = '120363000000000002@newsletter';
    const sock = {
        async newsletterMetadata() { throw new Error('metadata unavailable'); },
        async sendMessage(jid, payload) { sent.push({ jid, payload }); }
    };

    await idCommand(sock, chatId, { key: { remoteJid: chatId }, pushName: 'Fallback Channel' });

    assert.match(sent[0].payload.text, /Newsletter: \*Fallback Channel\*/);
    assert.match(sent[0].payload.text, /Newsletter ID: `120363000000000002@newsletter`/);
});

test('.lid resolves a WhatsApp channel link from a normal chat', async () => {
    const sent = [];
    const link = 'https://whatsapp.com/channel/0029Vb9GMft7YSd5GfsIyZ2H';
    const sock = {
        async newsletterMetadata(type, inviteCode) {
            assert.equal(type, 'invite');
            assert.equal(inviteCode, '0029Vb9GMft7YSd5GfsIyZ2H');
            return { id: '120363000000000003@newsletter', name: 'LEE TECH Updates' };
        },
        async sendMessage(jid, payload) { sent.push({ jid, payload }); }
    };

    await idCommand(sock, '254700000001@s.whatsapp.net', {
        key: { remoteJid: '254700000001@s.whatsapp.net', id: 'command-1' },
        message: { conversation: `.lid ${link}` }
    });

    assert.match(sent[0].payload.text, /Newsletter: \*LEE TECH Updates\*/);
    assert.match(sent[0].payload.text, /Newsletter ID: `120363000000000003@newsletter`/);
    assert.match(sent[0].payload.text, new RegExp(link.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
});
