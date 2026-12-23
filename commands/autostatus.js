const { existsSync, readFileSync } = require('fs');
const path = require('path');
const isOwnerOrSudo = require('../lib/isOwner');
const { DATA_DIR, ensureRuntimeDirs, atomicWriteJson } = require('../lib/runtime');

const channelInfo = {
    contextInfo: {
        forwardingScore: 1,
        isForwarded: true,
        forwardedNewsletterMessageInfo: {
            newsletterJid: '120363404186001130@newsletter',
            newsletterName: 'LEE TECHBot MD',
            serverMessageId: -1
        }
    }
};

const configPath = path.join(DATA_DIR, 'autoStatus.json');
const processedStatuses = new Set();
const processingStatuses = new Set();
const defaultConfig = Object.freeze({ enabled: false, reactOn: false, emoji: 'random' });

function ensureConfigFile() {
    ensureRuntimeDirs();
    if (!existsSync(configPath)) atomicWriteJson(configPath, defaultConfig);
}

function readConfig() {
    ensureConfigFile();
    try {
        const parsed = JSON.parse(readFileSync(configPath, 'utf8'));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid auto status configuration');
        return { ...defaultConfig, ...parsed };
    } catch (error) {
        console.warn(`[autostatus] Resetting unavailable or invalid configuration: ${error.message || error}`);
        atomicWriteJson(configPath, defaultConfig);
        return { ...defaultConfig };
    }
}

function writeConfig(config) {
    ensureConfigFile();
    atomicWriteJson(configPath, { ...defaultConfig, ...config });
}

// Initialize the file when possible, but do not prevent the bot from starting
// if the panel briefly has not mounted its persistent directory yet.
try {
    ensureConfigFile();
} catch (error) {
    console.warn(`[autostatus] State file will be created on first use: ${error.message || error}`);
}

async function autoStatusCommand(sock, chatId, msg, args) {
    try {
        const senderId = msg.key.participant || msg.key.remoteJid;
        const isOwner = await isOwnerOrSudo(senderId, sock, chatId);
        
        if (!msg.key.fromMe && !isOwner) {
            return await sock.sendMessage(chatId, { text: '❌ This command can only be used by the owner!', ...channelInfo });
        }

        let config = readConfig();
        const normalizedArgs = Array.isArray(args)
            ? args.map((arg) => String(arg || '').trim()).filter(Boolean)
            : [];

        if (normalizedArgs.length === 0 || (normalizedArgs.length === 1 && normalizedArgs[0].toLowerCase() === 'status')) {
            const status = config.enabled ? 'ON ✅' : 'OFF ❌';
            const reactStatus = config.reactOn ? 'ON ✅' : 'OFF ❌';
            const currentEmoji = config.emoji === 'random' ? 'Random 🎲' : config.emoji;
            
            return await sock.sendMessage(chatId, { 
                text: `🔄 *AUTO STATUS SETTINGS*\n\n👀 *Auto View:* ${status}\n💫 *Auto React:* ${reactStatus}\n🎭 *Reaction Emoji:* ${currentEmoji}\n\n*Commands:*\n➤ .autostatus on/off\n➤ .autostatus react on/off\n➤ .autostatus emoji <emoji/random>`,
                ...channelInfo
            });
        }

        const command = normalizedArgs[0].toLowerCase();
        let message = '';

        switch (command) {
            case 'on':
                config.enabled = true;
                message = '✅ *Auto-View Enabled!*';
                break;
            case 'off':
                config.enabled = false;
                message = '❌ *Auto-View Disabled!*';
                break;
            case 'react':
                if (!normalizedArgs[1] || !['on', 'off'].includes(normalizedArgs[1].toLowerCase())) {
                    return await sock.sendMessage(chatId, { text: '❌ Use: *.autostatus react on/off*', ...channelInfo });
                }
                config.reactOn = normalizedArgs[1].toLowerCase() === 'on';
                message = config.reactOn ? '💫 *Auto-React Enabled!*' : '❌ *Auto-React Disabled!*';
                break;
            case 'emoji':
                if (!normalizedArgs[1]) return await sock.sendMessage(chatId, { text: '❌ Provide an emoji or "random"', ...channelInfo });
                config.emoji = normalizedArgs[1].toLowerCase() === 'random' ? 'random' : normalizedArgs[1];
                message = `🎭 *Emoji Updated to:* ${config.emoji === 'random' ? 'Random 🎲' : config.emoji}`;
                break;
            default:
                return await sock.sendMessage(chatId, { text: '❌ Invalid command!', ...channelInfo });
        }

        writeConfig(config);
        await sock.sendMessage(chatId, { text: message, ...channelInfo });

    } catch (error) {
        console.error('Error in autostatus command:', error);
    }
}

async function reactToStatus(sock, statusKey, emoji) {
    try {
        // Baileys 7.2+ recognizes this as a Status reaction only when the
        // envelope is sent to status@broadcast. It then fans the reaction
        // out to statusKey.participant and the bot's other devices. Sending
        // directly to the participant creates a normal chat reaction and is
        // not displayed on the WhatsApp Status.
        if (!statusKey?.id || !statusKey?.participant || typeof sock.sendMessage !== 'function') return false;
        await sock.sendMessage('status@broadcast', {
            react: { text: emoji, key: statusKey }
        });
        return true;
    } catch (err) {
        console.warn('[autostatus] Status reaction failed:', err.message || err);
        return false;
    }
}

function statusMessages(status) {
    if (Array.isArray(status?.messages)) return status.messages;
    if (status?.key) return [status];
    return [];
}

async function readStatus(sock, key) {
    if (!key?.id || typeof sock.readMessages !== 'function') return false;
    try {
        await sock.readMessages([key]);
        return true;
    } catch (error) {
        const text = String(error?.message || error).toLowerCase();
        if (text.includes('rate') || text.includes('overlimit') || text.includes('429')) {
            await new Promise((resolve) => setTimeout(resolve, 1000));
            try {
                await sock.readMessages([key]);
                return true;
            } catch (retryError) {
                console.warn('[autostatus] Status view retry failed:', retryError.message || retryError);
            }
        } else {
            console.warn('[autostatus] Status view failed:', error.message || error);
        }
        return false;
    }
}

async function handleStatusUpdate(sock, status) {
    try {
        const config = readConfig();

        if (!config.enabled && !config.reactOn) return;

        const messages = statusMessages(status);
        const randomEmojis = ['💚', '🔥', '😂', '😍', '👍', '💯', '✨', '🎉', '🙌', '😎', '❤️', '🥰', '🙏'];

        for (const msg of messages) {
            const key = msg?.key;
            // `messages.upsert` includes remoteJid, while some Baileys status
            // events provide the same status key without it. This handler is
            // only called from status event listeners, so do not discard the
            // latter shape.
            if (!key || (key.remoteJid && key.remoteJid !== 'status@broadcast')) continue;
            const statusId = String(key.id || '');
            if (!statusId || processedStatuses.has(statusId) || processingStatuses.has(statusId)) continue;
            processingStatuses.add(statusId);
            try {
                if (config.enabled) await readStatus(sock, key);
                if (config.reactOn) {
                    const emoji = config.emoji === 'random'
                        ? randomEmojis[Math.floor(Math.random() * randomEmojis.length)]
                        : String(config.emoji || '👍');
                    await reactToStatus(sock, key, emoji);
                }
                processedStatuses.add(statusId);
                while (processedStatuses.size > 100) {
                    const firstItem = processedStatuses.values().next().value;
                    processedStatuses.delete(firstItem);
                }
            } finally {
                processingStatuses.delete(statusId);
            }
        }
    } catch (error) {
        console.error('❌ Status Error:', error.message);
    }
}

module.exports = {
    autoStatusCommand,
    handleStatusUpdate
};
