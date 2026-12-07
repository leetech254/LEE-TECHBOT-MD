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
