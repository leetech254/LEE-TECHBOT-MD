'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');

test('dispatcher guards null and non-notify updates before reading messages', () => {
    assert.match(source, /const \{ messages, type \} = messageUpdate \|\| \{\}/);
    assert.match(source, /const message = Array\.isArray\(messages\) \? messages\[0\] : null/);
});

test('dispatcher ignores messages without a valid remote JID', () => {
    assert.match(source, /typeof message\.key\?\.remoteJid !== 'string' \|\| !message\.key\.remoteJid/);
});

test('dispatcher normalizes non-string message text safely', () => {
    assert.match(source, /let userMessage = String\(extractedText\)/);
    assert.match(source, /const rawText = String\(message\.message\?\.conversation/);
});

test('owner command routes call the imported handlers', () => {
    assert.match(source, /await creategroupCommand\(sock, chatId, message, isOwnerOrSudoCheck, groupName\)/);
    assert.match(source, /await decryptCommand\(sock, chatId, message, isOwnerOrSudoCheck, decryptArgs\)/);
    assert.match(source, /await handleTicTacToeMove\(sock, chatId, senderId, String\(position\)\)/);
    assert.doesNotMatch(source, /\bcreateGroupCommand\(/);
    assert.doesNotMatch(source, /\bdecrypt\(/);
    assert.doesNotMatch(source, /\btictactoeMove\(/);
});

test('tic-tac-toe move route validates positions before dispatch', () => {
    assert.match(source, /!Number\.isInteger\(position\) \|\| position < 1 \|\| position > 9/);
});

test('command failures are recorded and reported instead of swallowed silently', () => {
    assert.match(source, /async function reportCommandExecutionError\(sock, messageUpdate, error\)/);
    assert.match(source, /await reportCommandExecutionError\(sock, messageUpdate, error\)/);
    assert.match(source, /healthMetrics\.recordError\(\)/);
    assert.match(source, /I received that command, but could not complete it/);
    assert.match(source, /Could not send command error reply/);
    assert.match(source, /This function is called from the outermost dispatcher catch/);
});

test('command status reactions cover fast, normal, and failed command paths', () => {
    assert.match(source, /reactCommandStatus\(sock, failedReactionMessage, false\)/);
    assert.match(source, /reactCommandStatus\(sock, message, true\)/);
    assert.match(source, /reactCommandStatus\(sock, message, commandExecuted === true\)/);
    assert.match(source, /const \{ addCommandReaction, reactCommandStatus, handleAreactCommand \}/);
});

test('translate commands do not bypass centralized completion handling', () => {
    assert.match(source, /await handleTranslateCommand\(sock, chatId, message, userMessage\.slice\(commandLength\)\);\s*commandExecuted = true;\s*break;/);
});

test('newsletter chats route ID commands before channel automation returns', () => {
    assert.match(source, /if \(chatId\.endsWith\('@newsletter'\)\)/);
    assert.match(source, /channelCommandText/);
    assert.match(source, /\^\\\.\(\?:lid\|channel-id\|jid\)/);
    assert.match(source, /await idCommand\(sock, chatId, message\)/);
});

test('self-chat messages are not discarded by an outgoing message ID prefix', () => {
    const indexSource = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
    assert.doesNotMatch(indexSource, /mek\.key\?\.id\?\.startsWith\('BAE5'\)/);
    assert.match(indexSource, /BAE5 IDs are valid for/);
});

test('background WhatsApp handlers and store writes use rejection-safe boundaries', () => {
    const indexSource = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
    assert.match(indexSource, /function runSafely\(label, task\)/);
    assert.match(indexSource, /void runSafely\('group-participants\.update'/);
    assert.match(indexSource, /void runSafely\('status\.update'/);
    assert.match(indexSource, /Periodic write failed/);
});

test('asynchronous antidelete persistence failures cannot become unhandled rejections', () => {
    assert.match(source, /Promise\.resolve\(storeMessage\(sock, message\)\)\.catch/);
    assert.match(source, /\[antidelete\] Message persistence failed/);
});

test('autoread acknowledgement cannot block the command router indefinitely', () => {
    assert.match(source, /Promise\.race\(\[\s*handleAutoread\(sock, message\)/);
    assert.match(source, /setTimeout\(resolve, 5000\)/);
});
