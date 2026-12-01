// Local safety copy of every recording, kept in the extension's private
// Origin Private File System (OPFS). If Munshi can't be reached, the file can be
// downloaded or re-uploaded from the "Local backups" page.

const DIR = 'recordings';

async function dir() {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(DIR, { create: true });
}

/** Opens a writable backup file. Returns { write(blob), close(), remove() }. */
export async function openBackup(fileName) {
  const d = await dir();
  const handle = await d.getFileHandle(fileName, { create: true });
  const writable = await handle.createWritable();
  let chain = Promise.resolve();
  let closed = false;
  return {
    write(blob) {
      chain = chain.then(() => writable.write(blob));
      return chain;
    },
    async close() {
      if (closed) return;
      closed = true;
      await chain;
      await writable.close();
    },
    async remove() {
      await this.close().catch(() => {});
      await d.removeEntry(fileName).catch(() => {});
    },
  };
}

export async function listBackups() {
  const d = await dir();
  const out = [];
  for await (const [name, handle] of d.entries()) {
    if (handle.kind !== 'file') continue;
    const file = await handle.getFile();
    out.push({ name, size: file.size, lastModified: file.lastModified });
  }
  return out.sort((a, b) => b.lastModified - a.lastModified);
}

export async function getBackupFile(name) {
  const d = await dir();
  const handle = await d.getFileHandle(name);
  return handle.getFile();
}

export async function deleteBackup(name) {
  const d = await dir();
  await d.removeEntry(name);
}
