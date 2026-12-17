// Isolated English local diagnostic & conversation log with UTF-8 BOM CSV export

const CHAT_LOG_STORAGE_KEY = 'airi_desk_clock_en_chat_log_v1';
const MAX_LOG_ENTRIES = 300;

export const CSV_COLUMNS = [
  { key: 'time', label: 'Timestamp' },
  { key: 'scene', label: 'Scene' },
  { key: 'localClock', label: 'Local Clock' },
  { key: 'userInput', label: 'User Input' },
  { key: 'dinoSpeech', label: 'Little Dino' },
  { key: 'aiRaw', label: 'AI Raw Reply' },
  { key: 'aiSpoken', label: 'Spoken Text' },
  { key: 'ttsInput', label: 'TTS Sent Input' },
  { key: 'emotion', label: 'Emotion' },
  { key: 'ttsSource', label: 'TTS Source' },
  { key: 'model', label: 'Model' },
  { key: 'note', label: 'Note' },
];

function pad2(n) {
  return String(n).padStart(2, '0');
}

export function formatLogTimestamp(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

export function escapeCsvCell(value) {
  const str = String(value ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const safe = /^[=+\-@\t]/.test(str) ? `'${str}` : str;
  if (/[",\n]/.test(safe)) return `"${safe.replace(/"/g, '""')}"`;
  return safe;
}

export function buildChatLogCsv(entries = []) {
  const header = CSV_COLUMNS.map((c) => escapeCsvCell(c.label)).join(',');
  const rows = (Array.isArray(entries) ? entries : []).map((row) =>
    CSV_COLUMNS.map((c) => escapeCsvCell(row?.[c.key] ?? '')).join(',')
  );
  return `\uFEFF${[header, ...rows].join('\r\n')}\r\n`;
}

function clampField(value, maxLen = 600) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

export function createChatLogController() {
  let entries = [];

  function load() {
    try {
      const raw = localStorage.getItem(CHAT_LOG_STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.slice(-MAX_LOG_ENTRIES) : [];
    } catch {
      return [];
    }
  }

  function persist() {
    try {
      localStorage.setItem(CHAT_LOG_STORAGE_KEY, JSON.stringify(entries.slice(-MAX_LOG_ENTRIES)));
    } catch {
      try {
        entries = entries.slice(-Math.floor(MAX_LOG_ENTRIES / 2));
        localStorage.setItem(CHAT_LOG_STORAGE_KEY, JSON.stringify(entries));
      } catch {}
    }
  }

  entries = load();

  function add(entry = {}) {
    const now = new Date();
    const record = {
      time: entry.time || formatLogTimestamp(now),
      scene: clampField(entry.scene || 'Voice Chat', 40),
      localClock: clampField(entry.localClock || `${pad2(now.getHours())}:${pad2(now.getMinutes())}:${pad2(now.getSeconds())}`, 60),
      userInput: clampField(entry.userInput, 400),
      dinoSpeech: clampField(entry.dinoSpeech, 300),
      aiRaw: clampField(entry.aiRaw, 500),
      aiSpoken: clampField(entry.aiSpoken, 400),
      ttsInput: clampField(entry.ttsInput, 600),
      emotion: clampField(entry.emotion, 24),
      ttsSource: clampField(entry.ttsSource, 48),
      model: clampField(entry.model, 60),
      note: clampField(entry.note, 200),
    };
    entries.push(record);
    if (entries.length > MAX_LOG_ENTRIES) entries = entries.slice(-MAX_LOG_ENTRIES);
    persist();
    return record;
  }

  function exportCsvFile() {
    const csv = buildChatLogCsv(entries);
    const now = new Date();
    const filename = `airi-en-chat-log-${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}-${pad2(now.getHours())}${pad2(now.getMinutes())}.csv`;
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    try {
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.rel = 'noopener';
      document.body.appendChild(a);
      a.click();
      a.remove();
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 1500);
    }
    return { filename, count: entries.length };
  }

  return {
    add,
    getEntries: () => [...entries],
    getStats: () => ({
      count: entries.length,
      max: MAX_LOG_ENTRIES,
      lastTime: entries.length > 0 ? entries[entries.length - 1].time : '',
    }),
    clear: () => {
      entries = [];
      try { localStorage.removeItem(CHAT_LOG_STORAGE_KEY); } catch {}
    },
    exportCsvFile,
  };
}
