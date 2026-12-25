(() => {
  const MODE_META = {
    music: {
      label: 'Música',
      placeholder: 'Canción o artista en Apple Music… (ej. Navidarks Jean Paul Medroa)',
    },
    auto: {
      label: 'IA',
      placeholder: 'Escribe normal y la IA decide… (ej. pon música, di hola, volumen 40%)',
    },
    speak: {
      label: 'Hablar',
      placeholder: 'Texto que leerá tu Echo en voz alta…',
    },
    announcement: {
      label: 'Anuncio',
      placeholder: 'Mensaje para anunciar con tono…',
    },
    textCommand: {
      label: 'Comando',
      placeholder: 'Comando directo para Alexa sin IA…',
    },
    volume: { label: 'Volumen' },
    stop: { label: 'Detener' },
  };

  const MORE_MODES = ['speak', 'announcement', 'textCommand'];

  let currentMode = 'music';
  let devices = [];
  let selectedSerial = '';
  let selectedProvider = 'APPLE_MUSIC';
  let geminiState = null;
  let pollTimer = null;
  let lastSentText = '';
  let isSending = false;
  let deferredInstallPrompt = null;

  // Ajustar altura exacta con teclado móvil (visualViewport) sin zoom ni cortes
  function syncViewportHeight() {
    const h = window.visualViewport ? window.visualViewport.height : window.innerHeight;
    document.documentElement.style.setProperty('--app-height', `${Math.round(h)}px`);
    window.scrollTo(0, 0);
  }
  syncViewportHeight();
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', syncViewportHeight);
    window.visualViewport.addEventListener('scroll', syncViewportHeight);
  }
  window.addEventListener('resize', syncViewportHeight);

  // Registro del Service Worker (PWA)
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js').catch((err) => {
        console.warn('Service Worker no registrado:', err);
      });
    });
  }

  // DOM
  const toastContainer = document.getElementById('toast-container');
  const lockView = document.getElementById('lock-view');
  const lockForm = document.getElementById('lock-form');
  const lockPasswordInput = document.getElementById('lock-password-input');
  const unlockBtn = document.getElementById('unlock-btn');
  const lockError = document.getElementById('lock-error');
  const authView = document.getElementById('auth-view');
  const appView = document.getElementById('app-view');
  const authStepConfig = document.getElementById('auth-step-config');
  const authStepConnecting = document.getElementById('auth-step-connecting');
  const authStepLogin = document.getElementById('auth-step-login');
  const authError = document.getElementById('auth-error');
  const regionSelect = document.getElementById('region-select');
  const connectBtn = document.getElementById('connect-btn');
  const proxyLink = document.getElementById('proxy-link');
  const cancelLoginBtn = document.getElementById('cancel-login-btn');

  const activeDeviceTitle = document.getElementById('active-device-title');
  const deviceStatusDot = document.getElementById('device-status-dot');
  const openDeviceSheetBtn = document.getElementById('open-device-sheet');
  const openGeminiSheetBtn = document.getElementById('open-gemini-sheet');
  const installPwaBtn = document.getElementById('install-pwa-btn');
  const handsfreeBtn = document.getElementById('handsfree-btn');
  const quickStopBtn = document.getElementById('quick-stop-btn');
  const miniQuotaBar = document.getElementById('mini-quota-bar');
  const quotaPillText = document.getElementById('quota-pill-text');

  const feedStage = document.querySelector('.feed-stage');
  const messagesEl = document.getElementById('messages');
  const commandDock = document.getElementById('command-dock');
  const modeTabs = document.getElementById('mode-tabs');
  const tabUnderline = document.getElementById('tab-underline');
  const primaryTabBtns = Array.from(document.querySelectorAll('.tab[data-mode]'));
  const moreModeBtn = document.getElementById('more-mode-btn');
  const moreModeLabel = document.getElementById('more-mode-label');
  const moreMenu = document.getElementById('more-menu');
  const moreItems = Array.from(document.querySelectorAll('.more-item[data-mode]'));
  const providerSelect = document.getElementById('provider-select');
  const charCounter = document.getElementById('char-counter');
  const chatForm = document.getElementById('chat-form');
  const messageInput = document.getElementById('message-input');
  const micBtn = document.getElementById('mic-btn');
  const sendBtn = document.getElementById('send-btn');

  // Device Sheet
  const deviceSheet = document.getElementById('device-sheet');
  const deviceSelect = document.getElementById('device-select');
  const deviceMeta = document.getElementById('device-meta');
  const refreshDevicesBtn = document.getElementById('refresh-devices-btn');
  const volumeSlider = document.getElementById('volume-slider');
  const volumeValue = document.getElementById('volume-value');
  const stopBtn = document.getElementById('stop-btn');
  const clearHistoryBtn = document.getElementById('clear-history-btn');
  const copySiriUrlBtn = document.getElementById('copy-siri-url-btn');
  const siriUrlPreview = document.getElementById('siri-url-preview');
  const regionBadge = document.getElementById('region-badge');
  const logoutBtn = document.getElementById('logout-btn');

  // Gemini Sheet
  const geminiSheet = document.getElementById('gemini-sheet');
  const geminiStatusSub = document.getElementById('gemini-status-sub');
  const gaugeBar = document.getElementById('gauge-bar');
  const gaugePercent = document.getElementById('gauge-percent');
  const statUsed = document.getElementById('stat-used');
  const statRemaining = document.getElementById('stat-remaining');
  const statTokens = document.getElementById('stat-tokens');
  const statReset = document.getElementById('stat-reset');
  const geminiKeyInput = document.getElementById('gemini-key-input');
  const geminiKeyHint = document.getElementById('gemini-key-hint');
  const geminiModelSelect = document.getElementById('gemini-model-select');
  const geminiLimitInput = document.getElementById('gemini-limit-input');
  const geminiEnabledToggle = document.getElementById('gemini-enabled-toggle');
  const geminiTestBtn = document.getElementById('gemini-test-btn');
  const geminiSaveBtn = document.getElementById('gemini-save-btn');
  const geminiResetBtn = document.getElementById('gemini-reset-btn');
  const geminiClearKeyBtn = document.getElementById('gemini-clear-key-btn');

  // Captura de instalación PWA
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    installPwaBtn.hidden = false;
  });

  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    installPwaBtn.hidden = true;
    showToast('Alexa instalada como app');
  });

  installPwaBtn.addEventListener('click', async () => {
    if (!deferredInstallPrompt) return;
    deferredInstallPrompt.prompt();
    await deferredInstallPrompt.userChoice;
    deferredInstallPrompt = null;
    installPwaBtn.hidden = true;
  });

  function showToast(text, isError = false) {
    const el = document.createElement('div');
    el.className = `toast${isError ? ' is-error' : ''}`;
    el.textContent = text;
    toastContainer.appendChild(el);
    setTimeout(() => {
      el.style.transition = 'opacity 0.2s ease, transform 0.2s ease';
      el.style.opacity = '0';
      el.style.transform = 'translateY(-4px)';
      setTimeout(() => el.remove(), 220);
    }, 2600);
  }

  async function api(url, options = {}) {
    const res = await fetch(url, {
      headers: { 'Content-Type': 'application/json' },
      ...options,
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && data.locked) {
      showLockView();
      throw new Error(data.error || 'Acceso protegido');
    }
    if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
    return data;
  }

  function showLockView() {
    stopPolling();
    lockView.hidden = false;
    authView.hidden = true;
    appView.hidden = true;
    lockError.hidden = true;
    setTimeout(() => lockPasswordInput.focus(), 50);
  }

  async function boot() {
    try {
      const lock = await api('/api/lock/status');
      if (lock.locked) {
        showLockView();
        return;
      }
      lockView.hidden = true;
      await refreshStatus();
    } catch (err) {
      console.error(err);
    }
  }

  // --- Sheets ---
  function openSheet(el) {
    el.classList.add('is-open');
    el.setAttribute('aria-hidden', 'false');
  }

  function closeAllSheets() {
    [deviceSheet, geminiSheet].forEach((el) => {
      el.classList.remove('is-open');
      el.setAttribute('aria-hidden', 'true');
    });
  }

  [deviceSheet, geminiSheet].forEach((backdrop) => {
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop || e.target.closest('[data-close-sheet]')) {
        closeAllSheets();
      }
    });
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeAllSheets();
  });

  // --- Menú "Más" y subrayado deslizante ---
  function closeMoreMenu() {
    moreMenu.classList.remove('is-open');
    moreMenu.setAttribute('aria-hidden', 'true');
    moreModeBtn.setAttribute('aria-expanded', 'false');
  }

  function toggleMoreMenu() {
    const willOpen = !moreMenu.classList.contains('is-open');
    if (willOpen) {
      moreMenu.classList.add('is-open');
      moreMenu.setAttribute('aria-hidden', 'false');
      moreModeBtn.setAttribute('aria-expanded', 'true');
    } else {
      closeMoreMenu();
    }
  }

  document.addEventListener('click', (e) => {
    if (!e.target.closest('.more-wrap')) closeMoreMenu();
  });

  function positionUnderline() {
    const isMore = MORE_MODES.includes(currentMode);
    const active = isMore
      ? moreModeBtn
      : primaryTabBtns.find((b) => b.dataset.mode === currentMode);
    if (!active) return;
    const parentRect = modeTabs.getBoundingClientRect();
    const btnRect = active.getBoundingClientRect();
    tabUnderline.style.width = `${btnRect.width}px`;
    tabUnderline.style.transform = `translateX(${btnRect.left - parentRect.left}px)`;
  }

  function setMode(mode) {
    if (!MODE_META[mode]) return;
    currentMode = mode;
    const isMore = MORE_MODES.includes(mode);

    primaryTabBtns.forEach((btn) => {
      const active = btn.dataset.mode === mode;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });

    moreModeBtn.classList.toggle('active', isMore);
    moreModeLabel.textContent = isMore ? MODE_META[mode].label : 'Más';
    moreItems.forEach((item) => {
      item.classList.toggle('is-active', item.dataset.mode === mode);
    });

    providerSelect.hidden = mode !== 'music';
    messageInput.placeholder = MODE_META[mode].placeholder;
    updateCharCounter();
    closeMoreMenu();
    requestAnimationFrame(positionUnderline);
  }

  window.addEventListener('resize', () => requestAnimationFrame(positionUnderline));

  // --- Persistencia local del consumo diario de Gemini (sobrevive a reinicios serverless de Vercel) ---
  const LOCAL_USAGE_KEY = 'alexa_gemini_usage_v1';

  function getTodayUtc() {
    return new Date().toISOString().slice(0, 10);
  }

  function readLocalUsage() {
    const today = getTodayUtc();
    try {
      const saved = JSON.parse(localStorage.getItem(LOCAL_USAGE_KEY) || 'null');
      if (saved && saved.date === today) {
        return {
          date: today,
          requestsToday: Number(saved.requestsToday) || 0,
          totalTokensToday: Number(saved.totalTokensToday) || 0,
        };
      }
    } catch {}
    return { date: today, requestsToday: 0, totalTokensToday: 0 };
  }

  function writeLocalUsage(data) {
    try {
      localStorage.setItem(LOCAL_USAGE_KEY, JSON.stringify(data));
    } catch {}
  }

  function bumpLocalUsage(tokens = 0) {
    const u = readLocalUsage();
    u.requestsToday += 1;
    u.totalTokensToday += Number(tokens) || 0;
    writeLocalUsage(u);
    return u;
  }

  function resetLocalUsage() {
    writeLocalUsage({ date: getTodayUtc(), requestsToday: 0, totalTokensToday: 0 });
  }

  // --- Gemini & Consumo ---
  function applyBarState(el, pct, active) {
    const clamped = Math.max(0, Math.min(100, pct));
    el.style.width = `${active ? clamped : 0}%`;
    el.classList.remove('is-muted', 'is-warn', 'is-danger');
    if (!active) el.classList.add('is-muted');
    else if (clamped <= 10) el.classList.add('is-danger');
    else if (clamped <= 25) el.classList.add('is-warn');
  }

  function renderGemini(g) {
    if (!g) return;
    geminiState = g;
    const serverU = g.usage || {};
    const localU = readLocalUsage();
    const dailyLimit = Math.max(1, Number(serverU.dailyLimit ?? g.dailyLimit) || 1000);
    const requestsToday = Math.max(Number(serverU.requestsToday) || 0, localU.requestsToday);
    const totalTokensToday = Math.max(Number(serverU.totalTokensToday) || 0, localU.totalTokensToday);

    // Sincronizar hacia localStorage si el servidor tiene un valor mayor
    if (requestsToday !== localU.requestsToday || totalTokensToday !== localU.totalTokensToday) {
      writeLocalUsage({ date: getTodayUtc(), requestsToday, totalTokensToday });
    }

    const requestsRemaining = Math.max(0, dailyLimit - requestsToday);
    const usedPercent = Math.min(100, Math.round((requestsToday / dailyLimit) * 1000) / 10);
    const pct = Math.max(0, Math.round((100 - usedPercent) * 10) / 10);
    const active = Boolean(g.hasApiKey && g.enabled);
    const pctLabel = Number.isInteger(pct) ? `${pct}%` : `${pct.toFixed(1)}%`;

    applyBarState(miniQuotaBar, pct, active);
    quotaPillText.textContent = active ? pctLabel : 'IA';

    applyBarState(gaugeBar, pct, active);
    gaugePercent.textContent = active ? pctLabel : '—';
    geminiStatusSub.textContent = active
      ? `${serverU.modelLabel || g.model}${serverU.rateLimited ? ' · Límite/min alcanzado' : ''}`
      : 'Sin clave activa · usando intérprete local';

    statUsed.textContent = `${requestsToday}/${dailyLimit}`;
    statRemaining.textContent = `${requestsRemaining}`;
    statTokens.textContent = new Intl.NumberFormat('es').format(totalTokensToday);
    statReset.textContent = serverU.resetIn || '—';

    if (g.models && geminiModelSelect.options.length === 0) {
      Object.values(g.models).forEach((m) => {
        const opt = document.createElement('option');
        opt.value = m.id;
        opt.textContent = m.label;
        geminiModelSelect.appendChild(opt);
      });
    }
    geminiModelSelect.value = g.model || 'gemini-3.5-flash-lite';
    geminiLimitInput.value = g.dailyLimit || 1000;
    geminiEnabledToggle.checked = g.enabled !== false;
    geminiKeyHint.textContent = g.hasApiKey
      ? `Clave guardada (${g.maskedKey}). Déjalo vacío para mantenerla.`
      : 'Sin clave configurada — obtén una gratis en Google AI Studio.';
  }

  // --- Auth & Dispositivos ---
  function populateRegions(regions, currentRegion) {
    if (regionSelect.options.length > 0) {
      regionSelect.value = currentRegion;
      return;
    }
    Object.entries(regions).forEach(([key, cfg]) => {
      const opt = document.createElement('option');
      opt.value = key;
      opt.textContent = cfg.label;
      regionSelect.appendChild(opt);
    });
    regionSelect.value = currentRegion || 'amazon.com';
  }

  function stopPolling() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  function startPolling() {
    if (!pollTimer) pollTimer = setInterval(refreshStatus, 2000);
  }

  function renderAuthState(data) {
    authView.hidden = false;
    appView.hidden = true;
    authError.hidden = true;
    authStepConfig.hidden = true;
    authStepConnecting.hidden = true;
    authStepLogin.hidden = true;

    if (data.status === 'connecting') {
      authStepConnecting.hidden = false;
      startPolling();
    } else if (data.status === 'awaiting_login') {
      authStepLogin.hidden = false;
      proxyLink.href = data.proxyUrl || 'http://localhost:3456';
      startPolling();
    } else if (data.status === 'error') {
      authStepConfig.hidden = false;
      authError.hidden = false;
      authError.textContent = data.error || 'Error de conexión.';
      stopPolling();
    } else {
      authStepConfig.hidden = false;
      stopPolling();
    }
  }

  async function enterApp(data) {
    stopPolling();
    authView.hidden = true;
    appView.hidden = false;
    regionBadge.textContent = data.region || 'amazon.com';
    if (data.gemini) renderGemini(data.gemini);
    await Promise.all([
      loadDevices(data.lastDeviceSerial),
      loadMusicProviders(data.lastMusicProvider),
      loadHistory(),
    ]);
    requestAnimationFrame(positionUnderline);
    messageInput.focus();
  }

  async function refreshStatus() {
    try {
      const data = await api('/api/status');
      if (data.regions) populateRegions(data.regions, data.region);
      if (data.entry && data.entry.usedGemini) {
        bumpLocalUsage(data.entry.geminiTokensUsed || 0);
      }
      if (data.gemini) renderGemini(data.gemini);

      if (data.status === 'connected') {
        if (appView.hidden) await enterApp(data);
      } else {
        renderAuthState(data);
      }
    } catch (err) {
      console.error(err);
    }
  }

  function updateSelectedDeviceUI() {
    const dev = devices.find((d) => d.serialNumber === selectedSerial);
    if (!dev) {
      activeDeviceTitle.textContent = 'Sin Echo';
      deviceMeta.textContent = 'No se encontraron dispositivos.';
      deviceStatusDot.classList.add('offline');
      return;
    }
    activeDeviceTitle.textContent = dev.name;
    deviceStatusDot.classList.toggle('offline', !dev.online);
    deviceMeta.textContent = `${dev.online ? 'En línea' : 'Desconectado'} · ${dev.locale || ''}`;
  }

  async function loadDevices(preferred = '') {
    try {
      const { devices: list } = await api('/api/devices');
      devices = list || [];
      deviceSelect.innerHTML = '';
      if (!devices.length) {
        selectedSerial = '';
        updateSelectedDeviceUI();
        return;
      }
      devices.forEach((d) => {
        const opt = document.createElement('option');
        opt.value = d.serialNumber;
        opt.textContent = `${d.online ? '● ' : '○ '}${d.name}`;
        deviceSelect.appendChild(opt);
      });
      const match =
        devices.find((d) => d.serialNumber === (selectedSerial || preferred)) ||
        devices[0];
      selectedSerial = match.serialNumber;
      deviceSelect.value = selectedSerial;
      updateSelectedDeviceUI();
    } catch (err) {
      showToast(err.message, true);
    }
  }

  async function loadMusicProviders(preferred = 'APPLE_MUSIC') {
    try {
      const { providers } = await api('/api/music-providers');
      providerSelect.innerHTML = '';
      (providers || []).forEach((p) => {
        const opt = document.createElement('option');
        opt.value = p.id;
        opt.textContent = p.name;
        providerSelect.appendChild(opt);
      });
      const match =
        (providers || []).find((p) => p.id === preferred) ||
        (providers || []).find((p) => p.id === 'APPLE_MUSIC') ||
        (providers || [])[0];
      if (match) {
        selectedProvider = match.id;
        providerSelect.value = selectedProvider;
      }
    } catch (err) {
      console.error(err);
    }
  }

  // --- Registro de actividad ---
  function formatTime(iso) {
    try {
      return new Intl.DateTimeFormat('es', { hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
    } catch {
      return '';
    }
  }

  function renderEmptyState() {
    const dev = devices.find((d) => d.serialNumber === selectedSerial);
    messagesEl.innerHTML = `
      <div class="echo-hero">
        <div class="echo-hardware-ring" aria-hidden="true">
          <img src="/icons/icon.svg" alt="" width="44" height="44" style="border-radius:10px;opacity:0.9">
        </div>
        <h2 class="echo-hero-name">${dev ? dev.name : 'Echo Dot'}</h2>
        <p class="echo-hero-sub">${dev ? (dev.online ? `En línea · ${dev.locale || ''}` : 'Desconectado') : 'Listo para recibir órdenes'}</p>
      </div>
    `;
  }

  function createLogRow(entry) {
    const row = document.createElement('article');
    row.className = 'log-row';

    const time = document.createElement('time');
    time.className = 'log-time';
    time.textContent = formatTime(entry.timestamp);

    const main = document.createElement('div');
    main.className = 'log-main';

    const textP = document.createElement('p');
    textP.className = 'log-text';
    textP.textContent = entry.text;
    main.appendChild(textP);

    if (entry.ok === false) {
      const errP = document.createElement('p');
      errP.className = 'log-detail is-error';
      errP.textContent = entry.error || 'No se pudo enviar';
      main.appendChild(errP);
    } else if (entry.interpretedSummary) {
      const det = document.createElement('p');
      det.className = 'log-detail';
      const dot = document.createElement('span');
      dot.className = `log-detail-dot${entry.usedGemini ? ' is-alexa' : ''}`;
      const span = document.createElement('span');
      span.textContent = entry.interpretedSummary;
      det.append(dot, span);
      main.appendChild(det);
    }

    const right = document.createElement('div');
    right.className = 'log-right';

    const badge = document.createElement('span');
    badge.className = 'log-badge';
    badge.textContent = MODE_META[entry.mode]?.label || entry.mode;
    right.appendChild(badge);

    if (entry.durationMs) {
      const ms = document.createElement('span');
      ms.className = 'log-ms';
      ms.textContent = `${entry.durationMs}ms`;
      right.appendChild(ms);
    }

    const replay = document.createElement('button');
    replay.type = 'button';
    replay.className = 'replay-btn';
    replay.title = 'Reenviar';
    replay.setAttribute('aria-label', 'Reenviar');
    replay.innerHTML = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>`;
    replay.addEventListener('click', () => {
      sendMessage(entry.text, entry.requestedMode || entry.mode, entry.providerId || null);
    });
    right.appendChild(replay);

    row.append(time, main, right);
    return row;
  }

  function scrollToBottom() {
    requestAnimationFrame(() => {
      feedStage.scrollTo({ top: feedStage.scrollHeight, behavior: 'smooth' });
    });
  }

  async function loadHistory() {
    try {
      const { history } = await api('/api/history');
      messagesEl.innerHTML = '';
      if (!history || !history.length) {
        renderEmptyState();
        return;
      }
      history.forEach((entry) => messagesEl.appendChild(createLogRow(entry)));
      feedStage.scrollTop = feedStage.scrollHeight;
    } catch (err) {
      console.error(err);
    }
  }

  function updateCharCounter() {
    const val = messageInput.value.trim();
    sendBtn.classList.toggle('is-ready', val.length > 0);
    if (currentMode === 'speak' && val.length > 0) {
      charCounter.textContent = val.length > 240 ? `${val.length} · partes` : `${val.length}/240`;
    } else {
      charCounter.textContent = '';
    }
  }

  function autoResize() {
    messageInput.style.height = 'auto';
    messageInput.style.height = `${Math.min(messageInput.scrollHeight, 130)}px`;
  }

  async function sendMessage(textOverride = null, modeOverride = null, providerOverride = null) {
    if (isSending) return;
    const text = (textOverride !== null ? textOverride : messageInput.value).trim();
    const mode = modeOverride || currentMode;
    const providerId = providerOverride || selectedProvider;

    if (!selectedSerial) {
      showToast('Selecciona un Echo primero.', true);
      return;
    }
    if (!text) return;

    isSending = true;
    sendBtn.disabled = true;
    commandDock.classList.add('is-sending');

    if (textOverride === null) {
      lastSentText = text;
      messageInput.value = '';
      autoResize();
      updateCharCounter();
    }

    try {
      const data = await api('/api/send', {
        method: 'POST',
        body: JSON.stringify({
          serialNumber: selectedSerial,
          mode,
          text,
          ...(mode === 'music' || mode === 'auto' ? { providerId } : {}),
        }),
      });

      if (data.entry && data.entry.usedGemini) {
        bumpLocalUsage(data.entry.geminiTokensUsed || 0);
      }
      if (data.gemini) renderGemini(data.gemini);
      const hero = messagesEl.querySelector('.echo-hero');
      if (hero) hero.remove();
      messagesEl.appendChild(createLogRow(data.entry));
      scrollToBottom();
    } catch (err) {
      showToast(err.message, true);
      await loadHistory();
    } finally {
      isSending = false;
      sendBtn.disabled = false;
      commandDock.classList.remove('is-sending');
      messageInput.focus();
    }
  }

  // --- Eventos ---
  connectBtn.addEventListener('click', async () => {
    connectBtn.disabled = true;
    authError.hidden = true;
    try {
      const data = await api('/api/auth/start', {
        method: 'POST',
        body: JSON.stringify({ region: regionSelect.value }),
      });
      if (data.status === 'connected') await enterApp(data);
      else renderAuthState(data);
    } catch (err) {
      authError.hidden = false;
      authError.textContent = err.message;
    } finally {
      connectBtn.disabled = false;
    }
  });

  cancelLoginBtn.addEventListener('click', async () => {
    await api('/api/auth/logout', { method: 'POST' });
    await refreshStatus();
  });

  openDeviceSheetBtn.addEventListener('click', () => openSheet(deviceSheet));
  openGeminiSheetBtn.addEventListener('click', async () => {
    openSheet(geminiSheet);
    try {
      const g = await api('/api/gemini/status');
      renderGemini(g);
    } catch {}
  });

  async function triggerStop() {
    if (!selectedSerial) return;
    try {
      await api('/api/stop', {
        method: 'POST',
        body: JSON.stringify({ serialNumber: selectedSerial }),
      });
      showToast('Audio detenido');
    } catch (err) {
      showToast(err.message, true);
    }
  }

  quickStopBtn.addEventListener('click', triggerStop);
  stopBtn.addEventListener('click', triggerStop);

  deviceSelect.addEventListener('change', () => {
    selectedSerial = deviceSelect.value;
    updateSelectedDeviceUI();
  });

  refreshDevicesBtn.addEventListener('click', async () => {
    try {
      await api('/api/devices/refresh', { method: 'POST' });
      await loadDevices(selectedSerial);
      showToast('Dispositivos actualizados');
    } catch (err) {
      showToast(err.message, true);
    }
  });

  volumeSlider.addEventListener('input', () => {
    volumeValue.textContent = `${volumeSlider.value}%`;
  });

  volumeSlider.addEventListener('change', async () => {
    if (!selectedSerial) return;
    try {
      await api('/api/volume', {
        method: 'POST',
        body: JSON.stringify({ serialNumber: selectedSerial, volume: Number(volumeSlider.value) }),
      });
      showToast(`Volumen ${volumeSlider.value}%`);
    } catch (err) {
      showToast(err.message, true);
    }
  });

  clearHistoryBtn.addEventListener('click', async () => {
    await api('/api/history', { method: 'DELETE' });
    renderEmptyState();
    closeAllSheets();
    showToast('Registro limpio');
  });

  logoutBtn.addEventListener('click', async () => {
    await api('/api/auth/logout', { method: 'POST' });
    closeAllSheets();
    devices = [];
    selectedSerial = '';
    await refreshStatus();
  });

  geminiModelSelect.addEventListener('change', () => {
    const model = geminiState?.models?.[geminiModelSelect.value];
    if (model) geminiLimitInput.value = model.defaultDailyLimit;
  });

  geminiSaveBtn.addEventListener('click', async () => {
    try {
      const data = await api('/api/gemini/config', {
        method: 'POST',
        body: JSON.stringify({
          apiKey: geminiKeyInput.value.trim() || undefined,
          model: geminiModelSelect.value,
          dailyLimit: Number(geminiLimitInput.value),
          enabled: geminiEnabledToggle.checked,
        }),
      });
      geminiKeyInput.value = '';
      renderGemini(data.gemini);
      showToast('Guardado');
    } catch (err) {
      showToast(err.message, true);
    }
  });

  geminiTestBtn.addEventListener('click', async () => {
    geminiTestBtn.disabled = true;
    geminiTestBtn.textContent = 'Probando…';
    try {
      await api('/api/gemini/config', {
        method: 'POST',
        body: JSON.stringify({
          model: geminiModelSelect.value,
          dailyLimit: Number(geminiLimitInput.value),
          enabled: geminiEnabledToggle.checked,
        }),
      });
      const data = await api('/api/gemini/test', {
        method: 'POST',
        body: JSON.stringify({
          apiKey: geminiKeyInput.value.trim() || undefined,
          model: geminiModelSelect.value,
        }),
      });
      geminiKeyInput.value = '';
      renderGemini(data.gemini);
      showToast('Gemini conectado');
    } catch (err) {
      showToast(err.message, true);
    } finally {
      geminiTestBtn.disabled = false;
      geminiTestBtn.textContent = 'Probar y guardar';
    }
  });

  geminiResetBtn.addEventListener('click', async () => {
    resetLocalUsage();
    const data = await api('/api/gemini/reset-usage', { method: 'POST' });
    renderGemini(data.gemini);
    showToast('Contador reiniciado');
  });

  geminiClearKeyBtn.addEventListener('click', async () => {
    const data = await api('/api/gemini/config', {
      method: 'POST',
      body: JSON.stringify({ clearKey: true }),
    });
    geminiKeyInput.value = '';
    renderGemini(data.gemini);
    showToast('Clave eliminada');
  });

  primaryTabBtns.forEach((btn) => {
    btn.addEventListener('click', () => setMode(btn.dataset.mode));
  });

  moreModeBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleMoreMenu();
  });

  moreItems.forEach((item) => {
    item.addEventListener('click', () => setMode(item.dataset.mode));
  });

  providerSelect.addEventListener('change', () => {
    selectedProvider = providerSelect.value;
  });

  chatForm.addEventListener('submit', (e) => {
    e.preventDefault();
    sendMessage();
  });

  messageInput.addEventListener('input', () => {
    autoResize();
    updateCharCounter();
  });

  messageInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendMessage();
    } else if (e.key === 'ArrowUp' && !messageInput.value && lastSentText) {
      e.preventDefault();
      messageInput.value = lastSentText;
      autoResize();
      updateCharCounter();
    }
  });

  lockForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    unlockBtn.disabled = true;
    lockError.hidden = true;
    try {
      await api('/api/lock/unlock', {
        method: 'POST',
        body: JSON.stringify({ password: lockPasswordInput.value }),
      });
      lockPasswordInput.value = '';
      lockView.hidden = true;
      await refreshStatus();
    } catch (err) {
      lockError.hidden = false;
      lockError.textContent = err.message || 'Contraseña incorrecta.';
    } finally {
      unlockBtn.disabled = false;
    }
  });

  // --- Voz Pro (Web Speech API: dictado directo + modo manos libres "Alexa…") ---
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  let recognition = null;
  let isListening = false;
  let handsFreeActive = false;

  if (!SpeechRecognition) {
    micBtn.hidden = true;
    handsfreeBtn.hidden = true;
  }

  function setListeningUI(active) {
    isListening = active;
    micBtn.classList.toggle('is-listening', active);
    commandDock.classList.toggle('is-listening', active);
  }

  function stopVoice() {
    if (recognition) {
      try {
        recognition.onend = null;
        recognition.stop();
      } catch {}
      recognition = null;
    }
    setListeningUI(false);
  }

  function startOneShotVoice() {
    if (!SpeechRecognition) {
      showToast('Tu navegador no soporta dictado por voz.', true);
      return;
    }
    if (handsFreeActive) {
      toggleHandsFree(false);
    }
    if (isListening) {
      stopVoice();
      return;
    }

    const rec = new SpeechRecognition();
    rec.lang = 'es-PE';
    rec.interimResults = true;
    rec.continuous = false;
    rec.maxAlternatives = 1;
    recognition = rec;

    let finalTranscript = '';

    rec.onstart = () => {
      setListeningUI(true);
      messageInput.placeholder = 'Escuchando… habla ahora';
    };

    rec.onresult = (event) => {
      let interim = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const t = event.results[i][0].transcript;
        if (event.results[i].isFinal) finalTranscript += t;
        else interim += t;
      }
      messageInput.value = (finalTranscript + interim).trim();
      autoResize();
      updateCharCounter();
    };

    rec.onerror = (e) => {
      if (e.error !== 'no-speech' && e.error !== 'aborted') {
        showToast(`Micrófono: ${e.error}`, true);
      }
      stopVoice();
      messageInput.placeholder = MODE_META[currentMode].placeholder;
    };

    rec.onend = () => {
      const text = (finalTranscript || messageInput.value).trim();
      setListeningUI(false);
      recognition = null;
      messageInput.placeholder = MODE_META[currentMode].placeholder;
      if (text) {
        sendMessage(text, currentMode);
        messageInput.value = '';
        autoResize();
        updateCharCounter();
      }
    };

    try {
      rec.start();
    } catch (err) {
      showToast('No se pudo activar el micrófono.', true);
      stopVoice();
    }
  }

  function startHandsFreeLoop() {
    if (!SpeechRecognition || !handsFreeActive) return;

    const rec = new SpeechRecognition();
    rec.lang = 'es-PE';
    rec.interimResults = false;
    rec.continuous = true;
    recognition = rec;

    rec.onresult = (event) => {
      for (let i = event.resultIndex; i < event.results.length; i++) {
        if (!event.results[i].isFinal) continue;
        const raw = event.results[i][0].transcript.trim();
        // Detectar palabra de activación "Alexa ..."
        const match = raw.match(/^(?:oye\s+)?alexa[\s,.:;-]+(.+)$/i);
        if (match && match[1].trim()) {
          const cmd = match[1].trim();
          showToast(`Voz → "${cmd}"`);
          sendMessage(cmd, 'auto');
        }
      }
    };

    rec.onerror = (e) => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
        showToast('Permiso de micrófono denegado.', true);
        toggleHandsFree(false);
      }
    };

    rec.onend = () => {
      if (handsFreeActive) {
        setTimeout(() => {
          if (handsFreeActive) startHandsFreeLoop();
        }, 350);
      }
    };

    try {
      rec.start();
    } catch {}
  }

  function toggleHandsFree(forceState = null) {
    if (!SpeechRecognition) {
      showToast('Tu navegador no soporta escucha por voz.', true);
      return;
    }
    const next = forceState !== null ? forceState : !handsFreeActive;
    stopVoice();
    handsFreeActive = next;
    handsfreeBtn.classList.toggle('is-armed', handsFreeActive);
    handsfreeBtn.setAttribute('aria-pressed', String(handsFreeActive));

    if (handsFreeActive) {
      showToast('Manos libres activo · Di "Alexa…"');
      startHandsFreeLoop();
    } else {
      showToast('Manos libres desactivado');
    }
  }

  micBtn.addEventListener('click', startOneShotVoice);
  handsfreeBtn.addEventListener('click', () => toggleHandsFree());

  // Configuración Siri Shortcuts preview & copy
  const shortcutUrl = `${window.location.origin}/api/shortcut`;
  if (siriUrlPreview) siriUrlPreview.textContent = shortcutUrl;
  if (copySiriUrlBtn) {
    copySiriUrlBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(shortcutUrl);
        showToast('URL copiada para Atajos de Siri');
      } catch {
        showToast(shortcutUrl);
      }
    });
  }

  boot();
})();
