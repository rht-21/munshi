document.getElementById('grant').addEventListener('click', async () => {
  const out = document.getElementById('result');
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach((t) => t.stop());
    out.className = '';
    out.textContent = '✅ Done. You can close this tab and start recording.';
  } catch (e) {
    out.className = 'err';
    out.textContent = `Microphone access was not granted (${e.name}). ` +
      'Click the icon on the right side of the address bar to change it, then try again.';
  }
});
