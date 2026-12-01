// Offscreen document: captures the tab (+ mic), records with MediaRecorder,
// streams the bytes to Munshi on this computer and keeps a local safety copy.
import { MunshiUploader } from './munshi-client.js';
import { openBackup } from './backup-store.js';

const TIMESLICE_MS = 5000;

let session = null; // { recorder, streams, audioCtx, uploader, backup, ... }

function toBackground(msg) {
  return chrome.runtime.sendMessage({ target: 'background', ...msg });
}


function pickMimeType(hasVideo) {
  const candidates = hasVideo
    ? ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm']
    : ['audio/webm;codecs=opus', 'audio/webm'];
  return candidates.find((t) => MediaRecorder.isTypeSupported(t)) || '';
}

async function start(msg) {
  if (session) throw new Error('Already recording.');

  // 1. Capture the tab (meeting video + everyone else's audio).
  const constraints = {
    audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: msg.streamId } },
  };
  if (msg.video) {
    constraints.video = {
      mandatory: {
        chromeMediaSource: 'tab',
        chromeMediaSourceId: msg.streamId,
        maxWidth: msg.video.maxWidth,
        maxHeight: msg.video.maxHeight,
        maxFrameRate: msg.video.maxFrameRate,
      },
    };
  }
  const tabStream = await navigator.mediaDevices.getUserMedia(constraints);
  try {
    return await startWithStream(msg, tabStream);
  } catch (e) {
    tabStream.getTracks().forEach((t) => t.stop());
    throw e;
  }
}

async function startWithStream(msg, tabStream) {
  // 2. Your microphone (Meet's own mic stream isn't in the tab audio).
  let micStream = null;
  let warning = null;
  if (msg.includeMic) {
    try {
      micStream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
    } catch (e) {
      warning = 'Microphone not available — recording meeting audio only. Use "Grant microphone access" in the popup.';
    }
  }

  // 3. Mix audio. Tab capture mutes the tab for you, so route it back to the speakers.
  const audioCtx = new AudioContext();
  const fail = (e) => {
    micStream?.getTracks().forEach((t) => t.stop());
    audioCtx.close().catch(() => {});
    throw e;
  };
  const mixed = audioCtx.createMediaStreamDestination();
  if (tabStream.getAudioTracks().length) {
    const tabSrc = audioCtx.createMediaStreamSource(tabStream);
    tabSrc.connect(mixed);
    tabSrc.connect(audioCtx.destination); // keep hearing the meeting
  }
  if (micStream) {
    audioCtx.createMediaStreamSource(micStream).connect(mixed);
  }

  const outStream = new MediaStream([
    ...tabStream.getVideoTracks(),
    ...mixed.stream.getAudioTracks(),
  ]);

  const hasVideo = outStream.getVideoTracks().length > 0;
  const mimeType = pickMimeType(hasVideo);
  let recorder;
  try {
    recorder = new MediaRecorder(outStream, {
      mimeType,
      videoBitsPerSecond: msg.video?.videoBitsPerSecond,
      audioBitsPerSecond: 128_000,
    });
  } catch (e) {
    fail(e);
  }

  // 4. Stream to Munshi on this computer + keep a local safety copy.
  const uploader = new MunshiUploader({
    base: msg.munshiUrl,
    id: msg.recordingId,
    onProgress: ({ uploaded }) => toBackground({ type: 'progress', uploaded }).catch(() => {}),
  });
  let backup;
  try {
    backup = await openBackup(msg.fileName);
  } catch (e) {
    fail(e);
  }

  session = {
    recorder, uploader, backup, audioCtx,
    streams: [tabStream, micStream].filter(Boolean),
    keepLocalCopy: msg.keepLocalCopy,
    fileName: msg.fileName,
    bytes: 0,
    stopping: null,
  };

  recorder.ondataavailable = (e) => {
    if (!e.data || !e.data.size) return;
    session.bytes += e.data.size;
    session.backup.write(e.data).catch((err) => console.warn('Backup write failed', err));
    session.uploader.push(e.data);
  };

  // Tab closed / navigated away / capture revoked → finish automatically.
  for (const track of tabStream.getTracks()) {
    track.addEventListener('ended', () => {
      if (session && !session.stopping) {
        toBackground({ type: 'recording-ended' }).catch(() => {});
        stop();
      }
    });
  }

  recorder.start(TIMESLICE_MS);
  return { warning };
}

function stop() {
  if (!session) return Promise.resolve();
  if (session.stopping) return session.stopping;

  const s = session;
  s.stopping = (async () => {
    // Wait for the final dataavailable + stop events.
    await new Promise((resolve) => {
      if (s.recorder.state === 'inactive') return resolve();
      s.recorder.addEventListener('stop', resolve, { once: true });
      s.recorder.stop();
    });
    s.streams.forEach((st) => st.getTracks().forEach((t) => t.stop()));
    await s.audioCtx.close().catch(() => {});
    await s.backup.close().catch(() => {});

    if (s.bytes === 0) {
      await s.backup.remove();
      session = null;
      await toBackground({ type: 'upload-failed', error: 'Nothing was recorded.' });
      return;
    }

    try {
      await s.uploader.finish();
      if (!s.keepLocalCopy) await s.backup.remove();
      session = null;
      await toBackground({ type: 'upload-complete' });
    } catch (e) {
      session = null;
      await toBackground({
        type: 'upload-failed',
        error: String(e.message || e),
        localBackup: s.fileName,
      });
    }
  })();
  return s.stopping;
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.target !== 'offscreen') return false;
  if (msg.type === 'start') {
    start(msg)
      .then((r) => sendResponse({ ok: true, ...r }))
      .catch((e) => sendResponse({ ok: false, error: String(e.message || e) }));
    return true;
  }
  if (msg.type === 'stop') {
    stop();
    sendResponse({ ok: true });
    return false;
  }
  return false;
});
