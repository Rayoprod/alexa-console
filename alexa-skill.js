const { GoogleGenAI } = require('@google/genai');
const { interpretIntent, resolveAppleMusicTrack } = require('./intent-router');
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
      enum: ['none', 'music', 'volume', 'stop', 'pause', 'resume', 'next', 'previous', 'textCommand', 'end'],
      description:
        'none=conversar/responder; music=poner canción/artista/playlist; volume=cambiar volumen; stop=detener; pause=pausar; resume=reanudar; next=siguiente canción; previous=canción anterior; textCommand=luces/alarma/temporizador/domótica; end=despedirse.',
    },
    musicQuery: {
      type: 'string',
      description: 'Solo cuando action="music": "Título Exacto de Artista" o nombre limpio de playlist/género en Apple Music.',
    },
    songTitle: {
      type: 'string',
      description: 'Solo cuando action="music" y deduces una canción específica: título oficial exacto.',
    },
    artistName: {
      type: 'string',
      description: 'Solo cuando action="music" y deduces un artista específico: nombre oficial exacto.',
    },
    commandText: {
      type: 'string',
      description: 'Solo cuando action="textCommand": comando limpio en español para Alexa (ej. "apaga la luz de la sala", "pon una alarma a las 7").',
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

function parseJsonLoose(raw) {
  const cleaned = String(raw || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  return JSON.parse(cleaned);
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
    return null;
  }

  const model = geminiConfig?.model || 'gemini-3.5-flash-lite';
  const ai = new GoogleGenAI({ apiKey, httpOptions: { timeout: 4200 } });

  const recentHistory = Array.isArray(history) ? history.slice(-6) : [];
  const contextLines = recentHistory
    .map((h) => `${h.role === 'user' ? 'Usuario' : 'Asistente'}: ${h.text}`)
    .join('\n');

  let webContext = '';
  if (shouldSearchWeb(userText, { isMusicFallback: true })) {
    webContext = await searchWebContext(userText, { timeoutMs: 1800 });
  }

  const promptParts = [];
  if (contextLines) promptParts.push(`Historial reciente:\n${contextLines}`);
  if (webContext) promptParts.push(`Información actualizada de internet:\n${webContext}`);
  promptParts.push(`Usuario ahora: ${userText}`);
  const prompt = promptParts.join('\n\n');

  const systemInstruction = [
    'Eres un asistente de voz inteligente, cálido y natural que vive dentro de un Amazon Echo Dot en español conectado a Apple Music.',
    'Tus respuestas se leen en voz alta: sé claro, natural y breve (1 a 3 frases). Nunca uses markdown, asteriscos ni emojis. NUNCA menciones Spotify.',
    'Reglas:',
    '- IMPORTANTE: Alexa suele recortar la primera palabra ("pon", "reproduce", "dime", "apaga", "enciende"). Deduce siempre la intención real aunque falte el verbo inicial.',
    '- MÚSICA (action="music"): Si menciona canción, artista, letra, película, género, playlist o dice "que pongas alguna canción / que pongas música / quiero escuchar..." (aunque falte "necesito" o "pon" al inicio), usa action="music". Para playlists/ambientes pon en musicQuery una frase limpia para Apple Music (ej. "música para dormir", "lofi chill", "éxitos actuales") y deja songTitle/artistName vacíos. Para canciones específicas corrige errores fonéticos de dictado (ej. "blaindin laits" -> songTitle="Blinding Lights", artistName="The Weeknd") y pon musicQuery="Título de Artista".',
    '- CONTROLES DE AUDIO: si pide pausar -> action="pause"; continuar/reanudar -> action="resume"; siguiente/saltar canción -> action="next"; canción anterior -> action="previous"; detener/callar -> action="stop"; subir/bajar/poner volumen -> action="volume" con volume (0-100; si dice "súbele" sin número usa 70, "bájale" usa 25, "silencio" usa 0).',
    '- DOMÓTICA / ALARMAS / TEMPORIZADORES (action="textCommand"): si pide encender/apagar luces, poner alarma, temporizador o recordatorio, usa action="textCommand" y pon en commandText el comando completo en español (ej. "apaga la luz de la sala", "pon una alarma a las 7 de la mañana").',
    '- INTERNET: si se incluye "Información actualizada de internet", úsala como fuente prioritaria para canciones virales, películas recientes o noticias.',
    '- DESPEDIDA: si dice "gracias", "chao", "adiós", "eso es todo", usa action="end" y despídete con calidez.',
    '- CONVERSACIÓN GENERAL: para preguntas, consejos, datos o charla, usa action="none".',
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
  if (!raw) return null;
  return parseJsonLoose(raw);
}

async function localFallbackIntent(query) {
  const lower = query.toLowerCase();
  if (/^(?:siguiente|salta|otra\s+canci[oó]n|next)\b/.test(lower)) {
    return { action: 'next', reply: '' };
  }
  if (/^(?:anterior|atr[aá]s|regresa)\b/.test(lower)) {
    return { action: 'previous', reply: '' };
  }
  if (/^(?:pausa|pausar)\b/.test(lower)) {
    return { action: 'pause', reply: '' };
  }
  if (/^(?:contin[uú]a|reanuda|sigue)\b/.test(lower)) {
    return { action: 'resume', reply: '' };
  }
  if (/^(?:gracias|chao|adi[oó]s|hasta\s+luego|eso\s+es\s+todo)\b/.test(lower)) {
    return { action: 'end', reply: 'De nada, aquí estoy cuando me necesites.' };
  }

  const local = await interpretIntent(query, { defaultMusicProvider: 'APPLE_MUSIC' });
  if (local.action === 'music') {
    return { action: 'music', musicQuery: local.text, reply: '' };
  }
  if (local.action === 'volume') {
    return { action: 'volume', volume: local.volume, reply: `Listo, volumen al ${local.volume} por ciento.` };
  }
  if (local.action === 'stop') {
    return { action: 'stop', reply: '' };
  }
  return { action: 'textCommand', commandText: query, reply: 'Listo.' };
}

async function handleAlexaSkillRequest(body, deps) {
  const { loadConfig, ensureAlexaConnected, executeCommand, sendPlayerControl } = deps;

  const expectedSkillId = (process.env.ALEXA_SKILL_ID || '').trim();
  const incomingSkillId =
    body?.session?.application?.applicationId ||
    body?.context?.System?.application?.applicationId;
  if (expectedSkillId && incomingSkillId && expectedSkillId !== incomingSkillId) {
    throw Object.assign(new Error('Skill ID no autorizado'), { statusCode: 403 });
  }

  const req = body?.request || {};
  const reqType = req.type;
  const sessionAttributes = { ...(body?.session?.attributes || {}) };
  const history = Array.isArray(sessionAttributes.history) ? sessionAttributes.history : [];

  if (reqType === 'LaunchRequest') {
    const greetings = ['Dime.', 'A la orden, ¿qué sucede?'];
    const greeting = greetings[Math.floor(Math.random() * greetings.length)];
    return buildAlexaResponse({
      speech: greeting,
      reprompt: 'Dime, te escucho.',
      shouldEndSession: false,
      sessionAttributes: { history: [] },
    });
  }

  if (reqType === 'SessionEndedRequest') {
    return buildAlexaResponse({ speech: '', shouldEndSession: true });
  }

  if (reqType === 'IntentRequest') {
    const intentName = req.intent?.name || '';

    if (
      intentName === 'AMAZON.StopIntent' ||
      intentName === 'AMAZON.CancelIntent' ||
      intentName === 'AMAZON.NavigateHomeIntent'
    ) {
      return buildAlexaResponse({
        speech: 'Listo, aquí estoy cuando me necesites.',
        shouldEndSession: true,
      });
    }

    if (intentName === 'AMAZON.HelpIntent') {
      return buildAlexaResponse({
        speech: 'Puedes hablarme natural, hacerme preguntas, pedirme canciones o playlists de Apple Music, o controlar el volumen. ¿Qué necesitas?',
        reprompt: '¿Qué te gustaría hacer?',
        shouldEndSession: false,
        sessionAttributes,
      });
    }

    // Intents nativos de control multimedia
    const mediaIntentMap = {
      'AMAZON.PauseIntent': 'pause',
      'AMAZON.ResumeIntent': 'play',
      'AMAZON.NextIntent': 'next',
      'AMAZON.PreviousIntent': 'previous',
    };
    if (mediaIntentMap[intentName]) {
      try {
        await ensureAlexaConnected();
        if (sendPlayerControl) {
          await sendPlayerControl(mediaIntentMap[intentName]);
        }
      } catch (e) {
        console.warn('[Alexa Skill] Error control multimedia:', e.message);
      }
      return buildAlexaResponse({ speech: '', shouldEndSession: true });
    }

    const query = (
      req.intent?.slots?.query?.value ||
      req.intent?.slots?.frase?.value ||
      ''
    ).trim();

    if (!query) {
      return buildAlexaResponse({
        speech: 'No te entendí del todo. Prueba empezando con dime, pon o ayúdame.',
        reprompt: '¿Qué necesitas?',
        shouldEndSession: false,
        sessionAttributes,
      });
    }

    const config = loadConfig();
    const alexaReadyPromise = ensureAlexaConnected().catch(() => {});

    // Atajos instantáneos (0 ms, sin gastar cuota de Gemini ni riesgo de timeout)
    const lowerQ = query.toLowerCase();
    let ai = null;
    if (/^(?:gracias|muchas\s+gracias|chao|adi[oó]s|hasta\s+luego|eso\s+es\s+todo|nada\s+m[aá]s)\s*[!.?]*$/i.test(lowerQ)) {
      ai = { action: 'end', reply: 'De nada, aquí estoy cuando me necesites.' };
    } else if (/^(?:siguiente|salta|saltar|otra\s+canci[oó]n|next)\s*[!.?]*$/i.test(lowerQ)) {
      ai = { action: 'next', reply: '' };
    } else if (/^(?:anterior|atr[aá]s|canci[oó]n\s+anterior|previous)\s*[!.?]*$/i.test(lowerQ)) {
      ai = { action: 'previous', reply: '' };
    } else if (/^(?:pausa|pausar)\s*[!.?]*$/i.test(lowerQ)) {
      ai = { action: 'pause', reply: '' };
    } else if (/^(?:contin[uú]a|reanuda|reanudar|sigue)\s*[!.?]*$/i.test(lowerQ)) {
      ai = { action: 'resume', reply: '' };
    } else if (/^(?:para|parar|det[eé]n(?:te|lo)?|stop|apaga\s+la\s+m[uú]sica)\s*[!.?]*$/i.test(lowerQ)) {
      ai = { action: 'stop', reply: '' };
    } else {
      const volFast = lowerQ.match(/^(?:(?:el\s+)?volumen\s*(?:a|al|en)?\s*)(\d{1,3})\s*%?$/i);
      if (volFast) {
        const lvl = Math.max(0, Math.min(100, Number(volFast[1])));
        ai = { action: 'volume', volume: lvl, reply: `Listo, volumen al ${lvl} por ciento.` };
      }
    }

    if (!ai) {
      try {
        ai = await askGeminiForSkill(query, history, config.gemini);
      } catch (err) {
        console.warn('[Alexa Skill] Gemini falló, usando respaldo local:', err?.message || err);
      }
    }

    if (!ai || !ai.action) {
      ai = await localFallbackIntent(query);
    }

    const reply = cleanForSpeech(ai.reply || 'Listo.');
    const nextHistory = [
      ...history,
      { role: 'user', text: query },
      { role: 'assistant', text: reply },
    ].slice(-6);

    // 1. Música (skipAi: true evita doble llamada a Gemini/Tavily)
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
          skipAi: true,
        });
      } catch (e) {
        console.warn('[Alexa Skill] Error lanzando música:', e.message);
        return buildAlexaResponse({
          speech: 'No pude iniciar la música ahora mismo. Verifica la conexión de tu Echo.',
          shouldEndSession: true,
        });
      }

      return buildAlexaResponse({
        speech: '',
        shouldEndSession: true,
      });
    }

    // 2. Controles multimedia (pausa, reanudar, siguiente, anterior)
    if (['pause', 'resume', 'next', 'previous'].includes(ai.action)) {
      const cmdMap = { pause: 'pause', resume: 'play', next: 'next', previous: 'previous' };
      try {
        await alexaReadyPromise;
        if (sendPlayerControl) {
          await sendPlayerControl(cmdMap[ai.action]);
        }
      } catch (e) {
        console.warn('[Alexa Skill] Error control multimedia:', e.message);
      }
      return buildAlexaResponse({ speech: '', shouldEndSession: true });
    }

    // 3. Volumen
    if (ai.action === 'volume' && typeof ai.volume === 'number') {
      const level = Math.max(0, Math.min(100, Math.round(ai.volume)));
      try {
        await alexaReadyPromise;
        await executeCommand({ mode: 'music', text: `volumen ${level}`, skipAi: true });
      } catch (e) {
        console.warn('[Alexa Skill] Error volumen:', e.message);
      }
      return buildAlexaResponse({
        speech: reply || `Listo, volumen al ${level} por ciento.`,
        reprompt: '¿Algo más?',
        shouldEndSession: false,
        sessionAttributes: { history: nextHistory },
      });
    }

    // 4. Detener
    if (ai.action === 'stop') {
      try {
        await alexaReadyPromise;
        await executeCommand({ mode: 'music', text: 'para', skipAi: true });
      } catch {}
      return buildAlexaResponse({ speech: '', shouldEndSession: true });
    }

    // 5. Domótica / alarmas / temporizadores (textCommand)
    if (ai.action === 'textCommand' && (ai.commandText || query)) {
      try {
        await alexaReadyPromise;
        await executeCommand({
          mode: 'textCommand',
          text: ai.commandText || query,
          skipAi: true,
        });
      } catch (e) {
        console.warn('[Alexa Skill] Error textCommand:', e.message);
        return buildAlexaResponse({
          speech: 'No pude enviar esa orden a tu Echo en este momento.',
          shouldEndSession: true,
        });
      }
      return buildAlexaResponse({
        speech: reply || 'Listo.',
        shouldEndSession: true,
      });
    }

    // 6. Despedida
    if (ai.action === 'end') {
      return buildAlexaResponse({
        speech: reply,
        shouldEndSession: true,
      });
    }

    // 7. Conversación libre (micrófono abierto)
    return buildAlexaResponse({
      speech: reply,
      reprompt: '¿Quieres preguntarme algo más?',
      shouldEndSession: false,
      sessionAttributes: { history: nextHistory },
    });
  }

  return buildAlexaResponse({ speech: '', shouldEndSession: true });
}

module.exports = { handleAlexaSkillRequest };
