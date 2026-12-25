// Intérprete inteligente de intención + normalizador de canciones con el catálogo de Apple Music

const PROVIDER_ALIASES = [
  { id: 'APPLE_MUSIC', pattern: /\b(?:en|por|con|desde)\s+apple\s*music\b/i },
  { id: 'SPOTIFY', pattern: /\b(?:en|por|con|desde)\s+spotify\b/i },
  { id: 'AMAZON_MUSIC', pattern: /\b(?:en|por|con|desde)\s+amazon\s*music\b/i },
  { id: 'DEEZER', pattern: /\b(?:en|por|con|desde)\s+deezer\b/i },
  { id: 'TUNEIN', pattern: /\b(?:en|por|con|desde)\s+tune\s*in\b/i },
];

function normalize(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const dp = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = i - 1;
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const temp = dp[j];
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + cost);
      prev = temp;
    }
  }
  return dp[b.length];
}

function similarity(a, b) {
  const na = normalize(a);
  const nb = normalize(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  const maxLen = Math.max(na.length, nb.length);
  return 1 - levenshtein(na, nb) / maxLen;
}

async function searchItunes(term, limit = 10) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1400);
  try {
    const url = `https://itunes.apple.com/search?term=${encodeURIComponent(term)}&entity=song&limit=${limit}`;
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) return [];
    const data = await res.json();
    return Array.isArray(data.results) ? data.results : [];
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

const PLAYLIST_OR_MOOD_RE =
  /\b(playlist|lista\s+de\s+reproducci[oó]n|mix|estaci[oó]n|radio|m[uú]sica\s+(?:para|de\s+fondo|relajante|tranquila|suave|triste|alegre|instrumental|cl[aá]sica|electr[oó]nica|ac[uú]stica|ambiental|lofi|lo-fi|jazz|rock|pop|salsa|cumbia|reggaet[oó]n|rom[aá]ntica)|sonidos\s+de\s+(?:lluvia|naturaleza|mar))\b/i;

async function resolveAppleMusicTrack(rawQuery, hints = {}) {
  const hintSong = typeof hints.songTitle === 'string' ? hints.songTitle.trim() : '';
  const hintArtist = typeof hints.artistName === 'string' ? hints.artistName.trim() : '';

  const cleaned = String(rawQuery || '')
    .replace(/^(?:la\s+canci[oó]n|el\s+tema|la\s+rola|el\s+track|m[uú]sica\s+de)\s+/i, '')
    .trim();

  if (!cleaned && !hintSong) return null;

  // Si es una playlist, estación o música por ambiente sin canción específica,
  // no forzar una sola canción de iTunes para que Apple Music reproduzca una playlist real.
  if (!hintSong && !hintArtist && PLAYLIST_OR_MOOD_RE.test(String(rawQuery || ''))) {
    return null;
  }

  // Detectar formato "<canción> de/by/- <artista>" o usar los hints de Gemini
  const splitMatch = cleaned.match(/^(.+?)\s+(?:de|by|-)\s+(.+)$/i);
  const songPart = hintSong || (splitMatch ? splitMatch[1].trim() : '');
  const artistPart = hintArtist || (splitMatch ? splitMatch[2].trim() : '');

  if (songPart && artistPart) {
    const [combinedResults, artistResults, songResults] = await Promise.all([
      searchItunes(`${songPart} ${artistPart}`, 10),
      searchItunes(artistPart, 50),
      searchItunes(songPart, 10),
    ]);

    const seen = new Set();
    const candidates = [...combinedResults, ...artistResults, ...songResults].filter((r) => {
      const key = `${r.trackId || ''}|${r.trackName}|${r.artistName}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return Boolean(r.trackName && r.artistName);
    });

    let best = null;
    let bestScore = 0;

    for (const item of candidates) {
      const trackClean = item.trackName.replace(/\s*\([^)]*\)\s*/g, ' ').trim();
      const sTrack = Math.max(similarity(songPart, item.trackName), similarity(songPart, trackClean));
      const sArtist = similarity(artistPart, item.artistName);
      const score = sTrack * 0.62 + sArtist * 0.38;

      if (sTrack >= 0.6 && sArtist >= 0.5 && score > bestScore) {
        bestScore = score;
        best = item;
      }
    }

    if (best) {
      return {
        trackName: best.trackName,
        artistName: best.artistName,
        searchPhrase: `${best.trackName} de ${best.artistName}`,
        confidence: Number(bestScore.toFixed(2)),
      };
    }
    return null;
  }

  // Sin separador "de/by": búsqueda general con alta exigencia para no distorsionar géneros ("música relajante")
  const searchTerm = songPart || cleaned;
  const results = await searchItunes(searchTerm, 10);
  const normQuery = normalize(searchTerm);
  let best = null;
  let bestScore = 0;

  for (const item of results) {
    if (!item.trackName || !item.artistName) continue;
    const trackClean = item.trackName.replace(/\s*\([^)]*\)\s*/g, ' ').trim();
    const combined = `${item.trackName} ${item.artistName}`;
    const sCombined = similarity(normQuery, combined);
    const sTrack = Math.max(similarity(normQuery, item.trackName), similarity(normQuery, trackClean));
    const score = Math.max(sCombined, sTrack * 0.94);
    if (score > bestScore) {
      bestScore = score;
      best = item;
    }
  }

  if (best && bestScore >= 0.72) {
    return {
      trackName: best.trackName,
      artistName: best.artistName,
      searchPhrase: `${best.trackName} de ${best.artistName}`,
      confidence: Number(bestScore.toFixed(2)),
    };
  }

  return null;
}

function extractMusicProvider(text, defaultProvider) {
  let providerId = defaultProvider || 'APPLE_MUSIC';
  let cleaned = text;
  for (const alias of PROVIDER_ALIASES) {
    if (alias.pattern.test(cleaned)) {
      providerId = alias.id;
      cleaned = cleaned.replace(alias.pattern, '').trim();
      break;
    }
  }
  return { providerId, cleaned };
}

/**
 * Interpreta una frase natural en español y decide la mejor acción de Alexa.
 */
async function interpretIntent(rawText, options = {}) {
  const text = String(rawText || '').trim();
  const defaultProvider = options.defaultMusicProvider || 'APPLE_MUSIC';

  // 1. Detener / callar
  if (/^(?:para|parar|det[eé]n(?:te|lo)?|stop|c[aá]llate|silencio|apaga\s+la\s+m[uú]sica|deja\s+de\s+reproducir)\s*[!.?]*$/i.test(text)) {
    return {
      action: 'stop',
      summary: 'Detener reproducción',
    };
  }

  // 2. Volumen explícito (ej. "pon el volumen en 40", "volumen al 70%", "sube el volumen a 80", "silencia")
  if (/^(?:silencia|mutea|pon\s+en\s+silencio|sin\s+volumen)\s*[!.?]*$/i.test(text)) {
    return {
      action: 'volume',
      volume: 0,
      summary: 'Volumen → 0% (silencio)',
    };
  }
  const volMatch = text.match(
    /(?:volumen|sonido)\s*(?:a|al|en)?\s*(\d{1,3})\s*%?$/i
  ) || text.match(
    /^(?:sube|baja|pon|ajusta|cambia)\s+(?:el\s+)?volumen\s+(?:a|al|en)\s+(\d{1,3})\s*%?$/i
  );
  if (volMatch) {
    const level = Math.max(0, Math.min(100, Number(volMatch[1])));
    return {
      action: 'volume',
      volume: level,
      summary: `Volumen → ${level}%`,
    };
  }

  // 3. Anuncio explícito
  const annMatch = text.match(
    /^(?:anuncia(?:\s+que)?|haz\s+un\s+anuncio(?:\s+(?:que|diciendo))?|avisa(?:\s+que)?)\s*[:,-]?\s*(.+)$/i
  );
  if (annMatch && annMatch[1].trim()) {
    const payload = annMatch[1].trim();
    return {
      action: 'announcement',
      text: payload,
      summary: `Anuncio: "${payload}"`,
    };
  }

  // 4. Hablar / TTS explícito
  const speakMatch = text.match(
    /^(?:di|dile(?:\s+a\s+\S+)?(?:\s+que)?|habla|lee(?:\s+esto)?|repite(?:\s+esto)?)\s*[:,-]?\s*(.+)$/i
  );
  if (speakMatch && speakMatch[1].trim()) {
    const payload = speakMatch[1].trim();
    return {
      action: 'speak',
      text: payload,
      summary: `Hablar (TTS): "${payload}"`,
    };
  }

  // 5. Música (evitando confundir "pon una alarma / temporizador / recordatorio")
  const isAlarmOrTimer = /\b(?:alarma|temporizador|timer|recordatorio|cron[oó]metro)\b/i.test(text);
  const musicMatch = !isAlarmOrTimer && text.match(
    /^(?:reproduce|ponme|pon|escuchar|quiero\s+escuchar|quiero\s+o[ií]r|toca|play)\s+(.+)$/i
  );
  if (musicMatch && musicMatch[1].trim()) {
    const { providerId, cleaned } = extractMusicProvider(musicMatch[1].trim(), defaultProvider);
    let finalPhrase = cleaned;
    let resolvedTrack = null;

    if (providerId === 'APPLE_MUSIC') {
      resolvedTrack = await resolveAppleMusicTrack(cleaned);
      if (resolvedTrack) {
        finalPhrase = resolvedTrack.searchPhrase;
      }
    }

    const providerLabel = providerId.replace(/_/g, ' ');
    return {
      action: 'music',
      providerId,
      text: finalPhrase,
      resolvedTrack,
      summary: resolvedTrack
        ? `Música (${providerLabel}) · "${resolvedTrack.trackName}" — ${resolvedTrack.artistName}`
        : `Música (${providerLabel}): "${finalPhrase}"`,
    };
  }

  // 6. Comando general de Alexa
  return {
    action: 'textCommand',
    text,
    summary: `Comando: "${text}"`,
  };
}

module.exports = {
  interpretIntent,
  resolveAppleMusicTrack,
};
