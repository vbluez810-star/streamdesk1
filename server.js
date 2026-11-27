const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { WebSocketServer, WebSocket } = require('ws');

const PORT = Number(process.env.PORT || 8787);
const HOST = '0.0.0.0';
const PAGE_PATH = path.join(__dirname, 'streamdesk.html');
const AUDIO_SCRIPT = path.join(__dirname, 'audio.ps1');
const pairingCode = process.env.PAIRING_CODE || 'xinchao';
if (!/^[A-Za-z0-9_-]{8,64}$/.test(pairingCode)) {
    throw new Error('PAIRING_CODE must contain 8-64 ASCII letters, numbers, underscores, or hyphens.');
}
const clients = new Set();
const authAttempts = new Map();
let volume = 50;
let muted = false;
let volumeTimer = null;
let pendingVolume = null;
let volumeCommandQueue = Promise.resolve();
let lastCpuSample = readCpuSample();
let currentMedia = null;
let mediaUpdatedAt = 0;

function getLocalAddresses() {
    const addresses = [];
    for (const entries of Object.values(os.networkInterfaces())) {
        for (const entry of entries || []) {
            if (entry.family === 'IPv4' && !entry.internal) addresses.push(entry.address);
        }
    }
    return addresses;
}

function runPowerShell(args) {
    return new Promise((resolve, reject) => {
        const child = spawn('powershell.exe', [
            '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
            '-File', AUDIO_SCRIPT, ...args.map(String)
        ], { windowsHide: true });
        let stdout = '';
        let stderr = '';
        child.stdout.setEncoding('utf8').on('data', data => { stdout += data; });
        child.stderr.setEncoding('utf8').on('data', data => { stderr += data; });
        child.on('error', reject);
        child.on('close', code => {
            if (code !== 0) {
                reject(new Error(stderr.trim() || `PowerShell exited with code ${code}`));
                return;
            }
            resolve(stdout.trim());
        });
    });
}

function readCpuSample() {
    const cpus = os.cpus();
    const total = cpus.reduce((sum, cpu) => {
        return sum + Object.values(cpu.times).reduce((a, b) => a + b, 0);
    }, 0);
    const idle = cpus.reduce((sum, cpu) => sum + cpu.times.idle, 0);
    return { total, idle };
}

function readCpuUsage() {
    const current = readCpuSample();
    const totalDelta = current.total - lastCpuSample.total;
    const idleDelta = current.idle - lastCpuSample.idle;
    lastCpuSample = current;
    return totalDelta > 0 ? Math.round((1 - idleDelta / totalDelta) * 100) : 0;
}

function sendToClient(client, message) {
    if (client.readyState === WebSocket.OPEN) client.send(JSON.stringify(message));
}

function sanitizeMedia(media) {
    if (!media || typeof media !== 'object' || typeof media.title !== 'string' || !media.title.trim()) {
        return null;
    }
    const thumbnail = typeof media.thumbnail === 'string' &&
        /^https:\/\/(i\.ytimg\.com|img\.youtube\.com)\//.test(media.thumbnail)
        ? media.thumbnail.slice(0, 2048)
        : '';
    return {
        title: media.title.trim().slice(0, 160),
        artist: typeof media.artist === 'string' ? media.artist.trim().slice(0, 120) : '',
        thumbnail,
        isPlaying: media.isPlaying === true,
        currentTime: Number.isFinite(media.currentTime) ? Math.max(0, media.currentTime) : 0,
        duration: Number.isFinite(media.duration) ? Math.max(0, media.duration) : 0
    };
}

function broadcastMedia() {
    for (const client of clients) sendToClient(client, { type: 'now_playing', media: currentMedia });
}

function broadcastExtensionStatus() {
    const connected = Array.from(clients).some(client => client.clientType === 'youtube-extension');
    for (const client of clients) sendToClient(client, { type: 'extension_status', connected });
}

function sendCommandError(client, error) {
    sendToClient(client, { type: 'command_error', message: error.message });
}

function isValidPairingCode(input) {
    if (typeof input !== 'string' || input.length !== pairingCode.length ||
        !/^[A-Za-z0-9_-]{8,64}$/.test(input)) return false;
    return crypto.timingSafeEqual(Buffer.from(input, 'utf8'), Buffer.from(pairingCode, 'utf8'));
}

function authorize(client, token, clientType) {
    const address = client._socket.remoteAddress || 'unknown';
    const now = Date.now();
    const recentAttempts = (authAttempts.get(address) || []).filter(time => now - time < 60000);
    if (recentAttempts.length >= 5) {
        sendToClient(client, { type: 'auth_error' });
        client.close(1008, 'Too many attempts');
        return;
    }
    recentAttempts.push(now);
    authAttempts.set(address, recentAttempts);
    if (!isValidPairingCode(token)) {
        sendToClient(client, { type: 'auth_error' });
        client.close(1008, 'Unauthorized');
        return;
    }
    client.authenticated = true;
    client.clientType = clientType === 'youtube-extension' ? 'youtube-extension' : 'app';
    clients.add(client);
    sendToClient(client, { type: 'auth_ok' });
    sendStats(client, readCpuUsage());
    sendToClient(client, { type: 'now_playing', media: currentMedia });
    broadcastExtensionStatus();
}

function handleCommand(client, message) {
    const { action, value } = message;
    let task;
    if (action === 'get_devices') {
        runPowerShell(['get-devices']).then(result => {
            sendToClient(client, { type: 'devices', ...JSON.parse(result) });
        }).catch(error => {
            console.error('Could not read Windows device status:', error.message);
            sendToClient(client, {
                type: 'devices_error',
                message: 'Không thể đọc thông tin thiết bị từ Windows.'
            });
        });
        return;
    } else if (action === 'open_url' && isAllowedUrl(value)) {
        task = runPowerShell(['open-url', value]);
    } else if (action === 'media' && ['playpause', 'nexttrack'].includes(value)) {
        task = runPowerShell(['media', value]);
    } else if (action === 'hotkey' && Array.isArray(value) && value.length === 2 &&
               value[0] === 'win' && value[1] === 'd') {
        task = runPowerShell(['desktop']);
    } else if (action === 'lock_pc') {
        task = runPowerShell(['lock']);
    } else if (action === 'set_volume' && typeof value === 'number' && Number.isFinite(value)) {
        pendingVolume = Math.max(0, Math.min(100, Math.round(value)));
        clearTimeout(volumeTimer);
        volumeTimer = setTimeout(() => {
            const nextVolume = pendingVolume;
            volumeCommandQueue = volumeCommandQueue.catch(() => {}).then(() => {
                return runPowerShell(['set-volume', nextVolume]);
            }).then(() => {
                volume = nextVolume;
                muted = nextVolume === 0;
            }).catch(error => {
                console.error('Command failed (set_volume):', error.message);
                sendCommandError(client, new Error('Không thể thay đổi âm lượng trên PC.'));
            });
        }, 120);
        return;
    } else if (action === 'toggle_mute') {
        task = runPowerShell(['toggle-mute']).then(result => {
            muted = result.trim().toLowerCase() === 'true';
        });
    } else {
        sendCommandError(client, new Error('Lệnh không hợp lệ hoặc không được hỗ trợ.'));
        return;
    }

    function isAllowedUrl(value) {
        if (typeof value !== 'string' || value.length > 2048) return false;
        try {
            const url = new URL(value);
            return ['http:', 'https:'].includes(url.protocol) &&
                Boolean(url.hostname) &&
                !url.username &&
                !url.password;
        } catch {
            return false;
        }
    }

    task.catch(error => {
        console.error(`Command failed (${action}):`, error.message);
        sendCommandError(client, new Error('Lệnh thất bại trên PC.'));
    });
}

function sendStats(client, cpuUsage) {
    const totalMemory = os.totalmem();
    const usedMemory = totalMemory - os.freemem();
    sendToClient(client, {
        type: 'stats',
        cpu: cpuUsage,
        ram: Math.round((usedMemory / totalMemory) * 100),
        volume,
        muted
    });
}

const server = http.createServer((request, response) => {
    if (request.method !== 'GET' || !['/', '/streamdesk.html'].includes(request.url)) {
        response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        response.end('Not found');
        return;
    }
    fs.readFile(PAGE_PATH, (error, content) => {
        if (error) {
            response.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
            response.end('Could not load StreamDesk page.');
            return;
        }
        response.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store'
        });
        response.end(content);
    });
});

const webSocketServer = new WebSocketServer({ server, path: '/ws' });
webSocketServer.on('connection', client => {
    client.authenticated = false;
    const authTimer = setTimeout(() => {
        if (!client.authenticated) client.close(1008, 'Authentication required');
    }, 10000);
    client.on('message', data => {
        let message;
        try {
            message = JSON.parse(data.toString());
        } catch {
            sendCommandError(client, new Error('Dữ liệu gửi lên không hợp lệ.'));
            return;
        }
        if (!client.authenticated) {
            if (message.type === 'auth') authorize(client, message.token, message.clientType);
            else client.close(1008, 'Authentication required');
            if (client.authenticated) clearTimeout(authTimer);
            return;
        }
        if (message.type === 'media_update') {
            if (client.clientType !== 'youtube-extension') {
                sendCommandError(client, new Error('Chỉ extension YouTube mới được gửi metadata.'));
                return;
            }
            currentMedia = sanitizeMedia(message.media);
            mediaUpdatedAt = Date.now();
            broadcastMedia();
            return;
        }
        handleCommand(client, message);
    });
    client.on('close', () => {
        clearTimeout(authTimer);
        clients.delete(client);
        if (client.clientType === 'youtube-extension') broadcastExtensionStatus();
    });
});

setInterval(() => {
    const cpuUsage = readCpuUsage();
    for (const client of clients) sendStats(client, cpuUsage);
}, 2000);

setInterval(() => {
    if (currentMedia && Date.now() - mediaUpdatedAt > 10000) {
        currentMedia = null;
        broadcastMedia();
    }
}, 3000);

runPowerShell(['get-status']).then(result => {
    const status = JSON.parse(result);
    volume = status.volume;
    muted = status.muted;
}).catch(error => {
    console.error('Could not read Windows audio status:', error.message);
});

server.listen(PORT, HOST, () => {
    console.log('\nStreamDesk đang chạy. Mở trên PC hoặc điện thoại cùng Wi-Fi:');
    console.log(`  PC: http://127.0.0.1:${PORT}`);
    for (const address of getLocalAddresses()) {
        console.log(`  Wi-Fi/LAN: http://${address}:${PORT}`);
    }
    console.log(`\nMã ghép nối: ${pairingCode}`);
    console.log('Chỉ dùng trên mạng Wi-Fi đáng tin cậy; không chuyển tiếp cổng này ra Internet. Nhấn Ctrl+C để dừng.\n');
});
