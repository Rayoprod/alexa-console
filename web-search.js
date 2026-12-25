const fs = require('fs');
const path = require('path');

const DATA_DIR = process.env.VERCEL
  ? path.join('/tmp', 'alexa-data')
  : path.join(__dirname, 'data');
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');

const WEB_TRIGGER_RE =
  /\b(viral|tiktok|instagram|reels?|pel[ií]cula|movie|tr[aá]iler|serie|estreno|nueva|nuevo|reciente|hoy|ayer|actual|ahora|noticias?|gan[oó]|partido|marcador|precio|qui[eé]n\s+es|qu[eé]\s+pas[oó]|meme|trend|tendencia|banda\s+sonora|soundtrack|intro|opening|ending|comercial|anuncio\s+de|esa\s+que|la\s+que\s+dice|suena\s+en|sale\s+en|2025|2026)\b/i;

function getTavilyKey() {
  if (process.env.TAVILY_API_KEY && process.env.TAVILY_API_KEY.trim()) {
    return process.env.TAVILY_API_KEY.trim();
  }
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      const cfg = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
      if (cfg?.tavilyApiKey) return String(cfg.tavilyApiKey).trim();
    }
  } catch {}
  return '';
}

function shouldSearchWeb(text, { isMusicFallback = false } = {}) {
  const clean = String(text || '').trim();
  if (!clean) return false;
  if (WEB_TRIGGER_RE.test(clean)) return true;
  // Si el catálogo de Apple Music no encontró nada y la frase es descriptiva (>= 5 palabras), buscar en web
  if (isMusicFallback && clean.split(/\s+/).length >= 5) return true;
  return false;
}

async function searchWebContext(query, options = {}) {
  const apiKey = getTavilyKey();
  if (!apiKey) return { text: '', answer: '' };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs || 1400);

  try {
    const res = await fetch('https://api.tavily.com/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        api_key: apiKey,
        query: String(query || '').trim(),
        search_depth: 'basic',
        max_results: 2,
        include_answer: true,
      }),
    });

    if (!res.ok) return { text: '', answer: '' };
    const data = await res.json();

    const answer = data.answer ? String(data.answer).trim() : '';
    const parts = [];
    if (answer) parts.push(answer);
    if (Array.isArray(data.results)) {
      for (const r of data.results.slice(0, 2)) {
        const title = String(r.title || '').trim();
        const snippet = String(r.content || '').replace(/\s+/g, ' ').trim().slice(0, 140);
        if (title || snippet) {
          parts.push(`- ${title}: ${snippet}`);
        }
      }
    }

    return {
      text: parts.join('\n').slice(0, 480),
      answer,
    };
  } catch {
    return { text: '', answer: '' };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {
  getTavilyKey,
  shouldSearchWeb,
  searchWebContext,
};
