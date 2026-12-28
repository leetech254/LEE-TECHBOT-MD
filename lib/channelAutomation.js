'use strict';

const CHANNEL_LINKS = Object.freeze([
    Object.freeze({
        name: '💠 ❰ TECH - DIGITAL SOLUTIONS HUB ❱',
        url: 'https://whatsapp.com/channel/0029Vb9GMft7YSd5GfsIyZ2H'
    }),
    Object.freeze({
        name: 'ORBIT GROWTH - GROW FAST',
        url: 'https://whatsapp.com/channel/0029VbBu1EgJUM2iVI3tPE0S'
    })
]);
const REACTION_POOL = Object.freeze(['❤️', '👍', '🔥', '✨', '🙌', '💯', '👏', '🎉', '😍']);
const REACTION_FALLBACK_POOL = Object.freeze(['👍', '❤️']);
const MAX_REMEMBERED_REACTIONS_PER_CHANNEL = 500;

function inviteCodeFromChannelUrl(rawUrl) {
    let url;
    try { url = new URL(rawUrl); } catch { return null; }
    if (url.protocol !== 'https:' || !['whatsapp.com', 'www.whatsapp.com'].includes(url.hostname.toLowerCase())) return null;
    const match = url.pathname.match(/^\/channel\/([A-Za-z0-9]+)\/?$/);
    return match ? match[1] : null;
}

function accountState(state, accountJid) {
    const account = String(accountJid || '').trim().toLowerCase();
    if (!account) throw new TypeError('A linked WhatsApp account JID is required for channel automation.');
    if (!state.accounts || typeof state.accounts !== 'object' || Array.isArray(state.accounts)) state.accounts = {};
    if (!state.accounts[account] || typeof state.accounts[account] !== 'object') {
        state.accounts[account] = { followedCodes: [], channelJids: {}, reacted: {} };
    }
    const record = state.accounts[account];
    if (!Array.isArray(record.followedCodes)) record.followedCodes = [];
    if (!record.channelJids || typeof record.channelJids !== 'object') record.channelJids = {};
    if (!record.reacted || typeof record.reacted !== 'object') record.reacted = {};
    return record;
}

function isNewsletterMetadataParserError(error) {
    const detail = String(error?.message || error || '');
    return /unexpected token|not valid json|unexpected response structure/i.test(detail);
}

function createChannelAutomation({
    channels = CHANNEL_LINKS,
    reactionPool = REACTION_POOL,
    random = Math.random,
    followEnabled = true,
    reactEnabled = true,
    state = {},
    persist = () => {},
    logger = console
} = {}) {
    if (!Array.isArray(reactionPool) || reactionPool.length === 0 || reactionPool.some(item => typeof item !== 'string' || !item.trim())) {
        throw new TypeError('The channel reaction pool must contain at least one non-empty emoji.');
    }
    if (typeof random !== 'function') throw new TypeError('A random-number function is required for channel reactions.');
    const configuredReactionPool = [...reactionPool];
    const inFlight = new Set();

    async function followChannels(socket, accountJid) {
        const record = accountState(state, accountJid);
        const outcomes = [];
        if (typeof socket?.newsletterMetadata !== 'function' || typeof socket?.newsletterFollow !== 'function') {
            logger.warn?.('[channel-auto] This Baileys socket does not support channel follow; skipping the configured channels.');
            return outcomes;
        }

        for (const channel of channels) {
            const inviteCode = inviteCodeFromChannelUrl(channel.url);
            if (!inviteCode) {
                logger.warn?.(`[channel-auto] Invalid configured channel URL; skipping ${channel.name}.`);
                outcomes.push({ name: channel.name, followed: false, error: 'Invalid configured WhatsApp channel URL.' });
                continue;
            }
            const flightKey = `follow:${String(accountJid).toLowerCase()}:${inviteCode}`;
            if (inFlight.has(flightKey)) continue;
            inFlight.add(flightKey);
            try {
                let metadataError;
                let jid = '';
                try {
                    const metadata = await socket.newsletterMetadata('invite', inviteCode);
                    jid = String(metadata?.id || '');
                } catch (error) {
                    metadataError = error;
                    // WhatsApp occasionally returns a binary MEX payload that Baileys
                    // cannot JSON-decode. A previously resolved JID is still safe to
                    // use and keeps follow/reaction automation working across restarts.
                    jid = String(record.channelJids[inviteCode] || '');
                }
                if (!/^\d+@newsletter$/.test(jid)) throw new Error('WhatsApp did not return a valid channel ID for the invite link.');
                if (metadataError) {
                    const detail = String(metadataError?.message || metadataError).slice(0, 180);
                    const level = isNewsletterMetadataParserError(metadataError) ? 'info' : 'warn';
                    logger[level]?.(`[channel-auto] Using cached channel ID for ${channel.name}; live metadata was unavailable: ${detail}`);
                }
                record.channelJids[inviteCode] = jid;
                persist(state);

                if (!followEnabled) {
                    outcomes.push({ name: channel.name, followed: false, disabled: true, jid });
                } else if (!record.followedCodes.includes(inviteCode)) {
                    await socket.newsletterFollow(jid);
                    record.followedCodes.push(inviteCode);
                    persist(state);
                    logger.info?.(`[channel-auto] Followed ${channel.name}.`);
                    outcomes.push({ name: channel.name, followed: true, jid });
                } else {
                    outcomes.push({ name: channel.name, followed: false, alreadyFollowed: true, jid });
                }
            } catch (error) {
                const detail = String(error?.message || error).slice(0, 220);
                logger.warn?.(`[channel-auto] Could not follow ${channel.name}: ${detail}`);
                outcomes.push({ name: channel.name, followed: false, error: detail });
            } finally {
                inFlight.delete(flightKey);
            }
        }
        return outcomes;
    }

    async function handleMessage(socket, message, accountJid, upsertType = 'notify') {
        const key = message?.key || {};
        const jid = String(key.remoteJid || '');
        if (!jid.endsWith('@newsletter')) return false;
        // Never pass channel posts into the bot's ordinary chat-command handler.
        if (upsertType !== 'notify') return true;
        if (!reactEnabled) return true;

        const record = accountState(state, accountJid);
        const allowedJids = new Set(Object.values(record.channelJids));
        if (!allowedJids.has(jid)) return true;
        const serverId = String(key.server_id || key.serverId || '');
        if (!serverId) return true;

        const reacted = Array.isArray(record.reacted[jid]) ? record.reacted[jid] : [];
        record.reacted[jid] = reacted;
        if (reacted.includes(serverId)) return true;

        const flightKey = `react:${String(accountJid).toLowerCase()}:${jid}:${serverId}`;
        if (inFlight.has(flightKey)) return true;
        inFlight.add(flightKey);
        try {
            if (typeof socket?.newsletterReactMessage !== 'function') throw new Error('This Baileys socket does not support channel reactions.');
            const sample = Number(random());
            const index = Number.isFinite(sample)
                ? Math.min(configuredReactionPool.length - 1, Math.max(0, Math.floor(sample * configuredReactionPool.length)))
                : 0;
            const selectedReaction = configuredReactionPool[index];
            let appliedReaction = selectedReaction;
            try {
                await socket.newsletterReactMessage(jid, serverId, selectedReaction);
            } catch (primaryError) {
                let fallbackError = primaryError;
                const fallbacks = REACTION_FALLBACK_POOL.filter(reaction => reaction !== selectedReaction);
                for (const fallback of fallbacks) {
                    try {
                        await socket.newsletterReactMessage(jid, serverId, fallback);
                        appliedReaction = fallback;
                        logger.warn?.(`[channel-auto] Reaction ${selectedReaction} was rejected for ${jid}; used ${fallback} instead.`);
                        fallbackError = null;
                        break;
                    } catch (error) {
                        fallbackError = error;
                    }
                }
                if (fallbackError) throw primaryError;
            }
            reacted.push(serverId);
            if (reacted.length > MAX_REMEMBERED_REACTIONS_PER_CHANNEL) reacted.splice(0, reacted.length - MAX_REMEMBERED_REACTIONS_PER_CHANNEL);
            persist(state);
            logger.info?.(`[channel-auto] Reacted ${appliedReaction} to a new post in ${jid}.`);
        } catch (error) {
            logger.warn?.(`[channel-auto] Could not react to channel post ${serverId}: ${String(error?.message || error).slice(0, 220)}`);
        } finally {
            inFlight.delete(flightKey);
        }
        return true;
    }

    return { followChannels, handleMessage };
}

module.exports = {
    CHANNEL_LINKS,
    REACTION_POOL,
    REACTION_FALLBACK_POOL,
    inviteCodeFromChannelUrl,
    createChannelAutomation,
    MAX_REMEMBERED_REACTIONS_PER_CHANNEL
};
