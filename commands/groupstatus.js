'use strict';

const fs = require('fs');
const path = require('path');
const { DATA_DIR, ensureRuntimeDirs } = require('../lib/runtime');
const { fetchParticipatingGroups } = require('../lib/groupTarget');
const { groupAudience, publishStatus } = require('../lib/status');

const SETTINGS_PATH = path.join(DATA_DIR, 'groupStatus.json');
const MIN_INTERVAL_MS = 10 * 60 * 1000;
const MAX_INTERVAL_MS = 30 * 24 * 60 * 60 * 1000;
const TICK_MS = 60 * 1000;
let activeSocket = null;
let schedulerTimer = null;
let sending = false;

function defaultState() {
    return { version: 1, enabled: false, groupJids: [], intervalMs: 60 * 60 * 1000, message: '', nextAt: null, lastSentAt: null, sentCount: 0, lastError: null };
}

function loadState() {
    try {
        const value = JSON.parse(fs.readFileSync(SETTINGS_PATH, 'utf8'));
        if (!value || typeof value !== 'object') return defaultState();
        return { ...defaultState(), ...value, groupJids: Array.isArray(value.groupJids) ? value.groupJids.filter((jid) => /@g\.us$/i.test(jid)) : [] };
    } catch (_) {
        return defaultState();
    }
}

function saveState(state) {
    try {
        ensureRuntimeDirs();
        const temporary = `${SETTINGS_PATH}.${process.pid}.tmp`;
        fs.writeFileSync(temporary, `${JSON.stringify({ ...defaultState(), ...state }, null, 2)}\n`, { mode: 0o600 });
        fs.renameSync(temporary, SETTINGS_PATH);
        const sync = global.durableAuthStore?.scheduleSync;
        if (typeof sync === 'function') Promise.resolve(sync()).catch((error) => console.error('[groupstatus] durable sync failed:', error.message || error));
        return true;
    } catch (error) {
        console.error('[groupstatus] Could not save settings:', error.message || error);
        return false;
    }
}

function parseInterval(value) {
    const match = String(value || '').trim().toLowerCase().replace(/\s+/g, '').match(/^(\d+(?:\.\d+)?)(s|m|h|d)$/);
    if (!match) return null;
    const unit = { s: 1000, m: 60000, h: 3600000, d: 86400000 }[match[2]];
    const result = Math.round(Number(match[1]) * unit);
    return Number.isFinite(result) && result >= MIN_INTERVAL_MS && result <= MAX_INTERVAL_MS ? result : null;
}

function formatInterval(value) {
    const minutes = Math.round(Number(value) / 60000);
    if (minutes % 1440 === 0) return `${minutes / 1440}d`;
    if (minutes % 60 === 0) return `${minutes / 60}h`;
    return `${minutes}m`;
}

function parseTargetSpec(value, groups) {
    const raw = String(value || '').trim().toLowerCase();
    if (raw === 'all') return groups.map((group) => group.jid);
    const indexes = raw.split(',').map((item) => Number(item.trim())).filter((item) => Number.isInteger(item) && item > 0);
    if (!indexes.length || indexes.length !== raw.split(',').length) return null;
    const selected = indexes.map((index) => groups[index - 1]?.jid).filter(Boolean);
    return selected.length === indexes.length ? [...new Set(selected)] : null;
}

async function listGroups(sock, state) {
    const groups = await fetchParticipatingGroups(sock);
    if (!groups.length) return '👥 The bot is not participating in any groups.';
    const selected = new Set(state.groupJids);
    const lines = groups.map((group) => `${group.index}. *${group.subject}*\n   ID: \`${group.number}\` ${selected.has(group.jid) ? '✅ selected' : ''}`);
    return `📋 *GROUP STATUS TARGETS*\n\n${lines.join('\n\n')}\n\nUse '.groupstatus set all 1h | Your text' or '.groupstatus set 1,3 30m | Your text'.`;
}

async function audienceForGroups(sock, groupJids) {
    const recipients = new Set();
    for (const jid of groupJids) {
        try {
            const audience = await groupAudience(sock, jid);
            for (const recipient of audience.recipients) recipients.add(recipient);
        } catch (error) {
            console.warn(`[groupstatus] Could not read ${jid}:`, error.message || error);
        }
    }
    return [...recipients];
}

async function sendGroupStatus(sock, state, force = false) {
    if (sending || !state.message || !state.groupJids.length) return false;
    if (!force && Number(state.nextAt || 0) > Date.now()) return false;
    sending = true;
    try {
        const recipients = await audienceForGroups(sock, state.groupJids);
        await publishStatus(sock, { type: 'text', value: state.message }, recipients);
        const now = Date.now();
        const current = loadState();
        if (current.message === state.message && JSON.stringify(current.groupJids) === JSON.stringify(state.groupJids)) {
            current.lastSentAt = now;
            current.lastError = null;
            current.sentCount = Number(current.sentCount || 0) + 1;
            current.nextAt = now + current.intervalMs;
            saveState(current);
        }
        return true;
    } catch (error) {
        console.error('[groupstatus] Status delivery failed:', error.message || error);
        const current = loadState();
        current.lastError = String(error.message || error).slice(0, 240);
        current.nextAt = Date.now() + Math.min(Number(current.intervalMs) || MIN_INTERVAL_MS, 5 * 60 * 1000);
        saveState(current);
        return false;
    } finally {
        sending = false;
    }
}

async function tick() {
    const sock = activeSocket;
    if (!sock?.user) return;
    const state = loadState();
    if (state.enabled) await sendGroupStatus(sock, state);
}

function attachGroupStatusScheduler(sock) {
    activeSocket = sock;
    if (!schedulerTimer) {
        schedulerTimer = setInterval(() => { void tick(); }, TICK_MS);
        schedulerTimer.unref?.();
    }
    void tick();
}

function detachGroupStatusScheduler(sock) {
    if (!sock || activeSocket === sock) activeSocket = null;
}

function reply(sock, chatId, message, text) {
    return sock.sendMessage(chatId, { text }, { quoted: message });
}

async function groupStatusCommand(sock, chatId, message, userMessage, context = {}) {
    if (!context.isOwnerOrSudoCheck || context.isGroup || !chatId.endsWith('@s.whatsapp.net')) {
        return reply(sock, chatId, message, '❌ Configure automatic group status only from the owner DM.');
    }
    const state = loadState();
    const raw = String(userMessage || '').replace(/^\s*[.!/]?\s*groupstatus\b/i, '').trim();
    const separator = raw.indexOf('|');
    const before = separator >= 0 ? raw.slice(0, separator).trim() : raw;
    const text = separator >= 0 ? raw.slice(separator + 1).replace(/^\s/, '') : '';
    const args = before.split(/\s+/).filter(Boolean);
    const action = String(args[0] || 'help').toLowerCase();

    if (action === 'help') return reply(sock, chatId, message, '📱 *AUTOMATIC GROUP STATUS*\n\n.groupstatus groups\n.groupstatus set all 1h | Your status text\n.groupstatus set 1,3 30m | Selected groups\n.groupstatus on/off/status/now/clear\n\nMinimum interval: 10m. Maximum: 30d. Statuses are visible to members of the selected groups.');
    if (action === 'groups' || action === 'list') return reply(sock, chatId, message, await listGroups(sock, state));
    if (action === 'status') {
        return reply(sock, chatId, message, `📱 *GROUP STATUS SCHEDULE*\n\nStatus: *${state.enabled ? 'ON' : 'OFF'}*\nGroups: *${state.groupJids.length}*\nInterval: *${formatInterval(state.intervalMs)}*\nNext post: *${state.nextAt ? new Date(state.nextAt).toLocaleString() : 'not scheduled'}*\nSent: *${Number(state.sentCount || 0)}*\nLast error: *${state.lastError || 'none'}*\n\nMessage:\n${state.message || '(not configured)'}`);
    }
    if (['on', 'start', 'resume'].includes(action)) {
        if (!state.message || !state.groupJids.length) return reply(sock, chatId, message, '❌ Configure a target and message first with `.groupstatus set all 1h | Your text`.');
        state.enabled = true;
        state.nextAt = Math.max(Date.now() + state.intervalMs, Number(state.nextAt || 0));
        saveState(state);
        return reply(sock, chatId, message, `✅ Automatic group status is *ON*. Next post: *${new Date(state.nextAt).toLocaleString()}*.`);
    }
    if (['off', 'stop', 'pause'].includes(action)) {
        state.enabled = false;
        saveState(state);
        return reply(sock, chatId, message, '✅ Automatic group status is *OFF*.');
    }
    if (action === 'clear') {
        const fresh = defaultState();
        saveState(fresh);
        return reply(sock, chatId, message, '✅ Automatic group status configuration cleared.');
    }
    if (action === 'now' || action === 'send') {
        const sent = await sendGroupStatus(sock, state, true);
        return reply(sock, chatId, message, sent ? '✅ Group status posted now. The saved schedule remains unchanged.' : '❌ Group status could not be posted. Check the saved targets and connection.');
    }
    if (action === 'set' || action === 'configure') {
        const groups = await fetchParticipatingGroups(sock);
        const targetSpec = args[1];
        const intervalMs = parseInterval(args[2]);
        const groupJids = parseTargetSpec(targetSpec, groups);
        if (!groupJids) return reply(sock, chatId, message, '❌ Invalid groups. Use `.groupstatus groups`, then `all` or list numbers such as `1,3`.');
        if (!intervalMs) return reply(sock, chatId, message, '❌ Invalid interval. Use 10m–30d, for example `30m`, `6h`, or `2d`.');
        if (!text.trim()) return reply(sock, chatId, message, '❌ Add the status text after `|`, for example `.groupstatus set all 6h | Good morning.`');
        if (text.length > 2000) return reply(sock, chatId, message, '❌ Status text must not exceed 2000 characters.');
        state.groupJids = groupJids;
        state.intervalMs = intervalMs;
        state.message = text;
        state.enabled = false;
        state.nextAt = Date.now() + intervalMs;
        state.lastError = null;
        saveState(state);
        return reply(sock, chatId, message, `✅ Group status saved for *${groupJids.length}* group(s), interval *${formatInterval(intervalMs)}*. It is currently *OFF*; use '.groupstatus on' to start.`);
    }
    return reply(sock, chatId, message, 'Usage: `.groupstatus groups`, `.groupstatus set all 1h | Text`, `.groupstatus on/off/status/now/clear`');
}

module.exports = { SETTINGS_PATH, MIN_INTERVAL_MS, MAX_INTERVAL_MS, parseInterval, loadState, saveState, audienceForGroups, sendGroupStatus, groupStatusCommand, attachGroupStatusScheduler, detachGroupStatusScheduler, tick };
