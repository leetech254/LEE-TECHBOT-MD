'use strict';

const QRCode = require('qrcode');
const { normalizeWhatsAppNumber } = require('./phone');

function resolveHostPairingMode(env = process.env) {
    const method = String(env.AUTH_METHOD || '').trim().toLowerCase();
    if (method === 'qr') return { mode: 'qr' };

    if (['pair', 'pairing', 'code'].includes(method)) {
        const suppliedNumber = env.PAIRING_NUMBER || env.PHONE_NUMBER || '';
        if (!String(suppliedNumber).trim()) return null;
        const phone = normalizeWhatsAppNumber(suppliedNumber);
        return phone ? { mode: 'pair', phone } : { mode: 'invalid' };
    }

    return null;
}

function resolveHostMenuChoice(choice) {
    switch (String(choice || '').trim()) {
        case '1': return 'bundle';
        case '2': return 'pair';
        case '3': return 'web';
        default: return null;
    }
}

function resolvePairingWebStartupMode(value) {
    // Pairing must be an explicit user choice by default. Deployments that
    // intentionally want the web page immediately can opt in with
    // PAIRING_WEB_ENABLED=true (or the legacy explicit value "auto").
    const setting = String(value ?? 'manual').trim().toLowerCase();
    if (setting === 'true') return 'always';
    if (setting === 'auto') return 'auto';
    return 'manual';
}

function resolveHostPairingPort(env = process.env) {
    return env.PAIRING_WEB_PORT || env.SERVER_PORT || env.PORT || '8000';
}

function shouldAutoStartPairingWeb({ startupMode, registered, hasSessionBundle, hasTerminalPairing, promptEnabled }) {
    return startupMode === 'auto' && !registered && !hasSessionBundle && !hasTerminalPairing && !promptEnabled;
}

function renderTerminalQr(value) {
    return QRCode.toString(value, { type: 'terminal', small: true });
}

module.exports = { resolveHostPairingMode, resolveHostMenuChoice, resolvePairingWebStartupMode, resolveHostPairingPort, shouldAutoStartPairingWeb, renderTerminalQr };
