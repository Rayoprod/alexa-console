const fs = require('fs');
const path = require('path');
const { GoogleGenAI } = require('@google/genai');
const { shouldSearchWeb, searchWebContext } = require('./web-search');

const DATA_DIR = process.env.VERCEL
  ? path.join('/tmp', 'alexa-data')
  : path.join(__dirname, 'data');
const USAGE_FILE = path.join(DATA_DIR, 'gemini-usage.json');

const MODELS = {
  'gemini-3.5-flash-lite': {
    id: 'gemini-3.5-flash-lite',
    label: 'Gemini 3.5 Flash-Lite (500/día)',
    defaultDailyLimit: 500,
    rpmLimit: 15,
  },
  'gemini-helium': {
    id: 'gemini-helium',
    label: 'Gemini Helium (20/día)',
    defaultDailyLimit: 20,
    rpmLimit: 5,
  },
};

const DEFAULT_MODEL = 'gemini-3.5-flash-lite';

const INTENT_SCHEMA = {
  type: 'object',
  properties: {
    action: {
      type: 'string',
      enum: ['music', 'speak', 'announcement', 'volume', 'stop', 'textCommand'],
      description: 'Acción principal a ejecutar en el Echo Dot.',
    },
    text: {
      type: 'string',
      description:
        'Para music: "Título Exacto de Artista" o frase limpia sin verbos como "reproduce". Para speak/announcement: el mensaje exacto a decir. Para textCommand: comando natural limpio en español para Alexa.',
    },
    songTitle: {
      type: 'string',
      description: 'Solo cuando action="music" y deduces una canción específica: el título oficial exacto de la canción.',
    },
    artistName: {
      type: 'string',
      description: 'Solo cuando action="music" y deduces un artista específico: el nombre oficial exacto del artista.',
    },
    providerId: {
      type: 'string',
      enum: ['APPLE_MUSIC', 'SPOTIFY', 'AMAZON_MUSIC', 'DEEZER', 'TUNEIN'],
      description: 'Solo relevante cuando action es music.',
    },
    volume: {
      type: 'number',
      description: 'Nivel de volumen de 0 a 100 cuando action es volume.',
    },
    explanation: {
      type: 'string',
      description: 'Resumen muy breve en español (máximo 8 palabras) de lo interpretado.',
    },
  },
  required: ['action', 'explanation'],
};

function getTodayKey() {
  // Cuota diaria de Gemini se reinicia a medianoche (UTC/PT); usamos fecha UTC YYYY-MM-DD
  return new Date().toISOString().slice(0, 10);
}

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function loadUsageRaw() {
  const today = getTodayKey();
  const empty = {
    date: today,
    requestsToday: 0,
    inputTokensToday: 0,
    outputTokensToday: 0,
    totalTokensToday: 0,
    totalRequestsAllTime: 0,
    totalTokensAllTime: 0,
    recentTimestamps: [],
    lastCallAt: null,
    rateLimitedUntil: null,
  };

  try {
    if (!fs.existsSync(USAGE_FILE)) return empty;
    const saved = JSON.parse(fs.readFileSync(USAGE_FILE, 'utf8'));
    if (!saved || typeof saved !== 'object') return empty;
    if (saved.date !== today) {
      return {
        ...empty,
        totalRequestsAllTime: saved.totalRequestsAllTime || 0,
        totalTokensAllTime: saved.totalTokensAllTime || 0,
      };
    }
    return { ...empty, ...saved };
  } catch {
    return empty;
  }
}

function saveUsageRaw(usage) {
  ensureDataDir();
  fs.writeFileSync(USAGE_FILE, JSON.stringify(usage, null, 2), { mode: 0o600 });
}

function recordUsage({ inputTokens = 0, outputTokens = 0, totalTokens = 0, rateLimited = false }) {
  const now = Date.now();
  const usage = loadUsageRaw();
  const oneMinAgo = now - 60_000;
  usage.recentTimestamps = (usage.recentTimestamps || []).filter((ts) => ts > oneMinAgo);

  if (rateLimited) {
    usage.rateLimitedUntil = now + 60_000;
  } else {
    usage.requestsToday += 1;
    usage.totalRequestsAllTime += 1;
    usage.inputTokensToday += Number(inputTokens) || 0;
    usage.outputTokensToday += Number(outputTokens) || 0;
    usage.totalTokensToday += Number(totalTokens) || (Number(inputTokens) + Number(outputTokens));
    usage.totalTokensAllTime += Number(totalTokens) || (Number(inputTokens) + Number(outputTokens));
    usage.recentTimestamps.push(now);
    usage.lastCallAt = new Date(now).toISOString();
    usage.rateLimitedUntil = null;
  }

  saveUsageRaw(usage);
  return usage;
}

function resetDailyUsage() {
  const usage = loadUsageRaw();
  usage.requestsToday = 0;
  usage.inputTokensToday = 0;
  usage.outputTokensToday = 0;
  usage.totalTokensToday = 0;
  usage.recentTimestamps = [];
  usage.rateLimitedUntil = null;
  saveUsageRaw(usage);
  return usage;
}

function getUsageSummary(geminiConfig = {}) {
  const modelKey = MODELS[geminiConfig.model] ? geminiConfig.model : DEFAULT_MODEL;
  const modelInfo = MODELS[modelKey];
  const dailyLimit = Math.max(
    1,
    Number(geminiConfig.dailyLimit) || modelInfo.defaultDailyLimit
  );

  const usage = loadUsageRaw();
  const now = Date.now();
  const rpmCurrent = (usage.recentTimestamps || []).filter((ts) => ts > now - 60_000).length;
  const usedPercent = Math.min(100, Math.round((usage.requestsToday / dailyLimit) * 1000) / 10);
  const remainingPercent = Math.max(0, Math.round((100 - usedPercent) * 10) / 10);
  const requestsRemaining = Math.max(0, dailyLimit - usage.requestsToday);
  const rateLimited = Boolean(usage.rateLimitedUntil && usage.rateLimitedUntil > now);

  // Calcular tiempo hasta el próximo reinicio (00:00 UTC)
  const nextReset = new Date();
  nextReset.setUTCHours(24, 0, 0, 0);
  const msUntilReset = Math.max(0, nextReset.getTime() - now);
  const hoursUntilReset = Math.floor(msUntilReset / 3_600_000);
  const minsUntilReset = Math.floor((msUntilReset % 3_600_000) / 60_000);

  return {
    date: usage.date,
    model: modelKey,
    modelLabel: modelInfo.label,
    dailyLimit,
    requestsToday: usage.requestsToday,
    requestsRemaining,
    usedPercent,
    remainingPercent,
    inputTokensToday: usage.inputTokensToday,
    outputTokensToday: usage.outputTokensToday,
    totalTokensToday: usage.totalTokensToday,
    totalRequestsAllTime: usage.totalRequestsAllTime,
    totalTokensAllTime: usage.totalTokensAllTime,
    rpmCurrent,
    rpmLimit: modelInfo.rpmLimit,
    rateLimited,
    lastCallAt: usage.lastCallAt,
    resetIn: `${hoursUntilReset}h ${minsUntilReset}m`,
  };
}

async function interpretWithGemini(userText, geminiConfig, context = {}) {
  const apiKey = (geminiConfig?.apiKey || process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey || geminiConfig?.enabled === false) {
    return null;
  }

  const model = MODELS[geminiConfig.model] ? geminiConfig.model : DEFAULT_MODEL;
  const defaultProvider = context.defaultMusicProvider || 'APPLE_MUSIC';

  const ai = new GoogleGenAI({ apiKey, httpOptions: { timeout: 7000 } });

  let webContext = '';
  if (shouldSearchWeb(userText, { isMusicFallback: true })) {
    const web = await searchWebContext(userText, { timeoutMs: 2200 });
    webContext = web.text || '';
  }

  const inputPayload = webContext
    ? `Pedido del usuario: ${userText}\n\nInformación actualizada de internet:\n${webContext}`
    : userText;

  const systemInstruction = [
    'Eres un experto musical y detective de canciones conectado a un Amazon Echo Dot con Apple Music.',
    'El usuario escribe o dicta el nombre de una canción (muchas veces mal escrito, mal pronunciado o transcrito fonéticamente al español por Alexa), una letra parcial, una película/serie, una descripción vaga, un estado de ánimo, o un control de reproducción (volumen/detener).',
    `El proveedor musical por defecto es ${defaultProvider}.`,
    'Reglas:',
    '- Si se proporciona "Información actualizada de internet", úsala como fuente prioritaria para identificar canciones virales, estrenos o temas de películas recientes.',
    '- Analiza SIEMPRE posibles errores fonéticos de dictado en español (ej. "blaindin laits de de wiken" -> songTitle="Blinding Lights", artistName="The Weeknd"; "bohemian rapsodi" -> "Bohemian Rhapsody", "Queen"; "navidark de jean paul medria" -> "Navidarks", "Jean Paul Medroa").',
    '- Si el usuario describe una canción por su letra, película, serie o estilo (ej. "la de queen que dice mama just killed a man"), deduce la canción exacta y llena songTitle, artistName y text="Título de Artista".',
    '- Si pide un género, artista o ambiente (ej. "algo tranquilo para trabajar", "rock peruano"), usa action="music" con una frase limpia y corta en text (sin songTitle).',
    '- Si pide subir/bajar/cambiar el volumen, devuelve action="volume" con volume (0-100).',
    '- Si pide parar/detener/pausar/silenciar la música, devuelve action="stop".',
    '- Solo si claramente NO es música ni audio (ej. clima, alarma, luz), usa action="textCommand".',
    '- En explanation escribe algo ultra corto (ej. "The End of the World — Sienna Spiro" o "Música relajante").',
    'Responde únicamente JSON válido siguiendo el esquema.',
  ].join('\n');

  try {
    const interaction = await ai.interactions.create({
      model,
      system_instruction: systemInstruction,
      input: inputPayload,
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: INTENT_SCHEMA,
      },
    });

    const usage = interaction?.usage || {};
    recordUsage({
      inputTokens: usage.total_input_tokens || 0,
      outputTokens: usage.total_output_tokens || 0,
      totalTokens: usage.total_tokens || 0,
    });

    const rawOutput = (interaction?.output_text || '').trim();
    if (!rawOutput) return null;

    const parsed = JSON.parse(rawOutput);
    if (!parsed || !parsed.action) return null;

    return {
      ...parsed,
      viaGemini: true,
      model,
      tokensUsed: usage.total_tokens || 0,
    };
  } catch (err) {
    const msg = err?.message || String(err);
    const status = err?.status || err?.statusCode;
    if (status === 429 || /429|quota|rate.?limit|RESOURCE_EXHAUSTED/i.test(msg)) {
      recordUsage({ rateLimited: true });
    }
    throw err;
  }
}

async function testGeminiKey(apiKey, modelKey = DEFAULT_MODEL) {
  const key = String(apiKey || '').trim();
  if (!key) throw new Error('Ingresa una API key de Gemini.');

  const model = MODELS[modelKey] ? modelKey : DEFAULT_MODEL;
  const ai = new GoogleGenAI({ apiKey: key, httpOptions: { timeout: 8000 } });

  const interaction = await ai.interactions.create({
    model,
    input: 'Responde solo: OK',
    store: false,
  });

  const usage = interaction?.usage || {};
  recordUsage({
    inputTokens: usage.total_input_tokens || 0,
    outputTokens: usage.total_output_tokens || 0,
    totalTokens: usage.total_tokens || 0,
  });

  return {
    ok: true,
    model,
    reply: (interaction?.output_text || 'OK').trim(),
    tokensUsed: usage.total_tokens || 0,
  };
}

module.exports = {
  MODELS,
  interpretWithGemini,
  testGeminiKey,
  getUsageSummary,
  resetDailyUsage,
};
