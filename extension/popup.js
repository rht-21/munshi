const $ = (id) => document.getElementById(id);

function send(msg) {
  return chrome.runtime.sendMessage({ target: 'background', ...msg });
}

function fmtBytes(n) {
  if (!n) return '0 MB';
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function fmtDuration(iso) {
  const s = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  const p = (n) => String(n).padStart(2, '0');
  return `${p(Math.floor(s / 3600))}:${p(Math.floor((s % 3600) / 60))}:${p(s % 60)}`;
}

let activeTab = null;

async function refresh() {
  const res = await send({ type: 'get-state' });
  if (!res?.ok) return;
  const { state } = res;
  const btn = $('toggle');
  const warning = $('warning');
  warning.hidden = true;
  warning.className = 'warn';
  btn.classList.remove('rec');
  $('settings').style.opacity = state.status === 'idle' || state.status === 'error' ? 1 : 0.5;

  switch (state.status) {
    case 'idle':
      $('status').textContent = activeTab && /meet\.google\.com\//.test(activeTab.url || '')
        ? 'Ready to record this meeting.'
        : 'Not a Google Meet tab — it will record whatever this tab shows.';
      btn.textContent = 'Start recording';
      btn.disabled = false;
      break;
    case 'starting':
      $('status').textContent = 'Starting…';
      btn.textContent = 'Starting…';
      btn.disabled = true;
      break;
    case 'recording':
      $('status').textContent = `● Recording ${fmtDuration(state.startedAt)} — ${fmtBytes(state.uploaded)} sent to Munshi`;
      btn.textContent = 'Stop & save';
      btn.classList.add('rec');
      btn.disabled = false;
      if (state.warning) { warning.textContent = state.warning; warning.hidden = false; }
      break;
    case 'finishing':
      $('status').textContent = `Finishing… ${fmtBytes(state.uploaded)} sent to Munshi`;
      btn.textContent = 'Saving…';
      btn.disabled = true;
      break;
    case 'error':
      $('status').textContent = 'Last recording had a problem.';
      warning.className = 'err';
      warning.textContent = state.error + (state.localBackup ? ' A local copy is in Local backups.' : '');
      warning.hidden = false;
      btn.textContent = 'Start recording';
      btn.disabled = false;
      break;
  }
}

async function loadSettings() {
  const { settings } = await send({ type: 'get-state' });
  $('includeMic').checked = settings.includeMic;
  $('quality').value = settings.quality;
  $('munshiUrl').value = settings.munshiUrl;
  $('keepLocalCopy').checked = settings.keepLocalCopy;
}

async function saveSettings() {
  await send({
    type: 'save-settings',
    settings: {
      includeMic: $('includeMic').checked,
      quality: $('quality').value,
      munshiUrl: $('munshiUrl').value.trim() || 'http://127.0.0.1:8765',
      keepLocalCopy: $('keepLocalCopy').checked,
    },
  });
  await checkMicPermission();
}

async function checkMicPermission() {
  let granted = false;
  try {
    const p = await navigator.permissions.query({ name: 'microphone' });
    granted = p.state === 'granted';
  } catch { /* ignore */ }
  $('grantMic').hidden = granted || !$('includeMic').checked;
}

$('toggle').addEventListener('click', async () => {
  const { state } = await send({ type: 'get-state' });
  $('toggle').disabled = true;
  if (state.status === 'error') await send({ type: 'reset' });
  const res = state.status === 'recording'
    ? await send({ type: 'stop' })
    : await send({ type: 'start', tabId: activeTab.id });
  if (!res?.ok) {
    $('warning').className = 'err';
    $('warning').textContent = res?.error || 'Something went wrong.';
    $('warning').hidden = false;
  }
  refresh();
});

for (const id of ['includeMic', 'quality', 'munshiUrl', 'keepLocalCopy']) {
  $(id).addEventListener('change', saveSettings);
}

$('grantMic').addEventListener('click', (e) => {
  e.preventDefault();
  chrome.tabs.create({ url: chrome.runtime.getURL('permission.html') });
});

$('backups').addEventListener('click', (e) => {
  e.preventDefault();
  chrome.tabs.create({ url: chrome.runtime.getURL('backups.html') });
});

(async () => {
  [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  await loadSettings();
  await checkMicPermission();
  await refresh();
  setInterval(refresh, 1000);
})();
