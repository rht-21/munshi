import { listBackups, getBackupFile, deleteBackup } from './backup-store.js';
import { ping, createRecording, MunshiUploader } from './munshi-client.js';

const rows = document.getElementById('rows');
const msg = document.getElementById('msg');

function show(text, cls = '') {
  msg.className = cls;
  msg.textContent = text;
}

async function upload(name, button) {
  button.disabled = true;
  try {
    const { settings } = await chrome.runtime.sendMessage({ target: 'background', type: 'get-state' });
    await ping(settings.munshiUrl);
    const file = await getBackupFile(name);
    const id = await createRecording(settings.munshiUrl, { title: name.replace(/\.webm$/, ''), url: '' });
    const up = new MunshiUploader({
      base: settings.munshiUrl,
      id,
      onProgress: ({ uploaded }) => { button.textContent = `${Math.round((uploaded / file.size) * 100)}%`; },
    });
    const STEP = 8 * 1024 * 1024;
    for (let i = 0; i < file.size; i += STEP) up.push(file.slice(i, i + STEP));
    await up.finish();
    show(`Sent "${name}" to Munshi. Notes will be ready in a few minutes (munshi show).`);
    button.textContent = 'Sent';
  } catch (e) {
    show(`Couldn't send: ${e.message || e}`, 'err');
    button.disabled = false;
    button.textContent = 'Send to Munshi';
  }
}

async function download(name) {
  const file = await getBackupFile(name);
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

async function render() {
  const items = await listBackups();
  rows.innerHTML = '';
  if (!items.length) {
    rows.innerHTML = '<tr><td colspan="4" class="muted">No local backups.</td></tr>';
    return;
  }
  for (const it of items) {
    const tr = document.createElement('tr');
    const mb = (it.size / (1024 * 1024)).toFixed(1);
    tr.innerHTML = `<td></td><td>${mb} MB</td><td>${new Date(it.lastModified).toLocaleString()}</td><td></td>`;
    tr.children[0].textContent = it.name;
    const actions = tr.children[3];

    const up = document.createElement('button');
    up.textContent = 'Send to Munshi';
    up.className = 'primary';
    up.onclick = () => upload(it.name, up);

    const dl = document.createElement('button');
    dl.textContent = 'Download';
    dl.onclick = () => download(it.name);

    const del = document.createElement('button');
    del.textContent = 'Delete';
    del.onclick = async () => {
      if (!confirm(`Delete local copy of "${it.name}"?`)) return;
      await deleteBackup(it.name);
      render();
    };

    actions.append(up, ' ', dl, ' ', del);
    rows.appendChild(tr);
  }
}

render().catch((e) => show(String(e), 'err'));
