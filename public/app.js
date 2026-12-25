(() => {
  const PLACEHOLDER = '¿Qué canción quieres poner?';

  let devices = [];
  let selectedSerial = '';
  let selectedProvider = 'APPLE_MUSIC';
  let pollTimer = null;
  let lastSentText = '';
  let isSending = false;
  let deferredInstallPrompt = null;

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

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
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
  const quickStopBtn = document.getElementById('quick-stop-btn');

  const feedStage = document.querySelector('.feed-stage');
  const messagesEl = document.getElementById('messages');
  const commandDock = document.getElementById('command-dock');
  const chatForm = document.getElementById('chat-form');
  const messageInput = document.getElementById('message-input');
  const micBtn = document.getElementById('mic-btn');
  const sendBtn = document.getElementById('send-btn');

  // Device Sheet
  const deviceSheet = document.getElementById('device-sheet');
  const deviceSelect = document.getElementById('device-select');
  const providerSelect = document.getElementById('provider-select');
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
  const geminiKeyInput = document.getElementById('gemini-key-input');
  const geminiKeyHint = document.getElementById('gemini-key-hint');
  const geminiModelSelect = document.getElementById('gemini-model-select');
  const geminiEnabledToggle = document.getElementById('gemini-enabled-toggle');
  const geminiTestBtn = document.getElementById('gemini-test-btn');
  const geminiSaveBtn = document.getElementById('gemini-save-btn');
  const geminiClearKeyBtn = document.getElementById('gemini-clear-key-btn');

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    installPwaBtn.hidden = false;
  });

  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    installPwaBtn.hidden = true;
    showToast('Alexa instalada');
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
    }, 2400);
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

  function renderGemini(g) {
    if (!g) return;
    const active = Boolean(g.hasApiKey && g.enabled);
    geminiStatusSub.textContent = active
      ? `Respaldo activo · ${g.usage?.modelLabel || g.model}`
      : 'Sin clave activa';

    if (g.models && geminiModelSelect.options.length === 0) {
      Object.values(g.models).forEach((m) => {
        const opt = document.createElement('option');
        opt.value = m.id;
        opt.textContent = m.label;
        geminiModelSelect.appendChild(opt);
      });
    }
    geminiModelSelect.value = g.model || 'gemini-3.5-flash-lite';
    geminiEnabledToggle.checked = g.enabled !== false;
    geminiKeyHint.textContent = g.hasApiKey
      ? `Clave guardada (${g.maskedKey}).`
      : 'Sin clave configurada.';
  }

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
    messageInput.focus();
  }

  async function refreshStatus() {
    try {
      const data = await api('/api/status');
      if (data.regions) populateRegions(data.regions, data.region);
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
      deviceMeta.textContent = 'Sin dispositivos.';
      deviceStatusDot.classList.add('offline');
      return;
    }
    activeDeviceTitle.textContent = dev.name;
    deviceStatusDot.classList.toggle('offline', !dev.online);
    deviceMeta.textContent = dev.online ? 'En línea' : 'Desconectado';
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
    } catch {}
  }

  function renderEmptyState() {
    const dev = devices.find((d) => d.serialNumber === selectedSerial);
    messagesEl.innerHTML = `
      <div class="echo-hero">
        <div class="echo-hardware-ring" aria-hidden="true">
          <img src="/icons/icon.svg" alt="" width="72" height="72" style="display:block">
        </div>
        <h2 class="echo-hero-name">${dev ? dev.name : 'Alexa'}</h2>
        <p class="echo-hero-sub">Escribe o dicta una canción</p>
      </div>
    `;
  }

  function createLogRow(entry) {
    const row = document.createElement('article');
    row.className = 'log-row';

    const main = document.createElement('div');
    main.className = 'log-main';

    const textP = document.createElement('p');
    textP.className = 'log-text';
    textP.textContent = entry.text;
    main.appendChild(textP);

    if (entry.ok === false) {
      const errP = document.createElement('p');
      errP.className = 'log-detail is-error';
      errP.textContent = entry.error || 'No se pudo reproducir';
      main.appendChild(errP);
    } else if (entry.interpretedSummary && entry.interpretedSummary.toLowerCase() !== entry.text.toLowerCase()) {
      const det = document.createElement('p');
      det.className = 'log-detail';
      det.textContent = entry.interpretedSummary;
      main.appendChild(det);
    }

    const replay = document.createElement('button');
    replay.type = 'button';
    replay.className = 'replay-btn';
    replay.title = 'Volver a poner';
    replay.setAttribute('aria-label', 'Volver a poner');
    replay.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polygon points="6 4 20 12 6 20 6 4"/></svg>`;
    replay.addEventListener('click', () => {
      sendMusic(entry.text);
    });

    row.append(main, replay);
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
    } catch {}
  }

  function updateInputState() {
    sendBtn.classList.toggle('is-ready', messageInput.value.trim().length > 0);
  }

  function autoResize() {
    messageInput.style.height = 'auto';
    messageInput.style.height = `${Math.min(messageInput.scrollHeight, 120)}px`;
  }

  async function sendMusic(textOverride = null) {
    if (isSending) return;
    const text = (textOverride !== null ? textOverride : messageInput.value).trim();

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
      updateInputState();
    }

    try {
      const data = await api('/api/send', {
        method: 'POST',
        body: JSON.stringify({
          serialNumber: selectedSerial,
          mode: 'music',
          providerId: selectedProvider,
          text,
        }),
      });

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

  // --- Voz (dictado directo con envío automático) ---
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  let recognition = null;
  let isListening = false;

  if (!SpeechRecognition) {
    micBtn.hidden = true;
  }

  function stopVoice() {
    if (recognition) {
      try {
        recognition.onend = null;
        recognition.stop();
      } catch {}
      recognition = null;
    }
    isListening = false;
    micBtn.classList.remove('is-listening');
    commandDock.classList.remove('is-listening');
    messageInput.placeholder = PLACEHOLDER;
  }

  function toggleVoice() {
    if (!SpeechRecognition) return;
    if (isListening) {
      stopVoice();
      return;
    }

    const rec = new SpeechRecognition();
    rec.lang = 'es-PE';
    rec.interimResults = true;
    rec.continuous = false;
    recognition = rec;

    let finalTranscript = '';

    rec.onstart = () => {
      isListening = true;
      micBtn.classList.add('is-listening');
      commandDock.classList.add('is-listening');
      messageInput.placeholder = 'Escuchando…';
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
      updateInputState();
    };

    rec.onerror = (e) => {
      if (e.error !== 'no-speech' && e.error !== 'aborted') {
        showToast('No se pudo usar el micrófono', true);
      }
      stopVoice();
    };

    rec.onend = () => {
      const text = (finalTranscript || messageInput.value).trim();
      stopVoice();
      if (text) {
        sendMusic(text);
        messageInput.value = '';
        autoResize();
        updateInputState();
      }
    };

    try {
      rec.start();
    } catch {
      stopVoice();
    }
  }

  // --- Eventos ---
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
      renderGemini(await api('/api/gemini/status'));
    } catch {}
  });

  async function triggerStop() {
    if (!selectedSerial) return;
    try {
      await api('/api/stop', {
        method: 'POST',
        body: JSON.stringify({ serialNumber: selectedSerial }),
      });
      showToast('Música detenida');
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

  providerSelect.addEventListener('change', () => {
    selectedProvider = providerSelect.value;
  });

  refreshDevicesBtn.addEventListener('click', async () => {
    try {
      await api('/api/devices/refresh', { method: 'POST' });
      await loadDevices(selectedSerial);
      showToast('Actualizado');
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
    showToast('Historial limpio');
  });

  logoutBtn.addEventListener('click', async () => {
    await api('/api/auth/logout', { method: 'POST' });
    closeAllSheets();
    devices = [];
    selectedSerial = '';
    await refreshStatus();
  });

  geminiSaveBtn.addEventListener('click', async () => {
    try {
      const data = await api('/api/gemini/config', {
        method: 'POST',
        body: JSON.stringify({
          apiKey: geminiKeyInput.value.trim() || undefined,
          model: geminiModelSelect.value,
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
      showToast('Gemini listo');
    } catch (err) {
      showToast(err.message, true);
    } finally {
      geminiTestBtn.disabled = false;
      geminiTestBtn.textContent = 'Probar y guardar';
    }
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

  micBtn.addEventListener('click', toggleVoice);

  chatForm.addEventListener('submit', (e) => {
    e.preventDefault();
    sendMusic();
  });

  messageInput.addEventListener('input', () => {
    autoResize();
    updateInputState();
  });

  messageInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendMusic();
    } else if (e.key === 'ArrowUp' && !messageInput.value && lastSentText) {
      e.preventDefault();
      messageInput.value = lastSentText;
      autoResize();
      updateInputState();
    }
  });

  const shortcutUrl = `${window.location.origin}/api/shortcut`;
  if (siriUrlPreview) siriUrlPreview.textContent = shortcutUrl;
  if (copySiriUrlBtn) {
    copySiriUrlBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(shortcutUrl);
        showToast('URL copiada');
      } catch {
        showToast(shortcutUrl);
      }
    });
  }

  boot();
})();
