'use strict';

const fs = require('fs');
const path = require('path');
const QRCode = require('qrcode');
const { URL } = require('url');
const { normalizeWhatsAppNumber } = require('./phone');

const PAGE_PATH = path.join(__dirname, '..', 'public', 'host-pairing.html');
const MAX_BODY_BYTES = 4096;
const HOST_PAGE = fs.readFileSync(PAGE_PATH);

function sendJson(res, status, body, extraHeaders = {}) {
    res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store, max-age=0',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        'Referrer-Policy': 'no-referrer',
        ...extraHeaders
    });
    res.end(JSON.stringify(body));
}

function readJson(req) {
    return new Promise((resolve, reject) => {
        let body = '';
        let size = 0;
        let tooLarge = false;
        req.on('data', chunk => {
            size += chunk.length;
            if (size > MAX_BODY_BYTES) {
                if (!tooLarge) reject(Object.assign(new Error('Request is too large.'), { statusCode: 413 }));
                tooLarge = true;
                return;
            }
            if (!tooLarge) body += chunk.toString('utf8');
        });
        req.on('end', () => {
            if (tooLarge) return;
            if (!body) return resolve({});
            try { resolve(JSON.parse(body)); }
            catch { reject(Object.assign(new Error('Send valid JSON.'), { statusCode: 400 })); }
        });
        req.on('error', reject);
    });
}

function isSameOrigin(req) {
    const origin = String(req.headers.origin || '');
    const allowedHost = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim().toLowerCase();
    if (!origin || !allowedHost) return false;
    try {
        const parsed = new URL(origin);
        return ['http:', 'https:'].includes(parsed.protocol) && parsed.host.toLowerCase() === allowedHost;
    } catch {
        return false;
    }
}

function createHostPairingServer({ getRuntime, getStorageStatus = () => ({}), getDiagnostics = () => ({}), onMode, onRetry = async () => {}, onFreshPairing = async () => {}, requestPairingCode, initialMode = '' }) {
    function publicStorageStatus() {
        const status = getStorageStatus?.() || {};
        return {
            mode: status.enabled ? 'durable' : status.localPersistent ? 'panel-local' : 'local',
            healthy: status.enabled ? status.healthy !== false : Boolean(status.localWritable),
            lastSyncAt: status.lastSyncAt || null,
            lastSyncFiles: Number(status.lastSyncFiles || 0),
            retrying: Boolean(status.retrying)
        };
    }
    if (typeof getRuntime !== 'function' || typeof onMode !== 'function' || typeof requestPairingCode !== 'function') {
        throw new Error('Host pairing server callbacks are required.');
    }

    let mode = ['code', 'qr'].includes(initialMode) ? initialMode : '';
    let codeRequestInFlight = false;
    let codeRequests = 0;
    let latestCode = '';
    let latestCodeExpiresAt = 0;
    let providerRateLimitedUntil = 0;
    let cachedQr = '';
    let cachedQrDataUrl = '';

    const server = require('http').createServer(async (req, res) => {
        const requestUrl = new URL(req.url || '/', 'http://localhost');
        const pathname = requestUrl.pathname.replace(/\/+$/, '') || '/';

        if (req.method === 'GET' && ['/', '/pairing'].includes(pathname)) {
            res.writeHead(200, {
                'Content-Type': 'text/html; charset=utf-8',
                'Cache-Control': 'no-store, max-age=0',
                'X-Content-Type-Options': 'nosniff',
                'X-Frame-Options': 'DENY',
                'Referrer-Policy': 'no-referrer',
                'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'self'"
            });
            res.end(HOST_PAGE);
            return;
        }

        if (req.method === 'GET' && pathname === '/health') {
            const diagnostics = getDiagnostics?.() || {}
            const runtime = getRuntime?.() || {}
            const healthy = diagnostics.ok !== false && runtime.error === '' && publicStorageStatus().healthy !== false
            sendJson(res, healthy ? 200 : 503, { ok: healthy, service: 'LEE TECHBOT host pairing', connection: String(runtime.connection || 'starting'), connected: Boolean(runtime.connected), registered: Boolean(runtime.registered), disk: diagnostics.disk ? { free: diagnostics.disk.free, usedPercent: diagnostics.disk.usedPercent, level: diagnostics.disk.level } : undefined, sessionStorage: publicStorageStatus() }, {
                'Access-Control-Allow-Origin': '*',
                'Vary': 'Origin'
            });
            return;
        }

        if (req.method === 'OPTIONS' && pathname === '/api/pairing/summary') {
            res.writeHead(204, {
                'Cache-Control': 'no-store, max-age=0',
                'Access-Control-Allow-Origin': '*',
                'Access-Control-Allow-Methods': 'GET, OPTIONS',
                'Access-Control-Allow-Headers': 'Accept',
                'Vary': 'Origin'
            });
            res.end();
            return;
        }

        // Read-only public status for the standalone pairing page. Never return
        // QR data, pairing codes, phone numbers, or auth/session information here.
        if (req.method === 'GET' && pathname === '/api/pairing/summary') {
            const runtime = getRuntime() || {};
            sendJson(res, 200, {
                ok: true,
                service: 'LEE TECHBOT host pairing',
                mode,
                connection: String(runtime.connection || 'starting'),
                ready: Boolean(runtime.ready),
                connected: Boolean(runtime.connected),
                registered: Boolean(runtime.registered),
                expired: Boolean(runtime.expired),
                error: String(runtime.error || '').slice(0, 240),
                sessionStorage: publicStorageStatus()
            }, {
                'Access-Control-Allow-Origin': '*',
                'Access-Control-Allow-Methods': 'GET, OPTIONS',
                'Access-Control-Allow-Headers': 'Accept',
                'Vary': 'Origin'
            });
            return;
        }

        if (!pathname.startsWith('/api/pairing/')) {
            sendJson(res, 404, { ok: false, error: 'Not found.' });
            return;
        }

        if (req.headers['sec-fetch-site'] === 'cross-site') {
            sendJson(res, 403, { ok: false, error: 'Open the bot-host pairing page directly to control this session.' });
            return;
        }
        if (req.method === 'POST' && !isSameOrigin(req)) {
            sendJson(res, 403, { ok: false, error: 'Pairing controls must be used from this bot-host page.' });
            return;
        }
        if (req.method === 'POST' && !['/api/pairing/retry', '/api/pairing/fresh'].includes(pathname) && (getRuntime() || {}).expired) {
            sendJson(res, 410, { ok: false, error: 'The pairing window expired. Use “Start a new pairing” on this page; no bot restart is required.' });
            return;
        }

        if (req.method === 'GET' && pathname === '/api/pairing/status') {
            const runtime = getRuntime() || {};
            let qrDataUrl = '';
            if (mode === 'qr' && runtime.qr && !runtime.connected && !runtime.registered && !runtime.expired) {
                if (cachedQr !== runtime.qr) {
                    cachedQr = runtime.qr;
                    cachedQrDataUrl = await QRCode.toDataURL(runtime.qr, {
                        width: 320,
                        margin: 1,
                        errorCorrectionLevel: 'M',
                        color: { dark: '#0b1724', light: '#ffffff' }
                    });
                }
                qrDataUrl = cachedQrDataUrl;
            }
            sendJson(res, 200, {
                ok: true,
                mode,
                connection: String(runtime.connection || 'starting'),
                ready: Boolean(runtime.ready),
                connected: Boolean(runtime.connected),
                registered: Boolean(runtime.registered),
                expired: Boolean(runtime.expired),
                error: String(runtime.error || '').slice(0, 240),
                phone: String(runtime.phone || '').slice(0, 20),
                code: mode === 'code' && !runtime.connected && !runtime.registered && Date.now() < latestCodeExpiresAt ? latestCode : '',
                codeExpiresAt: latestCodeExpiresAt,
                qr: qrDataUrl
            });
            return;
        }

        if (req.method === 'POST' && pathname === '/api/pairing/retry') {
            const runtime = getRuntime() || {};
            if (runtime.connected) {
                sendJson(res, 409, { ok: false, error: 'This bot is already linked.' });
                return;
            }
            if (codeRequestInFlight) {
                sendJson(res, 409, { ok: false, error: 'Wait for the current pairing-code request to finish, then retry.' });
                return;
            }
            try {
                latestCode = '';
                latestCodeExpiresAt = 0;
                codeRequests = 0;
                mode = '';
                await onRetry();
                sendJson(res, 200, { ok: true, mode, message: 'A fresh pairing attempt is starting without restarting the bot.' });
            } catch (error) {
                sendJson(res, error.statusCode || 500, { ok: false, error: error.statusCode ? error.message : 'Could not reopen pairing. Check the bot host logs.' });
            }
            return;
        }

        if (req.method === 'POST' && pathname === '/api/pairing/fresh') {
            const runtime = getRuntime() || {};
            if (runtime.connected) {
                sendJson(res, 409, { ok: false, error: 'This bot is already connected. Disconnect it from WhatsApp before starting a fresh pairing.' });
                return;
            }
            if (codeRequestInFlight) {
                sendJson(res, 409, { ok: false, error: 'Wait for the current pairing-code request to finish, then retry.' });
                return;
            }
            try {
                latestCode = '';
                latestCodeExpiresAt = 0;
                codeRequests = 0;
                mode = '';
                await onFreshPairing();
                sendJson(res, 200, { ok: true, mode, message: 'The old saved session was cleared. Choose QR or phone-code pairing.' });
            } catch (error) {
                sendJson(res, error.statusCode || 500, { ok: false, error: error.statusCode ? error.message : 'Could not clear the saved session. Check the bot host logs.' });
            }
            return;
        }

        if (req.method === 'POST' && pathname === '/api/pairing/mode') {
            try {
                const body = await readJson(req);
                if (!['code', 'qr'].includes(body.mode)) {
                    sendJson(res, 400, { ok: false, error: 'Choose pairing-code or QR mode.' });
                    return;
                }
                const runtime = getRuntime() || {};
                if (runtime.connected || runtime.registered) {
                    sendJson(res, 409, { ok: false, error: 'This bot is already linked. Its session is saved on this host.' });
                    return;
                }
                if (mode !== body.mode) { latestCode = ''; latestCodeExpiresAt = 0; }
                mode = body.mode;
                await onMode(mode);
                sendJson(res, 200, { ok: true, mode });
            } catch (error) {
                sendJson(res, error.statusCode || 500, { ok: false, error: error.statusCode ? error.message : 'Could not start that pairing method. Check the bot host logs.' });
            }
            return;
        }

        if (req.method === 'POST' && pathname === '/api/pairing/code') {
            try {
                if (mode !== 'code') {
                    sendJson(res, 409, { ok: false, error: 'Select pairing-code mode first.' });
                    return;
                }
                const body = await readJson(req);
                const phone = normalizeWhatsAppNumber(body.number);
                if (!phone) {
                    sendJson(res, 400, { ok: false, error: 'Enter a valid international WhatsApp number, for example +254 712 345 678. Local numbers without a country code are not accepted.' });
                    return;
                }
                const runtime = getRuntime() || {};
                if (!runtime.ready || runtime.connection === 'close' || runtime.connected || runtime.registered) {
                    sendJson(res, 409, { ok: false, error: runtime.connected || runtime.registered ? 'This bot is already linked.' : runtime.connection === 'close' ? 'WhatsApp is reconnecting after a transport timeout. Wait for Ready to return, then request the code again.' : 'The WhatsApp connection is not ready yet. Wait a few seconds and try again.' });
                    return;
                }
                if (latestCode && Date.now() < latestCodeExpiresAt) {
                    sendJson(res, 200, { ok: true, reused: true, code: latestCode, expiresInSeconds: Math.max(0, Math.ceil((latestCodeExpiresAt - Date.now()) / 1000)) });
                    return;
                }
                if (codeRequestInFlight) {
                    sendJson(res, 429, { ok: false, error: 'A pairing-code request is already in progress.' });
                    return;
                }
                if (Date.now() < providerRateLimitedUntil) {
                    const retryAfterSeconds = Math.max(1, Math.ceil((providerRateLimitedUntil - Date.now()) / 1000));
                    sendJson(res, 429, { ok: false, retryAfterSeconds, error: `WhatsApp recently rate-limited this pairing request. Wait ${retryAfterSeconds} seconds before trying again.` });
                    return;
                }
                if (codeRequests >= 4) {
                    sendJson(res, 429, { ok: false, error: 'Too many code attempts. Tap “Start a new pairing” here to reset; no bot restart is required.' });
                    return;
                }
                codeRequestInFlight = true;
                codeRequests += 1;
                const code = String(await requestPairingCode(phone));
                latestCode = code;
                latestCodeExpiresAt = Date.now() + 60_000;
                providerRateLimitedUntil = 0;
                sendJson(res, 200, { ok: true, code, expiresInSeconds: 60 });
            } catch (error) {
                const detail = String(error?.message || '').replace(/[\r\n]+/g, ' ').slice(0, 180);
                const providerStatus = Number(error?.output?.statusCode || error?.data?.statusCode || 0);
                const providerRateLimited = providerStatus === 429 || /rate[- ]?overlimit|rate limit|too many requests/i.test(detail);
                if (providerRateLimited) providerRateLimitedUntil = Date.now() + 60_000;
                const status = providerRateLimited ? 429 : error.statusCode === 400 ? 400 : error.statusCode === 429 ? 429 : error.statusCode === 504 ? 504 : 502;
                sendJson(res, status, {
                    ok: false,
                    error: status === 400
                        ? `WhatsApp rejected the pairing request${detail ? ` (${detail})` : ''}. Wait for a fresh Ready state or try QR mode.`
                        : providerRateLimited
                            ? `WhatsApp temporarily limited pairing requests${detail ? ` (${detail})` : ''}. Wait before trying this number again; this limit comes from WhatsApp, not the bot.`
                        : status === 429
                            ? 'A pairing-code request is already in progress.'
                            : detail || 'WhatsApp did not confirm the pairing request. Try QR mode or check the bot host logs.'
                });
            } finally {
                codeRequestInFlight = false;
            }
            return;
        }

        sendJson(res, 404, { ok: false, error: 'Not found.' });
    });

    return { server, getMode: () => mode };
}

module.exports = { createHostPairingServer, isSameOrigin };
