const path = require('path');
const { DATA_DIR, ensureRuntimeDirs, readJson, atomicWriteJson } = require('./runtime');

// List of emojis for command reactions
const commandEmojis = ['⏳'];

// Path for storing auto-reaction state
const USER_GROUP_DATA = path.join(DATA_DIR, 'userGroupData.json');

// Load auto-reaction state from file
function loadAutoReactionState() {
    try {
        const data = readJson(USER_GROUP_DATA, {});
        return data.autoReaction === true;
    } catch (error) {
        console.error('Error loading auto-reaction state:', error);
    }
    return false;
}

// Save auto-reaction state to file
function saveAutoReactionState(state) {
    try {
        ensureRuntimeDirs();
        const data = readJson(USER_GROUP_DATA, { groups: [], chatbot: {} });
        data.autoReaction = state;
        atomicWriteJson(USER_GROUP_DATA, data);
        return true;
    } catch (error) {
        console.error('Error saving auto-reaction state:', error);
        return false;
    }
}

// Store auto-reaction state
let isAutoReactionEnabled = loadAutoReactionState();

function getRandomEmoji() {
    return commandEmojis[0];
}

// Function to add reaction to a command message
async function addCommandReaction(sock, message) {
    try {
        if (!isAutoReactionEnabled || !message?.key?.id) return;
        
        const emoji = getRandomEmoji();
        await sock.sendMessage(message.key.remoteJid, {
            react: {
                text: emoji,
                key: message.key
            }
        });
    } catch (error) {
        console.error('Error adding command reaction:', error);
    }
}

// Mark every routed command with its execution result. This is intentionally
// separate from addCommandReaction: .areact controls the legacy ⏳ reaction,
// while command status feedback should always be available and must never make
// an otherwise successful command fail.
async function reactCommandStatus(sock, message, succeeded) {
    try {
        const remoteJid = message?.key?.remoteJid;
        const messageId = message?.key?.id;
        if (!remoteJid || !messageId || !sock?.sendMessage) return false;
        await sock.sendMessage(remoteJid, {
            react: {
                text: succeeded ? '✅' : '❌',
                key: message.key
            }
        });
        return true;
    } catch (error) {
        console.error('Error adding command status reaction:', error?.message || error);
        return false;
    }
}

// Function to handle areact command
async function handleAreactCommand(sock, chatId, message, isOwner) {
    try {
        if (!isOwner) {
            await sock.sendMessage(chatId, { 
                text: '❌ This command is only available for the owner!',
                quoted: message
            });
            return;
        }

        const text = message.message?.conversation || message.message?.extendedTextMessage?.text || '';
        const args = String(text).trim().split(/\s+/).filter(Boolean);
        const action = args[1]?.toLowerCase();

        if (action === 'on') {
            isAutoReactionEnabled = true;
            if (!saveAutoReactionState(true)) throw new Error('Could not persist auto-reaction state');
            await sock.sendMessage(chatId, { 
                text: '✅ Auto-reactions have been enabled globally',
                quoted: message
            });
        } else if (action === 'off') {
            isAutoReactionEnabled = false;
            if (!saveAutoReactionState(false)) throw new Error('Could not persist auto-reaction state');
            await sock.sendMessage(chatId, { 
                text: '✅ Auto-reactions have been disabled globally',
                quoted: message
            });
        } else {
            const currentState = isAutoReactionEnabled ? 'enabled' : 'disabled';
            await sock.sendMessage(chatId, { 
                text: `Auto-reactions are currently ${currentState} globally.\n\nUse:\n.areact on - Enable auto-reactions\n.areact off - Disable auto-reactions`,
                quoted: message
            });
        }
    } catch (error) {
        console.error('Error handling areact command:', error);
        await sock.sendMessage(chatId, { 
            text: '❌ Error controlling auto-reactions',
            quoted: message
        });
    }
}

module.exports = {
    addCommandReaction,
    reactCommandStatus,
    handleAreactCommand
};
