'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
    resolveHostPairingMode,
    resolveHostMenuChoice,
    resolvePairingWebStartupMode,
    resolveHostPairingPort,
    shouldAutoStartPairingWeb,
    renderTerminalQr
} = require('../lib/hostPairing');

test('AUTH_METHOD=qr selects direct QR pairing without a phone number', () => {
    assert.deepEqual(resolveHostPairingMode({ AUTH_METHOD: 'qr' }), { mode: 'qr' });
});

test('AUTH_METHOD=pair accepts an international phone number from host variables', () => {
    assert.deepEqual(resolveHostPairingMode({ AUTH_METHOD: 'pair', PHONE_NUMBER: '+254 712 345 678' }), {
        mode: 'pair',
        phone: '254712345678'
    });
    assert.deepEqual(resolveHostPairingMode({ AUTH_METHOD: 'pairing', PAIRING_NUMBER: '447911123456' }), {
        mode: 'pair',
        phone: '447911123456'
    });
});

test('pairing mode with no configured number falls through to the interactive menu', () => {
    assert.equal(resolveHostPairingMode({ AUTH_METHOD: 'pair' }), null);
});

test('invalid configured phone number is rejected', () => {
    assert.deepEqual(resolveHostPairingMode({ AUTH_METHOD: 'pair', PHONE_NUMBER: '123' }), { mode: 'invalid' });
});

test('host login menu maps bundle, direct code, and deployed pairing website choices', () => {
    assert.equal(resolveHostMenuChoice('1'), 'bundle');
    assert.equal(resolveHostMenuChoice('2'), 'pair');
    assert.equal(resolveHostMenuChoice('3'), 'web');
    assert.equal(resolveHostMenuChoice('4'), null);
});

test('pairing website auto-starts on Heroku and Render when the setting is omitted', () => {
    assert.equal(resolvePairingWebStartupMode(undefined), 'manual');
    assert.equal(resolvePairingWebStartupMode(undefined, { DYNO: 'web.1' }), 'auto');
    assert.equal(resolvePairingWebStartupMode(undefined, { HEROKU_APP_NAME: 'lee-techbot' }), 'auto');
    assert.equal(resolvePairingWebStartupMode(undefined, { RENDER: 'true' }), 'auto');
    assert.equal(resolvePairingWebStartupMode(undefined, { RENDER_SERVICE_ID: 'srv-123' }), 'auto');
    assert.equal(resolvePairingWebStartupMode(undefined, { RENDER_EXTERNAL_URL: 'https://lee.onrender.com' }), 'auto');
});

test('explicit pairing web settings override hosted-platform defaults', () => {
    assert.equal(resolvePairingWebStartupMode('auto'), 'auto');
    assert.equal(resolvePairingWebStartupMode('true'), 'always');
    assert.equal(resolvePairingWebStartupMode('false'), 'manual');
    assert.equal(resolvePairingWebStartupMode('manual', { DYNO: 'web.1' }), 'manual');
});

test('Bot-Hosting SERVER_PORT is preferred unless an explicit pairing port is configured', () => {
    assert.equal(resolveHostPairingPort({ SERVER_PORT: '5200', PORT: '3000' }), '5200');
    assert.equal(resolveHostPairingPort({ PAIRING_WEB_PORT: '7070', SERVER_PORT: '5200' }), '7070');
    assert.equal(resolveHostPairingPort({ PORT: '3000' }), '3000');
    assert.equal(resolveHostPairingPort({}), '8000');
});

test('bot supports current PaaS Node runtime and declares a public web process', () => {
    const packageJson = require('../package.json');
    const procfile = fs.readFileSync(path.join(__dirname, '..', 'Procfile'), 'utf8').trim();
    assert.equal(packageJson.engines.node, '>=20.0.0');
    assert.match(procfile, /^web: .*npm start$/);
    assert.match(procfile, /--max-old-space-size=384/);
    assert.match(procfile, /--expose-gc/);
    assert.doesNotMatch(procfile, /--optimize-for-size/);
    assert.doesNotMatch(packageJson.scripts['start:optimized'], /--optimize-for-size/);
});
test('HostKB deployment profile uses the provider port and durable auth storage', () => {
    const dockerfile = fs.readFileSync(path.join(__dirname, '..', 'Dockerfile'), 'utf8');
    const guide = fs.readFileSync(path.join(__dirname, '..', 'HOSTKB.md'), 'utf8');
    assert.match(dockerfile, /FROM node:20-/);
    assert.match(dockerfile, /apt-get install -y --no-install-recommends ffmpeg/);
    assert.match(dockerfile, /ffmpeg -version/);
    assert.match(dockerfile, /ffprobe -version/);
    assert.match(dockerfile, /mkdir -p \/app\/auth \/app\/data \/app\/temp \/app\/tmp/);
    assert.match(dockerfile, /chown -R node:node \/app\/auth \/app\/data \/app\/temp \/app\/tmp/);
    assert.doesNotMatch(dockerfile, /FFMPEG_URL|ffmpeg\.tar\.xz|johnvansickle\.com|BtbN\/FFmpeg-Builds/);
    assert.doesNotMatch(dockerfile, /AUTH_STORE=s3/);
    assert.match(dockerfile, /VOLUME \["\/app\/auth"\]/);
    assert.match(dockerfile, /EXPOSE 3000/);
    assert.match(dockerfile, /CMD \["npm", "start"\]/);
    assert.match(dockerfile, /process\.env\.PORT\|\|3000/);
    assert.match(guide, /persistent volume to `\/app\/auth`/);
    assert.match(guide, /no external database is required/);
    assert.match(guide, /provider-assigned `PORT`/);
});
test('Heroku health heartbeat is configurable and uses the public health route', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
    assert.match(source, /HEALTHCHECK_AUTO_PING/);
    assert.match(source, /HEALTHCHECK_INTERVAL_MS/);
    assert.match(source, /HEROKU_APP_NAME/);
    assert.match(source, /PAIRING_WEB_PUBLIC_URL/);
    assert.match(source, /RENDER_EXTERNAL_URL/);
    assert.match(source, /RENDER_EXTERNAL_HOSTNAME/);
    assert.match(source, /RAILWAY_PUBLIC_DOMAIN/);
    assert.match(source, /enabled === 'false'/);
    assert.match(source, /10 \* 60 \* 1000/);
    assert.match(source, /startHealthHeartbeat\(\)/);
});

test('automatic web pairing is opt-in and remains limited to a new session', () => {
    const defaults = { startupMode: 'auto', registered: false, hasSessionBundle: false, hasTerminalPairing: false, promptEnabled: false };
    assert.equal(shouldAutoStartPairingWeb(defaults), true);
    assert.equal(shouldAutoStartPairingWeb({ ...defaults, startupMode: 'manual' }), false);
    assert.equal(shouldAutoStartPairingWeb({ ...defaults, registered: true }), false);
    assert.equal(shouldAutoStartPairingWeb({ ...defaults, hasSessionBundle: true }), false);
    assert.equal(shouldAutoStartPairingWeb({ ...defaults, hasTerminalPairing: true }), false);
    assert.equal(shouldAutoStartPairingWeb({ ...defaults, promptEnabled: true }), false);
});

test('terminal QR helper returns a rendered QR for the host console', async () => {
    const output = await renderTerminalQr('LEE TECHBOT host QR pairing test');
    assert.equal(typeof output, 'string');
    assert.ok(output.length > 100);
});
