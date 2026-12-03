require('dotenv').config();

const { Client } = require('discord.js-selfbot-youtsuho-v13');
const fs = require('fs');
const http = require('http');
const path = require('path');

// =============================================================
// HELPERS & CONFIG
// =============================================================
function parseBool(val, def = false) {
  if (val === undefined || val === null || val === '') return def;
  if (typeof val === 'boolean') return val;
  return ['1', 'true', 'yes', 'y', 'on'].includes(String(val).toLowerCase());
}
function parseIntSafe(val, def) {
  const n = parseInt(val, 10);
  return Number.isNaN(n) ? def : n;
}
function maskToken(t) {
  if (!t) return '(empty)';
  return t.length < 12 ? t.slice(0, 3) + '...' : t.slice(0, 6) + '...' + t.slice(-4);
}
function getDefaultAvatar(userId) {
  try {
    const idx = userId ? Number((BigInt(userId) >> 22n) % 6n) : 0;
    return `https://cdn.discordapp.com/embed/avatars/${idx}.png`;
  } catch {
    return 'https://cdn.discordapp.com/embed/avatars/0.png';
  }
}
const isSnowflake = (v) => /^\d{15,25}$/.test(String(v || ''));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const CONFIG = {
  voiceChannelId:        process.env.VOICE_CHANNEL_ID || '',
  streamerUserId:        process.env.STREAMER_USER_ID || '',
  selfMute:              parseBool(process.env.SELF_MUTE, true),
  selfDeaf:              parseBool(process.env.SELF_DEAF, false),
  autoReconnect:         parseBool(process.env.AUTO_RECONNECT, true),
  reconnectDelayMs:      parseIntSafe(process.env.RECONNECT_DELAY_MS, 10000),
  reconnectMaxDelayMs:   parseIntSafe(process.env.RECONNECT_MAX_DELAY_MS, 60000),
  reconnectBackoff:      1.5,
  healthCheckIntervalMs: parseIntSafe(process.env.HEALTH_CHECK_INTERVAL_MS, 15000),
  checkStreamIntervalMs: parseIntSafe(process.env.CHECK_STREAM_INTERVAL_MS, 5000),
  voiceJoinRetryDelayMs: parseIntSafe(process.env.VOICE_JOIN_RETRY_DELAY_MS, 3000),
  voiceJoinMaxRetries:   parseIntSafe(process.env.VOICE_JOIN_MAX_RETRIES, 5),
  logLevel:              (process.env.LOG_LEVEL || 'info').toLowerCase(),
  tokensFile:            process.env.TOKENS_FILE || path.join(__dirname, 'tokens.txt'),
  dashboardEnabled:      parseBool(process.env.DASHBOARD_ENABLED, true),
  dashboardHost:         process.env.DASHBOARD_HOST || '0.0.0.0',
  dashboardPort:         parseIntSafe(process.env.DASHBOARD_PORT, 3000),
  dashboardAuthUser:     process.env.DASHBOARD_AUTH_USER || '',
  dashboardAuthPass:     process.env.DASHBOARD_AUTH_PASS || '',
};

const LEVELS = { silent: 0, error: 1, warn: 2, info: 3, debug: 4 };
const currentLevel = LEVELS[CONFIG.logLevel] ?? LEVELS.info;
const log = {
  error: (...a) => currentLevel >= 1 && console.error('[VIEWER][ERROR]', ...a),
  warn:  (...a) => currentLevel >= 2 && console.warn('[VIEWER][WARN] ', ...a),
  info:  (...a) => currentLevel >= 3 && console.log('[VIEWER][INFO] ', ...a),
  debug: (...a) => currentLevel >= 4 && console.log('[VIEWER][DEBUG]', ...a),
};

// =============================================================
// TOKEN STORAGE
// =============================================================
function loadTokensFromFile(filePath = CONFIG.tokensFile) {
  if (!fs.existsSync(filePath)) return [];
  const out = [];
  for (const raw of fs.readFileSync(filePath, 'utf-8').split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const [token, channelId, streamerId, mute, deaf, viewerEnabled] = line.split('|').map(s => s.trim());
    if (!token) continue;
    out.push({
      token,
      channelId: channelId || CONFIG.voiceChannelId,
      streamerId: streamerId || CONFIG.streamerUserId,
      mute: mute ? parseBool(mute, CONFIG.selfMute) : CONFIG.selfMute,
      deaf: deaf ? parseBool(deaf, CONFIG.selfDeaf) : CONFIG.selfDeaf,
      viewerEnabled: viewerEnabled ? parseBool(viewerEnabled, true) : true,
    });
  }
  return out;
}

function saveTokensToFile(list, filePath = CONFIG.tokensFile) {
  const content = list
    .map(t => `${t.token}|${t.channelId || ''}|${t.streamerId || ''}|${t.mute}|${t.deaf}|${t.viewerEnabled}`)
    .join('\n');
  fs.writeFileSync(filePath, content ? content + '\n' : '', 'utf-8');
}

// =============================================================
// BOT MANAGER (Per Token)
// =============================================================
class BotManager {
  constructor(id, data, options = {}) {
    this.id = id;
    this.token = data.token;
    this.channelId = data.channelId || CONFIG.voiceChannelId || '';
    this.streamerId = data.streamerId || CONFIG.streamerUserId || '';
    this.mute = data.mute ?? CONFIG.selfMute;
    this.deaf = data.deaf ?? CONFIG.selfDeaf;
    this.viewerEnabled = data.viewerEnabled ?? true;
    this.createClient = options.createClient || (() => new Client({ checkUpdate: false }));

    this.client = null;
    this.connection = null;
    this.currentChannel = null;
    this.status = 'stopped';
    this.tag = '(offline)';
    this.username = null;
    this.avatarUrl = getDefaultAvatar();
    this.userId = null;
    this.joinedAt = null;
    this.currentStreamUserIds = [];
    this.currentStreamUsernames = [];
    this.watchingCount = 0;
    this.errors = [];
    this.reconnectAttempts = 0;
    this.totalReconnects = 0;
    this.totalJoins = 0;
    this.startedAt = Date.now();

    this.checkInterval = null;
    this.healthInterval = null;
    this.reconnectTimer = null;
    this.activeViewers = new Map();
    this.failedAttempts = new Map();
    this.shuttingDown = false;
    this.switchingRoom = false;
    this.connectPromise = null;
  }

  getState() {
    return {
      id: this.id,
      tokenMask: maskToken(this.token),
      channelId: this.channelId,
      streamerId: this.streamerId,
      mute: this.mute,
      deaf: this.deaf,
      viewerEnabled: this.viewerEnabled,
      status: this.status,
      tag: this.tag,
      username: this.username || this.tag,
      avatarUrl: this.avatarUrl,
      userId: this.userId,
      joinedAt: this.joinedAt,
      currentStreamUserIds: this.currentStreamUserIds,
      currentStreamUsernames: this.currentStreamUsernames,
      watchingCount: this.watchingCount,
      errors: this.errors.slice(-10),
      reconnectAttempts: this.reconnectAttempts,
      totalReconnects: this.totalReconnects,
      totalJoins: this.totalJoins,
      startedAt: this.startedAt,
    };
  }

  addError(msg) {
    this.errors.push({ at: Date.now(), message: String(msg) });
    if (this.errors.length > 20) this.errors.shift();
  }

  async start() {
    if (this.status !== 'stopped' && this.status !== 'error') return;
    this.shuttingDown = false;
    this.status = 'connecting';
    this.startedAt = Date.now();
    log.info(`[${this.id}] Starting...`);

    this.client = this.createClient();

    this.client.on('ready', async () => {
      const u = this.client.user;
      this.userId = u.id;
      this.username = u.globalName || u.username || u.tag;
      this.tag = u.tag || u.username || '(unknown)';
      this.avatarUrl =
        u.displayAvatarURL?.({ format: 'png', size: 128 }) ||
        u.avatarURL?.({ format: 'png', size: 128 }) ||
        getDefaultAvatar(u.id);
      log.info(`[${this.id}] Logged in as ${this.username} (${this.tag})`);
      await this.connectVoice();
    });

    this.client.on('error', (err) => {
      log.error(`[${this.id}] Client error:`, err.message);
      this.addError('client: ' + err.message);
    });

    this.client.on('voiceStateUpdate', (oldState, newState) => {
      if (newState.id !== this.client?.user?.id || this.shuttingDown || this.switchingRoom) return;
      if (!newState.channelId && oldState.channelId) {
        log.warn(`[${this.id}] Left voice channel -> reconnecting`);
        this.disconnectVoiceOnly('voice-left');
        this.scheduleReconnect('voice-left');
      }
    });

    try {
      await this.client.login(this.token);
    } catch (err) {
      log.error(`[${this.id}] Login failed:`, err.message);
      this.status = 'error';
      this.addError('login: ' + err.message);
    }
  }

  disconnectVoiceOnly(reason) {
    this.clearTimers();
    this.clearAllViewers(reason);
    if (this.connection) {
      try {
        this.connection.removeAllListeners?.();
        this.connection.disconnect?.();
      } catch (_) {}
      this.connection = null;
    }
    this.currentChannel = null;
  }

  async stop() {
    this.shuttingDown = true;
    this.disconnectVoiceOnly('stop');
    if (this.client) {
      try { this.client.destroy?.(); } catch (_) {}
      this.client = null;
    }
    this.status = 'stopped';
    this.currentStreamUserIds = [];
    this.watchingCount = 0;
    log.info(`[${this.id}] Stopped.`);
  }

  async reconnect() {
    log.info(`[${this.id}] Manual reconnect...`);
    this.shuttingDown = false;
    this.disconnectVoiceOnly('manual-reconnect');
    this.status = 'connecting';
    this.reconnectAttempts = 0;
    if (this.client && this.client.isReady?.()) {
      await this.connectVoice();
    } else {
      if (this.client) { try { this.client.destroy?.(); } catch (_) {} this.client = null; }
      await this.start();
    }
  }

  async setViewerEnabled(enabled) {
    this.viewerEnabled = Boolean(enabled);
    if (!this.viewerEnabled) {
      this.clearAllViewers('viewer-off');
      log.info(`[${this.id}] Viewer turned OFF (staying in room).`);
    } else {
      log.info(`[${this.id}] Viewer turned ON.`);
      if (this.connection && this.currentChannel) {
        await this.tick(this.currentChannel);
      }
    }
  }

  async updateConfig(newCfg) {
    let needsVoiceRejoin = false;
    let needsClientRestart = false;

    if (newCfg.token && newCfg.token !== this.token) {
      this.token = newCfg.token;
      needsClientRestart = true;
    }
    if (newCfg.channelId !== undefined && newCfg.channelId !== this.channelId) {
      this.channelId = newCfg.channelId;
      needsVoiceRejoin = true;
    }
    if (newCfg.streamerId !== undefined) this.streamerId = newCfg.streamerId;
    if (newCfg.mute !== undefined && newCfg.mute !== this.mute) {
      this.mute = Boolean(newCfg.mute);
      needsVoiceRejoin = true;
    }
    if (newCfg.deaf !== undefined && newCfg.deaf !== this.deaf) {
      this.deaf = Boolean(newCfg.deaf);
      needsVoiceRejoin = true;
    }
    if (newCfg.viewerEnabled !== undefined && newCfg.viewerEnabled !== this.viewerEnabled) {
      await this.setViewerEnabled(newCfg.viewerEnabled);
    }

    if (needsClientRestart && this.status !== 'stopped') {
      await this.stop();
      await this.start();
      return;
    }

    if (needsVoiceRejoin && this.status !== 'stopped') {
      log.info(`[${this.id}] Moving to room ${this.channelId}...`);
      if (this.client && this.client.isReady?.()) {
        await this.connectVoice();
      } else {
        await this.reconnect();
      }
    } else if (this.connection && this.currentChannel && this.viewerEnabled) {
      await this.tick(this.currentChannel);
    }
  }

  clearTimers() {
    clearInterval(this.checkInterval); this.checkInterval = null;
    clearInterval(this.healthInterval); this.healthInterval = null;
    if (this.reconnectTimer) { clearTimeout(this.reconnectTimer); this.reconnectTimer = null; }
  }

  clearAllViewers(reason) {
    for (const userId of Array.from(this.activeViewers.keys())) {
      this.destroyViewer(userId, reason);
    }
    this.syncViewerState();
  }

  destroyViewer(userId, reason) {
    const v = this.activeViewers.get(userId);
    if (!v) return;
    this.activeViewers.delete(userId);
    log.debug(`[${this.id}] Stopped watching ${userId} (${reason})`);
    try { v.conn?.destroy?.(); } catch (_) {}
    try { v.conn?.end?.(); } catch (_) {}
    this.syncViewerState();
  }

  async resolveStreamUsernames(ids) {
    return Promise.all(ids.map(async (id) => {
      try {
        const user = await this.client.users.fetch(id);
        return user.globalName || user.username || user.tag || id;
      } catch (_) {
        return id;
      }
    }));
  }

  syncViewerState() {
    this.currentStreamUserIds = Array.from(this.activeViewers.keys());
    this.currentStreamUsernames = this.currentStreamUserIds.slice();
    this.resolveStreamUsernames(this.currentStreamUserIds).then((names) => {
      if (this.currentStreamUserIds.length === names.length) this.currentStreamUsernames = names;
    }).catch(() => {});
    this.watchingCount = this.currentStreamUserIds.length;
    if (this.status === 'connected' && this.watchingCount > 0) {
      this.status = 'watching';
    } else if (this.status === 'watching' && this.watchingCount === 0) {
      this.status = 'connected';
    }
  }

  async connectVoice() {
    if (this.shuttingDown) return;
    if (this.connectPromise) return this.connectPromise;
    this.connectPromise = this._connectVoice();
    try {
      return await this.connectPromise;
    } finally {
      this.connectPromise = null;
    }
  }

  async _connectVoice() {
    if (this.shuttingDown) return;
    if (!this.channelId) {
      this.status = 'connected';
      this.addError('Voice Channel ID is empty');
      return;
    }

    this.switchingRoom = true;
    this.status = 'connecting';
    try {
      const channel = await this.client.channels.fetch(this.channelId);
      if (!channel || channel.type !== 'GUILD_VOICE') {
        throw new Error(`Channel ${this.channelId} is not a voice channel`);
      }

      this.disconnectVoiceOnly('switch-or-rejoin');

      for (let attempt = 1; attempt <= CONFIG.voiceJoinMaxRetries; attempt++) {
        if (this.shuttingDown) return;
        try {
          const conn = await this.client.voice.joinChannel(channel, {
            selfMute: this.mute,
            selfDeaf: this.deaf,
            selfVideo: false,
            timeout: 20000,
          });
          this.connection = conn;
          this.currentChannel = channel;
          this.attachVoiceListeners(conn);
          this.status = 'connected';
          this.joinedAt = Date.now();
          this.totalJoins++;
          if (this.reconnectAttempts > 0) this.totalReconnects++;
          this.reconnectAttempts = 0;
          log.info(`[${this.id}] Connected to voice ${channel.name || channel.id}`);

          this.setupIntervals(channel);
          if (this.viewerEnabled) await this.tick(channel);
          return;
        } catch (err) {
          log.warn(`[${this.id}] Voice join attempt ${attempt} failed: ${err.message}`);
          if (attempt < CONFIG.voiceJoinMaxRetries) await sleep(CONFIG.voiceJoinRetryDelayMs);
          else throw err;
        }
      }
    } catch (err) {
      log.error(`[${this.id}] Voice connect failed:`, err.message);
      this.status = 'error';
      this.addError(err.message);
      this.scheduleReconnect('voice-join-failed');
    } finally {
      this.switchingRoom = false;
    }
  }

  attachVoiceListeners(conn) {
    conn.on('disconnect', () => {
      if (this.shuttingDown || this.switchingRoom) return;
      log.warn(`[${this.id}] Voice disconnected`);
      this.disconnectVoiceOnly('voice-disconnected');
      this.scheduleReconnect('voice-disconnected');
    });
    conn.on('error', (err) => {
      log.error(`[${this.id}] Voice error:`, err?.message || err);
      this.addError(err?.message || String(err));
    });
  }

  setupIntervals(channel) {
    this.clearTimers();
    this.checkInterval = setInterval(() => this.tick(channel), CONFIG.checkStreamIntervalMs);
    this.healthInterval = setInterval(() => {
      if (!this.connection || this.shuttingDown || this.switchingRoom) return;
      try {
        const ws = this.connection.ws || this.connection.voiceWs;
        if (ws && ws.readyState > 1) {
          log.warn(`[${this.id}] Voice WS unhealthy -> reconnecting`);
          this.disconnectVoiceOnly('unhealthy-ws');
          this.scheduleReconnect('unhealthy-ws');
        }
      } catch (_) {}
    }, CONFIG.healthCheckIntervalMs);
  }

  async tick(channel) {
    if (!this.connection || this.shuttingDown || !this.viewerEnabled) return;
    try {
      const guild = channel.guild;
      if (!guild?.voiceStates?.cache) {
        try { await this.client.guilds.fetch(guild.id, { force: true }); } catch (_) {}
      }
      if (!guild?.voiceStates?.cache) return;

      const selfId = this.client.user?.id;
      const streamingIds = [];
      for (const vs of guild.voiceStates.cache.values()) {
        if (vs.channelId === channel.id && vs.streaming === true && vs.id !== selfId) {
          streamingIds.push(vs.id);
        }
      }

      const targetIds = this.streamerId
        ? (streamingIds.includes(this.streamerId) ? [this.streamerId] : [])
        : streamingIds;
      const targetSet = new Set(targetIds);

      for (const uid of Array.from(this.activeViewers.keys())) {
        if (!targetSet.has(uid)) this.destroyViewer(uid, 'stream-ended');
      }
      for (const uid of targetIds) {
        if (!this.activeViewers.has(uid)) await this.subscribeStream(uid);
      }
      this.syncViewerState();
    } catch (err) {
      log.error(`[${this.id}] Tick error:`, err.message);
    }
  }

  async subscribeStream(userId) {
    if (this.activeViewers.has(userId) || !this.connection || !this.viewerEnabled) return;
    const failInfo = this.failedAttempts.get(userId);
    if (failInfo && failInfo.count >= 3 && Date.now() - failInfo.last < 20000) return;

    try {
      let sc;
      if (typeof this.connection.joinStreamConnection === 'function') {
        sc = await this.connection.joinStreamConnection(userId);
      } else if (this.connection.receiver?.subscribe) {
        this.connection.receiver.subscribe(userId);
        sc = { destroy: () => {} };
      } else {
        return;
      }

      this.activeViewers.set(userId, { conn: sc, startedAt: Date.now() });
      this.failedAttempts.delete(userId);
      log.info(`[${this.id}] + Watching stream ${userId}`);

      if (typeof sc.on === 'function') {
        sc.on('end', () => this.destroyViewer(userId, 'stream-end'));
        sc.on('error', (e) => {
          log.error(`[${this.id}] Stream ${userId} error:`, e?.message || e);
          this.destroyViewer(userId, 'stream-error');
        });
      }
      this.syncViewerState();
    } catch (err) {
      const cur = this.failedAttempts.get(userId) || { count: 0, last: 0 };
      cur.count++;
      cur.last = Date.now();
      this.failedAttempts.set(userId, cur);
      log.error(`[${this.id}] Watch ${userId} failed:`, err.message);
    }
  }

  scheduleReconnect(reason) {
    if (this.shuttingDown || !CONFIG.autoReconnect || this.reconnectTimer) return;
    this.reconnectAttempts++;
    this.status = 'reconnecting';
    const delay = Math.min(
      CONFIG.reconnectDelayMs * Math.pow(CONFIG.reconnectBackoff, Math.min(this.reconnectAttempts - 1, 6)),
      CONFIG.reconnectMaxDelayMs
    );
    log.warn(`[${this.id}] Reconnecting in ${Math.round(delay)}ms (${reason})`);

    this.clearTimers();
    this.reconnectTimer = setTimeout(async () => {
      this.reconnectTimer = null;
      if (this.shuttingDown || this.status === 'stopped') return;
      try {
        await this.connectVoice();
      } catch (err) {
        this.addError('reconnect: ' + err.message);
        this.scheduleReconnect('reconnect-error');
      }
    }, delay);
  }
}

// =============================================================
// APP & HTTP DASHBOARD
// =============================================================
function readJsonBody(req, maxBytes = 65536) {
  return new Promise((resolve, reject) => {
    let body = '';
    let bytes = 0;
    req.on('data', (chunk) => {
      bytes += chunk.length;
      if (bytes > maxBytes) {
        req.destroy();
        return reject(new Error('Payload too large'));
      }
      body += chunk;
    });
    req.on('end', () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch {
        reject(new Error('Invalid JSON payload'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

function createApp(opts = {}) {
  const tokensFile = opts.tokensFile || CONFIG.tokensFile;
  const createClient = opts.createClient;
  const managers = new Map();
  let nextId = 1;

  function persistTokens() {
    const list = Array.from(managers.values()).map((m) => ({
      token: m.token,
      channelId: m.channelId,
      streamerId: m.streamerId,
      mute: m.mute,
      deaf: m.deaf,
      viewerEnabled: m.viewerEnabled,
    }));
    saveTokensToFile(list, tokensFile);
  }

  function addAccount(data) {
    const token = String(data.token || '').trim();
    if (!token) throw new Error('Token is required');
    const channelId = String(data.channelId || CONFIG.voiceChannelId || '').trim();
    const streamerId = String(data.streamerId || CONFIG.streamerUserId || '').trim();
    if (channelId && !isSnowflake(channelId)) throw new Error('Channel ID must be 15-25 digits');
    if (streamerId && !isSnowflake(streamerId)) throw new Error('Streamer ID must be 15-25 digits');

    const id = 'bot_' + (nextId++);
    const mgr = new BotManager(id, {
      token,
      channelId,
      streamerId,
      mute: data.mute !== undefined ? parseBool(data.mute, CONFIG.selfMute) : CONFIG.selfMute,
      deaf: data.deaf !== undefined ? parseBool(data.deaf, CONFIG.selfDeaf) : CONFIG.selfDeaf,
      viewerEnabled: data.viewerEnabled !== undefined ? parseBool(data.viewerEnabled, true) : true,
    }, { createClient });
    managers.set(id, mgr);
    return mgr;
  }

  const initial = loadTokensFromFile(tokensFile);
  if (initial.length === 0 && process.env.TOKENS) {
    for (const raw of process.env.TOKENS.split(',')) {
      const t = raw.trim();
      if (t) initial.push({ token: t });
    }
  }
  for (const item of initial) {
    const mgr = addAccount(item);
    if (opts.autoStart !== false) mgr.start();
  }

  const dashboardHtmlPath = path.join(__dirname, 'public', 'dashboard.html');
  const hasAuth = CONFIG.dashboardAuthUser && CONFIG.dashboardAuthPass;
  const expectedAuth = hasAuth
    ? 'Basic ' + Buffer.from(`${CONFIG.dashboardAuthUser}:${CONFIG.dashboardAuthPass}`).toString('base64')
    : null;
  const server = http.createServer(async (req, res) => {
    if (hasAuth && req.headers.authorization !== expectedAuth) {
      res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Dashboard"' });
      return res.end('Unauthorized');
    }
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);

    if (url.pathname === '/api/state' && req.method === 'GET') {
      return sendJson(res, 200, {
        uptime: process.uptime(),
        now: Date.now(),
        bots: Array.from(managers.values()).map((m) => m.getState()),
      });
    }

    if (url.pathname === '/api/bots/add' && req.method === 'POST') {
      try {
        const data = await readJsonBody(req);
        const mgr = addAccount(data);
        persistTokens();
        if (data.autoStart !== false) await mgr.start();
        return sendJson(res, 200, { ok: true, id: mgr.id, bot: mgr.getState() });
      } catch (e) {
        return sendJson(res, 400, { error: e.message });
      }
    }

    if (url.pathname === '/api/bots/move-all' && req.method === 'POST') {
      try {
        const data = await readJsonBody(req);
        const channelId = String(data.channelId || '').trim();
        if (!isSnowflake(channelId)) return sendJson(res, 400, { error: 'Channel ID must be 15-25 digits' });
        const streamerId = data.streamerId !== undefined ? String(data.streamerId).trim() : undefined;
        if (streamerId && !isSnowflake(streamerId)) return sendJson(res, 400, { error: 'Streamer ID must be 15-25 digits' });

        const accounts = Array.from(managers.values());
        for (let i = 0; i < accounts.length; i++) {
          if (i > 0) await sleep(3000);
          await accounts[i].updateConfig({ channelId, ...(streamerId !== undefined ? { streamerId } : {}) });
        }
        persistTokens();
        return sendJson(res, 200, { ok: true, count: managers.size });
      } catch (e) {
        return sendJson(res, 400, { error: e.message });
      }
    }

    if (url.pathname === '/api/bots/viewer-all' && req.method === 'POST') {
      try {
        const data = await readJsonBody(req);
        const enabled = Boolean(data.enabled);
        await Promise.all(Array.from(managers.values()).map((m) => m.setViewerEnabled(enabled)));
        persistTokens();
        return sendJson(res, 200, { ok: true, enabled });
      } catch (e) {
        return sendJson(res, 400, { error: e.message });
      }
    }

    const match = url.pathname.match(/^\/api\/bots\/([^/]+)\/([^/]+)$/);
    if (match && req.method === 'POST') {
      const [, botId, action] = match;
      const mgr = managers.get(botId);
      if (!mgr) return sendJson(res, 404, { error: 'Account not found' });

      try {
        if (action === 'start') {
          await mgr.start();
        } else if (action === 'stop') {
          await mgr.stop();
        } else if (action === 'reconnect') {
          await mgr.reconnect();
        } else if (action === 'viewer') {
          const data = await readJsonBody(req);
          const nextState = data.enabled !== undefined ? Boolean(data.enabled) : !mgr.viewerEnabled;
          await mgr.setViewerEnabled(nextState);
          persistTokens();
        } else if (action === 'delete') {
          await mgr.stop();
          managers.delete(botId);
          persistTokens();
        } else if (action === 'config' || action === 'move') {
          const data = await readJsonBody(req);
          if (data.channelId && !isSnowflake(data.channelId)) {
            return sendJson(res, 400, { error: 'Channel ID must be 15-25 digits' });
          }
          if (data.streamerId && !isSnowflake(data.streamerId)) {
            return sendJson(res, 400, { error: 'Streamer ID must be 15-25 digits' });
          }
          await mgr.updateConfig({
            token: data.token ? String(data.token).trim() : undefined,
            channelId: data.channelId !== undefined ? String(data.channelId).trim() : undefined,
            streamerId: data.streamerId !== undefined ? String(data.streamerId).trim() : undefined,
            mute: data.mute,
            deaf: data.deaf,
            viewerEnabled: data.viewerEnabled,
          });
          persistTokens();
        } else {
          return sendJson(res, 400, { error: 'Unknown action' });
        }
        return sendJson(res, 200, { ok: true });
      } catch (e) {
        return sendJson(res, 400, { error: e.message });
      }
    }

    if (url.pathname === '/background.jpg') {
      const backgroundPath = path.join(__dirname, 'public', 'background.jpg');
      if (!fs.existsSync(backgroundPath)) {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        return res.end('Add public/background.jpg');
      }
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=3600' });
      return res.end(fs.readFileSync(backgroundPath));
    }

    if (url.pathname === '/' || url.pathname === '/index.html') {
      if (!fs.existsSync(dashboardHtmlPath)) {
        res.writeHead(500, { 'Content-Type': 'text/plain' });
        return res.end('public/dashboard.html not found');
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(fs.readFileSync(dashboardHtmlPath));
    }

    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not found');
  });

  async function shutdown() {
    for (const mgr of managers.values()) {
      await mgr.stop();
    }
    server.close();
  }

  return { server, managers, addAccount, shutdown };
}

if (require.main === module) {
  const { server, shutdown } = createApp();
  if (CONFIG.dashboardEnabled) {
    server.listen(CONFIG.dashboardPort, CONFIG.dashboardHost, () => {
      log.info(`Dashboard active at http://localhost:${CONFIG.dashboardPort}`);
    });
  }
  const onSignal = async () => {
    log.info('Shutting down...');
    await shutdown();
    process.exit(0);
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
}

module.exports = { createApp, BotManager, maskToken, isSnowflake };
