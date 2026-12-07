'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const repo = path.resolve(__dirname, '..');

test('settings displays autostatus from the persistent runtime data directory', () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lee-settings-'));
    fs.writeFileSync(path.join(dataDir, 'autoStatus.json'), JSON.stringify({ enabled: true }));
    const script = `
        const settingsCommand = require(${JSON.stringify(path.join(repo, 'commands', 'settings.js'))});
        const sent = [];
        const sock = { async sendMessage(chatId, payload) { sent.push({ chatId, payload }); } };
        settingsCommand(sock, '254700000001@s.whatsapp.net', {
            key: { remoteJid: '254700000001@s.whatsapp.net', fromMe: true }
        }).then(() => {
            const text = sent.at(-1)?.payload?.text || '';
            if (!text.includes('📱 *Auto Status:* ON')) process.exit(2);
        }).catch(() => process.exit(3));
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
    assert.ok(true);
});
