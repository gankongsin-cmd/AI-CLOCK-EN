import {
  DEFAULT_CONFIG,
  MAX_FIXED_MEMORIES,
  getDefaultLlmModel,
  getLlmModelsForProvider,
  loadConfig,
  resolveSttMode,
  sanitizeFixedMemories,
  saveConfig,
} from './config.js';
import {
  createClockController,
  formatSpokenClockPhrase,
  isBirthdayToday,
  isWithinNightWindow,
} from './clock.js';
import { createLive2DStage } from './live2d.js';
import { createAudioEngine, uploadSiliconFlowVoice } from './audio.js';
import {
  createAlarmAudioStore,
  extractTrackNameFromUrl,
  formatTrackBytes,
  isCustomAlarmTrackUrl,
  normalizeTrackUrl,
} from './alarm-audio-store.js';
import { formatBytesCompact } from './tts-cache.js';
import { createHandsFreeListener } from './listener.js';
import { createBrainController } from './brain.js';
import { createWeatherController, geocodeCity } from './weather.js';
import { getPersonalityPreset } from './personalities.js';
import { detectDinoRelayTask, getAllPersonalityDinoCallouts } from './dino.js';
import { createDinoStage } from './dino-stage.js';
import { createTimerController, formatDurationEnglish, parseTimerCommand } from './timer.js';
import { createAlarmController, detectSnoozeCommand, formatAlarmSpokenPhrase, parseAlarmCommand } from './alarm.js';
import {
  createBondController,
  detectDailyFortuneTrigger,
  detectDinoJealousyTrigger,
  detectGoodMorningTrigger,
  detectGoodnightTrigger,
  drawDailyFortune,
  getDinoJealousySkit,
  pickHighBondTapLine,
} from './companion.js';
import { createAmbientSoundController, parseAmbientVoiceCommand } from './ambient.js';
import { createChatLogController } from './chat-log.js';

const TOP_BAR_IDLE_MS = 10000;
const PROACTIVE_BATTERY_COOLDOWN_MS = 45 * 60 * 1000;
const PROACTIVE_RAIN_COOLDOWN_MS = 2 * 60 * 60 * 1000;

let config = loadConfig();
let busy = false;
let wakeLockSentinel = null;
let lastTapSpeakAt = 0;
let lastChimedHourKey = '';
let lastAutoSleepDateKey = '';
let lastAutoWakeDateKey = '';
let manualDeepSleepUntil = 0;
let lastThresholdPct = -1;
let modeAlertTimer = null;
let wakeLockAlertTimer = null;
let statusFlashTimer = null;
let topBarHideTimer = null;
let alarmBannerAutoHideTimer = null;
let activeRingingMeta = null;
let draftFixedMemories = [];
let pendingOverdueAlarm = null;
let micSuspendedForNight = false;
let manualNightMicOverride = false;
let lastKnownWeatherRain = null;
let lastProactiveBatteryAt = 0;
let lastProactiveRainAt = 0;
let discoveredAlarmTracks = [];

// Core DOM nodes
const topBar = document.getElementById('top-bar');
const avatarPane = document.getElementById('avatar-pane');
const sleepZzzEl = document.getElementById('sleep-zzz');
const alarmRingBanner = document.getElementById('alarm-ring-banner');
const alarmRingTitle = document.getElementById('alarm-ring-title');
const btnAlarmDismiss = document.getElementById('btn-alarm-dismiss');
const btnAlarmSnooze = document.getElementById('btn-alarm-snooze');
const bondLevelText = document.getElementById('bond-level-text');
const bondMetaText = document.getElementById('bond-meta-text');
const bondBarFill = document.getElementById('bond-bar-fill');
const clockHero = document.getElementById('clock-hero');
const clockSubrow = document.getElementById('clock-subrow');
const clockBottomRow = document.getElementById('clock-bottom-row');
const weatherRowEl = document.getElementById('weather-row');
const stateDot = document.getElementById('state-dot');
const stateText = document.getElementById('state-text');
const perfBadge = document.getElementById('perf-badge');
const metaRow = document.getElementById('meta-row');
const modeIndicator = document.getElementById('mode-indicator');
const wakelockIndicator = document.getElementById('wakelock-indicator');
const voiceStrip = document.getElementById('voice-strip');
const micIndicator = document.getElementById('mic-indicator');
const micMeterFill = document.getElementById('mic-meter-fill');
const micThresholdMark = document.getElementById('mic-threshold-mark');

const wakeOverlay = document.getElementById('wake-overlay');
const wakeAlarmNotice = document.getElementById('wake-alarm-notice');
const btnStartHandsfree = document.getElementById('btn-start-handsfree');
const btnStartSilent = document.getElementById('btn-start-silent');
const btnWakeSettings = document.getElementById('btn-wake-settings');

const btnHandsfree = document.getElementById('btn-handsfree');
const btnMute = document.getElementById('btn-mute');
const btnGreet = document.getElementById('btn-greet');
const btnFullscreen = document.getElementById('btn-fullscreen');
const btnSettings = document.getElementById('btn-settings');

const settingsDialog = document.getElementById('settings-dialog');
const btnCloseSettings = document.getElementById('btn-close-settings');
const btnCancelSettings = document.getElementById('btn-cancel-settings');
const btnResetSettings = document.getElementById('btn-reset-settings');
const btnRefreshAlarmTracks = document.getElementById('btn-refresh-alarm-tracks');
const btnTestAlarm = document.getElementById('btn-test-alarm');
const btnCacheAlarm = document.getElementById('btn-cache-alarm');
const btnClearAlarmCache = document.getElementById('btn-clear-alarm-cache');
const alarmTrackHint = document.getElementById('alarm-track-hint');
const alarmCacheMeta = document.getElementById('alarm-cache-meta');
const btnTestTts = document.getElementById('btn-test-tts');
const btnRefreshDinoVoices = document.getElementById('btn-refresh-dino-voices');
const dinoVoiceHint = document.getElementById('dino-voice-hint');
const btnTestDino = document.getElementById('btn-test-dino');
const btnPreviewDino = document.getElementById('btn-preview-dino');
const ttsCacheMeta = document.getElementById('tts-cache-meta');
const btnClearTtsCache = document.getElementById('btn-clear-tts-cache');
const btnLocateWeather = document.getElementById('btn-locate-weather');
const weatherLocateHint = document.getElementById('weather-locate-hint');
const btnUploadClone = document.getElementById('btn-upload-clone');
const cloneAudioFile = document.getElementById('clone-audio-file');
const cloneVoiceName = document.getElementById('clone-voice-name');
const cloneAudioText = document.getElementById('clone-audio-text');
const cloneStatusHint = document.getElementById('clone-status-hint');
const fixedMemoryListEl = document.getElementById('fixed-memory-list');
const newMemoryInput = document.getElementById('new-memory-input');
const btnAddMemory = document.getElementById('btn-add-memory');
const contextMemoryMeta = document.getElementById('context-memory-meta');
const btnClearContext = document.getElementById('btn-clear-context');
const chatLogMeta = document.getElementById('chat-log-meta');
const btnExportChatLog = document.getElementById('btn-export-chat-log');
const btnClearChatLog = document.getElementById('btn-clear-chat-log');
const pwaOfflineStatus = document.getElementById('pwa-offline-status');

// Controllers
const clock = createClockController(config.timeFormat, {
  personalityPreset: config.personalityPreset,
  onMinuteChange: (now) => {
    syncNightMode(now);
    checkDailySleepWakeRoutines(now);
    maybeTriggerHourlyChime(now);
    maybeRunProactiveCheck(now);
  },
});
const weather = createWeatherController();
const ambient = createAmbientSoundController();
const alarmAudioStore = createAlarmAudioStore();
const audio = createAudioEngine({
  alarmStore: alarmAudioStore,
  onDuckChange: (isDucked) => ambient.setDucking(isDucked),
});
const dinoStage = createDinoStage();
const bond = createBondController();
const brain = createBrainController(config);
const chatLog = createChatLogController();
const timer = createTimerController({
  onExpire: (expired) => handleTimerExpired(expired),
  onCancel: (prev) => {
    flashStatusMessage(`⏱️ Cancelled ${prev.label ? `"${prev.label}" ` : ''}timer`, 3000);
  },
});
const alarm = createAlarmController({
  onTrigger: (triggered) => handleAlarmTriggered(triggered),
  onCancel: (prev) => {
    flashStatusMessage(`⏰ Cancelled ${prev.label ? `"${prev.label}" ` : ''}alarm`, 3000);
  },
});

function getCurrentLocalClockStamp() {
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  const ss = String(now.getSeconds()).padStart(2, '0');
  return `${formatSpokenClockPhrase(now, config.timeFormat)} (${hh}:${mm}:${ss})`;
}

function recordDiagnosticTurn({
  scene = 'Voice Chat',
  userInput = '',
  dinoSpeech = '',
  llmResult = null,
  pipeline = null,
  aiRaw = '',
  aiSpoken = '',
  ttsInput = '',
  emotion = '',
  ttsSource = '',
  model = '',
  note = '',
} = {}) {
  const trace = pipeline && typeof pipeline.getTrace === 'function' ? pipeline.getTrace() : null;
  const effectiveModel =
    model ||
    (llmResult
      ? llmResult.fellBackToDemo
        ? 'demo-fallback'
        : config.llmModel || getDefaultLlmModel(config.llmProvider, config.siliconflowRegion)
      : 'local');
  const extraNotes = [];
  if (note) extraNotes.push(note);
  if (llmResult?.fallbackReason) extraNotes.push(`LLM fallback: ${llmResult.fallbackReason}`);
  if (llmResult?.partialError) extraNotes.push(`Stream error: ${llmResult.partialError}`);

  chatLog.add({
    scene,
    localClock: getCurrentLocalClockStamp(),
    userInput,
    dinoSpeech,
    aiRaw: aiRaw || llmResult?.rawText || '',
    aiSpoken: aiSpoken || trace?.spokenText || llmResult?.text || '',
    ttsInput: ttsInput || trace?.sentInput || '',
    emotion: emotion || llmResult?.emotion || '',
    ttsSource: ttsSource || trace?.ttsSource || '',
    model: effectiveModel,
    note: extraNotes.join(' | '),
  });
  if (settingsDialog?.open) syncChatLogDisplay();
}

function formatLine(template) {
  return String(template || '')
    .replaceAll('{master}', config.masterName || 'Master')
    .replaceAll('{name}', config.name || 'Airi');
}

function pickTapReaction(part, combo) {
  const bondSnap = bond.getSnapshot();
  const highBondLine = pickHighBondTapLine(config.personalityPreset, part, bondSnap.level);
  if (highBondLine) {
    return { emotion: highBondLine.emotion, text: formatLine(highBondLine.text) };
  }
  const preset = getPersonalityPreset(config.personalityPreset);
  const bank = preset.tapLines[part] || preset.tapLines.shoulder;
  const pool = combo >= 3 && bank.combo && bank.combo.length > 0 ? bank.combo : bank.normal;
  const item = pool[Math.floor(Math.random() * pool.length)];
  return { emotion: item.emotion, text: formatLine(item.text) };
}

function awardBondXp(source, amount) {
  const res = bond.addXp(source, amount);
  if (res.leveledUp) {
    flashStatusMessage(`💗 Bond Level Up! Lv.${res.level} · ${res.title}`, 5200);
  }
  return res;
}

const stage = createLive2DStage({
  onTap: ({ part, label, combo, angelOverride }) => {
    const now = Date.now();
    if (busy || listener.isInCommandMode() || now - lastTapSpeakAt < 2000) return;
    lastTapSpeakAt = now;
    awardBondXp('tap', 2);
    const reaction = pickTapReaction(part, combo);
    const effectiveOverride = reaction.emotion === 'jealous' ? null : angelOverride;
    const effectiveBadge = reaction.emotion === 'jealous' ? '🖤 Jealous' : label;
    speakDirect(reaction.text, reaction.emotion, effectiveBadge, effectiveOverride, { cacheable: true });
  },
});

const listener = createHandsFreeListener({
  onTranscript: async (text) => { await handleUserUtterance(text); },
  onWakeOnly: async () => { await handleWakeOnlyCall(); },
  onHotExit: () => {
    flashStatusMessage(`💤 Hot standby ended. Say "${config.name || 'Airi'}" to wake again`, 3200);
  },
  onCommandModeEnter: async () => { await handleCommandModeEnter(); },
  onCommandInput: async (cmdText) => { await handleCommandInput(cmdText); },
  onCommandModeExit: (reason) => { handleCommandModeExit(reason); },
  onLevel: (rms, threshold) => {
    const ratio = Math.min(1, Math.max(0, rms / 0.14));
    micMeterFill.style.transform = `scaleX(${ratio.toFixed(3)})`;
    const thPct = Math.min(92, Math.max(8, Math.round((threshold / 0.14) * 100)));
    if (thPct !== lastThresholdPct) {
      lastThresholdPct = thPct;
      micThresholdMark.style.left = `${thPct}%`;
    }
  },
  onStatus: (state, label) => { if (!busy) setVisualState(state, label); },
  onError: (msg) => {
    setVisualState('sleep', msg);
    showModeAlert(msg, 6500);
    revealTopBar();
    syncHandsFreeButton();
  },
});

function syncMetaRowVisibility() {
  const anyVisible = !modeIndicator.hidden || !wakelockIndicator.hidden;
  metaRow.classList.toggle('is-empty', !anyVisible);
}

function showModeAlert(notice, durationMs = 6000) {
  if (!notice) return;
  if (modeAlertTimer) clearTimeout(modeAlertTimer);
  modeIndicator.textContent = notice;
  modeIndicator.hidden = false;
  syncMetaRowVisibility();
  modeAlertTimer = setTimeout(() => {
    modeAlertTimer = null;
    modeIndicator.hidden = true;
    modeIndicator.textContent = '';
    syncMetaRowVisibility();
  }, durationMs);
}

function showWakeLockAlert(notice, durationMs = 6000) {
  if (!notice) return;
  if (wakeLockAlertTimer) clearTimeout(wakeLockAlertTimer);
  wakelockIndicator.textContent = notice;
  wakelockIndicator.hidden = false;
  syncMetaRowVisibility();
  wakeLockAlertTimer = setTimeout(() => {
    wakeLockAlertTimer = null;
    wakelockIndicator.hidden = true;
    wakelockIndicator.textContent = '';
    syncMetaRowVisibility();
  }, durationMs);
}

function clearWakeLockAlert() {
  if (wakeLockAlertTimer) {
    clearTimeout(wakeLockAlertTimer);
    wakeLockAlertTimer = null;
  }
  wakelockIndicator.hidden = true;
  wakelockIndicator.textContent = '';
  syncMetaRowVisibility();
}

function scheduleTopBarHide() {
  if (topBarHideTimer) { clearTimeout(topBarHideTimer); topBarHideTimer = null; }
  if (!wakeOverlay.hidden || settingsDialog.open || listener.isInCommandMode()) {
    topBar.classList.remove('is-hidden');
    return;
  }
  topBarHideTimer = setTimeout(() => {
    topBarHideTimer = null;
    if (wakeOverlay.hidden && !settingsDialog.open && !listener.isInCommandMode()) {
      topBar.classList.add('is-hidden');
    }
  }, TOP_BAR_IDLE_MS);
}

function revealTopBar() {
  topBar.classList.remove('is-hidden');
  scheduleTopBarHide();
}

function getSleepIdleLabel() {
  if (document.documentElement.dataset.deepSleep === 'true') {
    const wakeHour = String(config.nightDimEnd ?? 7).padStart(2, '0');
    return `💤 Deep Sleep (auto wake at ${wakeHour}:00)`;
  }
  return micSuspendedForNight
    ? '🌙 Mic paused for sleep hours (auto-resumes morning)'
    : 'Idle · Tap Mic to start hands-free listening';
}

function getNextWakeTimestamp(now = new Date()) {
  const endHour = Number.isFinite(Number(config.nightDimEnd)) ? Number(config.nightDimEnd) : 7;
  const target = new Date(now.getTime());
  target.setHours(endHour, 0, 0, 0);
  if (target.getTime() <= now.getTime() + 60000) target.setDate(target.getDate() + 1);
  return target.getTime();
}

function makeDateKey(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function syncNightMode(now = new Date()) {
  const inScheduledNight =
    Boolean(config.nightDimEnabled) && isWithinNightWindow(now.getHours(), config.nightDimStart, config.nightDimEnd);
  if (!inScheduledNight && manualDeepSleepUntil > 0 && now.getTime() >= manualDeepSleepUntil) {
    manualDeepSleepUntil = 0;
  }
  const isManualSleeping = now.getTime() < manualDeepSleepUntil;
  const isNight = inScheduledNight || isManualSleeping;
  const isDeepSleep = isManualSleeping || (inScheduledNight && Boolean(config.autoSleepEnabled));

  document.documentElement.dataset.nightMode = String(isNight);
  document.documentElement.dataset.deepSleep = String(isDeepSleep);
  if (sleepZzzEl) sleepZzzEl.hidden = !isDeepSleep;
  stage.setDefaultIdleEmotion(isNight ? 'sleepy' : 'normal');
  stage.setNightMode(isNight);
  stage.setDeepSleep(isDeepSleep);

  if (isNight && config.nightMuteMic && !manualNightMicOverride) {
    if (listener.isActive() && !busy) {
      micSuspendedForNight = true;
      listener.stop();
      syncHandsFreeButton();
      setVisualState('sleep', getSleepIdleLabel());
    }
  } else {
    manualNightMicOverride = false;
    if (micSuspendedForNight && wakeOverlay.hidden) {
      micSuspendedForNight = false;
      enableHandsFree().catch(() => {});
    }
  }
}

function showAlarmRingBanner(titleText, meta = {}) {
  if (!alarmRingBanner) return;
  activeRingingMeta = meta;
  if (alarmRingTitle) alarmRingTitle.textContent = titleText;
  alarmRingBanner.hidden = false;
  if (alarmBannerAutoHideTimer) clearTimeout(alarmBannerAutoHideTimer);
  alarmBannerAutoHideTimer = setTimeout(() => hideAlarmRingBanner(), 45000);
}

function hideAlarmRingBanner() {
  activeRingingMeta = null;
  if (alarmBannerAutoHideTimer) { clearTimeout(alarmBannerAutoHideTimer); alarmBannerAutoHideTimer = null; }
  if (alarmRingBanner) alarmRingBanner.hidden = true;
}

function snoozeActiveAlarm(minutes = 5) {
  const prevLabel = activeRingingMeta?.label || (activeRingingMeta?.isDailyWake ? 'Morning Snooze' : 'Snooze');
  hideAlarmRingBanner();
  audio.stop((v) => stage.setMouthOpen(v));
  dinoStage.hideImmediate();
  alarm.setAlarm(Date.now() + minutes * 60 * 1000, prevLabel);
  flashStatusMessage(`💤 Snoozed for ${minutes} minutes!`, 4500);
}

function dismissActiveAlarm() {
  hideAlarmRingBanner();
  audio.stop((v) => stage.setMouthOpen(v));
  dinoStage.hideImmediate();
  manualDeepSleepUntil = 0;
  syncNightMode(new Date());
  flashStatusMessage('☀️ Alarm dismissed! Have an awesome day!', 4000);
}

if (btnAlarmDismiss) btnAlarmDismiss.addEventListener('click', (e) => { e.stopPropagation(); dismissActiveAlarm(); });
if (btnAlarmSnooze) btnAlarmSnooze.addEventListener('click', (e) => { e.stopPropagation(); snoozeActiveAlarm(5); });

function buildMorningDinoFact(master) {
  const now = new Date();
  const weekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const datePart = `Today is ${weekdays[now.getDay()]}, ${months[now.getMonth()]} ${now.getDate()}`;
  const w = weather.getSnapshot();
  if (!w) return `Rawr! Good morning, ${master}! ${datePart}. Wishing you an awesome day!`;
  const range =
    Number.isFinite(w.todayMin) && Number.isFinite(w.todayMax)
      ? ` from ${w.todayMin} to ${w.todayMax} degrees`
      : ` at ${w.temp} degrees`;
  const rain = Number.isFinite(w.todayRainMax) ? ` with a ${w.todayRainMax} percent rain chance` : '';
  return `Rawr! Good morning, ${master}! ${datePart}. ${w.city} is ${w.text.toLowerCase()}${range}${rain}!`;
}

async function checkDailySleepWakeRoutines(now = new Date()) {
  if (!config.nightDimEnabled || now.getMinutes() !== 0) return;
  const dateKey = makeDateKey(now);
  const h = now.getHours();

  if (config.autoSleepEnabled && h === config.nightDimStart && dateKey !== lastAutoSleepDateKey) {
    lastAutoSleepDateKey = dateKey;
    if (wakeOverlay.hidden && !busy && !audio.isMuted() && now.getTime() >= manualDeepSleepUntil) {
      const wakeH = Number.isFinite(Number(config.nightDimEnd)) ? Number(config.nightDimEnd) : 7;
      const wakeLabel = wakeH === 0 ? 'midnight' : wakeH < 12 ? `${wakeH} AM` : wakeH === 12 ? 'noon' : `${wakeH - 12} PM`;
      const sleepLine = `It's bedtime, ${config.masterName || 'Master'}. I'll close my eyes beside you and wake you at ${wakeLabel}. Goodnight!`;
      await speakDirect(sleepLine, 'sleepy', '💤 Auto Sleep', null, { cacheable: true });
      syncNightMode(new Date());
    }
    return;
  }

  if (config.autoWakeEnabled && h === config.nightDimEnd && dateKey !== lastAutoWakeDateKey) {
    lastAutoWakeDateKey = dateKey;
    manualDeepSleepUntil = 0;
    syncNightMode(now);
    await handleAlarmTriggered({ label: 'Morning Wake-Up', isDailyWake: true });
  }
}

async function maybeRunProactiveCheck(now = new Date()) {
  const wSnap = weather.getSnapshot();
  if (wSnap) ambient.setWeatherRaining(Boolean(wSnap.isRain));
  if (!config.proactiveEnabled || !wakeOverlay.hidden || busy || audio.isMuted()) return;
  if (document.documentElement.dataset.nightMode === 'true') return;

  const ts = now.getTime();
  if (wSnap) {
    const isRainNow = Boolean(wSnap.isRain);
    if (lastKnownWeatherRain === false && isRainNow && ts - lastProactiveRainAt >= PROACTIVE_RAIN_COOLDOWN_MS) {
      lastProactiveRainAt = ts;
      lastKnownWeatherRain = isRainNow;
      await speakDirect(
        `${config.masterName || 'Master'}, it just started raining in ${wSnap.city}! Close the windows and pack an umbrella if you go out!`,
        'surprised',
        '🌧️ Rain Alert',
        null,
        { cacheable: false }
      );
      return;
    }
    lastKnownWeatherRain = isRainNow;
  }

  if (
    typeof navigator !== 'undefined' &&
    typeof navigator.getBattery === 'function' &&
    ts - lastProactiveBatteryAt >= PROACTIVE_BATTERY_COOLDOWN_MS
  ) {
    try {
      const bat = await navigator.getBattery();
      if (bat && !bat.charging && Number.isFinite(bat.level) && bat.level <= 0.15) {
        lastProactiveBatteryAt = ts;
        const pct = Math.round(bat.level * 100);
        busy = true;
        listener.setPaused(true);
        try {
          stage.setEmotion('sad', 7000, `🪫 Battery ${pct}%`);
          setVisualState('speaking', `🪫 Low Battery (${pct}%)`);
          revealTopBar();
          await speakDinoWithStage(
            `Rawr! Alert ${config.masterName || 'Master'}, the tablet battery is down to ${pct} percent! Please plug us in soon!`,
            { badge: `🪫 Battery ${pct}%` }
          );
        } finally {
          finishSpeakingTurn();
        }
      }
    } catch {}
  }
}

function setVisualState(state, text) {
  stateDot.className = `state-dot state-${state}`;
  stateText.textContent = text;
  if (state === 'capturing') {
    micIndicator.textContent = 'Listening';
    micIndicator.className = 'mic-pill is-hot';
    stage.setStageAura('listening');
  } else if (state === 'thinking') {
    micIndicator.textContent = 'Thinking';
    micIndicator.className = 'mic-pill is-busy';
    stage.setStageAura('thinking');
  } else if (state === 'speaking') {
    micIndicator.textContent = 'Speaking';
    micIndicator.className = 'mic-pill is-speak';
    stage.setStageAura('speaking');
  } else if (state === 'listening') {
    if (listener.isInCommandMode()) {
      micIndicator.textContent = 'Command';
      micIndicator.className = 'mic-pill is-hot';
    } else if (config.listenMode === 'wake_strict') {
      micIndicator.textContent = 'Wake';
      micIndicator.className = 'mic-pill';
    } else if (config.listenMode === 'wake_hot') {
      micIndicator.textContent = listener.isHotStandby() ? 'Hot Chat' : 'Wake';
      micIndicator.className = listener.isHotStandby() ? 'mic-pill is-hot' : 'mic-pill';
    } else {
      micIndicator.textContent = 'Ready';
      micIndicator.className = 'mic-pill';
    }
    stage.setStageAura('idle');
  } else {
    micIndicator.textContent = 'Off';
    micIndicator.className = 'mic-pill';
    stage.setStageAura('idle');
  }
}

function flashStatusMessage(message, durationMs = 4000) {
  if (statusFlashTimer) clearTimeout(statusFlashTimer);
  stateText.textContent = message;
  revealTopBar();
  statusFlashTimer = setTimeout(() => {
    statusFlashTimer = null;
    if (!busy) {
      if (listener.isActive()) setVisualState('listening', listener.getIdleListeningLabel());
      else setVisualState('sleep', getSleepIdleLabel());
    }
  }, durationMs);
}

function finishSpeakingTurn({ armCommand = false } = {}) {
  busy = false;
  stage.setMouthOpen(0);
  if (armCommand && listener.isActive()) {
    listener.armCommandMode();
    revealTopBar();
  }
  if (listener.isActive()) {
    listener.setPaused(false);
    setVisualState('listening', listener.getIdleListeningLabel());
  } else {
    setVisualState('sleep', getSleepIdleLabel());
  }
}

function syncHandsFreeButton() {
  const on = listener.isActive();
  btnHandsfree.setAttribute('aria-pressed', String(on));
  btnHandsfree.classList.toggle('is-active', on);
  btnHandsfree.querySelector('.btn-label').textContent = on ? 'Mic On' : 'Mic';
  voiceStrip.hidden = !on;
}

function resolveEffectiveLayout(mode = 'auto') {
  if (mode === 'phone' || mode === 'tablet') return mode;
  if (typeof window.matchMedia === 'function') {
    if (
      window.matchMedia('(orientation: landscape) and (max-height: 520px)').matches ||
      window.matchMedia('(orientation: landscape) and (min-aspect-ratio: 19/10)').matches
    ) {
      return 'phone';
    }
  }
  const w = Math.min(window.innerWidth || 1024, document.documentElement.clientWidth || 1024);
  const h = Math.min(window.innerHeight || 600, document.documentElement.clientHeight || 600);
  if (w <= h) return 'tablet';
  return h <= 520 || w / Math.max(1, h) >= 1.9 ? 'phone' : 'tablet';
}

function syncClockBottomRowVisibility() {
  if (!clockBottomRow) return;
  const hasVisibleChild = Array.from(clockBottomRow.children).some((node) => !node.hidden);
  clockBottomRow.classList.toggle('is-empty', !hasVisibleChild);
}

function syncLayoutMode(cfg = config) {
  const prevLayout = document.documentElement.dataset.layout;
  const effective = resolveEffectiveLayout(cfg?.layoutMode || 'auto');
  document.documentElement.dataset.layout = effective;

  if (clockSubrow && clockHero && clockBottomRow) {
    if (effective === 'phone') {
      if (clockSubrow.parentElement !== clockBottomRow) clockBottomRow.appendChild(clockSubrow);
    } else if (clockSubrow.parentElement !== clockHero) {
      clockHero.appendChild(clockSubrow);
    }
  }
  syncClockBottomRowVisibility();
  if (prevLayout && prevLayout !== effective) requestAnimationFrame(() => stage.resize());
}

function applyAppearance(cfg) {
  const prevWaifuOnly = document.documentElement.dataset.waifuOnly;
  const nextWaifuOnly = String(Boolean(cfg.waifuOnlyMode));
  document.documentElement.dataset.theme = cfg.theme || 'midnight';
  document.documentElement.dataset.lowPower = String(Boolean(cfg.lowPower));
  document.documentElement.dataset.waifuOnly = nextWaifuOnly;
  perfBadge.textContent = cfg.lowPower ? '2GB Eco' : 'HD';
  clock.setFormat(cfg.timeFormat);
  clock.setPersonality(cfg.personalityPreset);
  alarm.setFormat(cfg.timeFormat);
  ambient.configure({ mode: cfg.ambientSound, volume: cfg.ambientVolume }, { allowStartContext: wakeOverlay.hidden });
  syncLayoutMode(cfg);
  syncNightMode(new Date());
  if (prevWaifuOnly && prevWaifuOnly !== nextWaifuOnly) {
    requestAnimationFrame(() => stage.resize());
    if (cfg.waifuOnlyMode && wakeOverlay.hidden) {
      flashStatusMessage('✨ Pure Waifu Mode · Tap top edge or outer margins for menu', 4500);
    }
  }
}

async function requestScreenWakeLock() {
  if (!('wakeLock' in navigator)) {
    showWakeLockAlert('Screen Wake Lock unavailable; enable Keep Awake in tablet settings', 6000);
    return;
  }
  if (wakeLockSentinel && !wakeLockSentinel.released) return;
  try {
    const sentinel = await navigator.wakeLock.request('screen');
    wakeLockSentinel = sentinel;
    clearWakeLockAlert();
    sentinel.addEventListener('release', () => {
      if (wakeLockSentinel === sentinel) wakeLockSentinel = null;
      if (!document.hidden) showWakeLockAlert('Wake Lock paused; tap screen or toggle Fullscreen to resume', 6000);
    });
  } catch {
    wakeLockSentinel = null;
    showWakeLockAlert('Could not lock screen awake; enable charging stay-awake on tablet', 6000);
  }
}

document.addEventListener('visibilitychange', () => {
  if (!document.hidden && (!wakeLockSentinel || wakeLockSentinel.released) && wakeOverlay.hidden) {
    requestScreenWakeLock();
  }
});

async function speakDirect(text, emotion = 'happy', badgeOverride = '', angelOverride = null, { cacheable = false } = {}) {
  if (busy) return;
  busy = true;
  listener.setPaused(true);
  stage.setEmotion(emotion, 6000, badgeOverride, angelOverride);
  if (!badgeOverride) stage.triggerMotion(['TapBody', 'Tap', 'Flick']);
  setVisualState('speaking', `${config.name || 'Airi'} is speaking...`);

  try {
    const speakRes = await audio.speak(text, config, {
      emotion,
      cacheable,
      onMouth: (level) => stage.setMouthOpen(level),
      onFallbackNotice: (notice) => showModeAlert(notice, 6000),
    });
    recordDiagnosticTurn({
      scene: badgeOverride || 'Direct Speech',
      aiSpoken: text,
      ttsInput: speakRes?.sentInput || text,
      emotion,
      ttsSource: speakRes?.source || '',
      model: 'local',
    });
  } finally {
    finishSpeakingTurn();
  }
}

function getHourlyLineSlot(hour) {
  if (hour >= 6 && hour < 11) return 'morning';
  if (hour >= 11 && hour < 14) return 'noon';
  if (hour >= 14 && hour < 18) return 'afternoon';
  if (hour >= 18 && hour < 21) return 'evening';
  return 'night';
}

function makeHourKey(date) {
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}-${date.getHours()}`;
}

async function handleWakeOnlyCall() {
  if (busy) return;
  busy = true;
  listener.setPaused(true);
  const preset = getPersonalityPreset(config.personalityPreset);
  const replyText = formatLine(preset.wakeReply || "I'm right here, {master}! What's up?");
  let warmTarget = null;

  try {
    stage.setEmotion('happy', 5000, "✨ I'm Here");
    stage.triggerMotion(['TapBody', 'Tap', 'Flick']);
    setVisualState('speaking', `${config.name || 'Airi'} is responding...`);
    const res = await audio.speakCalloutInstant(replyText, config, {
      emotion: 'happy',
      onMouth: (level) => stage.setMouthOpen(level),
    });
    if (res?.needsWarmCache) warmTarget = { emotion: 'happy', text: replyText };
  } finally {
    finishSpeakingTurn();
    if (warmTarget) audio.warmOneFillerClip([warmTarget], config);
  }
}

async function handleCommandModeEnter() {
  if (busy) return;
  busy = true;
  listener.setPaused(true);
  const master = config.masterName || 'Master';
  const ackText = `Yes, ${master}!`;
  let warmTarget = null;

  try {
    stage.setEmotion('happy', 12000, '🛠️ Command Mode');
    stage.triggerMotion(['TapBody', 'Tap', 'Flick']);
    setVisualState('speaking', `🛠️ ${config.name || 'Airi'}: ${ackText}`);
    revealTopBar();
    const res = await audio.speakCalloutInstant(ackText, config, {
      emotion: 'happy',
      onMouth: (level) => stage.setMouthOpen(level),
    });
    if (res?.needsWarmCache) warmTarget = { emotion: 'happy', text: ackText };
  } finally {
    finishSpeakingTurn({ armCommand: true });
    if (warmTarget) audio.warmOneFillerClip([warmTarget], config);
  }
}

function handleCommandModeExit(reason) {
  if (reason === 'cancelled') {
    stage.setEmotion('normal', 2500);
    flashStatusMessage('🛠️ Exited Command Mode, back to normal chat', 2800);
  } else {
    stage.setEmotion('normal', 1500);
    scheduleTopBarHide();
  }
}

async function speakDinoWithStage(
  text,
  { cfg = config, badge = '🦖 Little Dino', ignoreMute = false, forcePopup = false, minVisibleMs = 0 } = {}
) {
  const showVisual = forcePopup || cfg?.dinoPopupEnabled !== false;
  if (showVisual && (!audio.isMuted() || ignoreMute || forcePopup)) {
    dinoStage.show({ badgeText: badge, speaking: true });
  }
  const startedAt = Date.now();
  try {
    await audio.speakDinoLocal(text, { cfg, ignoreMute });
    if (minVisibleMs > 0) {
      const elapsed = Date.now() - startedAt;
      if (elapsed < minVisibleMs) await new Promise((r) => setTimeout(r, minVisibleMs - elapsed));
    }
  } finally {
    if (showVisual) dinoStage.hide({ delayMs: 260 });
  }
}

async function speakFastCommandConfirmation({ angelAck, detailSpeech, fullSpeech, dinoBadge = '🦖 Roger That' }) {
  let warmTarget = null;
  if (config.dinoRelayEnabled && angelAck && detailSpeech) {
    const res = await audio.speakCalloutInstant(angelAck, config, {
      emotion: 'happy',
      onMouth: (level) => stage.setMouthOpen(level),
    });
    if (res?.needsWarmCache) warmTarget = { emotion: 'happy', text: angelAck };
    stage.setMouthOpen(0);
    await speakDinoWithStage(detailSpeech, { badge: dinoBadge });
  } else {
    await audio.speak(fullSpeech, config, {
      emotion: 'happy',
      onMouth: (level) => stage.setMouthOpen(level),
      onFallbackNotice: (notice) => showModeAlert(notice, 6000),
    });
  }
  return warmTarget;
}

async function handleCommandInput(cmdText) {
  const clean = String(cmdText || '').trim();
  if (!clean || busy) return;

  const alarmCmd = parseAlarmCommand(clean);
  if (alarmCmd) {
    busy = true;
    listener.setPaused(true);
    const master = config.masterName || 'Master';
    let warmTarget = null;
    try {
      let badge = '⏰ Alarm';
      let angelAck = '';
      let detailSpeech = '';
      let fullSpeech = '';

      if (alarmCmd.action === 'set') {
        const saved = alarm.setAlarm(alarmCmd.targetAt, alarmCmd.label);
        const whenPhrase = formatAlarmSpokenPhrase(new Date(saved.targetAt), config.timeFormat);
        const taskPart = saved.label ? ` for ${saved.label}` : '';
        badge = `⏰ ${whenPhrase}`;
        angelAck = 'All set!';
        detailSpeech = `Rawr! Got it ${master}, alarm set for ${whenPhrase}${taskPart}!`;
        fullSpeech = `All set! I'll wake you ${whenPhrase}${taskPart}!`;
      } else if (alarmCmd.action === 'query') {
        const st = alarm.getStatus();
        if (st) {
          const whenPhrase = formatAlarmSpokenPhrase(new Date(st.targetAt), config.timeFormat);
          const taskPart = st.label ? ` for ${st.label}` : '';
          badge = '⏰ Alarm Status';
          fullSpeech = `${master}, you have an alarm set for ${whenPhrase}${taskPart}!`;
          detailSpeech = `Rawr! Reporting to ${master}, your alarm is set for ${whenPhrase}${taskPart}!`;
        } else {
          badge = '⏰ No Alarm';
          fullSpeech = `${master}, there is no alarm set right now.`;
          detailSpeech = `Rawr! Reporting to ${master}, no alarm is set right now!`;
        }
      } else if (alarmCmd.action === 'cancel') {
        const cancelled = alarm.cancel({ silent: true });
        badge = '⏰ Cancelled';
        if (cancelled) {
          angelAck = 'All done!';
          detailSpeech = `Rawr! Alarm cancelled for you, ${master}!`;
          fullSpeech = `All done, I cancelled your alarm, ${master}!`;
        } else {
          fullSpeech = `${master}, there wasn't an active alarm.`;
          detailSpeech = `Rawr! No active alarm to cancel, ${master}!`;
        }
      }

      stage.setEmotion('happy', 6000, badge);
      stage.triggerMotion(['TapBody', 'Tap', 'Flick']);
      setVisualState('speaking', badge);
      revealTopBar();

      if (angelAck) warmTarget = await speakFastCommandConfirmation({ angelAck, detailSpeech, fullSpeech, dinoBadge: badge });
      else if (config.dinoRelayEnabled && detailSpeech) await speakDinoWithStage(detailSpeech, { badge });
      else await audio.speak(fullSpeech, config, { emotion: 'happy', onMouth: (v) => stage.setMouthOpen(v) });

      recordDiagnosticTurn({
        scene: 'Command (Alarm)',
        userInput: clean,
        dinoSpeech: detailSpeech,
        aiSpoken: angelAck || fullSpeech,
        emotion: 'happy',
      });
    } finally {
      finishSpeakingTurn();
      if (warmTarget) audio.warmOneFillerClip([warmTarget], config);
    }
    return;
  }

  const ambientCmd = parseAmbientVoiceCommand(clean);
  if (ambientCmd) {
    busy = true;
    listener.setPaused(true);
    const master = config.masterName || 'Master';
    let warmTarget = null;
    try {
      config = saveConfig({ ...config, ambientSound: ambientCmd.mode });
      ambient.unlock();
      ambient.configure({ mode: config.ambientSound, volume: config.ambientVolume }, { allowStartContext: true });
      const badge = ambientCmd.mode === 'off' ? '🔇 Sound Off' : `🌧️ ${ambientCmd.label}`;
      stage.setEmotion('happy', 5000, badge);
      setVisualState('speaking', badge);
      revealTopBar();
      const detailSpeech =
        ambientCmd.mode === 'off'
          ? `Rawr! Turned off the ambient soundscape, ${master}!`
          : `Rawr! Playing ${ambientCmd.label} for you now, ${master}!`;
      warmTarget = await speakFastCommandConfirmation({
        angelAck: 'All done!',
        detailSpeech,
        fullSpeech: ambientCmd.mode === 'off' ? 'Ambient sound is off now!' : `Playing ${ambientCmd.label} for you!`,
        dinoBadge: badge,
      });
    } finally {
      finishSpeakingTurn();
      if (warmTarget) audio.warmOneFillerClip([warmTarget], config);
    }
    return;
  }

  const fortuneCmd = detectDailyFortuneTrigger(clean);
  if (fortuneCmd) {
    await handleDailyFortune(fortuneCmd);
    return;
  }

  const timerCmd = parseTimerCommand(clean, { inCommandMode: true });
  if (timerCmd) {
    await handleTimerCommand(timerCmd, { fromCommandMode: true });
    return;
  }

  busy = true;
  listener.setPaused(true);
  const guideText = 'I missed that command. Try "wake me at 6:30", "focus 25 minutes", or "draw my fortune"!';
  let warmTarget = null;
  try {
    stage.setEmotion('thinking', 5000, '🛠️ Say Command');
    setVisualState('speaking', '🛠️ Waiting for command...');
    revealTopBar();
    const res = await audio.speakCalloutInstant(guideText, config, {
      emotion: 'normal',
      onMouth: (level) => stage.setMouthOpen(level),
    });
    if (res?.needsWarmCache) warmTarget = { emotion: 'normal', text: guideText };
  } finally {
    finishSpeakingTurn({ armCommand: true });
    if (warmTarget) audio.warmOneFillerClip([warmTarget], config);
  }
}

async function handleAlarmTriggered(triggered) {
  if (!wakeOverlay.hidden) {
    pendingOverdueAlarm = triggered;
    if (wakeAlarmNotice) {
      const label = triggered?.label ? `"${triggered.label}" ` : '';
      wakeAlarmNotice.textContent = `⏰ Your ${label}alarm is due! Tap any button below to ring now`;
      wakeAlarmNotice.hidden = false;
    }
    return;
  }

  const waitDeadline = Date.now() + 60000;
  while (busy && Date.now() < waitDeadline) await new Promise((r) => setTimeout(r, 300));
  if (busy) audio.stop((v) => stage.setMouthOpen(v));

  busy = true;
  listener.setPaused(true);
  const master = config.masterName || 'Master';
  const now = new Date();
  const timePhrase = formatSpokenClockPhrase(now, config.timeFormat);
  const isDailyWake = Boolean(triggered?.isDailyWake);
  const label = triggered?.label || '';
  const badgeText = isDailyWake ? `☀️ ${timePhrase} Morning Wake-Up` : label ? `⏰ Time for ${label}!` : `⏰ ${timePhrase} Alarm!`;

  showAlarmRingBanner(badgeText, { label, isDailyWake });
  if (isDailyWake) awardBondXp('morning', 8);

  if (audio.isMuted()) {
    stage.setEmotion('surprised', 9000, badgeText);
    stage.triggerMotion(['TapBody', 'Tap', 'Flick']);
    revealTopBar();
    flashStatusMessage(`${badgeText} (Audio Muted)`, 6500);
    finishSpeakingTurn();
    return;
  }

  let followUpEmotion = 'happy';
  const weatherSnapshot = weather.getSnapshot();
  const weatherSummary = weather.getPromptSummary();
  const dinoAlertText = isDailyWake
    ? buildMorningDinoFact(master)
    : label
      ? `Rawr! Alarm ringing! Reporting to ${master}, it is ${timePhrase}, time for ${label}!`
      : `Rawr! Alarm ringing! Reporting to ${master}, it is ${timePhrase}!`;

  const followUpPipeline = audio.createSpeechPipeline(config, {
    startPaused: true,
    onMouth: (level) => stage.setMouthOpen(level),
    onFirstPlay: () => setVisualState('speaking', `${config.name || 'Airi'} is waking you...`),
    onFallbackNotice: (notice) => showModeAlert(notice, 6000),
  });

  const promptUserMsg = isDailyWake
    ? `Good morning! It is ${timePhrase} and my daily morning alarm just rang. Give me a cheerful wake-up!`
    : label
      ? `It is ${timePhrase} and my "${label}" alarm just rang. Remind me cheerfully!`
      : `It is ${timePhrase} and my alarm just rang. Wake me up!`;

  try {
    const llmPromise = brain.askStream(promptUserMsg, config, {
      weatherSummary,
      weatherSnapshot,
      bondSnapshot: bond.getSnapshot(),
      alarmContext: isDailyWake ? null : { timePhrase, label },
      ritualContext: isDailyWake ? { kind: 'morning', dinoFact: dinoAlertText } : null,
      onEmotion: (em) => { followUpEmotion = em || 'happy'; },
      onSentence: (sentence, em) => followUpPipeline.enqueue(sentence, em),
      onFallbackNotice: (notice) => showModeAlert(notice, 6500),
    });

    const ringDurationMs = isCustomAlarmTrackUrl(config.alarmSound)
      ? Math.max(9000, (Number(config.alarmRingSec) || 10) * 1000 + 1000)
      : 9000;
    stage.setEmotion('surprised', ringDurationMs, badgeText);
    stage.triggerMotion(['TapBody', 'Tap', 'Flick']);
    setVisualState('speaking', badgeText);
    revealTopBar();
    await audio.playAlarmRingtone(config);
    if (audio.isMuted() || !activeRingingMeta) {
      followUpPipeline.abort();
      return;
    }

    stage.setEmotion('happy', 7000, isDailyWake ? '🦖 Morning Briefing' : '🦖 Dino Time Report');
    setVisualState('speaking', isDailyWake ? '🦖 Little Dino Morning Report' : `🦖 Little Dino · ${timePhrase}`);
    await speakDinoWithStage(dinoAlertText, { badge: isDailyWake ? '🦖 Morning Weather' : '🦖 Dino Report' });
    if (audio.isMuted() || !activeRingingMeta) {
      followUpPipeline.abort();
      return;
    }

    await new Promise((r) => setTimeout(r, 120));
    if (!activeRingingMeta) {
      followUpPipeline.abort();
      return;
    }

    stage.setEmotion(followUpEmotion, 8500);
    setVisualState('speaking', `${config.name || 'Airi'} is calling you...`);
    followUpPipeline.releasePlayback();

    const llmRes = await llmPromise;
    if (llmRes?.emotion && llmRes.emotion !== followUpEmotion) stage.setEmotion(llmRes.emotion, 8500);
    await followUpPipeline.finish();

    recordDiagnosticTurn({
      scene: isDailyWake ? 'Daily Morning Alarm' : 'One-Time Alarm',
      userInput: promptUserMsg,
      dinoSpeech: dinoAlertText,
      llmResult: llmRes,
      pipeline: followUpPipeline,
      emotion: llmRes?.emotion || followUpEmotion,
    });
  } catch (err) {
    followUpPipeline.abort();
    console.error('[App-EN] Alarm relay error:', err);
    recordDiagnosticTurn({
      scene: isDailyWake ? 'Daily Morning Alarm' : 'One-Time Alarm',
      userInput: promptUserMsg,
      dinoSpeech: dinoAlertText,
      note: `Error: ${err?.message || err}`,
    });
  } finally {
    finishSpeakingTurn();
  }
}

async function handleGoodnightRitual(userText = 'Good night') {
  if (busy) return;
  busy = true;
  listener.setPaused(true);
  awardBondXp('goodnight', 8);

  const weatherSnapshot = weather.getSnapshot();
  const weatherSummary = weather.getPromptSummary();
  const pipeline = audio.createSpeechPipeline(config, {
    onMouth: (level) => stage.setMouthOpen(level),
    onFirstPlay: () => setVisualState('speaking', `🌙 ${config.name || 'Airi'} says goodnight...`),
    onFallbackNotice: (notice) => showModeAlert(notice, 6000),
  });

  try {
    stage.setEmotion('sleepy', 9000, '🌙 Goodnight');
    setVisualState('thinking', '🌙 Preparing goodnight wishes...');
    revealTopBar();

    const llmRes = await brain.askStream(userText, config, {
      weatherSummary,
      weatherSnapshot,
      bondSnapshot: bond.getSnapshot(),
      ritualContext: { kind: 'goodnight' },
      onEmotion: (em) => stage.setEmotion(em || 'sleepy', 9000, '🌙 Goodnight'),
      onSentence: (sentence, em) => pipeline.enqueue(sentence, em || 'sleepy'),
      onFallbackNotice: (notice) => showModeAlert(notice, 6500),
    });

    await pipeline.finish();
    recordDiagnosticTurn({ scene: 'Goodnight Ritual', userInput: userText, llmResult: llmRes, pipeline });
    manualDeepSleepUntil = getNextWakeTimestamp(new Date());
    manualNightMicOverride = false;
  } catch (err) {
    pipeline.abort();
    console.error('[App-EN] Goodnight error:', err);
  } finally {
    finishSpeakingTurn();
    syncNightMode(new Date());
  }
}

async function handleMorningBriefing(userText = 'Good morning') {
  if (busy) return;
  manualDeepSleepUntil = 0;
  syncNightMode(new Date());
  busy = true;
  listener.setPaused(true);
  awardBondXp('morning', 8);

  const master = config.masterName || 'Master';
  const weatherSnapshot = weather.getSnapshot();
  const weatherSummary = weather.getPromptSummary();
  const dinoFact = buildMorningDinoFact(master);
  let followUpEmotion = 'happy';
  const followUpPipeline = audio.createSpeechPipeline(config, {
    startPaused: true,
    onMouth: (level) => stage.setMouthOpen(level),
    onFirstPlay: () => setVisualState('speaking', `☀️ ${config.name || 'Airi'} morning briefing...`),
    onFallbackNotice: (notice) => showModeAlert(notice, 6000),
  });

  try {
    const llmPromise = brain.askStream(userText, config, {
      weatherSummary,
      weatherSnapshot,
      bondSnapshot: bond.getSnapshot(),
      ritualContext: { kind: 'morning', dinoFact },
      onEmotion: (em) => { followUpEmotion = em || 'happy'; },
      onSentence: (sentence, em) => followUpPipeline.enqueue(sentence, em),
      onFallbackNotice: (notice) => showModeAlert(notice, 6500),
    });

    stage.setEmotion('happy', 8000, '☀️ Morning Briefing');
    stage.triggerMotion(['TapBody', 'Tap', 'Flick']);
    setVisualState('speaking', '🦖 Little Dino morning report...');
    revealTopBar();
    await speakDinoWithStage(dinoFact, { badge: '🦖 Morning Weather' });

    await new Promise((r) => setTimeout(r, 120));
    stage.setEmotion(followUpEmotion, 8000);
    followUpPipeline.releasePlayback();

    const llmRes = await llmPromise;
    await followUpPipeline.finish();
    recordDiagnosticTurn({
      scene: 'Morning Briefing',
      userInput: userText,
      dinoSpeech: dinoFact,
      llmResult: llmRes,
      pipeline: followUpPipeline,
    });
  } catch (err) {
    followUpPipeline.abort();
    console.error('[App-EN] Morning briefing error:', err);
  } finally {
    finishSpeakingTurn();
  }
}

async function handleDailyFortune({ forceRedraw = false } = {}) {
  if (busy) return;
  busy = true;
  listener.setPaused(true);
  awardBondXp('fortune', 4);

  const master = config.masterName || 'Master';
  const fortune = drawDailyFortune({ forceRedraw });
  const weatherSnapshot = weather.getSnapshot();
  const weatherSummary = weather.getPromptSummary();
  let followUpEmotion = 'happy';
  const followUpPipeline = audio.createSpeechPipeline(config, {
    startPaused: true,
    onMouth: (level) => stage.setMouthOpen(level),
    onFirstPlay: () => setVisualState('speaking', `${fortune.emoji} ${config.name || 'Airi'} reading fortune...`),
    onFallbackNotice: (notice) => showModeAlert(notice, 6000),
  });

  try {
    const llmPromise = brain.askStream(
      `Read my daily fortune: ${fortune.tier}, lucky item is ${fortune.luckyItem}`,
      config,
      {
        weatherSummary,
        weatherSnapshot,
        bondSnapshot: bond.getSnapshot(),
        ritualContext: { kind: 'fortune', tier: fortune.tier, luckyItem: fortune.luckyItem },
        onEmotion: (em) => { followUpEmotion = em || 'happy'; },
        onSentence: (sentence, em) => followUpPipeline.enqueue(sentence, em),
        onFallbackNotice: (notice) => showModeAlert(notice, 6500),
      }
    );

    stage.setEmotion('surprised', 7500, `${fortune.emoji} Drawing...`);
    stage.triggerMotion(['TapBody', 'Tap', 'Flick']);
    setVisualState('speaking', '🎋 Drawing daily fortune...');
    revealTopBar();
    await audio.playChime('fortune');

    const dinoLine = `Rawr! Drumroll please! ${master}, today you drew ${fortune.tier}! Your lucky item is ${fortune.luckyItem}!`;
    stage.setEmotion('happy', 7500, `${fortune.emoji} ${fortune.tier}`);
    setVisualState('speaking', `${fortune.emoji} ${fortune.tier} · ${fortune.luckyItem}`);
    await speakDinoWithStage(dinoLine, { badge: `${fortune.emoji} ${fortune.tier}` });

    await new Promise((r) => setTimeout(r, 120));
    stage.setEmotion(followUpEmotion, 8500, `${fortune.emoji} ${fortune.tier}`);
    followUpPipeline.releasePlayback();

    const llmRes = await llmPromise;
    await followUpPipeline.finish();
    recordDiagnosticTurn({
      scene: 'Daily Fortune',
      userInput: 'Draw daily fortune',
      dinoSpeech: dinoLine,
      llmResult: llmRes,
      pipeline: followUpPipeline,
      note: `${fortune.tier} / ${fortune.luckyItem}`,
    });
  } catch (err) {
    followUpPipeline.abort();
    console.error('[App-EN] Daily fortune error:', err);
  } finally {
    finishSpeakingTurn();
  }
}

async function handleDinoJealousySkit() {
  if (busy) return;
  busy = true;
  listener.setPaused(true);
  awardBondXp('chat', 3);

  const skit = getDinoJealousySkit(config.personalityPreset, config);
  let warmTarget = null;
  try {
    revealTopBar();
    stage.setEmotion('surprised', 5000);
    setVisualState('speaking', '🦖 Little Dino is thrilled!');
    await speakDinoWithStage(skit.dinoHappy, { badge: '🦖 So Happy!' });

    await new Promise((r) => setTimeout(r, 160));
    stage.setEmotion(skit.angelEmotion, 7500, skit.angelBadge);
    stage.triggerMotion(['TapBody', 'Flick']);
    setVisualState('speaking', skit.angelBadge);
    const res = await audio.speakCalloutInstant(skit.angelLine, config, {
      emotion: skit.angelEmotion,
      onMouth: (v) => stage.setMouthOpen(v),
    });
    if (res?.needsWarmCache) warmTarget = { emotion: skit.angelEmotion, text: skit.angelLine };

    await new Promise((r) => setTimeout(r, 140));
    stage.setMouthOpen(0);
    setVisualState('speaking', '🦖 Dino tactical retreat...');
    await speakDinoWithStage(skit.dinoRetreat, { badge: '🦖 Zooming Out!' });
  } finally {
    finishSpeakingTurn();
    if (warmTarget) audio.warmOneFillerClip([warmTarget], config);
  }
}

async function handleTimerCommand(cmd, { fromCommandMode = false } = {}) {
  if (busy) return;
  busy = true;
  listener.setPaused(true);
  const master = config.masterName || 'Master';
  let warmTarget = null;

  try {
    let badge = '⏱️ Timer';
    let angelAck = '';
    let detailSpeech = '';
    let fullSpeech = '';

    if (cmd.action === 'start') {
      const mode = cmd.mode === 'pomodoro_focus' ? 'pomodoro_focus' : 'normal';
      const started = timer.start(cmd.durationSec, cmd.label, { mode });
      const durText = formatDurationEnglish(started.durationSec);
      const labelPart = started.label ? ` for ${started.label}` : '';
      const isPomodoro = mode === 'pomodoro_focus';
      badge = isPomodoro ? `🍅 ${started.label || 'Pomodoro'}` : `⏱️ ${started.label || 'Timer Started'}`;
      angelAck = fromCommandMode ? 'All set!' : '';
      detailSpeech = isPomodoro
        ? `Rawr! Starting your ${durText} focus session, ${master}! We'll stay right by your side!`
        : `Rawr! Got it ${master}, starting a ${durText} timer${labelPart}!`;
      fullSpeech = isPomodoro
        ? `All set! Your ${durText} focus session starts now. You got this, ${master}!`
        : `All set! Starting a ${durText} timer${labelPart}!`;
    } else if (cmd.action === 'query') {
      const st = timer.getStatus();
      if (st) {
        const remText = formatDurationEnglish(st.remainingSec);
        badge = '⏱️ Time Left';
        detailSpeech = `Rawr! Reporting to ${master}, ${remText} remaining!`;
        fullSpeech = `${master}, there is ${remText} left on your timer!`;
      } else {
        badge = '⏱️ No Timer';
        detailSpeech = `Rawr! No timer is running right now, ${master}!`;
        fullSpeech = `${master}, there's no active timer right now.`;
      }
    } else if (cmd.action === 'cancel') {
      const cancelled = timer.cancel({ silent: true });
      badge = '⏱️ Cancelled';
      if (cancelled) {
        angelAck = fromCommandMode ? 'All done!' : '';
        detailSpeech = `Rawr! Timer cancelled, ${master}!`;
        fullSpeech = `All done, I cancelled your timer, ${master}!`;
      } else {
        detailSpeech = `Rawr! There wasn't any timer running, ${master}!`;
        fullSpeech = `${master}, there's no active timer to cancel.`;
      }
    }

    stage.setEmotion('happy', 5000, badge);
    stage.triggerMotion(['TapBody', 'Tap', 'Flick']);
    setVisualState('speaking', badge);
    revealTopBar();

    if (angelAck) warmTarget = await speakFastCommandConfirmation({ angelAck, detailSpeech, fullSpeech, dinoBadge: badge });
    else if (config.dinoRelayEnabled && detailSpeech) await speakDinoWithStage(detailSpeech, { badge });
    else await audio.speak(fullSpeech, config, { emotion: 'happy', onMouth: (v) => stage.setMouthOpen(v) });
  } finally {
    finishSpeakingTurn();
    if (warmTarget) audio.warmOneFillerClip([warmTarget], config);
  }
}

async function handleTimerExpired(expired) {
  const waitDeadline = Date.now() + 45000;
  while (busy && Date.now() < waitDeadline) await new Promise((r) => setTimeout(r, 300));
  if (busy) return;

  busy = true;
  listener.setPaused(true);
  const master = config.masterName || 'Master';
  const isPomodoroFocus = expired?.mode === 'pomodoro_focus';
  const isPomodoroBreak = expired?.mode === 'pomodoro_break';

  if (isPomodoroFocus) {
    awardBondXp('pomodoro', 12);
    const focusMin = Math.max(1, Math.round((expired.durationSec || 1500) / 60));
    const weatherSnapshot = weather.getSnapshot();
    const weatherSummary = weather.getPromptSummary();
    let followUpEmotion = 'happy';
    const followUpPipeline = audio.createSpeechPipeline(config, {
      startPaused: true,
      onMouth: (level) => stage.setMouthOpen(level),
      onFirstPlay: () => setVisualState('speaking', `🍅 ${config.name || 'Airi'} is cheering for you...`),
      onFallbackNotice: (notice) => showModeAlert(notice, 6000),
    });
    try {
      const llmPromise = brain.askStream(
        `I just completed a ${focusMin}-minute focus session! Cheer me on!`,
        config,
        {
          weatherSummary,
          weatherSnapshot,
          bondSnapshot: bond.getSnapshot(),
          ritualContext: { kind: 'pomodoro', minutes: focusMin },
          onEmotion: (em) => { followUpEmotion = em || 'happy'; },
          onSentence: (s, em) => followUpPipeline.enqueue(s, em),
        }
      );

      stage.setEmotion('happy', 9000, '🍅 Focus Done!');
      stage.triggerMotion(['TapBody', 'Tap', 'Flick']);
      setVisualState('speaking', `🍅 ${focusMin} min focus complete!`);
      revealTopBar();

      if (!audio.isMuted()) {
        if (config.timerUseAlarmSound && isCustomAlarmTrackUrl(config.alarmSound)) {
          await audio.playAlarmRingtone(config, { maxSecOverride: 5, fallbackChimeKind: 'pomodoro' });
        } else {
          await audio.playChime('pomodoro');
        }
        if (!audio.isMuted()) {
          await speakDinoWithStage(
            `Rawr! Amazing job, ${master}! You finished ${focusMin} minutes of focus. Starting a cozy 5-minute break timer now!`,
            { badge: '🍅 Focus Complete!' }
          );
          await new Promise((r) => setTimeout(r, 120));
          stage.setEmotion(followUpEmotion, 8500);
          followUpPipeline.releasePlayback();
          const llmRes = await llmPromise;
          await followUpPipeline.finish();
          recordDiagnosticTurn({ scene: 'Pomodoro Complete', llmResult: llmRes, pipeline: followUpPipeline });
        }
      }
      timer.start(5 * 60, 'Focus Break', { mode: 'pomodoro_break' });
    } catch (err) {
      followUpPipeline.abort();
      console.error('[App-EN] Pomodoro error:', err);
    } finally {
      finishSpeakingTurn();
    }
    return;
  }

  const labelText = isPomodoroBreak
    ? ', your 5-minute break is up—ready to jump back in!'
    : expired?.label
      ? `, time is up for ${expired.label}!`
      : '!';
  const alertSpeech = config.dinoRelayEnabled
    ? `Rawr! Time is up, ${master}${labelText}`
    : `Ding-dong! Your timer is done, ${master}${labelText}`;

  try {
    const badge = isPomodoroBreak ? '☕ Break Over!' : `⏱️ ${expired?.label || "Time's Up"}!`;
    stage.setEmotion('surprised', 8000, badge);
    stage.triggerMotion(['TapBody', 'Tap', 'Flick']);
    setVisualState('speaking', badge);
    revealTopBar();

    if (!audio.isMuted()) {
      if (config.timerUseAlarmSound && isCustomAlarmTrackUrl(config.alarmSound)) {
        await audio.playAlarmRingtone(config, { maxSecOverride: 5, fallbackChimeKind: 'timer' });
      } else {
        await audio.playChime('timer');
      }
      if (audio.isMuted()) return;
      if (config.dinoRelayEnabled) await speakDinoWithStage(alertSpeech, { badge: `🦖 ${expired?.label || "Time's Up"}!` });
      else await audio.speak(alertSpeech, config, { emotion: 'happy', onMouth: (v) => stage.setMouthOpen(v) });
    }
  } finally {
    finishSpeakingTurn();
  }
}

async function maybeTriggerHourlyChime(now = new Date()) {
  if (!config.hourlyChimeEnabled || !wakeOverlay.hidden || busy || audio.isMuted()) return;
  if (now.getMinutes() !== 0) return;

  const h = now.getHours();
  if (config.nightDimEnabled && isWithinNightWindow(h, config.nightDimStart, config.nightDimEnd)) return;
  if (config.nightDimEnabled && config.autoWakeEnabled && h === config.nightDimEnd) return;
  if (config.nightDimEnabled && config.autoSleepEnabled && h === config.nightDimStart) return;

  const hourKey = makeHourKey(now);
  if (hourKey === lastChimedHourKey) return;
  lastChimedHourKey = hourKey;

  const preset = getPersonalityPreset(config.personalityPreset);
  const slot = getHourlyLineSlot(h);
  const hourPhrase = formatSpokenClockPhrase(now, config.timeFormat);
  const careLine = formatLine(preset.hourlyLines?.[slot] || 'Take a quick break and drink some water, {master}!');
  const angelLine = config.dinoRelayEnabled ? careLine : `It is ${hourPhrase} now! ${careLine}`;

  busy = true;
  listener.setPaused(true);
  let warmTarget = null;
  try {
    stage.setEmotion('happy', 7500, `🔔 ${hourPhrase}`);
    stage.triggerMotion(['TapBody', 'Tap', 'Flick']);
    setVisualState('speaking', `🔔 Hourly Chime · ${hourPhrase}`);
    revealTopBar();
    await audio.playChime('hourly');
    if (audio.isMuted()) return;

    if (config.dinoRelayEnabled) {
      await speakDinoWithStage(`Rawr! Hourly time check: it is ${hourPhrase}!`, { badge: `🦖 ${hourPhrase}` });
      if (audio.isMuted()) return;
      await new Promise((r) => setTimeout(r, 120));
    }

    const res = await audio.speakCalloutInstant(angelLine, config, {
      emotion: 'happy',
      onMouth: (v) => stage.setMouthOpen(v),
    });
    if (res?.needsWarmCache) warmTarget = { emotion: 'happy', text: angelLine };
  } finally {
    finishSpeakingTurn();
    if (warmTarget) audio.warmOneFillerClip([warmTarget], config);
  }
}

async function handleUserUtterance(userText) {
  const clean = String(userText || '').trim();
  if (!clean || busy) return;

  if (alarmRingBanner && !alarmRingBanner.hidden && detectSnoozeCommand(clean)) {
    snoozeActiveAlarm(5);
    return;
  }
  if (config.dinoRelayEnabled && detectDinoJealousyTrigger(clean)) {
    await handleDinoJealousySkit();
    return;
  }
  const fortuneCmd = detectDailyFortuneTrigger(clean);
  if (fortuneCmd) {
    await handleDailyFortune(fortuneCmd);
    return;
  }
  if (detectGoodnightTrigger(clean)) {
    await handleGoodnightRitual(clean);
    return;
  }
  if (detectGoodMorningTrigger(clean)) {
    await handleMorningBriefing(clean);
    return;
  }

  busy = true;
  listener.setPaused(true);
  stage.setEmotion('thinking', 0);
  setVisualState('thinking', `${config.name || 'Airi'} is thinking...`);

  let rememberedNotice = '';
  let emotionApplied = false;
  const preset = getPersonalityPreset(config.personalityPreset);
  const weatherSnapshot = weather.getSnapshot();
  const weatherSummary = weather.getPromptSummary();
  const bondSnapshot = bond.getSnapshot();

  const dinoTask = config.dinoRelayEnabled
    ? await detectDinoRelayTask(clean, config, { weatherSnapshot })
    : null;

  if (dinoTask) {
    let followUpEmotion = 'happy';
    let calloutWarmTarget = null;
    const followUpPipeline = audio.createSpeechPipeline(config, {
      startPaused: true,
      onMouth: (level) => stage.setMouthOpen(level),
      onFirstPlay: () => setVisualState('speaking', `${config.name || 'Airi'} is replying...`),
      onFallbackNotice: (notice) => showModeAlert(notice, 6000),
    });

    try {
      const llmPromise = brain.askStream(clean, config, {
        weatherSummary,
        weatherSnapshot,
        bondSnapshot,
        dinoContext: { kind: dinoTask.kind, factText: dinoTask.dinoSpeech },
        onEmotion: (em) => { followUpEmotion = em || 'happy'; },
        onSentence: (sentence, em) => followUpPipeline.enqueue(sentence, em),
        onFallbackNotice: (notice) => showModeAlert(notice, 6500),
      });

      stage.setEmotion(dinoTask.calloutEmotion, 5000);
      stage.triggerMotion(['TapBody', 'Tap', 'Flick']);
      setVisualState('speaking', `${config.name || 'Airi'} calling Little Dino...`);
      const calloutRes = await audio.speakCalloutInstant(dinoTask.calloutText, config, {
        emotion: dinoTask.calloutEmotion,
        onMouth: (level) => stage.setMouthOpen(level),
      });
      if (calloutRes?.needsWarmCache) {
        calloutWarmTarget = { emotion: dinoTask.calloutEmotion, text: dinoTask.calloutText };
      }

      stage.setMouthOpen(0);
      stage.setEmotion('happy', 6500, dinoTask.badge);
      setVisualState('speaking', `${dinoTask.badge}...`);
      await speakDinoWithStage(dinoTask.dinoSpeech, { badge: dinoTask.badge });

      await new Promise((r) => setTimeout(r, 120));

      stage.setEmotion(followUpEmotion, 8000);
      setVisualState('speaking', `${config.name || 'Airi'} is replying...`);
      followUpPipeline.releasePlayback();

      const llmRes = await llmPromise;
      const { emotion, newMemories } = llmRes;
      if (emotion && emotion !== followUpEmotion) stage.setEmotion(emotion, 8000);

      if (config.autoRemember && Array.isArray(newMemories) && newMemories.length > 0) {
        const merged = sanitizeFixedMemories([...config.fixedMemories, ...newMemories]);
        if (merged.length > config.fixedMemories.length) {
          config = saveConfig({ ...config, fixedMemories: merged });
          rememberedNotice = `Saved memory: ${newMemories[0]}`;
        }
      }

      await followUpPipeline.finish();
      recordDiagnosticTurn({
        scene: `Dino Relay (${dinoTask.kind})`,
        userInput: clean,
        dinoSpeech: dinoTask.dinoSpeech,
        llmResult: llmRes,
        pipeline: followUpPipeline,
        emotion: emotion || followUpEmotion,
      });
      awardBondXp('chat', 3);
    } catch (err) {
      followUpPipeline.abort();
      console.error('[App-EN] Dino relay error:', err);
      recordDiagnosticTurn({
        scene: `Dino Relay (${dinoTask.kind})`,
        userInput: clean,
        dinoSpeech: dinoTask.dinoSpeech,
        pipeline: followUpPipeline,
        note: `Error: ${err?.message || err}`,
      });
      stage.setEmotion('sad', 5000);
      const errMsg = `Chat error: ${err.message || err}`;
      showModeAlert(errMsg, 6500);
      flashStatusMessage(errMsg, 5000);
    } finally {
      finishSpeakingTurn();
      if (rememberedNotice) flashStatusMessage(`🧠 ${rememberedNotice}`, 4500);
      const warmQueue = calloutWarmTarget
        ? [calloutWarmTarget, ...getAllPersonalityDinoCallouts(config)]
        : getAllPersonalityDinoCallouts(config);
      audio.warmOneFillerClip(warmQueue, config);
    }
    return;
  }

  const pipeline = audio.createSpeechPipeline(config, {
    onMouth: (level) => stage.setMouthOpen(level),
    onFirstPlay: () => setVisualState('speaking', `${config.name || 'Airi'} is replying...`),
    onFallbackNotice: (notice) => showModeAlert(notice, 6000),
  });

  if (config.fastFillerEnabled && !audio.isMuted()) {
    pipeline.tryEnqueueCachedFiller(preset.fillers);
  }

  try {
    const llmRes = await brain.askStream(clean, config, {
      weatherSummary,
      weatherSnapshot,
      bondSnapshot,
      onEmotion: (em) => {
        if (emotionApplied) return;
        emotionApplied = true;
        stage.setEmotion(em, 8000);
        if (em === 'happy' || em === 'surprised' || em === 'shy') {
          stage.triggerMotion(['TapBody', 'Tap', 'Flick']);
        }
      },
      onSentence: (sentence, em) => pipeline.enqueue(sentence, em),
      onFallbackNotice: (notice) => showModeAlert(notice, 6500),
    });
    const { emotion, newMemories } = llmRes;
    if (!emotionApplied) stage.setEmotion(emotion, 8000);

    if (config.autoRemember && Array.isArray(newMemories) && newMemories.length > 0) {
      const merged = sanitizeFixedMemories([...config.fixedMemories, ...newMemories]);
      if (merged.length > config.fixedMemories.length) {
        config = saveConfig({ ...config, fixedMemories: merged });
        rememberedNotice = `Saved memory: ${newMemories[0]}`;
      }
    }

    await pipeline.finish();
    recordDiagnosticTurn({
      scene: 'Voice Chat',
      userInput: clean,
      llmResult: llmRes,
      pipeline,
      emotion,
    });
    awardBondXp('chat', 3);
  } catch (err) {
    pipeline.abort();
    console.error('[App-EN] Reply error:', err);
    recordDiagnosticTurn({ scene: 'Voice Chat', userInput: clean, pipeline, note: `Error: ${err?.message || err}` });
    stage.setEmotion('sad', 5000);
    const errMsg = `Chat error: ${err.message || err}`;
    showModeAlert(errMsg, 6500);
    flashStatusMessage(errMsg, 5000);
  } finally {
    finishSpeakingTurn();
    if (rememberedNotice) flashStatusMessage(`🧠 ${rememberedNotice}`, 4500);
    if (config.fastFillerEnabled) audio.warmOneFillerClip(preset.fillers, config);
  }
}

async function enableHandsFree() {
  await audio.unlock();
  await requestScreenWakeLock();
  try {
    await listener.start(config);
    syncHandsFreeButton();
    return true;
  } catch (err) {
    syncHandsFreeButton();
    const errMsg = `Mic error: ${err.message || err}`;
    setVisualState('sleep', errMsg);
    showModeAlert(errMsg, 6500);
    revealTopBar();
    return false;
  }
}

function disableHandsFree() {
  listener.stop();
  syncHandsFreeButton();
  setVisualState('sleep', 'Listening paused · Tap Mic to resume');
}

function buildWakeGreeting(micReady) {
  const preset = getPersonalityPreset(config.personalityPreset);
  const master = config.masterName || 'Master';
  const name = config.name || 'Airi';
  const bday = isBirthdayToday(config.masterBirthday) ? 'Happy birthday! ' : '';
  return preset.wakeText({ master, name, bday, micReady });
}

document.addEventListener('pointerdown', (event) => {
  if (!wakeOverlay.hidden || settingsDialog.open) return;
  const target = event.target;
  if (topBar && topBar.contains(target)) { revealTopBar(); return; }
  if (config.waifuOnlyMode) {
    const w = window.innerWidth || 1024;
    const h = window.innerHeight || 600;
    if (event.clientY <= 80 || (w > h && (event.clientX <= w * 0.18 || event.clientX >= w * 0.82)) || (w <= h && event.clientY >= h - 76)) {
      revealTopBar();
    }
    return;
  }
  if (avatarPane && avatarPane.contains(target)) return;
  revealTopBar();
});

function consumePendingOverdueAlarm() {
  if (wakeAlarmNotice) { wakeAlarmNotice.hidden = true; wakeAlarmNotice.textContent = ''; }
  const due = pendingOverdueAlarm;
  pendingOverdueAlarm = null;
  return due;
}

btnStartHandsfree.addEventListener('click', async () => {
  wakeOverlay.hidden = true;
  scheduleTopBarHide();
  await audio.unlock();
  ambient.unlock();
  await requestScreenWakeLock();

  const perm = await listener.probeMicrophonePermission();
  if (!perm.ok && perm.reason) {
    showModeAlert(perm.reason, 6500);
    setVisualState('sleep', perm.reason);
    revealTopBar();
  }

  const overdue = consumePendingOverdueAlarm();
  if (overdue) await handleAlarmTriggered(overdue);
  else await speakDirect(buildWakeGreeting(perm.ok), 'happy', '', null, { cacheable: true });

  if (perm.ok) {
    const isNightNow = Boolean(config.nightDimEnabled) && isWithinNightWindow(new Date().getHours(), config.nightDimStart, config.nightDimEnd);
    if (isNightNow && config.nightMuteMic) manualNightMicOverride = true;
    await enableHandsFree();
  }
});

btnStartSilent.addEventListener('click', async () => {
  wakeOverlay.hidden = true;
  scheduleTopBarHide();
  await audio.unlock();
  ambient.unlock();
  await requestScreenWakeLock();
  const overdue = consumePendingOverdueAlarm();
  if (overdue) await handleAlarmTriggered(overdue);
  else setVisualState('sleep', 'Clock standby · Tap Mic anytime to talk');
});

btnWakeSettings.addEventListener('click', () => openSettingsModal());

btnHandsfree.addEventListener('click', async () => {
  wakeOverlay.hidden = true;
  ambient.unlock();
  const overdue = consumePendingOverdueAlarm();
  if (listener.isActive()) {
    micSuspendedForNight = false;
    manualNightMicOverride = false;
    disableHandsFree();
  } else {
    micSuspendedForNight = false;
    manualDeepSleepUntil = 0;
    const isNightNow = Boolean(config.nightDimEnabled) && isWithinNightWindow(new Date().getHours(), config.nightDimStart, config.nightDimEnd);
    if (isNightNow && config.nightMuteMic) manualNightMicOverride = true;
    syncNightMode(new Date());
    await enableHandsFree();
  }
  if (overdue) await handleAlarmTriggered(overdue);
});

btnMute.addEventListener('click', () => {
  const nextMuted = !audio.isMuted();
  audio.setMuted(nextMuted, (v) => stage.setMouthOpen(v));
  ambient.setMuted(nextMuted);
  if (nextMuted) { dinoStage.hideImmediate(); hideAlarmRingBanner(); }
  btnMute.setAttribute('aria-pressed', String(nextMuted));
  btnMute.querySelector('.btn-icon').textContent = nextMuted ? '🔇' : '🔊';
  btnMute.querySelector('.btn-label').textContent = nextMuted ? 'Muted' : 'Audio';
});

btnGreet.addEventListener('click', async () => {
  wakeOverlay.hidden = true;
  await audio.unlock();
  const preset = getPersonalityPreset(config.personalityPreset);
  const master = config.masterName || 'Master';
  const timePhrase = formatSpokenClockPhrase(new Date(), config.timeFormat);
  const w = weather.getSnapshot();
  const weatherTip =
    w && (w.isRain || (Number.isFinite(w.next3hRainProb) && w.next3hRainProb >= 50))
      ? `It looks rainy in ${w.city}, so remember an umbrella! `
      : '';
  const isBirthday = isBirthdayToday(config.masterBirthday);
  const text = preset.greetText({ master, timePhrase, weatherTip, isBirthday });
  const greetEmotion = config.personalityPreset === 'yandere' && !isBirthday ? 'shy' : 'happy';
  await speakDirect(text, greetEmotion);
});

btnFullscreen.addEventListener('click', async () => {
  try {
    if (!document.fullscreenElement) {
      await document.documentElement.requestFullscreen();
      await requestScreenWakeLock();
    } else {
      await document.exitFullscreen();
    }
  } catch {}
});

btnSettings.addEventListener('click', () => openSettingsModal());

// ==========================================================================
// Settings Modal
// ==========================================================================
const fieldIds = {
  name: 'cfg-name',
  personalityPreset: 'cfg-personality-preset',
  modelPreset: 'cfg-model-preset',
  customModelUrl: 'cfg-custom-model-url',
  theme: 'cfg-theme',
  layoutMode: 'cfg-layout-mode',
  waifuOnlyMode: 'cfg-waifu-only',
  timeFormat: 'cfg-time-format',
  lowPower: 'cfg-low-power',
  nightDimEnabled: 'cfg-night-dim-enabled',
  nightDimStart: 'cfg-night-dim-start',
  nightDimEnd: 'cfg-night-dim-end',
  autoSleepEnabled: 'cfg-auto-sleep',
  autoWakeEnabled: 'cfg-auto-wake',
  nightMuteMic: 'cfg-night-mute-mic',
  hourlyChimeEnabled: 'cfg-hourly-chime',
  proactiveEnabled: 'cfg-proactive',
  alarmSound: 'cfg-alarm-sound',
  alarmRingSec: 'cfg-alarm-ring-sec',
  timerUseAlarmSound: 'cfg-timer-use-alarm',
  alarmAudioRepo: 'cfg-alarm-audio-repo',
  ambientSound: 'cfg-ambient-sound',
  ambientVolume: 'cfg-ambient-volume',
  weatherEnabled: 'cfg-weather-enabled',
  weatherCity: 'cfg-weather-city',
  weatherLat: 'cfg-weather-lat',
  weatherLon: 'cfg-weather-lon',
  masterName: 'cfg-master-name',
  masterBirthday: 'cfg-master-birthday',
  masterBio: 'cfg-master-bio',
  autoRemember: 'cfg-auto-remember',
  contextTurns: 'cfg-context-turns',
  persistContext: 'cfg-persist-context',
  autoSummarize: 'cfg-auto-summarize',
  siliconflowRegion: 'cfg-siliconflow-region',
  llmProvider: 'cfg-llm-provider',
  llmModelPreset: 'cfg-llm-model-preset',
  llmModel: 'cfg-llm-model',
  llmKey: 'cfg-llm-key',
  persona: 'cfg-persona',
  audioKey: 'cfg-audio-key',
  ttsProvider: 'cfg-tts-provider',
  ttsVoice: 'cfg-tts-voice',
  ttsCustomVoice: 'cfg-tts-custom-voice',
  ttsSpeed: 'cfg-tts-speed',
  ttsPitch: 'cfg-tts-pitch',
  ttsEmotionPromptEnabled: 'cfg-tts-emotion-prompt',
  fastFillerEnabled: 'cfg-fast-filler',
  dinoRelayEnabled: 'cfg-dino-relay',
  dinoPopupEnabled: 'cfg-dino-popup',
  dinoVoiceUri: 'cfg-dino-voice',
  dinoSpeed: 'cfg-dino-speed',
  dinoPitch: 'cfg-dino-pitch',
  sttProvider: 'cfg-stt-provider',
  listenMode: 'cfg-listen-mode',
  hotStandbySec: 'cfg-hot-standby-sec',
  wakeWords: 'cfg-wake-words',
  vadThreshold: 'cfg-vad-threshold',
  vadSilenceSec: 'cfg-vad-silence',
};

const el = (id) => document.getElementById(id);

function populateLlmModelSelect(llmProvider, region, selectedModel) {
  const selectEl = el(fieldIds.llmModelPreset);
  const models = getLlmModelsForProvider(llmProvider, region);
  selectEl.textContent = '';
  for (const item of models) {
    const opt = document.createElement('option');
    opt.value = item.id;
    opt.textContent = item.label;
    selectEl.appendChild(opt);
  }
  const customOpt = document.createElement('option');
  customOpt.value = 'custom';
  customOpt.textContent = 'Custom model ID...';
  selectEl.appendChild(customOpt);

  const normalized = String(selectedModel || '').trim() || getDefaultLlmModel(llmProvider, region);
  selectEl.value = models.some((m) => m.id === normalized) ? normalized : 'custom';
  el(fieldIds.llmModel).value = normalized;
}

function renderFixedMemoryList() {
  fixedMemoryListEl.textContent = '';
  if (draftFixedMemories.length === 0) {
    const empty = document.createElement('span');
    empty.className = 'memory-empty';
    empty.textContent = 'No pinned memories yet. Add one below or say "Remember that..."';
    fixedMemoryListEl.appendChild(empty);
    return;
  }
  draftFixedMemories.forEach((text, index) => {
    const chip = document.createElement('span');
    chip.className = 'memory-item';
    const span = document.createElement('span');
    span.className = 'memory-item-text';
    span.textContent = text;
    span.title = text;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'memory-remove-btn';
    btn.setAttribute('aria-label', `Remove memory: ${text}`);
    btn.textContent = '×';
    btn.addEventListener('click', () => {
      draftFixedMemories.splice(index, 1);
      renderFixedMemoryList();
    });
    chip.appendChild(span);
    chip.appendChild(btn);
    fixedMemoryListEl.appendChild(chip);
  });
}

function addDraftMemory() {
  const val = newMemoryInput.value.replace(/\s+/g, ' ').trim().slice(0, 120);
  if (!val) return;
  if (draftFixedMemories.length >= MAX_FIXED_MEMORIES) { newMemoryInput.value = ''; return; }
  draftFixedMemories = sanitizeFixedMemories([...draftFixedMemories, val]);
  newMemoryInput.value = '';
  renderFixedMemoryList();
}

function syncBondDisplay() {
  const snap = bond.getSnapshot();
  if (bondLevelText) {
    const streak = snap.streakDays > 0 ? ` · ${snap.streakDays}-day streak` : '';
    bondLevelText.textContent = `💗 Bond Lv.${snap.level} · ${snap.title}${streak}`;
  }
  if (bondMetaText) {
    bondMetaText.textContent = snap.nextMinXp ? `${snap.xp} / ${snap.nextMinXp} pt` : `${snap.xp} pt (MAX)`;
  }
  if (bondBarFill) {
    const pct = snap.nextMinXp ? Math.min(100, Math.round((snap.xp / snap.nextMinXp) * 100)) : 100;
    bondBarFill.style.width = `${pct}%`;
  }
}

function syncChatLogDisplay() {
  if (!chatLogMeta) return;
  const st = chatLog.getStats();
  chatLogMeta.textContent =
    st.count > 0 ? `${st.count} / ${st.max} entries (latest: ${st.lastTime.slice(5, 16)})` : '0 entries logged';
  if (btnExportChatLog) btnExportChatLog.disabled = st.count === 0;
}

function syncContextStatusDisplay() {
  const snap = brain.getMemorySnapshot();
  contextMemoryMeta.textContent = `${snap.turnCount} turns remembered`;
  el('cfg-context-summary').value = snap.summary;
  syncBondDisplay();
  syncChatLogDisplay();
}

async function syncAlarmCacheMetaDisplay(selectedUrl = '') {
  if (!alarmCacheMeta) return;
  try {
    const stats = await alarmAudioStore.getCacheStats();
    const target = normalizeTrackUrl(selectedUrl || el(fieldIds.alarmSound)?.value || config.alarmSound);
    const isCustom = isCustomAlarmTrackUrl(target);
    if (btnCacheAlarm) btnCacheAlarm.disabled = !isCustom;
    if (isCustom) {
      const rec = await alarmAudioStore.getCachedRecord(target);
      const trackInfo = discoveredAlarmTracks.find((t) => t.url === target);
      if (rec && rec.blob) {
        const outdated = Boolean(trackInfo?.version && rec.version && trackInfo.version !== rec.version);
        const sz = formatTrackBytes(rec.size || rec.blob.size);
        alarmCacheMeta.textContent = outdated
          ? `Cached copy outdated (${sz}) · repo file updated, save or click Cache to refresh`
          : `✅ Cached offline (${sz} · rings even without Wi-Fi · ${stats.count} cached)`;
        return;
      }
      alarmCacheMeta.textContent =
        stats.count > 0
          ? `Selected track not cached yet (save or preview to cache · ${stats.count} cached)`
          : 'Selected track not cached yet (save, preview, or click Cache Selected Now)';
      return;
    }
    alarmCacheMeta.textContent =
      stats.count > 0
        ? `Using built-in chime (${stats.count} cached MP3s kept locally, ${formatTrackBytes(stats.totalBytes)})`
        : 'Using built-in chime (0 KB, no cache needed)';
  } catch {
    alarmCacheMeta.textContent = 'Local ringtone cache ready';
  }
}

function renderAlarmTrackSelectOptions(tracks, selectedUrl) {
  const selectEl = el(fieldIds.alarmSound);
  if (!selectEl) return;
  const target = normalizeTrackUrl(selectedUrl);
  selectEl.textContent = '';

  const list = Array.isArray(tracks) ? tracks : [];
  for (const t of list) {
    const opt = document.createElement('option');
    opt.value = t.url;
    const tags = [];
    if (t.url === './audio/angel_morning.mp3') tags.push('Default');
    const sizeText = formatTrackBytes(t.size);
    if (sizeText) tags.push(sizeText);
    if (t.cached) tags.push('Cached');
    else if (t.staleCache) tags.push('Update available');
    if (t.source === 'cache-only') tags.push('Cache only');
    opt.textContent = `🎵 ${t.name}${tags.length > 0 ? ` (${tags.join(' · ')})` : ''}`;
    selectEl.appendChild(opt);
  }

  if (isCustomAlarmTrackUrl(target) && !list.some((t) => t.url === target)) {
    const savedOpt = document.createElement('option');
    savedOpt.value = target;
    savedOpt.textContent = `🎵 ${extractTrackNameFromUrl(target)} (Saved)`;
    selectEl.appendChild(savedOpt);
  }

  const synthOpt = document.createElement('option');
  synthOpt.value = 'synth';
  synthOpt.textContent = '🔔 Built-in Chime (0 KB · 1.5s)';
  selectEl.appendChild(synthOpt);
  selectEl.value = target;
}

async function refreshAlarmTrackList({ selectedUrl = '', repoSlug = '', forceRefresh = false } = {}) {
  const target = normalizeTrackUrl(selectedUrl || el(fieldIds.alarmSound)?.value || config.alarmSound);
  if (alarmTrackHint && forceRefresh) alarmTrackHint.textContent = 'Scanning audio/ folder for tracks...';
  if (btnRefreshAlarmTracks) btnRefreshAlarmTracks.disabled = true;
  try {
    const result = await alarmAudioStore.discoverTracks({
      forceRefresh,
      repoSlug: repoSlug || el(fieldIds.alarmAudioRepo)?.value || config.alarmAudioRepo,
    });
    discoveredAlarmTracks = result.tracks;
    let resolvedTarget = target;
    const isAuthoritative = result.source === 'local' || result.source === 'github' || result.source === 'manifest';
    if (isAuthoritative && isCustomAlarmTrackUrl(target)) {
      const matched = result.tracks.find((t) => t.url === target);
      if (!matched) {
        const firstLive = result.tracks.find((t) => t.source !== 'cache-only');
        if (firstLive) resolvedTarget = firstLive.url;
      }
    }
    renderAlarmTrackSelectOptions(result.tracks, resolvedTarget);
    syncConditionalSettingsFields();

    if (alarmTrackHint) {
      const n = result.tracks.length;
      if (result.source === 'local') alarmTrackHint.textContent = `Auto-detected ${n} tracks from local audio/ folder`;
      else if (result.source === 'github') alarmTrackHint.textContent = `Auto-detected ${n} tracks from GitHub (${result.repo})`;
      else if (result.source === 'manifest') alarmTrackHint.textContent = `Detected ${n} tracks from audio/manifest.json`;
      else if (result.source === 'cached-list' || result.source === 'stale-list') {
        alarmTrackHint.textContent = `Loaded ${n} tracks${result.repo ? ` · ${result.repo}` : ''} (tap 🔄 Scan after uploading new MP3s)`;
      } else {
        alarmTrackHint.textContent = result.repo
          ? `No extra tracks found in ${result.repo}/audio; using default & cached tracks`
          : 'Using default & cached tracks (auto-scans GitHub repo audio/ on GitHub Pages)';
      }
    }
    await syncAlarmCacheMetaDisplay(el(fieldIds.alarmSound)?.value || resolvedTarget);
    return result;
  } finally {
    if (btnRefreshAlarmTracks) btnRefreshAlarmTracks.disabled = false;
  }
}

async function warmActiveAlarmCacheInBackground(cfg = config) {
  let target = normalizeTrackUrl(cfg?.alarmSound);
  if (!isCustomAlarmTrackUrl(target)) return;
  try {
    const discovery = await alarmAudioStore.discoverTracks({ forceRefresh: false, repoSlug: cfg?.alarmAudioRepo || '' });
    discoveredAlarmTracks = discovery.tracks;
    let matched = discovery.tracks.find((t) => t.url === target);
    if (!matched && discovery.tracks.length > 0) {
      const firstLive = discovery.tracks.find((t) => t.source !== 'cache-only') || discovery.tracks[0];
      if (firstLive && isCustomAlarmTrackUrl(firstLive.url)) {
        target = firstLive.url;
        matched = firstLive;
        config = saveConfig({ ...config, alarmSound: target });
      }
    }
    await alarmAudioStore.ensureCached(matched || target, { protectedUrls: [target] });
  } catch {}
}

async function syncTtsCacheDisplay() {
  if (!ttsCacheMeta) return;
  try {
    const stats = await audio.getCacheStats();
    ttsCacheMeta.textContent =
      stats.count > 0
        ? `Local voice cache: ${stats.count} clips (${formatBytesCompact(stats.totalBytes)} · instant replay)`
        : 'Local voice cache: 0 clips (tap interactions auto-cache permanently)';
  } catch {
    ttsCacheMeta.textContent = 'Local voice cache: 0 clips';
  }
}

function populateDinoVoiceSelect(selectedUri = '') {
  const selectEl = el(fieldIds.dinoVoiceUri);
  if (!selectEl) return;

  const voices = audio.getBrowserVoices();
  const enVoices = voices.filter((v) => v.isEnglish);
  const otherVoices = voices.filter((v) => !v.isEnglish);
  const target = String(selectedUri || '').trim();
  selectEl.textContent = '';

  const autoOpt = document.createElement('option');
  autoOpt.value = '';
  autoOpt.textContent = 'Auto Select (Recommended · Cute English Voice)';
  selectEl.appendChild(autoOpt);

  if (enVoices.length > 0) {
    const enGroup = document.createElement('optgroup');
    enGroup.label = `English Voices (${enVoices.length} · Recommended)`;
    for (const v of enVoices) {
      const opt = document.createElement('option');
      opt.value = v.uri;
      opt.textContent = v.label;
      enGroup.appendChild(opt);
    }
    selectEl.appendChild(enGroup);
  }

  if (otherVoices.length > 0) {
    const otherGroup = document.createElement('optgroup');
    otherGroup.label = `Other Browser Voices (${otherVoices.length})`;
    for (const v of otherVoices) {
      const opt = document.createElement('option');
      opt.value = v.uri;
      opt.textContent = v.label;
      otherGroup.appendChild(opt);
    }
    selectEl.appendChild(otherGroup);
  }

  if (target && !voices.some((v) => v.uri === target || v.name === target)) {
    const savedOpt = document.createElement('option');
    savedOpt.value = target;
    savedOpt.textContent = `${target} (Saved)`;
    selectEl.appendChild(savedOpt);
  }
  selectEl.value = target;

  if (dinoVoiceHint) {
    dinoVoiceHint.textContent =
      voices.length > 0
        ? `Detected ${enVoices.length} English voices (${voices.length} total browser voices)`
        : 'No browser voices detected yet; tap Refresh or check system TTS settings';
  }
}

function syncConditionalSettingsFields() {
  el('cfg-custom-model-wrap').hidden = el('cfg-model-preset').value !== 'custom';
  const nightDisabled = !el('cfg-night-dim-enabled').checked;
  el('cfg-night-start-wrap').hidden = nightDisabled;
  el('cfg-night-end-wrap').hidden = nightDisabled;
  el('cfg-auto-sleep-wrap').hidden = nightDisabled;
  el('cfg-auto-wake-wrap').hidden = nightDisabled;
  el('cfg-night-mute-mic-wrap').hidden = nightDisabled;

  const isCustomAlarm = isCustomAlarmTrackUrl(el('cfg-alarm-sound').value);
  el('cfg-alarm-ring-sec-wrap').hidden = !isCustomAlarm;
  el('cfg-timer-alarm-wrap').hidden = !isCustomAlarm;
  if (btnCacheAlarm) btnCacheAlarm.disabled = !isCustomAlarm;

  el('cfg-ambient-volume-wrap').hidden = el('cfg-ambient-sound').value === 'off';
  const weatherDisabled = !el('cfg-weather-enabled').checked;
  el('cfg-weather-city-wrap').hidden = weatherDisabled;
  el('cfg-weather-lat-wrap').hidden = weatherDisabled;
  el('cfg-weather-lon-wrap').hidden = weatherDisabled;

  el('cfg-llm-custom-model-wrap').hidden = el(fieldIds.llmModelPreset).value !== 'custom';

  const isBrowserTts = el(fieldIds.ttsProvider).value === 'browser';
  el('cfg-audio-key-wrap').hidden = isBrowserTts && el(fieldIds.sttProvider).value !== 'siliconflow';
  el('cfg-tts-voice-wrap').hidden = isBrowserTts;
  el('cfg-tts-custom-voice-wrap').hidden = isBrowserTts || el(fieldIds.ttsVoice).value !== 'custom';
  el('cfg-clone-wrap').hidden = isBrowserTts;
  el('cfg-tts-emotion-prompt-wrap').hidden = isBrowserTts;
  el('cfg-fast-filler-wrap').hidden = isBrowserTts;

  const sttProvider = el(fieldIds.sttProvider).value;
  const region = el(fieldIds.siliconflowRegion).value;
  const listenMode = el(fieldIds.listenMode).value;
  el('cfg-vad-threshold-wrap').hidden = !(sttProvider === 'siliconflow' && region === 'cn');
  el('cfg-vad-silence-wrap').hidden = false;
  el('cfg-hot-standby-wrap').hidden = listenMode !== 'wake_hot';
  el('cfg-wake-words-wrap').hidden = listenMode === 'free';
  el('stt-region-hint').hidden = !(sttProvider === 'siliconflow' && region !== 'cn');

  el('out-context-turns').textContent = String(el('cfg-context-turns').value);
  el('out-alarm-ring-sec').textContent = String(el('cfg-alarm-ring-sec').value);
  el('out-ambient-volume').textContent = String(Math.round((Number(el('cfg-ambient-volume').value) || 0.22) * 100));
  el('out-tts-speed').textContent = Number(el('cfg-tts-speed').value).toFixed(2);
  el('out-tts-pitch').textContent = Number(el('cfg-tts-pitch').value).toFixed(2);
  el('out-dino-speed').textContent = Number(el('cfg-dino-speed').value).toFixed(2);
  el('out-dino-pitch').textContent = Number(el('cfg-dino-pitch').value).toFixed(2);
  el('out-hot-standby').textContent = String(el('cfg-hot-standby-sec').value);
  el('out-vad-threshold').textContent = Number(el('cfg-vad-threshold').value).toFixed(3);
  el('out-vad-silence').textContent = Number(el('cfg-vad-silence').value).toFixed(1);
}

function populateSettingsForm(cfg) {
  el(fieldIds.name).value = cfg.name;
  el(fieldIds.personalityPreset).value = cfg.personalityPreset;
  el(fieldIds.modelPreset).value = cfg.modelPreset;
  el(fieldIds.customModelUrl).value = cfg.customModelUrl;
  el(fieldIds.theme).value = cfg.theme;
  el(fieldIds.layoutMode).value = cfg.layoutMode || 'auto';
  el(fieldIds.waifuOnlyMode).checked = Boolean(cfg.waifuOnlyMode);
  el(fieldIds.timeFormat).value = cfg.timeFormat;
  el(fieldIds.lowPower).checked = Boolean(cfg.lowPower);
  el(fieldIds.nightDimEnabled).checked = cfg.nightDimEnabled !== false;
  el(fieldIds.nightDimStart).value = String(cfg.nightDimStart);
  el(fieldIds.nightDimEnd).value = String(cfg.nightDimEnd);
  el(fieldIds.autoSleepEnabled).checked = cfg.autoSleepEnabled !== false;
  el(fieldIds.autoWakeEnabled).checked = cfg.autoWakeEnabled !== false;
  el(fieldIds.nightMuteMic).checked = cfg.nightMuteMic !== false;
  el(fieldIds.hourlyChimeEnabled).checked = cfg.hourlyChimeEnabled !== false;
  el(fieldIds.proactiveEnabled).checked = cfg.proactiveEnabled !== false;
  renderAlarmTrackSelectOptions(discoveredAlarmTracks, cfg.alarmSound);
  el(fieldIds.alarmRingSec).value = cfg.alarmRingSec ?? 10;
  el(fieldIds.timerUseAlarmSound).checked = Boolean(cfg.timerUseAlarmSound);
  el(fieldIds.alarmAudioRepo).value = cfg.alarmAudioRepo || '';
  el(fieldIds.ambientSound).value = cfg.ambientSound || 'off';
  el(fieldIds.ambientVolume).value = cfg.ambientVolume ?? 0.22;
  el(fieldIds.weatherEnabled).checked = cfg.weatherEnabled !== false;
  el(fieldIds.weatherCity).value = cfg.weatherCity;
  el(fieldIds.weatherLat).value = String(cfg.weatherLat);
  el(fieldIds.weatherLon).value = String(cfg.weatherLon);
  if (weatherLocateHint) weatherLocateHint.textContent = '';

  el(fieldIds.masterName).value = cfg.masterName;
  el(fieldIds.masterBirthday).value = cfg.masterBirthday;
  el(fieldIds.masterBio).value = cfg.masterBio;
  el(fieldIds.autoRemember).checked = cfg.autoRemember !== false;
  el(fieldIds.contextTurns).value = cfg.contextTurns;
  el(fieldIds.persistContext).checked = cfg.persistContext !== false;
  el(fieldIds.autoSummarize).checked = cfg.autoSummarize !== false;
  draftFixedMemories = [...(cfg.fixedMemories || [])];
  newMemoryInput.value = '';
  renderFixedMemoryList();

  el(fieldIds.llmProvider).value = cfg.llmProvider;
  el(fieldIds.siliconflowRegion).value = cfg.siliconflowRegion;
  populateLlmModelSelect(cfg.llmProvider, cfg.siliconflowRegion, cfg.llmModel);
  el(fieldIds.llmKey).value = cfg.llmKey;
  el(fieldIds.persona).value = cfg.persona;
  el(fieldIds.audioKey).value = cfg.audioKey || '';
  if (cloneStatusHint) cloneStatusHint.textContent = '';

  el(fieldIds.ttsProvider).value = cfg.ttsProvider;
  const voiceSelect = el(fieldIds.ttsVoice);
  const validVoice = Array.from(voiceSelect.options).some((opt) => opt.value === cfg.ttsVoice);
  if (validVoice) {
    voiceSelect.value = cfg.ttsVoice;
    el(fieldIds.ttsCustomVoice).value = cfg.ttsCustomVoice || '';
  } else if (cfg.ttsVoice) {
    voiceSelect.value = 'custom';
    el(fieldIds.ttsCustomVoice).value = cfg.ttsCustomVoice || cfg.ttsVoice;
  } else {
    voiceSelect.value = DEFAULT_CONFIG.ttsVoice;
    el(fieldIds.ttsCustomVoice).value = '';
  }
  el(fieldIds.ttsSpeed).value = cfg.ttsSpeed;
  el(fieldIds.ttsPitch).value = cfg.ttsPitch;
  el(fieldIds.ttsEmotionPromptEnabled).checked = cfg.ttsEmotionPromptEnabled !== false;
  el(fieldIds.fastFillerEnabled).checked = cfg.fastFillerEnabled !== false;
  el(fieldIds.dinoRelayEnabled).checked = cfg.dinoRelayEnabled !== false;
  el(fieldIds.dinoPopupEnabled).checked = cfg.dinoPopupEnabled !== false;
  populateDinoVoiceSelect(cfg.dinoVoiceUri || '');
  el(fieldIds.dinoSpeed).value = cfg.dinoSpeed ?? 1.12;
  el(fieldIds.dinoPitch).value = cfg.dinoPitch ?? 1.42;

  el(fieldIds.sttProvider).value = cfg.sttProvider;
  el(fieldIds.listenMode).value = cfg.listenMode || 'free';
  el(fieldIds.hotStandbySec).value = cfg.hotStandbySec || 25;
  el(fieldIds.wakeWords).value = cfg.wakeWords;
  el(fieldIds.vadThreshold).value = cfg.vadThreshold;
  el(fieldIds.vadSilenceSec).value = cfg.vadSilenceSec;

  syncContextStatusDisplay();
  syncTtsCacheDisplay();
  syncConditionalSettingsFields();
  refreshAlarmTrackList({ selectedUrl: cfg.alarmSound, repoSlug: cfg.alarmAudioRepo, forceRefresh: false });
}

function readSettingsForm() {
  const pendingMem = newMemoryInput.value.replace(/\s+/g, ' ').trim();
  const memories = pendingMem ? sanitizeFixedMemories([...draftFixedMemories, pendingMem]) : sanitizeFixedMemories(draftFixedMemories);
  const llmProvider = el(fieldIds.llmProvider).value;
  const siliconflowRegion = el(fieldIds.siliconflowRegion).value;
  const modelPreset = el(fieldIds.llmModelPreset).value;
  const llmModel =
    modelPreset === 'custom'
      ? el(fieldIds.llmModel).value.trim() || getDefaultLlmModel(llmProvider, siliconflowRegion)
      : modelPreset;

  return {
    name: el(fieldIds.name).value.trim() || DEFAULT_CONFIG.name,
    personalityPreset: el(fieldIds.personalityPreset).value,
    modelPreset: el(fieldIds.modelPreset).value,
    customModelUrl: el(fieldIds.customModelUrl).value.trim(),
    theme: el(fieldIds.theme).value,
    layoutMode: el(fieldIds.layoutMode).value,
    waifuOnlyMode: el(fieldIds.waifuOnlyMode).checked,
    timeFormat: el(fieldIds.timeFormat).value,
    lowPower: el(fieldIds.lowPower).checked,
    nightDimEnabled: el(fieldIds.nightDimEnabled).checked,
    nightDimStart: Number(el(fieldIds.nightDimStart).value),
    nightDimEnd: Number(el(fieldIds.nightDimEnd).value),
    autoSleepEnabled: el(fieldIds.autoSleepEnabled).checked,
    autoWakeEnabled: el(fieldIds.autoWakeEnabled).checked,
    nightMuteMic: el(fieldIds.nightMuteMic).checked,
    hourlyChimeEnabled: el(fieldIds.hourlyChimeEnabled).checked,
    proactiveEnabled: el(fieldIds.proactiveEnabled).checked,
    alarmSound: el(fieldIds.alarmSound).value,
    alarmRingSec: Number(el(fieldIds.alarmRingSec).value) || 10,
    timerUseAlarmSound: el(fieldIds.timerUseAlarmSound).checked,
    alarmAudioRepo: el(fieldIds.alarmAudioRepo).value.trim(),
    ambientSound: el(fieldIds.ambientSound).value,
    ambientVolume: Number(el(fieldIds.ambientVolume).value) || 0.22,
    weatherEnabled: el(fieldIds.weatherEnabled).checked,
    weatherCity: el(fieldIds.weatherCity).value.trim() || DEFAULT_CONFIG.weatherCity,
    weatherLat: el(fieldIds.weatherLat).value.trim(),
    weatherLon: el(fieldIds.weatherLon).value.trim(),
    masterName: el(fieldIds.masterName).value.trim() || DEFAULT_CONFIG.masterName,
    masterBirthday: el(fieldIds.masterBirthday).value.trim(),
    masterBio: el(fieldIds.masterBio).value.trim(),
    fixedMemories: memories,
    autoRemember: el(fieldIds.autoRemember).checked,
    contextTurns: Number(el(fieldIds.contextTurns).value) || DEFAULT_CONFIG.contextTurns,
    persistContext: el(fieldIds.persistContext).checked,
    autoSummarize: el(fieldIds.autoSummarize).checked,
    llmProvider,
    siliconflowRegion,
    llmModel,
    llmKey: el(fieldIds.llmKey).value.trim(),
    persona: el(fieldIds.persona).value.trim() || DEFAULT_CONFIG.persona,
    audioKey: el(fieldIds.audioKey).value.trim(),
    ttsProvider: el(fieldIds.ttsProvider).value,
    ttsVoice: el(fieldIds.ttsVoice).value,
    ttsCustomVoice: el(fieldIds.ttsCustomVoice).value.trim(),
    ttsSpeed: Number(el(fieldIds.ttsSpeed).value) || 1.0,
    ttsPitch: Number(el(fieldIds.ttsPitch).value) || 1.18,
    ttsEmotionPromptEnabled: el(fieldIds.ttsEmotionPromptEnabled).checked,
    fastFillerEnabled: el(fieldIds.fastFillerEnabled).checked,
    dinoRelayEnabled: el(fieldIds.dinoRelayEnabled).checked,
    dinoPopupEnabled: el(fieldIds.dinoPopupEnabled).checked,
    dinoVoiceUri: el(fieldIds.dinoVoiceUri).value.trim(),
    dinoSpeed: Number(el(fieldIds.dinoSpeed).value) || 1.12,
    dinoPitch: Number(el(fieldIds.dinoPitch).value) || 1.42,
    sttProvider: el(fieldIds.sttProvider).value,
    listenMode: el(fieldIds.listenMode).value,
    hotStandbySec: Number(el(fieldIds.hotStandbySec).value) || 25,
    wakeWords: el(fieldIds.wakeWords).value.trim(),
    vadThreshold: Number(el(fieldIds.vadThreshold).value) || 0.035,
    vadSilenceSec: Number(el(fieldIds.vadSilenceSec).value) || 1.1,
  };
}

function openSettingsModal({ preserveDraft = false } = {}) {
  if (topBarHideTimer) { clearTimeout(topBarHideTimer); topBarHideTimer = null; }
  topBar.classList.remove('is-hidden');
  if (!preserveDraft) populateSettingsForm(config);
  if (typeof settingsDialog.showModal === 'function') {
    if (!settingsDialog.open) settingsDialog.showModal();
  } else {
    settingsDialog.setAttribute('open', '');
  }
}

function closeSettingsModal(reason = 'cancel') {
  if (typeof settingsDialog.close === 'function') {
    if (settingsDialog.open) settingsDialog.close(reason);
  } else {
    settingsDialog.removeAttribute('open');
  }
}

el('cfg-personality-preset').addEventListener('change', () => {
  el('cfg-persona').value = getPersonalityPreset(el('cfg-personality-preset').value).persona;
});

el('cfg-llm-provider').addEventListener('change', () => {
  const provider = el(fieldIds.llmProvider).value;
  const region = el(fieldIds.siliconflowRegion).value;
  populateLlmModelSelect(provider, region, getDefaultLlmModel(provider, region));
  syncConditionalSettingsFields();
});

el('cfg-siliconflow-region').addEventListener('change', () => {
  const provider = el(fieldIds.llmProvider).value;
  const region = el(fieldIds.siliconflowRegion).value;
  if (provider === 'siliconflow') {
    const isCustom = el(fieldIds.llmModelPreset).value === 'custom';
    populateLlmModelSelect(provider, region, isCustom ? el(fieldIds.llmModel).value.trim() : getDefaultLlmModel(provider, region));
  }
  syncConditionalSettingsFields();
});

for (const id of [
  'cfg-model-preset', 'cfg-night-dim-enabled', 'cfg-alarm-sound', 'cfg-alarm-ring-sec',
  'cfg-ambient-sound', 'cfg-ambient-volume', 'cfg-weather-enabled', 'cfg-context-turns',
  'cfg-llm-model-preset', 'cfg-tts-provider', 'cfg-tts-voice', 'cfg-stt-provider',
  'cfg-listen-mode', 'cfg-hot-standby-sec', 'cfg-tts-speed', 'cfg-tts-pitch',
  'cfg-dino-speed', 'cfg-dino-pitch', 'cfg-vad-threshold', 'cfg-vad-silence',
]) {
  el(id).addEventListener('input', syncConditionalSettingsFields);
  el(id).addEventListener('change', syncConditionalSettingsFields);
}

el('cfg-alarm-sound').addEventListener('change', () => {
  syncConditionalSettingsFields();
  syncAlarmCacheMetaDisplay(el('cfg-alarm-sound').value);
});

btnLocateWeather.addEventListener('click', async () => {
  const query = el(fieldIds.weatherCity).value.trim();
  if (!query) { weatherLocateHint.textContent = 'Please enter a city name (e.g. Kuantan or Tokyo)'; return; }
  btnLocateWeather.disabled = true;
  weatherLocateHint.textContent = 'Searching coordinates...';
  try {
    const loc = await geocodeCity(query);
    el(fieldIds.weatherCity).value = loc.city;
    el(fieldIds.weatherLat).value = loc.lat.toFixed(4);
    el(fieldIds.weatherLon).value = loc.lon.toFixed(4);
    weatherLocateHint.textContent = `Located: ${loc.city}${loc.country ? ` (${loc.country})` : ''} · ${loc.lat.toFixed(4)}, ${loc.lon.toFixed(4)}`;
  } catch (err) {
    weatherLocateHint.textContent = `Lookup failed: ${err.message || err}`;
  } finally {
    btnLocateWeather.disabled = false;
  }
});

btnUploadClone.addEventListener('click', async () => {
  const draft = readSettingsForm();
  const file = cloneAudioFile.files?.[0];
  btnUploadClone.disabled = true;
  cloneStatusHint.textContent = 'Uploading reference audio to SiliconFlow...';
  try {
    const result = await uploadSiliconFlowVoice({ file, customName: cloneVoiceName.value, text: cloneAudioText.value, cfg: draft });
    el(fieldIds.ttsVoice).value = 'custom';
    el(fieldIds.ttsCustomVoice).value = result.uri;
    syncConditionalSettingsFields();
    cloneStatusHint.textContent = `Cloned! URI filled: ${result.uri.slice(0, 38)}...`;
  } catch (err) {
    cloneStatusHint.textContent = `${err.message || err}`;
  } finally {
    btnUploadClone.disabled = false;
  }
});

btnAddMemory.addEventListener('click', addDraftMemory);
newMemoryInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    event.preventDefault();
    if (event.isComposing || event.keyCode === 229) return;
    addDraftMemory();
  }
});

btnClearContext.addEventListener('click', () => {
  brain.clearContext();
  syncContextStatusDisplay();
});

if (btnExportChatLog) {
  btnExportChatLog.addEventListener('click', () => {
    const res = chatLog.exportCsvFile();
    flashStatusMessage(`📥 Exported ${res.count} log entries (${res.filename})`, 4200);
  });
}
if (btnClearChatLog) {
  btnClearChatLog.addEventListener('click', () => {
    chatLog.clear();
    syncChatLogDisplay();
  });
}

btnClearTtsCache.addEventListener('click', async () => {
  btnClearTtsCache.disabled = true;
  try { await audio.clearCache(); await syncTtsCacheDisplay(); }
  finally { btnClearTtsCache.disabled = false; }
});

btnCloseSettings.addEventListener('click', () => closeSettingsModal('cancel'));
btnCancelSettings.addEventListener('click', () => closeSettingsModal('cancel'));
btnResetSettings.addEventListener('click', () => populateSettingsForm(DEFAULT_CONFIG));

btnRefreshDinoVoices.addEventListener('click', () => {
  if ('speechSynthesis' in window) window.speechSynthesis.getVoices();
  populateDinoVoiceSelect(el(fieldIds.dinoVoiceUri).value);
});

audio.onVoicesChanged(() => {
  if (settingsDialog.open) populateDinoVoiceSelect(el(fieldIds.dinoVoiceUri).value);
});

let testingAlarm = false;
if (btnRefreshAlarmTracks) {
  btnRefreshAlarmTracks.addEventListener('click', async () => {
    await refreshAlarmTrackList({
      selectedUrl: el(fieldIds.alarmSound).value,
      repoSlug: el(fieldIds.alarmAudioRepo).value.trim(),
      forceRefresh: true,
    });
  });
}

if (btnCacheAlarm) {
  btnCacheAlarm.addEventListener('click', async () => {
    const selected = normalizeTrackUrl(el(fieldIds.alarmSound).value);
    if (!isCustomAlarmTrackUrl(selected)) return;
    btnCacheAlarm.disabled = true;
    const origText = btnCacheAlarm.textContent;
    btnCacheAlarm.textContent = '⏳ Caching...';
    try {
      const matched = discoveredAlarmTracks.find((t) => t.url === selected);
      const res = await alarmAudioStore.ensureCached(matched || selected, { force: true, protectedUrls: [selected] });
      if (res.ok) {
        if (alarmTrackHint) alarmTrackHint.textContent = `✅ Cached "${res.name || extractTrackNameFromUrl(selected)}" (${formatTrackBytes(res.size)})`;
        await refreshAlarmTrackList({ selectedUrl: selected, repoSlug: el(fieldIds.alarmAudioRepo).value.trim(), forceRefresh: false });
      } else if (alarmTrackHint) {
        alarmTrackHint.textContent = `⚠️ Cache failed: ${res.reason || 'Check file in audio/ folder'}`;
      }
    } finally {
      btnCacheAlarm.textContent = origText;
      btnCacheAlarm.disabled = !isCustomAlarmTrackUrl(el(fieldIds.alarmSound).value);
    }
  });
}

if (btnClearAlarmCache) {
  btnClearAlarmCache.addEventListener('click', async () => {
    btnClearAlarmCache.disabled = true;
    try {
      await alarmAudioStore.clearCache();
      await refreshAlarmTrackList({
        selectedUrl: el(fieldIds.alarmSound).value,
        repoSlug: el(fieldIds.alarmAudioRepo).value.trim(),
        forceRefresh: false,
      });
    } finally {
      btnClearAlarmCache.disabled = false;
    }
  });
}

if (btnTestAlarm) {
  btnTestAlarm.addEventListener('click', async () => {
    if (testingAlarm) { audio.stop((v) => stage.setMouthOpen(v)); return; }
    const draft = readSettingsForm();
    await audio.unlock();
    const wasActiveAndUnpaused = listener.isActive() && !listener.isPaused();
    if (wasActiveAndUnpaused) listener.setPaused(true);
    testingAlarm = true;
    btnTestAlarm.textContent = '⏹️ Stop';
    try {
      const res = await audio.playAlarmRingtone(draft, { ignoreMute: true });
      if (res?.source === 'synth-fallback') {
        showModeAlert(`Could not play ${extractTrackNameFromUrl(draft.alarmSound)}; fell back to chime`, 5500);
      } else if (isCustomAlarmTrackUrl(draft.alarmSound)) {
        const matched = discoveredAlarmTracks.find((t) => t.url === draft.alarmSound);
        await alarmAudioStore.ensureCached(matched || draft.alarmSound, { protectedUrls: [draft.alarmSound] });
        if (settingsDialog.open) await syncAlarmCacheMetaDisplay(draft.alarmSound);
      }
    } finally {
      testingAlarm = false;
      btnTestAlarm.textContent = '🔔 Preview';
      if (wasActiveAndUnpaused && !busy && !audio.isSpeaking()) listener.setPaused(false);
    }
  });
}

btnTestDino.addEventListener('click', async () => {
  const draft = readSettingsForm();
  await audio.unlock();
  const wasActiveAndUnpaused = listener.isActive() && !listener.isPaused();
  if (wasActiveAndUnpaused) listener.setPaused(true);
  btnTestDino.disabled = true;
  btnTestDino.textContent = '🦖 Testing...';
  try {
    await audio.speakDinoLocal(`Rawr! Reporting to ${draft.masterName || 'Master'}, I'm your instant Little Dino assistant! How do I sound?`, { cfg: draft, ignoreMute: true });
  } finally {
    btnTestDino.disabled = false;
    btnTestDino.textContent = '🦖 Test Dino Voice';
    if (wasActiveAndUnpaused && !busy) listener.setPaused(false);
  }
});

btnPreviewDino.addEventListener('click', async () => {
  const draft = readSettingsForm();
  await audio.unlock();
  const wasActiveAndUnpaused = listener.isActive() && !listener.isPaused();
  if (wasActiveAndUnpaused) listener.setPaused(true);
  const hadWakeOverlay = !wakeOverlay.hidden;
  if (hadWakeOverlay) wakeOverlay.hidden = true;
  closeSettingsModal('preview');
  await new Promise((r) => setTimeout(r, 150));
  try {
    await speakDinoWithStage(`Rawr! Reporting to ${draft.masterName || 'Master'}, Little Dino reporting for duty!`, {
      cfg: draft,
      badge: '🦖 Little Dino Preview',
      ignoreMute: true,
      forcePopup: true,
      minVisibleMs: 1900,
    });
    await new Promise((r) => setTimeout(r, 760));
  } finally {
    if (hadWakeOverlay) wakeOverlay.hidden = false;
    openSettingsModal({ preserveDraft: true });
    if (wasActiveAndUnpaused && !busy) listener.setPaused(false);
  }
});

btnTestTts.addEventListener('click', async () => {
  const draft = readSettingsForm();
  await audio.unlock();
  const wasActiveAndUnpaused = listener.isActive() && !listener.isPaused();
  if (wasActiveAndUnpaused) listener.setPaused(true);
  btnTestTts.disabled = true;
  btnTestTts.textContent = '🔊 Testing...';
  try {
    const sampleText =
      draft.personalityPreset === 'yandere'
        ? `${draft.masterName}, my eyes have been on you the whole time. Do you like how my voice sounds?`
        : draft.personalityPreset === 'tsundere'
          ? `Hmph, listen up ${draft.masterName}, it's not like I tuned my voice just for you... well, does it sound okay?`
          : draft.personalityPreset === 'gentle'
            ? `Hello ${draft.masterName}, I'm ${draft.name}. I'll softly keep you company right here on your desk.`
            : `Hey ${draft.masterName}! I'm ${draft.name}, and I'm super happy to be on your desk today! How do I sound?`;
    const sampleEmotion = draft.personalityPreset === 'yandere' ? 'jealous' : 'happy';
    await audio.speak(sampleText, draft, {
      emotion: sampleEmotion,
      onMouth: (v) => stage.setMouthOpen(v),
      onFallbackNotice: (notice) => showModeAlert(notice, 6000),
      ignoreMute: true,
      bypassCooldown: true,
    });
  } finally {
    stage.setMouthOpen(0);
    btnTestTts.disabled = false;
    btnTestTts.textContent = '🔊 Test Companion Voice';
    if (wasActiveAndUnpaused && !busy) listener.setPaused(false);
  }
});

settingsDialog.addEventListener('close', async () => {
  if (testingAlarm || audio.isAlarmPlaying()) audio.stop((v) => stage.setMouthOpen(v));
  const action = settingsDialog.returnValue;
  settingsDialog.returnValue = '';
  scheduleTopBarHide();
  if (action !== 'save') return;

  const prevModel = config.modelPreset;
  const prevCustomUrl = config.customModelUrl;
  const prevLowPower = config.lowPower;
  const prevSttMode = resolveSttMode(config);
  const prevCity = config.weatherCity;
  const prevLat = config.weatherLat;
  const prevLon = config.weatherLon;
  const wasListening = listener.isActive();

  config = saveConfig(readSettingsForm());

  const cityRenamedWithoutCoordChange =
    config.weatherEnabled &&
    config.weatherCity !== prevCity &&
    Math.abs(config.weatherLat - prevLat) < 0.0001 &&
    Math.abs(config.weatherLon - prevLon) < 0.0001;

  audio.resetCloudCooldown();
  brain.resetCloudCooldown();
  applyAppearance(config);
  if (config.ambientSound !== 'off' && wakeOverlay.hidden) ambient.unlock();
  weather.updateConfig(config);
  listener.updateConfig(config);
  brain.setSummary(el('cfg-context-summary').value, config);
  brain.syncPersistence(config);

  if (isCustomAlarmTrackUrl(config.alarmSound)) {
    const matched = discoveredAlarmTracks.find((t) => t.url === config.alarmSound);
    alarmAudioStore
      .ensureCached(matched || config.alarmSound, { protectedUrls: [config.alarmSound] })
      .then((res) => {
        if (res?.ok && !res.fromCache) {
          flashStatusMessage(`💾 Cached ringtone "${res.name || extractTrackNameFromUrl(config.alarmSound)}" offline`, 4200);
        }
      })
      .catch(() => {});
  }

  if (cityRenamedWithoutCoordChange) {
    geocodeCity(config.weatherCity)
      .then((loc) => {
        config = saveConfig({
          ...config,
          weatherCity: loc.city || config.weatherCity,
          weatherLat: Number(loc.lat.toFixed(4)),
          weatherLon: Number(loc.lon.toFixed(4)),
        });
        weather.updateConfig(config);
      })
      .catch(() => {
        showModeAlert(`Could not auto-locate "${config.weatherCity}"; click Locate City in Settings`, 5500);
      });
  }

  const thPct = Math.min(92, Math.max(8, Math.round(((Number(config.vadThreshold) || 0.035) / 0.14) * 100)));
  lastThresholdPct = thPct;
  micThresholdMark.style.left = `${thPct}%`;

  if (prevModel !== config.modelPreset || prevCustomUrl !== config.customModelUrl || prevLowPower !== config.lowPower) {
    await stage.loadModel({ modelPreset: config.modelPreset, customModelUrl: config.customModelUrl, lowPower: config.lowPower });
  }
  if (wasListening && prevSttMode !== resolveSttMode(config)) await enableHandsFree();
});

if (!('closedBy' in HTMLDialogElement.prototype)) {
  const isOutside = (e, dialog) => {
    const r = dialog.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  let pressedOutside = false;
  settingsDialog.addEventListener('pointerdown', (e) => { pressedOutside = isOutside(e, settingsDialog); });
  settingsDialog.addEventListener('pointerup', (e) => { if (pressedOutside && isOutside(e, settingsDialog)) closeSettingsModal('cancel'); });
}

function populateHourSelect(selectEl) {
  if (!selectEl || selectEl.options.length > 0) return;
  for (let h = 0; h < 24; h++) {
    const opt = document.createElement('option');
    opt.value = String(h);
    const h12 = h % 12 || 12;
    const ampm = h >= 12 ? 'pm' : 'am';
    opt.textContent = `${String(h).padStart(2, '0')}:00 (${h12}:00 ${ampm})`;
    selectEl.appendChild(opt);
  }
}

function registerOfflineServiceWorker() {
  if (!('serviceWorker' in navigator)) {
    if (pwaOfflineStatus) pwaOfflineStatus.textContent = '⚠️ Offline Service Worker unavailable in this browser';
    return;
  }
  const proto = window.location?.protocol || '';
  if (proto !== 'https:' && proto !== 'http:') {
    if (pwaOfflineStatus) pwaOfflineStatus.textContent = '💡 Serve over HTTPS or localhost to enable offline PWA caching';
    return;
  }
  // Standalone root Service Worker scoped to ./ (e.g. /AI-CLOCK-EN/ on GitHub Pages)
  navigator.serviceWorker
    .register('./sw.js', { scope: './' })
    .then(async (reg) => {
      if (pwaOfflineStatus) {
        pwaOfflineStatus.textContent = reg.active
          ? '✅ Offline PWA Ready (cold-starts offline with White Angel, clock & cached alarms)'
          : '⏳ Caching offline PWA assets in background...';
      }
      await navigator.serviceWorker.ready;
      if (pwaOfflineStatus) {
        pwaOfflineStatus.textContent = '✅ Offline PWA Ready (cold-starts offline with White Angel, clock & cached alarms)';
      }
    })
    .catch((err) => {
      console.warn('[PWA-EN] Service Worker registration failed:', err);
      if (pwaOfflineStatus) pwaOfflineStatus.textContent = '⚠️ Offline PWA registration skipped (requires HTTPS or localhost)';
    });
}

function boot() {
  const bootNow = new Date();
  lastChimedHourKey = makeHourKey(bootNow);
  if (bootNow.getMinutes() === 0) {
    if (bootNow.getHours() === config.nightDimStart) lastAutoSleepDateKey = makeDateKey(bootNow);
    if (bootNow.getHours() === config.nightDimEnd) lastAutoWakeDateKey = makeDateKey(bootNow);
  }
  populateHourSelect(el(fieldIds.nightDimStart));
  populateHourSelect(el(fieldIds.nightDimEnd));
  applyAppearance(config);
  syncHandsFreeButton();
  syncMetaRowVisibility();
  clock.start();
  timer.restore();
  alarm.restore(config.timeFormat);
  weather.start(config);
  if (weatherRowEl && typeof MutationObserver === 'function') {
    new MutationObserver(syncClockBottomRowVisibility).observe(weatherRowEl, { attributes: true, attributeFilter: ['hidden'] });
  }
  window.addEventListener('resize', () => syncLayoutMode(config));
  syncClockBottomRowVisibility();
  stage.loadModel({ modelPreset: config.modelPreset, customModelUrl: config.customModelUrl, lowPower: config.lowPower });

  const thPct = Math.min(92, Math.max(8, Math.round(((Number(config.vadThreshold) || 0.035) / 0.14) * 100)));
  lastThresholdPct = thPct;
  micThresholdMark.style.left = `${thPct}%`;

  warmActiveAlarmCacheInBackground(config);
  registerOfflineServiceWorker();
}

boot();
