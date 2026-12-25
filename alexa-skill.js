const { GoogleGenAI } = require('@google/genai');
const { resolveAppleMusicTrack } = require('./intent-router');
const { shouldSearchWeb, searchWebContext } = require('./web-search');

const SKILL_SCHEMA = {
  type: 'object',
  properties: {
    reply: {
      type: 'string',
      description:
        'Respuesta natural en español para leer en voz alta en un Echo Dot. Máximo 2 o 3 frases claras, sin markdown, sin asteriscos ni emojis.',
    },
    action: {
      type: 'string',
      enum: ['none', 'music', 'volume', 'stop', 'end'],
      description:
        'Usa "none" para conversar o responder preguntas; "music" si pide poner música/canción; "volume" si pide cambiar volumen; "stop" si pide detener música; "end" si se despide.',
    },
    musicQuery: {
      type: 'string',
      description: 'Solo cuando action="music": "Título Exacto de Artista" o género limpio.',
    },
    songTitle: {
      type: 'string',
      description: 'Solo cuando action="music" y deduces una canción específica: título oficial exacto.',
    },
    artistName: {
      type: 'string',
      description: 'Solo cuando action="music" y deduces un artista específico: nombre oficial exacto.',
    },
    volume: {
      type: 'number',
      description: 'Solo cuando action="volume": número entre 0 y 100.',
    },
  },
  required: ['reply', 'action'],
};

function cleanForSpeech(text) {
  return String(text || '')
    .replace(/[*_`#<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildAlexaResponse({ speech, reprompt = null, shouldEndSession = false, sessionAttributes = {} }) {
  const cleaned = cleanForSpeech(speech);
  const response = { shouldEndSession };

  if (cleaned) {
    response.outputSpeech = {
      type: 'PlainText',
      text: cleaned,
    };
  }

  if (!shouldEndSession && reprompt) {
    response.reprompt = {
      outputSpeech: {
        type: 'PlainText',
        text: cleanForSpeech(reprompt),
      },
    };
  }

  return {
    version: '1.0',
    sessionAttributes,
    response,
  };
}

async function askGeminiForSkill(userText, history, geminiConfig) {
  const apiKey = (geminiConfig?.apiKey || process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    return {
      reply: 'Todavía no hay una clave de Gemini configurada en el servidor.',
      action: 'end',
    };
  }

  const model = geminiConfig?.model || 'gemini-3.5-flash-lite';
  const ai = new GoogleGenAI({ apiKey, httpOptions: { timeout: 4500 } });

  const recentHistory = Array.isArray(history) ? history.slice(-6) : [];
  const contextLines = recentHistory
    .map((h) => `${h.role === 'user' ? 'Usuario' : 'Asistente'}: ${h.text}`)
    .join('\n');

  let webContext = '';
  if (shouldSearchWeb(userText, { isMusicFallback: true })) {
    webContext = await searchWebContext(userText, { timeoutMs: 2000 });
  }

  const promptParts = [];
  if (contextLines) promptParts.push(`Historial reciente:\n${contextLines}`);
  if (webContext) promptParts.push(`Información actualizada de internet:\n${webContext}`);
  promptParts.push(`Usuario ahora: ${userText}`);
  const prompt = promptParts.join('\n\n');

  const systemInstruction = [
    'Eres un asistente de voz inteligente, cálido y muy natural que vive dentro de un Amazon Echo Dot en español conectado a Apple Music.',
    'Hablas como una persona real y cercana, nunca robótico. Tus respuestas se leen en voz alta, así que sé claro, directo y breve (1 a 3 frases).',
    'Reglas críticas:',
    '- Nunca uses markdown, asteriscos, listas con guiones ni emojis. NUNCA menciones Spotify ni otras plataformas que no sean Apple Music.',
    '- IMPORTANTE: Alexa a menudo recorta el verbo inicial ("pon", "reproduce", "dime"). Si el mensaje menciona una canción, artista, álbum, género o playlist (por ejemplo "la mejor playlist para dormir", "música relajante", "navidark de jean paul medroa"), SIEMPRE asume que el usuario quiere REPRODUCIRLO ahora mismo en Apple Music: usa action="music".',
    '- Para playlists o ambientes (ej. "la mejor playlist para dormir"), pon en musicQuery una frase corta y limpia que exista en Apple Music (ej. "música para dormir", "Pure Sleep", "música relajante", "lofi chill") y deja songTitle/artistName vacíos.',
    '- Para canciones específicas (aunque Alexa haya transcrito mal la pronunciación en inglés o español, ej. "blaindin laits" -> "Blinding Lights", "navidark" -> "Navidarks"), llena songTitle, artistName y musicQuery="Título de Artista".',
    '- Si se incluye "Información actualizada de internet", úsala como fuente prioritaria para responder sobre noticias actuales, estrenos o canciones virales recientes.',
    '- Si pide cambiar el volumen, usa action="volume" con volume (0-100) y confirma brevemente en reply.',
    '- Si pide detener o pausar la música, usa action="stop".',
    '- Si se despide ("gracias", "chao", "eso es todo", "adiós"), usa action="end" y despídete con naturalidad.',
    '- Para preguntas generales, consejos, chistes o conversación libre (que NO sean pedir música/playlist), usa action="none" y responde de forma útil y natural.',
    'Devuelve únicamente JSON válido siguiendo el esquema.',
  ].join('\n');

  const interaction = await ai.interactions.create({
    model,
    system_instruction: systemInstruction,
    input: prompt,
    store: false,
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: SKILL_SCHEMA,
    },
  });

  const raw = (interaction?.output_text || '').trim();
  const parsed = JSON.parse(raw);
  return parsed;
}

async function handleAlexaSkillRequest(body, deps) {
  const { loadConfig, ensureAlexaConnected, executeCommand } = deps;

  const expectedSkillId = (process.env.ALEXA_SKILL_ID || '').trim();
  const incomingSkillId = body?.session?.application?.applicationId || body?.context?.System?.application?.applicationId;
  if (expectedSkillId && incomingSkillId && expectedSkillId !== incomingSkillId) {
    throw Object.assign(new Error('Skill ID no autorizado'), { statusCode: 403 });
  }

  const req = body?.request || {};
  const reqType = req.type;
  const sessionAttributes = { ...(body?.session?.attributes || {}) };
  const history = Array.isArray(sessionAttributes.history) ? sessionAttributes.history : [];

  // 1. Al abrir la Skill ("Alexa, abre asistente")
  if (reqType === 'LaunchRequest') {
    return buildAlexaResponse({
      speech: 'Hola, te escucho. ¿Qué necesitas?',
      reprompt: 'Dime lo que quieras, te escucho.',
      shouldEndSession: false,
      sessionAttributes: { history: [] },
    });
  }

  // 2. Fin de sesión
  if (reqType === 'SessionEndedRequest') {
    return buildAlexaResponse({ speech: '', shouldEndSession: true });
  }

  // 3. Intents
  if (reqType === 'IntentRequest') {
    const intentName = req.intent?.name || '';

    if (intentName === 'AMAZON.StopIntent' || intentName === 'AMAZON.CancelIntent') {
      return buildAlexaResponse({
        speech: 'Listo, aquí estoy cuando me necesites.',
        shouldEndSession: true,
      });
    }

    if (intentName === 'AMAZON.HelpIntent') {
      return buildAlexaResponse({
        speech: 'Puedes hablarme de forma natural, hacerme preguntas o pedirme cualquier canción de Apple Music. ¿Qué te gustaría?',
        reprompt: '¿Qué te gustaría hacer?',
        shouldEndSession: false,
        sessionAttributes,
      });
    }

    const query = (
      req.intent?.slots?.query?.value ||
      req.intent?.slots?.frase?.value ||
      ''
    ).trim();

    if (!query) {
      return buildAlexaResponse({
        speech: 'No alcancé a escucharte bien. ¿Me lo repites?',
        reprompt: '¿Qué necesitas?',
        shouldEndSession: false,
        sessionAttributes,
      });
    }

    const config = loadConfig();
    // Calentar conexión con Alexa en paralelo con Tavily + Gemini para ahorrar ~2s y evitar timeout de 8s
    const alexaReadyPromise = ensureAlexaConnected().catch(() => {});

    try {
      const ai = await askGeminiForSkill(query, history, config.gemini);
      const reply = cleanForSpeech(ai.reply || 'Listo.');
      const nextHistory = [
        ...history,
        { role: 'user', text: query },
        { role: 'assistant', text: reply },
      ].slice(-6);

      // Si Gemini detectó música: verificamos en Apple Music y cerramos la Skill en silencio
      // para que Apple Music anuncie y reproduzca la canción limpiamente sin cortarse.
      if (ai.action === 'music' && (ai.musicQuery || ai.songTitle)) {
        let finalQuery = ai.musicQuery || `${ai.songTitle}${ai.artistName ? ` de ${ai.artistName}` : ''}`;
        const [catalog] = await Promise.all([
          resolveAppleMusicTrack(finalQuery, {
            songTitle: ai.songTitle,
            artistName: ai.artistName,
          }),
          alexaReadyPromise,
        ]);
        if (catalog) finalQuery = catalog.searchPhrase;

        try {
          await executeCommand({
            mode: 'music',
            text: finalQuery,
            providerId: config.lastMusicProvider || 'APPLE_MUSIC',
          });
        } catch (e) {
          console.warn('[Alexa Skill] Error lanzando música:', e.message);
          return buildAlexaResponse({
            speech: 'No pude iniciar la música en este momento.',
            shouldEndSession: true,
          });
        }

        return buildAlexaResponse({
          speech: '',
          shouldEndSession: true,
        });
      }

      if (ai.action === 'volume' && typeof ai.volume === 'number') {
        await alexaReadyPromise;
        await executeCommand({
          mode: 'music',
          text: `volumen ${Math.max(0, Math.min(100, Math.round(ai.volume)))}`,
        }).catch(() => {});

        return buildAlexaResponse({
          speech: reply,
          reprompt: '¿Algo más?',
          shouldEndSession: false,
          sessionAttributes: { history: nextHistory },
        });
      }

      if (ai.action === 'stop') {
        await alexaReadyPromise;
        await executeCommand({ mode: 'music', text: 'para' }).catch(() => {});
        return buildAlexaResponse({
          speech: '',
          shouldEndSession: true,
        });
      }

      if (ai.action === 'end') {
        return buildAlexaResponse({
          speech: reply,
          shouldEndSession: true,
        });
      }

      // Conversación normal: deja el micrófono abierto para seguir charlando
      return buildAlexaResponse({
        speech: reply,
        reprompt: '¿Quieres preguntarme algo más?',
        shouldEndSession: false,
        sessionAttributes: { history: nextHistory },
      });
    } catch (err) {
      console.error('[Alexa Skill] Error con Gemini:', err?.message || err);
      return buildAlexaResponse({
        speech: 'Tuve un problema temporal conectando con la inteligencia artificial. Intenta de nuevo en un momento.',
        reprompt: '¿Quieres intentarlo de nuevo?',
        shouldEndSession: false,
        sessionAttributes,
      });
    }
  }

  return buildAlexaResponse({
    speech: 'Listo.',
    shouldEndSession: true,
  });
}

module.exports = { handleAlexaSkillRequest };
