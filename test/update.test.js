'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const updater = require('../commands/update');

test('updater accepts HTTPS URLs and rejects unsafe schemes', () => {
    assert.equal(updater.isSafeUpdateUrl('https://github.com/example/repo/archive/main.zip'), true);
    assert.equal(updater.isSafeUpdateUrl('http://github.com/example/repo/archive/main.zip'), false);
    assert.equal(updater.isSafeUpdateUrl('file:///tmp/update.zip'), false);
    assert.equal(updater.isSafeUpdateUrl('not a URL'), false);
});

test('updater exposes safe helper APIs', () => {
    assert.equal(typeof updater.downloadFile, 'function');
    assert.equal(typeof updater.updateViaGit, 'function');
    assert.equal(typeof updater.updateViaZip, 'function');
    assert.equal(typeof updater.writeRestartNotice, 'function');
    assert.equal(typeof updater.usesManagedProcessSupervisor, 'function');
    assert.equal(typeof updater.restartProcess, 'function');
});

test('update restart aborts safely when the session backup barrier fails', async () => {
    const previousBarrier = global.__flushDurableAuthBeforeRestart;
    const previousRestarting = global.__updateRestarting;
    global.__flushDurableAuthBeforeRestart = async () => { throw new Error('PostgreSQL unavailable'); };
    try {
        await assert.rejects(updater.restartProcess(), /PostgreSQL unavailable/);
        assert.equal(global.__updateRestarting, false);
    } finally {
        if (previousBarrier) global.__flushDurableAuthBeforeRestart = previousBarrier;
        else delete global.__flushDurableAuthBeforeRestart;
        if (previousRestarting === undefined) delete global.__updateRestarting;
        else global.__updateRestarting = previousRestarting;
    }
});

test('host restart detection uses the platform supervisor instead of starting a competing child', () => {
    assert.equal(updater.usesManagedProcessSupervisor({ SERVER_PORT: '25034' }), true);
    assert.equal(updater.usesManagedProcessSupervisor({ DYNO: 'web.1' }), true);
    assert.equal(updater.usesManagedProcessSupervisor({ RENDER: 'true' }), true);
    assert.equal(updater.usesManagedProcessSupervisor({ RAILWAY_ENVIRONMENT: 'production' }), true);
    assert.equal(updater.usesManagedProcessSupervisor({}), false);
});

test('restart notice records the initiating chat and revision', () => {
    const noticePath = path.join(process.cwd(), 'data', '.pending-restart-notice.json');
    const previous = fs.existsSync(noticePath) ? fs.readFileSync(noticePath) : null;
    try {
        assert.equal(updater.writeRestartNotice('99887766@lid', '2.0.0', 'abc123'), noticePath);
        const payload = JSON.parse(fs.readFileSync(noticePath, 'utf8'));
        assert.equal(payload.targetJid, '99887766@lid');
        assert.equal(payload.version, '2.0.0');
        assert.equal(payload.revision, 'abc123');
        assert.equal(typeof payload.createdAt, 'string');
    } finally {
        if (previous) fs.writeFileSync(noticePath, previous); else fs.rmSync(noticePath, { force: true });
    }
});

test('archive safety allows the destination root but rejects traversal', () => {
    assert.doesNotThrow(() => updater.assertInside('/tmp/update-root', '/tmp/update-root'));
    assert.doesNotThrow(() => updater.assertInside('/tmp/update-root', '/tmp/update-root/project/file.js'));
    assert.throws(() => updater.assertInside('/tmp/update-root', '/tmp/update-root/../outside'));
});

test('runtime settings are treated as preserved paths', () => {
    assert.equal(updater.isPreservedPath('.env'), true);
    assert.equal(updater.isPreservedPath('env'), true);
    assert.equal(updater.isPreservedPath('config.env'), true);
    assert.equal(updater.isPreservedPath('data/userGroupData.json'), true);
    assert.equal(updater.isPreservedPath('data/autoStatus.json'), true);
    assert.equal(updater.isPreservedPath('data/channel-auto-state.json'), true);
    assert.equal(updater.isPreservedPath('session/creds.json'), true);
    assert.equal(updater.isPreservedPath('commands/update.js'), false);
});

test('Git porcelain parsing preserves leading status spaces and complete runtime paths', () => {
    const paths = updater.parseGitStatusPaths(' M data/userGroupData.json\n?? data/newRuntime.json\n M commands/example.js\n');
    assert.deepEqual(paths, ['data/userGroupData.json', 'data/newRuntime.json', 'commands/example.js']);
    assert.deepEqual(paths.filter(item => !updater.isPreservedPath(item)), ['commands/example.js']);
});

test('project-local npm cache files do not block updates but npm configuration files do', () => {
    assert.equal(updater.isIgnorableLocalPath('.npm/_cacache/CACHEDIR.TAG'), true);
    assert.equal(updater.isIgnorableLocalPath('.npm/_cacache/content-v2/sha512/example'), true);
    assert.equal(updater.isIgnorableLocalPath('.npmrc'), false);
    assert.equal(updater.isIgnorableLocalPath('commands/update.js'), false);
});

test('update safety accepts files already equal to target main but rejects divergent local-only files', async () => {
    assert.equal(await updater.matchesGitRevision('lib/storagePaths.js', 'HEAD'), true);
    const localOnlyName = `.updater-test-${process.pid}-${Date.now()}.txt`;
    const localOnlyPath = path.join(process.cwd(), localOnlyName);
    fs.writeFileSync(localOnlyPath, 'local-only content');
    try {
        assert.equal(await updater.matchesGitRevision(localOnlyName, 'HEAD'), false);
    } finally {
        fs.rmSync(localOnlyPath, { force: true });
    }
});

test('preservation snapshot can be created and restored safely', () => {
    const snapshot = updater.snapshotPreservedFiles();
    assert.ok(snapshot.snapshotRoot);
    assert.ok(Array.isArray(snapshot.copied));
    assert.ok(snapshot.copied.includes('.env') || snapshot.copied.includes('data/'));
    assert.doesNotThrow(() => updater.restorePreservedFiles(snapshot));
    assert.doesNotThrow(() => updater.restorePreservedFiles(snapshot));
});
