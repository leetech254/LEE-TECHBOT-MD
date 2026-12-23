'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const repo = path.resolve(__dirname, '..');

test('autostatus recreates missing persistent state before handling a command', () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lee-autostatus-'));
    const script = `
        const fs = require('node:fs');
        const path = require('node:path');
        const { autoStatusCommand } = require(${JSON.stringify(path.join(repo, 'commands', 'autostatus.js'))});
        const state = path.join(${JSON.stringify(dataDir)}, 'autoStatus.json');
        fs.rmSync(state, { force: true });
        fs.rmSync(path.dirname(state), { recursive: true, force: true });
        const sent = [];
        const sock = { async sendMessage(chatId, payload) { sent.push({ chatId, payload }); } };
        autoStatusCommand(sock, '254700000001@s.whatsapp.net', {
            key: { remoteJid: '254700000001@s.whatsapp.net', fromMe: true }
        }, ['on']).then(() => {
            if (!fs.existsSync(state)) process.exit(2);
            if (!JSON.parse(fs.readFileSync(state, 'utf8')).enabled) process.exit(3);
            if (!sent.length) process.exit(4);
        }).catch(() => process.exit(5));
    `;
    execFileSync(process.execPath, ['-e', script], {
        cwd: repo,
        env: { ...process.env, DATA_DIR: dataDir },
        stdio: 'pipe'
    });
    fs.rmSync(dataDir, { recursive: true, force: true });
    assert.ok(true);
});

test('autostatus views and reacts to incoming status updates', () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lee-autostatus-live-'));
    const script = `
        const fs = require('node:fs');
        const { autoStatusCommand, handleStatusUpdate } = require(${JSON.stringify(path.join(repo, 'commands', 'autostatus.js'))});
        (async () => {
            const reads = [];
            const reactions = [];
            const sock = {
                async readMessages(keys) { reads.push(keys); },
                async sendMessage(chatId, payload) {
                    if (payload?.react) reactions.push({ chatId, payload });
                }
            };
            const command = { key: { remoteJid: 'owner@s.whatsapp.net', fromMe: true }, message: { conversation: '.autostatus' } };
            await autoStatusCommand(sock, 'owner@s.whatsapp.net', command, ['on']);
            await autoStatusCommand(sock, 'owner@s.whatsapp.net', command, ['react', 'on']);
            const key = { id: 'status-1', participant: 'friend@s.whatsapp.net' };
            await handleStatusUpdate(sock, { messages: [{ key }] });
            if (reads.length !== 1 || reads[0][0] !== key) process.exit(2);
            if (reactions.length !== 1 || reactions[0].chatId !== 'status@broadcast') process.exit(3);
            if (reactions[0].payload.react.key !== key) process.exit(4);
            if (!fs.existsSync(${JSON.stringify(path.join(dataDir, 'autoStatus.json'))})) process.exit(5);
        })().catch((error) => { console.error(error); process.exit(6); });
    `;
    execFileSync(process.execPath, ['-e', script], {
        cwd: repo,
        env: { ...process.env, DATA_DIR: dataDir },
        stdio: 'pipe'
    });
    fs.rmSync(dataDir, { recursive: true, force: true });
    assert.ok(true);
});
