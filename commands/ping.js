const os = require('os');
const settings = require('../settings.js');

function formatTime(seconds) {
    const days = Math.floor(seconds / (24 * 60 * 60));
    seconds = seconds % (24 * 60 * 60);
    const hours = Math.floor(seconds / (60 * 60));
    seconds = seconds % (60 * 60);
    const minutes = Math.floor(seconds / 60);
    seconds = Math.floor(seconds % 60);

    let time = '';
    if (days > 0) time += `${days}d `;
    if (hours > 0) time += `${hours}h `;
    if (minutes > 0) time += `${minutes}m `;
    if (seconds > 0 || time === '') time += `${seconds}s`;

    return time.trim();
}

async function pingCommand(sock, chatId, message) {
    try {
        // Two adjacent local timestamps always produce 0 ms. Measure a
        // lightweight Baileys transport request instead, without sending a
        // second visible chat message.
        let ping = 1;
        try {
            if (typeof sock.sendPresenceUpdate === 'function') {
                const start = process.hrtime.bigint();
                await sock.sendPresenceUpdate('available', chatId);
                ping = Math.max(1, Math.round(Number(process.hrtime.bigint() - start) / 1e6));
            } else if (typeof sock.presenceSubscribe === 'function') {
                const start = process.hrtime.bigint();
                await sock.presenceSubscribe(chatId);
                ping = Math.max(1, Math.round(Number(process.hrtime.bigint() - start) / 1e6));
            }
        } catch (probeError) {
            console.warn('Ping transport probe failed; using local fallback:', probeError.message || probeError);
        }
        global.lastCommandLatencyMs = ping;

        const uptimeInSeconds = process.uptime();
        const uptimeFormatted = formatTime(uptimeInSeconds);

        const botInfo = `Pong!

┏━━〔 🤖 **LEE TECH𝐁𝐨𝐭-𝐌𝐃** 〕━━┓
┃ 🚀 Ping     : ${ping} ms
┃ ⏱️ Uptime   : ${uptimeFormatted}
┃ 🔖 Version  : v${settings.version}
┗━━━━━━━━━━━━━━━━━━━┛`.trim();

        // Send one atomic response. A second self-chat send could fail during
        // the post-connection warmup and incorrectly produce a failure notice
        // after the successful Pong had already been delivered.
        await sock.sendMessage(chatId, { text: botInfo }, { quoted: message });

    } catch (error) {
        console.error('Error in ping command:', error);
        await sock.sendMessage(chatId, { text: '❌ Failed to get bot status.' });
    }
}

module.exports = pingCommand;
