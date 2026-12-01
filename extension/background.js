// Service worker: owns state and the offscreen recorder document.
import { ping, createRecording } from './munshi-client.js';

const DEFAULT_SETTINGS = {
  includeMic: true,
  quality: '720p', // '720p' | '1080p' | 'audio'
  munshiUrl: 'http://127.0.0.1:8765',
  keepLocalCopy: false,
};

const QUALITY = {
  '720p': { maxWidth: 1280, maxHeight: 720, maxFrameRate: 15, videoBitsPerSecond: 1_000_000 },
  '1080p': { maxWidth: 1920, maxHeight: 1080, maxFrameRate: 30, videoBitsPerSecond: 2_500_000 },
  audio: null,
};

const IDLE = { status: 'idle' }; // idle | starting | recording | finishing | error

async function getState() {
  const { state } = await chrome.storage.session.get('state');
  return state || IDLE;
}

async function setState(patch, replace = false) {
  const next = replace ? patch : { ...(await getState()), ...patch };
  await chrome.storage.session.set({ state: next });
  const map = { recording: ['REC', '#d93025'], starting: ['…', '#5f6368'], finishing: ['UP', '#1a73e8'], error: ['!', '#d93025'] };
  const [text, color] = map[next.status] || ['', '#5f6368'];
  await chrome.action.setBadgeText({ text });
  await chrome.action.setBadgeBackgroundColor({ color });
  return next;
}

export async function getSettings() {
  const { settings } = await chrome.storage.local.get('settings');
  const s = { ...DEFAULT_SETTINGS, ...(settings || {}) };
  s.munshiUrl = s.munshiUrl.replace(/\/+$/, '');
  return s;
}

async function ensureOffscreen() {
  const contexts = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
  if (contexts.length) return;
  await chrome.offscreen.createDocument({
    url: 'offscreen.html',
    reasons: ['USER_MEDIA'],
    justification: 'Record the meeting tab and microphone with MediaRecorder.',
  });
}

async function closeOffscreen() {
  const contexts = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
  if (contexts.length) await chrome.offscreen.closeDocument();
}

function meetingCode(url) {
  const m = /meet\.google\.com\/([a-z]{3}-[a-z]{4}-[a-z]{3})/i.exec(url || '');
  return m ? m[1] : null;
}

function fileStamp(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}.${p(d.getMinutes())}`;
}

async function startRecording(tabId) {
  const current = await getState();
  if (['starting', 'recording', 'finishing'].includes(current.status)) throw new Error('A recording is already in progress.');
  const tab = await chrome.tabs.get(tabId);
  const settings = await getSettings();
  await setState({ status: 'starting', tabId }, true);
  try {
    await ping(settings.munshiUrl);
    const code = meetingCode(tab.url);
    const title = code ? `Meet ${code}` : (tab.title || 'Recording').replace(/^Meet\s*[-–]\s*/, '').slice(0, 60);
    const recordingId = await createRecording(settings.munshiUrl, { title, url: tab.url });

    await ensureOffscreen();
    const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId }); // must be used within seconds
    const startedAt = new Date();
    const res = await chrome.runtime.sendMessage({
      target: 'offscreen',
      type: 'start',
      streamId,
      includeMic: settings.includeMic,
      video: QUALITY[settings.quality] ?? QUALITY['720p'],
      keepLocalCopy: settings.keepLocalCopy,
      fileName: `${title} ${fileStamp(startedAt)}.webm`.replace(/[\\/:*?"<>|]/g, '-'),
      munshiUrl: settings.munshiUrl,
      recordingId,
    });
    if (!res?.ok) throw new Error(res?.error || 'Recorder failed to start.');
    await setState({ status: 'recording', tabId, title, startedAt: startedAt.toISOString(), warning: res.warning || null, uploaded: 0 });
  } catch (e) {
    await setState({ status: 'error', error: String(e.message || e) }, true);
    await closeOffscreen().catch(() => {});
    throw e;
  }
}

async function stopRecording() {
  const state = await getState();
  if (state.status !== 'recording') return;
  await setState({ status: 'finishing' });
  await chrome.runtime.sendMessage({ target: 'offscreen', type: 'stop' });
}

async function toggle(tabId) {
  const state = await getState();
  if (state.status === 'recording') return stopRecording();
  return startRecording(tabId);
}

function notify(title, message) {
  chrome.notifications.create('', { type: 'basic', iconUrl: 'icons/icon128.png', title, message });
}

chrome.commands.onCommand.addListener(async (command, tab) => {
  if (command !== 'toggle-recording') return;
  const tabId = tab?.id ?? (await chrome.tabs.query({ active: true, currentWindow: true }))[0]?.id;
  if (tabId != null) toggle(tabId).catch((e) => notify('Munshi', String(e.message || e)));
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.target !== 'background') return false;
  (async () => {
    switch (msg.type) {
      case 'get-state':
        return { state: await getState(), settings: await getSettings() };
      case 'save-settings': {
        const settings = { ...(await getSettings()), ...msg.settings };
        await chrome.storage.local.set({ settings });
        return { settings };
      }
      case 'start':
        await startRecording(msg.tabId);
        return { state: await getState() };
      case 'stop':
        await stopRecording();
        return { state: await getState() };
      case 'reset':
        await setState(IDLE, true);
        return { state: IDLE };
      case 'progress':
        await setState({ uploaded: msg.uploaded });
        return {};
      case 'recording-ended': {
        const s = await getState();
        if (s.status === 'recording') await setState({ status: 'finishing' });
        return {};
      }
      case 'upload-complete':
        await setState(IDLE, true);
        notify('Saved to Munshi', 'Your notes will be ready in a few minutes. See them with:  munshi show');
        await closeOffscreen();
        return {};
      case 'upload-failed':
        await setState({ status: 'error', error: msg.error, localBackup: msg.localBackup || null }, true);
        notify('Couldn\'t save to Munshi', msg.localBackup
          ? 'A copy was kept in the extension. Start Munshi, then open the extension → Local backups → Send to Munshi.'
          : msg.error);
        await closeOffscreen();
        return {};
      default:
        throw new Error(`Unknown message: ${msg.type}`);
    }
  })()
    .then((r) => sendResponse({ ok: true, ...r }))
    .catch((e) => sendResponse({ ok: false, error: String(e.message || e) }));
  return true;
});
