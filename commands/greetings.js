'use strict';

const fs = require('fs');
const path = require('path');
const { DATA_DIR, ensureRuntimeDirs } = require('../lib/runtime');
const settings = require('../settings');

const SETTINGS_PATH = path.join(DATA_DIR, 'greetings.json');
const TICK_MS = 60 * 1000;
const WEATHER_CACHE_MS = 10 * 60 * 1000;
let activeSocket = null;
let schedulerTimer = null;
let sending = false;
let weatherCache = { key: '', value: '', expiresAt: 0 };
let weatherInFlight = null;

const CLOSINGS = [
    'Have a great day and keep building smarter.',
    'Work smarter, stay focused, and make today count.',
    'Wishing you a productive and successful day.',
    'Keep moving forward — LEE TECH is running with you.'
];

function defaultState() {
    return {
        version: 1,
        enabled: false,
        morning: '07:00',
        evening: '19:00',
        lastMorningDate: '',
        lastEveningDate: '',
        lastSentAt: null,
        lastSentType: '',
        sentCount: 0,
        lastError: null
    };
}

function loadState() {
    try {
        const value = JSON.parse(fs.readFileSync(SETTINGS_PATH, 'utf8'));
        if (!value || typeof value !== 'object') return defaultState();
        const state = { ...defaultState(), ...value };
        state.morning = parseTime(state.morning) || '07:00';
        state.evening = parseTime(state.evening) || '19:00';
        state.enabled = Boolean(state.enabled);
        return state;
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
        if (typeof sync === 'function') Promise.resolve(sync()).catch((error) => console.error('[greetings] durable sync failed:', error.message || error));
        return true;
    } catch (error) {
        console.error('[greetings] Could not save settings:', error.message || error);
        return false;
    }
}

function parseTime(value) {
    const match = String(value || '').trim().match(/^(\d{1,2}):(\d{2})$/);
    if (!match) return null;
    const hour = Number(match[1]);
    const minute = Number(match[2]);
    return hour <= 23 && minute <= 59 ? `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}` : null;
}

function dateParts(date = new Date()) {
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: settings.timezone,
        year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', hour12: false
    }).formatToParts(date).reduce((result, part) => {
        result[part.type] = part.value;
        return result;
    }, {});
    return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
}

function ownerJid(sock) {
    const value = sock?.user?.id || sock?.user?.jid || '';
    const number = String(value).split(':')[0].split('@')[0].replace(/[^0-9]/g, '');
    return number ? `${number}@s.whatsapp.net` : '';
}

function formatUptime(seconds = process.uptime()) {
    const total = Math.max(0, Math.floor(Number(seconds) || 0));
    const days = Math.floor(total / 86400);
    const hours = Math.floor((total % 86400) / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const secs = total % 60;
    return [days ? `${days}d` : '', hours ? `${hours}h` : '', minutes ? `${minutes}m` : '', `${secs}s`].filter(Boolean).join(' ') || '0s';
}

function weatherLocation() {
    return String(process.env.WEATHER_LOCATION || process.env.WEATHER_CITY || 'Nairobi').trim() || 'Nairobi';
}

async function fetchWeather() {
    const location = weatherLocation();
    const key = location.toLowerCase();
    if (weatherCache.key === key && weatherCache.expiresAt > Date.now()) return weatherCache.value;
    if (weatherInFlight) return weatherInFlight;
    weatherInFlight = (async () => {
        try {
            const controller = new AbortController();
            const timeout = setTimeout(() => controller.abort(), 5000);
            try {
                const response = await fetch(`https://wttr.in/${encodeURIComponent(location)}?format=j1`, {
                    headers: { 'User-Agent': 'LEE-TECHBOT/2.0 weather status' }, signal: controller.signal
                });
                if (!response.ok) throw new Error(`weather service returned ${response.status}`);
                const current = (await response.json())?.current_condition?.[0];
                const description = current?.weatherDesc?.[0]?.value || 'conditions unavailable';
                const value = `${description}, ${current?.temp_C ?? '?'}°C, humidity ${current?.humidity ?? '?'}%, wind ${current?.windspeedKmph ?? '?'} km/h (${location})`;
                weatherCache = { key, value, expiresAt: Date.now() + WEATHER_CACHE_MS };
                return value;
            } finally { clearTimeout(timeout); }
        } catch (error) {
            console.warn('[greetings] Weather unavailable:', error.message || error);
            return `Weather unavailable (${location})`;
        } finally { weatherInFlight = null; }
    })();
    return weatherInFlight;
}

function enabledSettingsSummary() {
    const read = (name, fallback = false) => {
        try {
            const value = JSON.parse(fs.readFileSync(path.join(DATA_DIR, name), 'utf8'));
            return Boolean(value?.enabled);
        } catch (_) {
            return fallback;
        }
    };
    const groupStatus = (() => {
        try { return Boolean(JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'groupStatus.json'), 'utf8'))?.enabled); } catch (_) { return false; }
    })();
    const advert = (() => {
        try {
            const value = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'advert.json'), 'utf8'));
            return Boolean(value?.enabled || Object.values(value?.groups || {}).some((item) => item?.enabled));
        } catch (_) { return false; }
    })();
    return [
        `Auto status: ${read('autoStatus.json') ? 'ON' : 'OFF'}`,
        `Autoread: ${read('autoread.json') ? 'ON' : 'OFF'}`,
        `Autotyping: ${read('autotyping.json') ? 'ON' : 'OFF'}`,
        `Auto group status: ${groupStatus ? 'ON' : 'OFF'}`,
        `Automatic adverts: ${advert ? 'ON' : 'OFF'}`
    ].join('\n');
}

function buildGreeting(type, state, now = new Date(), weather = `Weather unavailable (${weatherLocation()})`) {
    const current = dateParts(now);
    const isMorning = type === 'morning';
    const title = isMorning ? 'GOOD MORNING' : 'GOOD EVENING';
    const greeting = isMorning ? 'Good morning' : 'Good evening';
    const closing = CLOSINGS[(Number(current.date.replace(/-/g, '')) + (isMorning ? 0 : 1)) % CLOSINGS.length];
    return `╭━━〔 ${isMorning ? '☀️' : '🌙'} ${title} — LEE TECH 〕━━╮\n┃ ${greeting}, ${settings.botName}!\n┃ 🤖 *LEE TECH bot is running*\n┃ ✅ WhatsApp connection: Online\n┃ 🕒 Local time: ${current.time} (${settings.timezone})\n┃ ⏱️ Uptime: ${formatUptime()}\n┃ 🌤️ Weather: ${weather}\n╰━━━━━━━━━━━━━━━━━━━━╯\n\n⚙️ *Enabled settings*\n${enabledSettingsSummary()}\n\n${closing}\n\n_Manage this update with .greeting status_`;
}

function dueType(state, now = new Date()) {
    const current = dateParts(now);
    if (current.time === state.morning && state.lastMorningDate !== current.date) return 'morning';
    if (current.time === state.evening && state.lastEveningDate !== current.date) return 'evening';
    return '';
}

async function sendGreeting(sock, type, force = false) {
    if (sending || !sock?.user) return false;
    const state = loadState();
    const current = dateParts();
    if (!force && (!state.enabled || !type || (type === 'morning' && state.lastMorningDate === current.date) || (type === 'evening' && state.lastEveningDate === current.date))) return false;
    const jid = ownerJid(sock);
    if (!jid) return false;
    sending = true;
    try {
        const weather = await fetchWeather();
        await sock.sendMessage(jid, { text: buildGreeting(type, state, new Date(), weather) });
        const updated = loadState();
        const sentAt = Date.now();
        if (type === 'morning') updated.lastMorningDate = current.date;
        if (type === 'evening') updated.lastEveningDate = current.date;
        updated.lastSentAt = sentAt;
        updated.lastSentType = type;
        updated.sentCount = Number(updated.sentCount || 0) + 1;
        updated.lastError = null;
        saveState(updated);
        return true;
    } catch (error) {
        console.error('[greetings] Delivery failed:', error.message || error);
        const updated = loadState();
        updated.lastError = String(error.message || error).slice(0, 240);
        saveState(updated);
        return false;
    } finally {
        sending = false;
    }
}

async function tick() {
    const sock = activeSocket;
    if (!sock?.user) return;
    const state = loadState();
    const type = dueType(state);
    if (state.enabled && type) await sendGreeting(sock, type);
}

function attachGreetingScheduler(sock) {
    activeSocket = sock;
    if (!schedulerTimer) {
        schedulerTimer = setInterval(() => { void tick(); }, TICK_MS);
        schedulerTimer.unref?.();
    }
    void tick();
}

function detachGreetingScheduler(sock) {
    if (!sock || activeSocket === sock) activeSocket = null;
}

function reply(sock, chatId, message, text) {
    return sock.sendMessage(chatId, { text }, { quoted: message });
}

async function greetingCommand(sock, chatId, message, userMessage, context = {}) {
    if (!context.isOwnerOrSudoCheck || context.isGroup || !chatId.endsWith('@s.whatsapp.net')) {
        return reply(sock, chatId, message, '❌ Configure automatic greetings only from the owner DM.');
    }
    const state = loadState();
    const raw = String(userMessage || '').replace(/^\s*[.!/]?\s*greeting(?:s)?\b/i, '').trim();
    const args = raw.split(/\s+/).filter(Boolean);
    const action = String(args[0] || 'status').toLowerCase();
    if (action === 'help') return reply(sock, chatId, message, '🌅 *AUTOMATIC LEE TECH GREETINGS*\n\n.greeting on/off\n.greeting status\n.greeting set 07:00 19:00\n.greeting now morning/evening\n.greeting clear\n\nTimes use the configured local timezone. Messages are sent to the linked owner account and include connection status plus enabled settings.');
    if (action === 'status') return reply(sock, chatId, message, `🌅 *AUTOMATIC GREETINGS*\n\nStatus: *${state.enabled ? 'ON' : 'OFF'}*\nMorning: *${state.morning}*\nEvening: *${state.evening}*\nTimezone: *${settings.timezone}*\nSent: *${Number(state.sentCount || 0)}*\nLast: *${state.lastSentType || 'none'}*${state.lastSentAt ? ` at ${new Date(state.lastSentAt).toLocaleString()}` : ''}\nLast error: *${state.lastError || 'none'}*`);
    if (['on', 'start', 'resume'].includes(action)) {
        state.enabled = true;
        state.lastError = null;
        saveState(state);
        return reply(sock, chatId, message, `✅ Automatic Good Morning/Good Evening updates are *ON*. They will be sent at *${state.morning}* and *${state.evening}* (${settings.timezone}).`);
    }
    if (['off', 'stop', 'pause'].includes(action)) {
        state.enabled = false;
        saveState(state);
        return reply(sock, chatId, message, '✅ Automatic Good Morning/Good Evening updates are *OFF*.');
    }
    if (action === 'clear') {
        saveState(defaultState());
        return reply(sock, chatId, message, '✅ Automatic greeting settings cleared and switched OFF.');
    }
    if (action === 'set' || action === 'configure') {
        const morning = parseTime(args[1]);
        const evening = parseTime(args[2]);
        if (!morning || !evening) return reply(sock, chatId, message, '❌ Use valid 24-hour times, for example `.greeting set 07:00 19:00`.');
        state.morning = morning;
        state.evening = evening;
        state.lastError = null;
        saveState(state);
        return reply(sock, chatId, message, `✅ Greeting times saved: morning *${morning}*, evening *${evening}* (${settings.timezone}). Status remains *${state.enabled ? 'ON' : 'OFF'}*.`);
    }
    if (action === 'now' || action === 'send') {
        const type = ['evening', 'night'].includes(String(args[1] || '').toLowerCase()) ? 'evening' : 'morning';
        const sent = await sendGreeting(sock, type, true);
        return reply(sock, chatId, message, sent ? `✅ ${type === 'morning' ? 'Good Morning' : 'Good Evening'} update sent to the owner chat.` : '❌ The greeting could not be sent. Check the active WhatsApp connection.');
    }
    return reply(sock, chatId, message, 'Usage: `.greeting on/off/status`, `.greeting set 07:00 19:00`, `.greeting now morning/evening`');
}

module.exports = { SETTINGS_PATH, CLOSINGS, defaultState, loadState, saveState, parseTime, dateParts, formatUptime, weatherLocation, fetchWeather, buildGreeting, dueType, sendGreeting, greetingCommand, attachGreetingScheduler, detachGreetingScheduler, tick };
