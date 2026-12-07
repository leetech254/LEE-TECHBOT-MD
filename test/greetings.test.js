'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const repo = path.resolve(__dirname, '..');

test('automatic greetings persist configuration and send a formatted owner update', () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lee-greetings-'));
    const script = `
        const assert = require('node:assert/strict');
        const { greetingCommand, loadState } = require(${JSON.stringify(path.join(repo, 'commands', 'greetings.js'))});
        const sent = [];
        const sock = { user: { id: '254700000001:1@s.whatsapp.net' }, async sendMessage(chatId, payload) { sent.push({ chatId, payload }); } };
        const message = { key: { remoteJid: '254700000001@s.whatsapp.net', fromMe: true } };
        (async () => {
            await greetingCommand(sock, message.key.remoteJid, message, '.greeting set 06:30 18:45', { isOwnerOrSudoCheck: true, isGroup: false });
            await greetingCommand(sock, message.key.remoteJid, message, '.greeting on', { isOwnerOrSudoCheck: true, isGroup: false });
            assert.equal(loadState().morning, '06:30');
            assert.equal(loadState().evening, '18:45');
            assert.equal(loadState().enabled, true);
            await greetingCommand(sock, message.key.remoteJid, message, '.greeting now evening', { isOwnerOrSudoCheck: true, isGroup: false });
            const greeting = sent.find((item) => /GOOD EVENING/.test(item.payload?.text || ''));
            assert.ok(greeting);
            assert.equal(greeting.chatId, '254700000001@s.whatsapp.net');
            assert.match(greeting.payload.text, /LEE TECH bot is running/);
            assert.match(greeting.payload.text, /Enabled settings/);
        })().catch((error) => { console.error(error); process.exit(1); });
    `;
    try {
        execFileSync(process.execPath, ['-e', script], {
            cwd: repo,
            env: { ...process.env, DATA_DIR: dataDir },
            stdio: 'pipe'
        });
    } finally {
        fs.rmSync(dataDir, { recursive: true, force: true });
    }
});

test('greeting times use strict 24-hour HH:MM parsing', () => {
    const { parseTime, buildGreeting, formatUptime } = require(path.join(repo, 'commands', 'greetings.js'));
    assert.equal(parseTime('7:05'), '07:05');
    assert.equal(parseTime('23:59'), '23:59');
    assert.equal(parseTime('24:00'), null);
    assert.equal(parseTime('12:60'), null);
    const message = buildGreeting('morning', {}, new Date('2026-12-08T04:00:00Z'), 'Sunny, 24°C (Nairobi)');
    assert.match(message, /Uptime:/);
    assert.match(message, /Sunny, 24°C/);
    assert.equal(formatUptime(3661), '1h 1m 1s');
});
