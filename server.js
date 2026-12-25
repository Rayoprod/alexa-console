const express = require('express');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const AlexaRemote = require('alexa-remote2');
const { interpretIntent, resolveAppleMusicTrack } = require('./intent-router');
const {
  MODELS: GEMINI_MODELS,
  interpretWithGemini,
  testGeminiKey,
  getUsageSummary,
  resetDailyUsage,
} = require('./gemini-assistant');
const { handleAlexaSkillRequest } = require('./alexa-skill');

const PORT = Number(process.env.PORT) || 3000;
const PROXY_PORT = Number(process.env.PROXY_PORT) || 3456;
const PROXY_HOST = process.env.PROXY_HOST || 'localhost';
const IS_VERCEL = Boolean(process.env.VERCEL);
const APP_PASSWORD = (process.env.APP_PASSWORD || '').trim();

const DATA_DIR = IS_VERCEL
  ? path.join('/tmp', 'alexa-data')
  : path.join(__dirname, 'data');
const COOKIE_FILE = path.join(DATA_DIR, 'alexa-cookie.json');
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
const HISTORY_FILE = path.join(DATA_DIR, 'history.json');
const FORMER_DATA_FILE = path.join(DATA_DIR, 'former-registration.json');

const REGIONS = {
  'amazon.com': {
    label: 'Amazon.com (EE. UU. / Latinoamérica)',
    amazonPage: 'amazon.com',
    alexaServiceHost: 'pitangui.amazon.com',
    acceptLanguage: 'es-US',
  },
  'amazon.com.mx': {
    label: 'Amazon.com.mx (México)',
    amazonPage: 'amazon.com.mx',
    alexaServiceHost: 'alexa.amazon.com.mx',
    acceptLanguage: 'es-MX',
  },
  'amazon.es': {
    label: 'Amazon.es (España)',
    amazonPage: 'amazon.es',
    alexaServiceHost: 'alexa.amazon.es',
    acceptLanguage: 'es-ES',
  },
  'amazon.co.uk': {
    label: 'Amazon.co.uk (Reino Unido)',
    amazonPage: 'amazon.co.uk',
    alexaServiceHost: 'layla.amazon.co.uk',
    acceptLanguage: 'en-GB',
  },
  'amazon.de': {
    label: 'Amazon.de (Alemania)',
    amazonPage: 'amazon.de',
    alexaServiceHost: 'layla.amazon.de',
    acceptLanguage: 'de-DE',
  },
  'amazon.ca': {
    label: 'Amazon.ca (Canadá)',
    amazonPage: 'amazon.ca',
    alexaServiceHost: 'alexa.amazon.ca',
    acceptLanguage: 'en-CA',
  },
  'amazon.com.br': {
    label: 'Amazon.com.br (Brasil)',
    amazonPage: 'amazon.com.br',
    alexaServiceHost: 'alexa.amazon.com.br',
    acceptLanguage: 'pt-BR',
  },
};

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function readJsonSafe(filePath, fallback = null) {
  try {
    if (fs.existsSync(filePath)) {
      return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    }
  } catch (err) {
    console.error(`Error leyendo ${path.basename(filePath)}:`, err.message);
  }
  return fallback;
}

function writeJsonSafe(filePath, data) {
  ensureDataDir();
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), { mode: 0o600 });
}

function loadSavedCookie() {
  if (process.env.ALEXA_COOKIE_B64) {
    try {
      const decoded = Buffer.from(process.env.ALEXA_COOKIE_B64.trim(), 'base64').toString('utf8');
      return JSON.parse(decoded);
    } catch (err) {
      console.error('[Alexa] Error decodificando ALEXA_COOKIE_B64:', err.message);
    }
  }
  if (process.env.ALEXA_COOKIE_JSON) {
    try {
      return JSON.parse(process.env.ALEXA_COOKIE_JSON);
    } catch (err) {
      console.error('[Alexa] Error leyendo ALEXA_COOKIE_JSON:', err.message);
    }
  }
  return readJsonSafe(COOKIE_FILE, null);
}

function loadConfig() {
  const saved = readJsonSafe(CONFIG_FILE, {});
  const envRegion = process.env.ALEXA_REGION;
  const regionCandidate = saved?.region || envRegion || 'amazon.com';
  const region = REGIONS[regionCandidate] ? regionCandidate : 'amazon.com';
  const savedGemini = saved?.gemini || {};
  const modelCandidate = savedGemini.model || process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
  const model = GEMINI_MODELS[modelCandidate] ? modelCandidate : 'gemini-3.5-flash-lite';
  return {
    region,
    lastDeviceSerial: saved?.lastDeviceSerial || '',
    lastMusicProvider: saved?.lastMusicProvider || 'APPLE_MUSIC',
    gemini: {
      apiKey: savedGemini.apiKey || '',
      model,
      dailyLimit:
        Number(savedGemini.dailyLimit) ||
        Number(process.env.GEMINI_DAILY_LIMIT) ||
        GEMINI_MODELS[model].defaultDailyLimit,
      enabled: savedGemini.enabled !== false,
    },
  };
}

function getSafeGeminiPublicState(config) {
  const key = (config.gemini.apiKey || process.env.GEMINI_API_KEY || '').trim();
  const hasApiKey = Boolean(key);
  const maskedKey = hasApiKey ? `••••${key.slice(-4)}` : '';
  return {
    enabled: config.gemini.enabled,
    hasApiKey,
    maskedKey,
    model: config.gemini.model,
    dailyLimit: config.gemini.dailyLimit,
    models: GEMINI_MODELS,
    usage: getUsageSummary(config.gemini),
  };
}

function saveConfig(patch) {
  const current = loadConfig();
  const next = { ...current, ...patch };
  writeJsonSafe(CONFIG_FILE, next);
  return next;
}

function loadHistory() {
  const items = readJsonSafe(HISTORY_FILE, []);
  return Array.isArray(items) ? items : [];
}

function appendHistory(entry) {
  const items = loadHistory();
  items.push(entry);
  const trimmed = items.slice(-200);
  writeJsonSafe(HISTORY_FILE, trimmed);
  return trimmed;
}

// Estado global de la conexión con Alexa
let alexa = null;
let initPromise = null;
let state = {
  status: 'disconnected', // disconnected | connecting | awaiting_login | connected | error
  proxyUrl: null,
  error: null,
  region: loadConfig().region,
};

function stopAlexaInstance() {
  if (!alexa) return;
  try {
    if (alexa.alexaCookie && typeof alexa.alexaCookie.stopProxyServer === 'function') {
      alexa.alexaCookie.stopProxyServer();
    }
  } catch (_) {}
  try {
    if (typeof alexa.stop === 'function') {
      alexa.stop();
    }
  } catch (_) {}
  alexa.removeAllListeners();
  alexa = null;
}

function formatDevices() {
  if (!alexa || !alexa.serialNumbers) return [];
  const list = Object.values(alexa.serialNumbers)
    .filter((d) => d && d.serialNumber && d.accountName)
    .filter((d) => {
      // Filtrar entradas que no son dispositivos reales reproducibles (p. ej. "This Device" de la app móvil sin soporte)
      const family = (d.deviceFamily || '').toUpperCase();
      return family !== 'VOX' && family !== 'REAVER';
    })
    .map((d) => ({
      serialNumber: d.serialNumber,
      name: d.accountName,
      deviceFamily: d.deviceFamily || 'UNKNOWN',
      deviceType: d.deviceType || '',
      online: Boolean(d.online),
      locale: d.preferences?.locale || REGIONS[state.region]?.acceptLanguage || 'es-US',
      isEcho: /ECHO|KNIGHT|ROOK|BISHOP|HAWK|DOPLER/i.test(d.deviceFamily || '') ||
        /echo/i.test(d.accountName || ''),
      capabilities: Array.isArray(d.capabilities) ? d.capabilities : [],
    }));

  // Ordenar: Echo online primero, luego online, luego alfabético
  list.sort((a, b) => {
    if (a.online !== b.online) return a.online ? -1 : 1;
    if (a.isEcho !== b.isEcho) return a.isEcho ? -1 : 1;
    return a.name.localeCompare(b.name, 'es');
  });

  return list;
}

function initAlexa(regionKey) {
  const region = REGIONS[regionKey] ? regionKey : loadConfig().region;
  const regionCfg = REGIONS[region];
  saveConfig({ region });

  stopAlexaInstance();

  const savedCookie = loadSavedCookie();
  if (IS_VERCEL && !savedCookie) {
    state = {
      status: 'error',
      proxyUrl: null,
      error: 'Falta la variable ALEXA_COOKIE_B64 en Vercel. Inicia sesión localmente y carga la cookie en Vercel.',
      region,
    };
    initPromise = Promise.resolve(state);
    return initPromise;
  }

  state = {
    status: 'connecting',
    proxyUrl: null,
    error: null,
    region,
  };

  alexa = new AlexaRemote();

  alexa.on('cookie', (cookie, csrf, macDms) => {
    const toStore = alexa.cookieData || { cookie, csrf, macDms };
    try {
      writeJsonSafe(COOKIE_FILE, toStore);
      console.log('[Alexa] Sesión guardada correctamente.');
    } catch (err) {
      console.error('[Alexa] No se pudo guardar la cookie:', err.message);
    }
  });

  const options = {
    cookie: savedCookie || undefined,
    proxyOnly: !IS_VERCEL,
    proxyOwnIp: PROXY_HOST,
    proxyPort: PROXY_PORT,
    proxyLogLevel: 'warn',
    amazonPage: regionCfg.amazonPage,
    alexaServiceHost: regionCfg.alexaServiceHost,
    acceptLanguage: regionCfg.acceptLanguage,
    formerDataStorePath: FORMER_DATA_FILE,
    useWsMqtt: false,
    bluetooth: false,
    notifications: false,
    cookieRefreshInterval: IS_VERCEL ? 0 : 4 * 24 * 60 * 60 * 1000,
    logger: (msg) => {
      if (process.env.DEBUG_ALEXA) {
        console.log('[Alexa-Remote]', msg);
      }
    },
  };

  initPromise = new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (!settled) {
        settled = true;
        resolve(state);
      }
    };

    const guardTimer = setTimeout(() => {
      if (!settled) {
        finish();
      }
    }, 12000);

    alexa.init(options, (err) => {
      clearTimeout(guardTimer);
      if (err) {
        const msg = err.message || String(err);
        const urlMatch = msg.match(/https?:\/\/[^\s]+/i);
        if (!IS_VERCEL && (urlMatch || /open http/i.test(msg) || /login/i.test(msg))) {
          state = {
            status: 'awaiting_login',
            proxyUrl: urlMatch ? urlMatch[0].replace(/\/$/, '') : `http://${PROXY_HOST}:${PROXY_PORT}`,
            error: null,
            region,
          };
          console.log(`[Alexa] Esperando inicio de sesión en: ${state.proxyUrl}`);
          return finish();
        }

        console.error('[Alexa] Error de inicialización:', msg);
        state = {
          status: 'error',
          proxyUrl: null,
          error: msg,
          region,
        };
        return finish();
      }

      const devices = formatDevices();
      state = {
        status: 'connected',
        proxyUrl: null,
        error: null,
        region,
      };
      console.log(`[Alexa] Conectado (${region}). Dispositivos encontrados: ${devices.length}`);
      finish();
    });
  });

  return initPromise;
}

async function ensureAlexaConnected() {
  if (state.status === 'connected' && alexa) return;
  if (initPromise && state.status === 'connecting') {
    await initPromise;
    return;
  }
  if (loadSavedCookie()) {
    await initAlexa(loadConfig().region);
  }
}

// Divide textos largos (> 245 chars) para el modo 'speak' (límite de Amazon: 250 chars)
function splitForSpeak(text, maxLen = 240) {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return [clean];

  const chunks = [];
  let remaining = clean;

  while (remaining.length > maxLen) {
    let splitAt = -1;
    // Intentar cortar en puntuación (. ! ? ;)
    for (let i = maxLen; i >= Math.floor(maxLen * 0.5); i--) {
      if (/[.!?;]/.test(remaining[i])) {
        splitAt = i + 1;
        break;
      }
    }
    // Si no, cortar en espacio
    if (splitAt === -1) {
      splitAt = remaining.lastIndexOf(' ', maxLen);
    }
    if (splitAt <= 0) {
      splitAt = maxLen;
    }
    chunks.push(remaining.slice(0, splitAt).trim());
    remaining = remaining.slice(splitAt).trim();
  }
  if (remaining.length > 0) chunks.push(remaining);
  return chunks;
}

function getDeviceLocale(device) {
  return (
    device?.preferences?.locale ||
    REGIONS[state.region]?.acceptLanguage ||
    'es-US'
  );
}

function sendBehaviorPreview(seqNode) {
  const reqObj = {
    behaviorId: 'PREVIEW',
    sequenceJson: JSON.stringify({
      '@type': 'com.amazon.alexa.behaviors.model.Sequence',
      startNode: seqNode,
    }),
    status: 'ENABLED',
  };

  return new Promise((resolve, reject) => {
    alexa.httpsGet(
      '/api/behaviors/preview',
      (err, res) => {
        if (err) return reject(err);
        resolve(res);
      },
      {
        method: 'POST',
        data: JSON.stringify(reqObj),
      }
    );
  });
}

function sendDeviceText(device, mode, text) {
  const locale = getDeviceLocale(device);
  const customerId = device.deviceOwnerCustomerId || alexa.ownerCustomerId;

  if (mode === 'textCommand') {
    return sendBehaviorPreview({
      '@type': 'com.amazon.alexa.behaviors.model.OpaquePayloadOperationNode',
      type: 'Alexa.TextCommand',
      skillId: 'amzn1.ask.1p.tellalexa',
      operationPayload: {
        deviceType: device.deviceType,
        deviceSerialNumber: device.serialNumber,
        locale,
        customerId,
        text: text.toLowerCase(),
      },
    });
  }

  if (mode === 'speak') {
    return sendBehaviorPreview({
      '@type': 'com.amazon.alexa.behaviors.model.OpaquePayloadOperationNode',
      type: 'Alexa.Speak',
      skillId: 'amzn1.ask.1p.saysomething',
      operationPayload: {
        deviceType: device.deviceType,
        deviceSerialNumber: device.serialNumber,
        locale,
        customerId,
        textToSpeak: text.replace(/\s+/g, ' ').trim(),
      },
    });
  }

  if (mode === 'announcement') {
    const cleanText = text.replace(/\s+/g, ' ').trim();
    return sendBehaviorPreview({
      '@type': 'com.amazon.alexa.behaviors.model.OpaquePayloadOperationNode',
      type: 'AlexaAnnouncement',
      skillId: 'amzn1.ask.1p.routines.messaging',
      operationPayload: {
        expireAfter: 'PT30S',
        content: [
          {
            locale,
            display: {
              title: 'Alexa Chat',
              body: cleanText,
            },
            speak: {
              type: 'text',
              value: cleanText,
            },
          },
        ],
        target: {
          customerId,
          devices: [
            {
              deviceSerialNumber: device.serialNumber,
              deviceTypeId: device.deviceType,
            },
          ],
        },
        customerId,
      },
    });
  }

  return sendSequenceAsync(device.serialNumber, mode, text);
}

function playMusicOnDevice(device, providerId, searchPhrase) {
  const locale = getDeviceLocale(device);
  const customerId = device.deviceOwnerCustomerId || alexa.ownerCustomerId;
  const cleanPhrase = searchPhrase.replace(/\s+/g, ' ').trim();

  const operationPayload = {
    deviceType: device.deviceType,
    deviceSerialNumber: device.serialNumber,
    locale,
    customerId,
    musicProviderId: providerId || 'APPLE_MUSIC',
    searchPhrase: cleanPhrase,
  };

  const validateObj = {
    type: 'Alexa.Music.PlaySearchPhrase',
    operationPayload: JSON.stringify(operationPayload),
  };

  return new Promise((resolve, reject) => {
    alexa.httpsGet(
      '/api/behaviors/operation/validate',
      (err, res) => {
        if (err) return reject(err);
        if (!res || res.result !== 'VALID') {
          return reject(
            new Error(
              res?.result
                ? `Amazon rechazó la búsqueda musical (${res.result})`
                : 'No se pudo validar la búsqueda musical'
            )
          );
        }

        const startNode = {
          '@type': 'com.amazon.alexa.behaviors.model.OpaquePayloadOperationNode',
          type: 'Alexa.Music.PlaySearchPhrase',
          operationPayload: res.operationPayload,
        };

        sendBehaviorPreview(startNode).then(resolve).catch(reject);
      },
      {
        method: 'POST',
        data: JSON.stringify(validateObj),
      }
    );
  });
}

function sendSequenceAsync(serialNumber, command, value) {
  return new Promise((resolve, reject) => {
    alexa.sendSequenceCommand(serialNumber, command, value, (err, res) => {
      if (err) return reject(err);
      resolve(res);
    });
  });
}

// --- Protección opcional con contraseña (APP_PASSWORD) ---
function getExpectedSessionToken() {
  if (!APP_PASSWORD) return '';
  return crypto
    .createHmac('sha256', APP_PASSWORD)
    .update('alexa-console-session-v1')
    .digest('hex');
}

function parseCookies(req) {
  const header = req.headers.cookie || '';
  const out = {};
  header.split(';').forEach((part) => {
    const idx = part.indexOf('=');
    if (idx === -1) return;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  });
  return out;
}

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a || ''));
  const bufB = Buffer.from(String(b || ''));
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function isUnlocked(req) {
  if (!APP_PASSWORD) return true;
  const cookies = parseCookies(req);
  return safeEqual(cookies.alexa_session || '', getExpectedSessionToken());
}

// --- Servidor Express ---
const app = express();
app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));

app.get('/api/lock/status', (req, res) => {
  res.json({
    required: Boolean(APP_PASSWORD),
    locked: Boolean(APP_PASSWORD) && !isUnlocked(req),
  });
});

app.post('/api/lock/unlock', (req, res) => {
  if (!APP_PASSWORD) return res.json({ ok: true, locked: false });
  const { password } = req.body || {};
  if (!safeEqual(String(password || '').trim(), APP_PASSWORD)) {
    return res.status(401).json({ ok: false, error: 'Contraseña incorrecta.' });
  }
  const token = getExpectedSessionToken();
  const cookieAttrs = [
    `alexa_session=${encodeURIComponent(token)}`,
    'HttpOnly',
    'SameSite=Lax',
    'Path=/',
    'Max-Age=2592000',
    ...(IS_VERCEL ? ['Secure'] : []),
  ].join('; ');
  res.setHeader('Set-Cookie', cookieAttrs);
  res.json({ ok: true, locked: false });
});

app.post('/api/lock/logout', (req, res) => {
  res.setHeader('Set-Cookie', 'alexa_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');
  res.json({ ok: true, locked: Boolean(APP_PASSWORD) });
});

// Middleware de protección para el resto de /api/*
app.use('/api', (req, res, next) => {
  if (req.path.startsWith('/lock/') || req.path === '/shortcut' || req.path === '/alexa-skill') {
    return next();
  }
  if (!isUnlocked(req)) {
    return res.status(401).json({ error: 'Acceso protegido', locked: true });
  }
  next();
});

app.get('/api/status', async (req, res) => {
  if (IS_VERCEL) await ensureAlexaConnected();
  const config = loadConfig();
  const devices = state.status === 'connected' ? formatDevices() : [];
  res.json({
    ...state,
    isVercel: IS_VERCEL,
    lockRequired: Boolean(APP_PASSWORD),
    regions: REGIONS,
    lastDeviceSerial: config.lastDeviceSerial,
    lastMusicProvider: config.lastMusicProvider,
    deviceCount: devices.length,
    hasSavedSession: Boolean(loadSavedCookie()),
    gemini: getSafeGeminiPublicState(config),
  });
});

app.get('/api/gemini/status', (req, res) => {
  const config = loadConfig();
  res.json(getSafeGeminiPublicState(config));
});

app.post('/api/gemini/config', (req, res) => {
  const { apiKey, model, dailyLimit, enabled, clearKey } = req.body || {};
  const current = loadConfig();
  const nextGemini = { ...current.gemini };

  if (clearKey) {
    nextGemini.apiKey = '';
  } else if (typeof apiKey === 'string' && apiKey.trim()) {
    nextGemini.apiKey = apiKey.trim();
  }

  if (model && GEMINI_MODELS[model]) {
    const modelChanged = nextGemini.model !== model;
    nextGemini.model = model;
    if (modelChanged && !dailyLimit) {
      nextGemini.dailyLimit = GEMINI_MODELS[model].defaultDailyLimit;
    }
  }

  if (dailyLimit !== undefined && !Number.isNaN(Number(dailyLimit))) {
    nextGemini.dailyLimit = Math.max(10, Math.min(100000, Math.round(Number(dailyLimit))));
  }

  if (typeof enabled === 'boolean') {
    nextGemini.enabled = enabled;
  }

  const updated = saveConfig({ gemini: nextGemini });
  res.json({ ok: true, gemini: getSafeGeminiPublicState(updated) });
});

app.post('/api/gemini/test', async (req, res) => {
  const { apiKey, model } = req.body || {};
  const config = loadConfig();
  const keyToTest = (typeof apiKey === 'string' && apiKey.trim())
    ? apiKey.trim()
    : (config.gemini.apiKey || process.env.GEMINI_API_KEY || '');
  const modelToTest = model && GEMINI_MODELS[model] ? model : config.gemini.model;

  try {
    const result = await testGeminiKey(keyToTest, modelToTest);
    // Si la prueba fue exitosa y se envió una key nueva, la guardamos automáticamente
    if (typeof apiKey === 'string' && apiKey.trim()) {
      saveConfig({
        gemini: { ...config.gemini, apiKey: apiKey.trim(), model: modelToTest, enabled: true },
      });
    }
    res.json({
      ok: true,
      result,
      gemini: getSafeGeminiPublicState(loadConfig()),
    });
  } catch (err) {
    res.status(400).json({
      ok: false,
      error: err?.message || 'No se pudo conectar con Gemini.',
      gemini: getSafeGeminiPublicState(loadConfig()),
    });
  }
});

app.post('/api/gemini/reset-usage', (req, res) => {
  resetDailyUsage();
  res.json({ ok: true, gemini: getSafeGeminiPublicState(loadConfig()) });
});

const FALLBACK_MUSIC_PROVIDERS = [
  { id: 'APPLE_MUSIC', name: 'Apple Music' },
  { id: 'SPOTIFY', name: 'Spotify' },
  { id: 'AMAZON_MUSIC', name: 'Amazon Music' },
  { id: 'DEEZER', name: 'Deezer' },
  { id: 'TUNEIN', name: 'TuneIn' },
];

app.get('/api/music-providers', async (req, res) => {
  if (IS_VERCEL) await ensureAlexaConnected();
  if (state.status !== 'connected' || !alexa) {
    return res.status(409).json({ error: 'No conectado a Alexa.' });
  }
  alexa.getMusicProviders((err, raw) => {
    if (err || !Array.isArray(raw)) {
      return res.json({ providers: FALLBACK_MUSIC_PROVIDERS });
    }
    const providers = raw
      .filter((p) => p && p.id && p.displayName && p.availability === 'AVAILABLE')
      .map((p) => ({ id: p.id, name: p.displayName }));

    res.json({
      providers: providers.length > 0 ? providers : FALLBACK_MUSIC_PROVIDERS,
    });
  });
});

app.post('/api/auth/start', (req, res) => {
  const { region } = req.body || {};
  initAlexa(region);
  // Dar un breve momento para que alexa-cookie2 emita la URL del proxy si no hay cookie
  setTimeout(() => {
    res.json({
      ...state,
      regions: REGIONS,
    });
  }, 400);
});

app.post('/api/auth/logout', (req, res) => {
  stopAlexaInstance();
  try {
    if (fs.existsSync(COOKIE_FILE)) fs.unlinkSync(COOKIE_FILE);
    if (fs.existsSync(FORMER_DATA_FILE)) fs.unlinkSync(FORMER_DATA_FILE);
  } catch (err) {
    console.error('[Alexa] Error borrando archivos de sesión:', err.message);
  }
  state = {
    status: 'disconnected',
    proxyUrl: null,
    error: null,
    region: loadConfig().region,
  };
  res.json({ ok: true, status: state.status });
});

app.get('/api/devices', async (req, res) => {
  if (IS_VERCEL) await ensureAlexaConnected();
  if (state.status !== 'connected' || !alexa) {
    return res.status(409).json({ error: 'No conectado a Alexa.' });
  }
  res.json({ devices: formatDevices() });
});

app.post('/api/devices/refresh', async (req, res) => {
  if (IS_VERCEL) await ensureAlexaConnected();
  if (state.status !== 'connected' || !alexa) {
    return res.status(409).json({ error: 'No conectado a Alexa.' });
  }
  alexa.initDeviceState(() => {
    res.json({ devices: formatDevices() });
  });
});

async function playMusicWithFallback(device, providerId, searchPhrase) {
  try {
    await playMusicOnDevice(device, providerId, searchPhrase);
  } catch (err) {
    console.warn('[Alexa] PlaySearchPhrase falló, usando textCommand fallback:', err?.message || err);
    const providerName =
      providerId === 'APPLE_MUSIC'
        ? 'apple music'
        : providerId === 'SPOTIFY'
          ? 'spotify'
          : '';
    const cmd = providerName
      ? `reproduce ${searchPhrase} en ${providerName}`
      : `reproduce ${searchPhrase}`;
    await sendDeviceText(device, 'textCommand', cmd);
  }
}

function sendPlayerControl(command, serialNumber = '') {
  const devices = formatDevices();
  const config = loadConfig();
  const targetSerial =
    serialNumber ||
    config.lastDeviceSerial ||
    (devices[0] && devices[0].serialNumber) ||
    '';

  if (!targetSerial || !alexa) {
    return Promise.reject(new Error('No se encontró ningún dispositivo Echo conectado.'));
  }

  return new Promise((resolve, reject) => {
    alexa.sendCommand(targetSerial, command, (err, res) => {
      if (err) return reject(err);
      resolve(res);
    });
  });
}

async function executeCommand({ serialNumber, mode = 'auto', text, providerId, skipAi = false }) {
  const trimmed = typeof text === 'string' ? text.trim() : '';
  const allowedModes = ['auto', 'textCommand', 'speak', 'announcement', 'music'];
  if (!allowedModes.includes(mode)) {
    const err = new Error(`Modo no soportado: ${mode}`);
    err.statusCode = 400;
    throw err;
  }
  if (!trimmed) {
    const err = new Error('Escribe un mensaje antes de enviar.');
    err.statusCode = 400;
    throw err;
  }

  const devices = formatDevices();
  const config = loadConfig();
  const targetSerial =
    serialNumber ||
    config.lastDeviceSerial ||
    (devices[0] && devices[0].serialNumber) ||
    '';

  if (!targetSerial) {
    const err = new Error('No se encontró ningún dispositivo Echo.');
    err.statusCode = 404;
    throw err;
  }

  const device = alexa.find(targetSerial);
  if (!device) {
    const err = new Error('Dispositivo Echo no encontrado.');
    err.statusCode = 404;
    throw err;
  }

  const deviceName = device.accountName || targetSerial;
  const locale = getDeviceLocale(device);
  let selectedProvider = providerId || config.lastMusicProvider || 'APPLE_MUSIC';

  const startedAt = Date.now();
  let effectiveMode = mode;
  let effectiveText = trimmed;
  let interpretedSummary = null;
  let resolvedTrack = null;
  let usedGemini = false;
  let geminiTokensUsed = 0;

  if (mode === 'auto') {
    let intent = null;

    const hasGeminiKey = Boolean((config.gemini.apiKey || process.env.GEMINI_API_KEY || '').trim());
    if (hasGeminiKey && config.gemini.enabled) {
      try {
        const aiIntent = await interpretWithGemini(trimmed, config.gemini, {
          defaultMusicProvider: selectedProvider,
        });
        if (aiIntent && aiIntent.action) {
          usedGemini = true;
          geminiTokensUsed = Number(aiIntent.tokensUsed) || 0;
          intent = {
            action: aiIntent.action,
            text: aiIntent.text || trimmed,
            providerId: aiIntent.providerId || selectedProvider,
            volume: aiIntent.volume,
            summary: aiIntent.explanation || aiIntent.action,
          };

          if (intent.action === 'music' && intent.providerId === 'APPLE_MUSIC' && intent.text) {
            const catalogMatch = await resolveAppleMusicTrack(intent.text);
            if (catalogMatch) {
              intent.text = catalogMatch.searchPhrase;
              intent.resolvedTrack = catalogMatch;
              intent.summary = `Apple Music · "${catalogMatch.trackName}" — ${catalogMatch.artistName}`;
            }
          }
        }
      } catch (aiErr) {
        console.warn('[Gemini] Fallback a intérprete local:', aiErr?.message || aiErr);
      }
    }

    if (!intent) {
      intent = await interpretIntent(trimmed, {
        defaultMusicProvider: selectedProvider,
      });
    }

    interpretedSummary = intent.summary;

    if (intent.action === 'stop') {
      effectiveMode = 'stop';
      await sendSequenceAsync(targetSerial, 'deviceStop', null);
    } else if (intent.action === 'volume') {
      effectiveMode = 'volume';
      const level = Math.max(0, Math.min(100, Math.round(Number(intent.volume ?? 50))));
      await sendSequenceAsync(targetSerial, 'volume', level);
    } else if (intent.action === 'music') {
      effectiveMode = 'music';
      selectedProvider = intent.providerId || selectedProvider;
      effectiveText = intent.text;
      resolvedTrack = intent.resolvedTrack || null;
      await playMusicOnDevice(device, selectedProvider, effectiveText);
    } else if (intent.action === 'speak') {
      effectiveMode = 'speak';
      effectiveText = intent.text;
      const chunks = splitForSpeak(effectiveText, 240);
      for (const chunk of chunks) {
        await sendDeviceText(device, 'speak', chunk);
      }
    } else if (intent.action === 'announcement') {
      effectiveMode = 'announcement';
      effectiveText = intent.text;
      await sendDeviceText(device, 'announcement', effectiveText);
    } else {
      effectiveMode = 'textCommand';
      effectiveText = intent.text;
      await sendDeviceText(device, 'textCommand', effectiveText);
    }
  } else if (mode === 'speak') {
    const chunks = splitForSpeak(trimmed, 240);
    for (const chunk of chunks) {
      await sendDeviceText(device, 'speak', chunk);
    }
  } else if (mode === 'music') {
    // 1) Controles rápidos sin gastar IA (parar / pausa / reanudar / siguiente / anterior / volumen)
    if (/^(?:para|parar|det[eé]n(?:te|lo)?|stop|apaga\s+la\s+m[uú]sica)\s*[!.?]*$/i.test(trimmed)) {
      effectiveMode = 'stop';
      interpretedSummary = 'Reproducción detenida';
      await sendSequenceAsync(targetSerial, 'deviceStop', null);
    } else if (/^(?:pausa|pausar)\s*[!.?]*$/i.test(trimmed)) {
      effectiveMode = 'stop';
      interpretedSummary = 'En pausa';
      await sendPlayerControl('pause', targetSerial);
    } else if (/^(?:contin[uú]a|reanuda|reanudar|sigue|resume)\s*[!.?]*$/i.test(trimmed)) {
      effectiveMode = 'music';
      interpretedSummary = 'Reanudado';
      await sendPlayerControl('play', targetSerial);
    } else if (/^(?:siguiente|salta|saltar|otra\s+canci[oó]n|next)\s*[!.?]*$/i.test(trimmed)) {
      effectiveMode = 'music';
      interpretedSummary = 'Siguiente canción';
      await sendPlayerControl('next', targetSerial);
    } else if (/^(?:anterior|atr[aá]s|previa|previous)\s*[!.?]*$/i.test(trimmed)) {
      effectiveMode = 'music';
      interpretedSummary = 'Canción anterior';
      await sendPlayerControl('previous', targetSerial);
    } else {
      const volMatch = trimmed.match(/^(?:(?:pon|sube|baja|ajusta)\s+(?:el\s+)?)?volumen\s*(?:a|al|en)?\s*(\d{1,3})\s*%?$/i);
      if (volMatch) {
        effectiveMode = 'volume';
        const level = Math.max(0, Math.min(100, Number(volMatch[1])));
        interpretedSummary = `Volumen ${level}%`;
        await sendSequenceAsync(targetSerial, 'volume', level);
      } else {
        // 2) Primero buscar directo en el catálogo de Apple Music (0 costo de IA)
        const cleanQuery = trimmed
          .replace(/^(?:reproduce|ponme|pon|escuchar|quiero\s+escuchar|play)\s+/i, '')
          .trim();

        if (!skipAi && selectedProvider === 'APPLE_MUSIC') {
          resolvedTrack = await resolveAppleMusicTrack(cleanQuery);
        }

        if (resolvedTrack) {
          effectiveText = resolvedTrack.searchPhrase;
          interpretedSummary = `${resolvedTrack.trackName} — ${resolvedTrack.artistName}`;
          await playMusicWithFallback(device, selectedProvider, effectiveText);
        } else if (skipAi) {
          // Venimos de Alexa Skill (ya procesado por Gemini + catálogo): reproducir directo sin volver a llamar a Gemini
          effectiveText = cleanQuery || trimmed;
          interpretedSummary = effectiveText;
          await playMusicWithFallback(device, selectedProvider, effectiveText);
        } else {
          // 3) No hubo coincidencia clara en catálogo -> activar Gemini IA automáticamente
          const hasGeminiKey = Boolean((config.gemini.apiKey || process.env.GEMINI_API_KEY || '').trim());
          let handledByAi = false;

          if (hasGeminiKey && config.gemini.enabled) {
            try {
              const aiIntent = await interpretWithGemini(trimmed, config.gemini, {
                defaultMusicProvider: selectedProvider,
              });
              if (aiIntent && aiIntent.action) {
                usedGemini = true;
                geminiTokensUsed = Number(aiIntent.tokensUsed) || 0;
                handledByAi = true;

                if (aiIntent.action === 'stop') {
                  effectiveMode = 'stop';
                  interpretedSummary = 'Reproducción detenida';
                  await sendSequenceAsync(targetSerial, 'deviceStop', null);
                } else if (aiIntent.action === 'volume') {
                  effectiveMode = 'volume';
                  const level = Math.max(0, Math.min(100, Math.round(Number(aiIntent.volume ?? 50))));
                  interpretedSummary = `Volumen ${level}%`;
                  await sendSequenceAsync(targetSerial, 'volume', level);
                } else if (aiIntent.action === 'textCommand') {
                  effectiveMode = 'textCommand';
                  effectiveText = aiIntent.text || trimmed;
                  interpretedSummary = aiIntent.explanation || effectiveText;
                  await sendDeviceText(device, 'textCommand', effectiveText);
                } else {
                  selectedProvider = aiIntent.providerId || selectedProvider;
                  effectiveText =
                    aiIntent.text ||
                    (aiIntent.songTitle
                      ? `${aiIntent.songTitle}${aiIntent.artistName ? ` de ${aiIntent.artistName}` : ''}`
                      : cleanQuery);
                  if (selectedProvider === 'APPLE_MUSIC') {
                    const aiCatalog = await resolveAppleMusicTrack(effectiveText, {
                      songTitle: aiIntent.songTitle,
                      artistName: aiIntent.artistName,
                    });
                    if (aiCatalog) {
                      resolvedTrack = aiCatalog;
                      effectiveText = aiCatalog.searchPhrase;
                      interpretedSummary = `${aiCatalog.trackName} — ${aiCatalog.artistName}`;
                    } else {
                      interpretedSummary = aiIntent.explanation || effectiveText;
                    }
                  } else {
                    interpretedSummary = aiIntent.explanation || effectiveText;
                  }
                  await playMusicWithFallback(device, selectedProvider, effectiveText);
                }
              }
            } catch (aiErr) {
              console.warn('[Gemini] Fallback directo a música:', aiErr?.message || aiErr);
            }
          }

          if (!handledByAi) {
            effectiveText = cleanQuery || trimmed;
            interpretedSummary = effectiveText;
            await playMusicWithFallback(device, selectedProvider, effectiveText);
          }
        }
      }
    }
  } else {
    await sendDeviceText(device, mode, trimmed);
  }

  saveConfig({
    lastDeviceSerial: targetSerial,
    ...(effectiveMode === 'music' ? { lastMusicProvider: selectedProvider } : {}),
  });

  const durationMs = Date.now() - startedAt;
  console.log(
    `[Alexa] ${mode}->${effectiveMode}${effectiveMode === 'music' ? `:${selectedProvider}` : ''} (${locale}) -> "${deviceName}" en ${durationMs}ms${interpretedSummary ? ` | ${interpretedSummary}` : ''}`
  );

  const entry = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    timestamp: new Date().toISOString(),
    serialNumber: targetSerial,
    deviceName,
    mode: effectiveMode,
    requestedMode: mode,
    usedGemini,
    ...(geminiTokensUsed ? { geminiTokensUsed } : {}),
    ...(effectiveMode === 'music' ? { providerId: selectedProvider } : {}),
    ...(interpretedSummary ? { interpretedSummary } : {}),
    ...(resolvedTrack ? { resolvedTrack } : {}),
    text: trimmed,
    ok: true,
    durationMs,
  };
  appendHistory(entry);

  let spoken = `Listo en ${deviceName}.`;
  if (effectiveMode === 'music') {
    spoken = resolvedTrack
      ? `Reproduciendo ${resolvedTrack.trackName} de ${resolvedTrack.artistName}.`
      : `Reproduciendo ${effectiveText}.`;
  } else if (effectiveMode === 'volume') {
    spoken = interpretedSummary || 'Volumen actualizado.';
  } else if (effectiveMode === 'stop') {
    spoken = 'Reproducción detenida.';
  } else if (effectiveMode === 'speak' || effectiveMode === 'announcement') {
    spoken = 'Mensaje enviado a tu Echo.';
  }

  return { entry, spoken };
}

app.post('/api/send', async (req, res) => {
  if (IS_VERCEL) await ensureAlexaConnected();
  if (state.status !== 'connected' || !alexa) {
    return res.status(409).json({ error: 'Primero conecta tu cuenta de Amazon.' });
  }

  const { serialNumber, mode = 'textCommand', text, providerId } = req.body || {};
  try {
    const { entry } = await executeCommand({ serialNumber, mode, text, providerId });
    res.json({
      ok: true,
      entry,
      gemini: getSafeGeminiPublicState(loadConfig()),
    });
  } catch (err) {
    const status = err?.statusCode || 500;
    const message = err?.message || String(err);
    console.error('[Alexa] Error enviando comando:', message);
    if (status === 500) {
      const device = serialNumber ? alexa.find(serialNumber) : null;
      appendHistory({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        timestamp: new Date().toISOString(),
        serialNumber: serialNumber || '',
        deviceName: device?.accountName || serialNumber || 'Echo',
        mode,
        text: String(text || '').trim(),
        ok: false,
        error: message,
      });
    }
    res.status(status).json({ ok: false, error: message });
  }
});

// Endpoint directo para Atajos de Siri (iPhone / Mac) — 1 sola acción POST
app.post('/api/shortcut', async (req, res) => {
  if (APP_PASSWORD) {
    const authHeader = req.headers.authorization || '';
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const provided =
      req.body?.password ||
      req.headers['x-app-password'] ||
      bearer ||
      '';
    if (!safeEqual(String(provided).trim(), APP_PASSWORD)) {
      return res.status(401).json({ ok: false, spoken: 'Contraseña incorrecta.' });
    }
  }

  if (IS_VERCEL) await ensureAlexaConnected();
  if (state.status !== 'connected' || !alexa) {
    return res.status(503).json({
      ok: false,
      spoken: 'Tu Echo no está conectado ahora mismo.',
    });
  }

  const text = String(req.body?.text || req.body?.comando || '').trim();
  const mode = req.body?.mode || 'music';
  const serialNumber = req.body?.serialNumber || '';
  const providerId = req.body?.providerId || '';

  if (!text) {
    return res.status(400).json({ ok: false, spoken: 'No escuché ningún comando.' });
  }

  try {
    const { entry, spoken } = await executeCommand({ serialNumber, mode, text, providerId });
    res.json({
      ok: true,
      spoken,
      device: entry.deviceName,
      mode: entry.mode,
      summary: entry.interpretedSummary || entry.text,
    });
  } catch (err) {
    res.status(err?.statusCode || 500).json({
      ok: false,
      spoken: `Error: ${err?.message || 'No se pudo enviar.'}`,
    });
  }
});

// Endpoint oficial para Custom Alexa Skill (Nivel 2: hablar directo al Echo Dot con Gemini)
app.post('/api/alexa-skill', async (req, res) => {
  try {
    const response = await handleAlexaSkillRequest(req.body, {
      loadConfig,
      ensureAlexaConnected,
      executeCommand,
      sendPlayerControl,
    });
    res.json(response);
  } catch (err) {
    const status = err?.statusCode || 500;
    console.error('[Alexa Skill] Error:', err?.message || err);
    res.status(status).json({
      version: '1.0',
      response: {
        outputSpeech: {
          type: 'PlainText',
          text: 'Ocurrió un error al procesar tu solicitud.',
        },
        shouldEndSession: true,
      },
    });
  }
});

app.post('/api/volume', async (req, res) => {
  if (IS_VERCEL) await ensureAlexaConnected();
  if (state.status !== 'connected' || !alexa) {
    return res.status(409).json({ error: 'No conectado a Alexa.' });
  }
  const { serialNumber, volume } = req.body || {};
  const level = Math.max(0, Math.min(100, Math.round(Number(volume))));
  if (!serialNumber || Number.isNaN(level)) {
    return res.status(400).json({ error: 'Dispositivo o volumen inválido.' });
  }
  try {
    await sendSequenceAsync(serialNumber, 'volume', level);
    res.json({ ok: true, volume: level });
  } catch (err) {
    res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

app.post('/api/stop', async (req, res) => {
  if (IS_VERCEL) await ensureAlexaConnected();
  if (state.status !== 'connected' || !alexa) {
    return res.status(409).json({ error: 'No conectado a Alexa.' });
  }
  const { serialNumber } = req.body || {};
  if (!serialNumber) {
    return res.status(400).json({ error: 'Selecciona un dispositivo Echo.' });
  }
  try {
    await sendSequenceAsync(serialNumber, 'deviceStop', null);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ ok: false, error: err?.message || String(err) });
  }
});

app.get('/api/history', (req, res) => {
  res.json({ history: loadHistory() });
});

app.delete('/api/history', (req, res) => {
  writeJsonSafe(HISTORY_FILE, []);
  res.json({ ok: true });
});

if (require.main === module) {
  app.listen(PORT, '127.0.0.1', () => {
    console.log(`\n✨ Alexa disponible en: http://localhost:${PORT}\n`);
    if (loadSavedCookie()) {
      console.log('[Alexa] Sesión previa detectada. Reconectando automáticamente...');
      initAlexa(loadConfig().region);
    }
  });

  process.on('SIGINT', () => {
    stopAlexaInstance();
    process.exit(0);
  });
  process.on('SIGTERM', () => {
    stopAlexaInstance();
    process.exit(0);
  });
}

module.exports = app;
