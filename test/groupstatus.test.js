'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const repo = path.resolve(__dirname, '..');

test('groupstatus configures selected groups from owner DM and persists safely', () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lee-groupstatus-'));
    const script = `
        const { groupStatusCommand, parseInterval, SETTINGS_PATH } = require(${JSON.stringify(path.join(repo, 'commands', 'groupstatus.js'))});
        if (parseInterval('9m') !== null || parseInterval('30m') !== 1800000 || parseInterval('31d') !== null) process.exit(2);
        const sent = [];
        const sock = {
            async sendMessage(chatId, payload) { sent.push(payload.text); },
            async groupFetchAllParticipating() { return { '111@g.us': { subject: 'One', participants: [] }, '222@g.us': { subject: 'Two', participants: [] } }; }
        };
        const message = { key: { remoteJid: '254700000001@s.whatsapp.net', fromMe: true } };
        (async () => {
            await groupStatusCommand(sock, message.key.remoteJid, message, '.groupstatus set 1,2 30m | Hello groups', { isOwnerOrSudoCheck: true, isGroup: false });
            const state = JSON.parse(require('node:fs').readFileSync(SETTINGS_PATH, 'utf8'));
            if (state.groupJids.length !== 2 || state.message !== 'Hello groups' || state.enabled !== false) process.exit(3);
            await groupStatusCommand(sock, message.key.remoteJid, message, '.groupstatus status', { isOwnerOrSudoCheck: true, isGroup: false });
            if (!sent.at(-1).includes('Groups: *2*')) process.exit(4);
            await groupStatusCommand(sock, '111@g.us', { key: { remoteJid: '111@g.us' } }, '.groupstatus on', { isOwnerOrSudoCheck: true, isGroup: true });
            if (!sent.at(-1).includes('owner DM')) process.exit(5);
        })().catch(() => process.exit(6));
    `;
    try {
        execFileSync(process.execPath, ['-e', script], { cwd: repo, env: { ...process.env, DATA_DIR: dataDir }, stdio: 'pipe' });
    } finally {
        fs.rmSync(dataDir, { recursive: true, force: true });
    }
    assert.ok(true);
});
