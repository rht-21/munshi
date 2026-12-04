#!/usr/bin/env bash
# Starts the virtual screen, audio sink and browser view, then Munshi itself.
set -euo pipefail

: "${DASHBOARD_PASSWORD:?DASHBOARD_PASSWORD must be set in .env}"

# /tmp and /data survive restarts: clear locks left by the previous run, or Xvfb,
# PulseAudio and Chromium all refuse to start.
rm -f /tmp/.X99-lock /tmp/.X11-unix/X99
rm -rf "$XDG_RUNTIME_DIR/pulse"
rm -f /data/chrome-profile/SingletonLock /data/chrome-profile/SingletonSocket /data/chrome-profile/SingletonCookie

mkdir -p "$HOME" "$XDG_RUNTIME_DIR"
chmod 700 "$XDG_RUNTIME_DIR"

# Large enough for any recording size config.yaml allows (max 1920x1080); recorder.ts captures all of it.
Xvfb "$DISPLAY" -screen 0 1920x1080x24 -nolisten tcp &
xvfb_pid=$!
for _ in $(seq 50); do
  [ -S /tmp/.X11-unix/X99 ] && break
  kill -0 "$xvfb_pid" 2>/dev/null || { echo "Xvfb failed to start" >&2; exit 1; }
  sleep 0.1
done
[ -S /tmp/.X11-unix/X99 ] || { echo "Xvfb did not create its socket" >&2; exit 1; }

pulseaudio -D --exit-idle-time=-1 --disallow-exit
pactl load-module module-null-sink sink_name=munshi sink_properties=device.description=munshi >/dev/null
pactl set-default-sink munshi

# The VNC password is the dashboard password (VNC only uses its first 8 characters).
x11vnc -display "$DISPLAY" -forever -shared -localhost -rfbport 5900 -passwd "$DASHBOARD_PASSWORD" -quiet &
websockify --web /usr/share/novnc 6080 localhost:5900 >/dev/null 2>&1 &

exec node src/main.ts
