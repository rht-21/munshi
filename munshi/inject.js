// Runs inside the Meet page (injected before any page script).
// 1. Collects every incoming WebRTC audio track (= the other participants' voices).
// 2. On __mr.start(): mixes them and records with MediaRecorder, sending chunks to Python.
// 3. Watches Meet's live captions to learn who is speaking (best effort).
(() => {
  if (window.__mr || window.top !== window) return;

  const tracks = new Set();
  const sources = new Map();
  let ctx = null, dest = null, rec = null, sendChain = Promise.resolve(), speakerTimer = null;

  function connect(track) {
    if (!ctx || sources.has(track.id) || track.readyState !== 'live') return;
    try {
      const src = ctx.createMediaStreamSource(new MediaStream([track]));
      src.connect(dest);
      sources.set(track.id, src);
      track.addEventListener('ended', () => { try { src.disconnect(); } catch {} sources.delete(track.id); });
    } catch (e) { console.warn('[munshi] connect failed', e); }
  }

  const Orig = window.RTCPeerConnection;
  if (Orig) {
    const Wrapped = function (...args) {
      const pc = new Orig(...args);
      pc.addEventListener('track', (e) => {
        if (e.track.kind !== 'audio') return;
        tracks.add(e.track);
        connect(e.track);
      });
      return pc;
    };
    Wrapped.prototype = Orig.prototype;
    Object.setPrototypeOf(Wrapped, Orig);
    window.RTCPeerConnection = Wrapped;
  }

  function toBase64(blob) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result).split(',', 2)[1] || '');
      r.onerror = () => reject(r.error);
      r.readAsDataURL(blob);
    });
  }

  // --- who is speaking (from Meet's captions panel) ---
  function currentSpeaker() {
    const region = document.querySelector('[role="region"][aria-label*="aption" i]');
    if (!region) return null;
    const imgs = region.querySelectorAll('img');
    if (!imgs.length) return null;
    let el = imgs[imgs.length - 1].parentElement;
    for (let i = 0; i < 4 && el && el !== region; i++) {
      const t = (el.innerText || '').trim();
      if (t) return { name: t.split('\n')[0].trim().slice(0, 80), len: t.length };
      el = el.parentElement;
    }
    return null;
  }

  function watchSpeakers() {
    let lastName = '', lastLen = 0, lastSent = 0;
    speakerTimer = setInterval(() => {
      const s = currentSpeaker();
      if (!s || !s.name) return;
      const now = Date.now();
      if (s.name !== lastName || (s.len !== lastLen && now - lastSent > 1000)) {
        lastName = s.name; lastLen = s.len; lastSent = now;
        window.__mrEvent(JSON.stringify({ type: 'speaker', name: s.name }));
      }
    }, 500);
  }

  window.__mr = {
    trackCount: () => [...tracks].filter((t) => t.readyState === 'live').length,

    async start() {
      if (rec) return true;
      ctx = new AudioContext();
      await ctx.resume().catch(() => {});
      dest = ctx.createMediaStreamDestination();
      // A silent source keeps the recording continuous even when nobody is talking.
      const silent = ctx.createConstantSource();
      const zero = ctx.createGain();
      zero.gain.value = 0;
      silent.connect(zero).connect(dest);
      silent.start();
      tracks.forEach(connect);

      const mime = ['audio/webm;codecs=opus', 'audio/webm'].find((m) => MediaRecorder.isTypeSupported(m));
      rec = new MediaRecorder(dest.stream, { mimeType: mime, audioBitsPerSecond: 96000 });
      rec.ondataavailable = (e) => {
        if (!e.data || !e.data.size) return;
        sendChain = sendChain.then(() => toBase64(e.data)).then((b64) => window.__mrChunk(b64)).catch(() => {});
      };
      rec.start(3000);
      watchSpeakers();
      return true;
    },

    async stop() {
      clearInterval(speakerTimer);
      if (!rec) return false;
      if (rec.state !== 'inactive') {
        await new Promise((resolve) => { rec.addEventListener('stop', resolve, { once: true }); rec.stop(); });
      }
      await sendChain;
      return true;
    },
  };
})();
