#!/usr/bin/env bash
# Starts the virtual screen, audio sink and browser view, then Munshi itself.
set -euo pipefail

: "${DASHBOARD_PASSWORD:?DASHBOARD_PASSWORD must be set in .env}"

mkdir -p "$HOME" "$XDG_RUNTIME_DIR"
chmod 700 "$XDG_RUNTIME_DIR"

# Large enough for any recording size config.yaml allows (max 1920x1080).
Xvfb "$DISPLAY" -screen 0 1920x1080x24 -nolisten tcp &

pulseaudio -D --exit-idle-time=-1 --disallow-exit
pactl load-module module-null-sink sink_name=munshi sink_properties=device.description=munshi >/dev/null
pactl set-default-sink munshi

# The VNC password is the dashboard password (VNC only uses its first 8 characters).
x11vnc -display "$DISPLAY" -forever -shared -localhost -rfbport 5900 -passwd "$DASHBOARD_PASSWORD" -quiet &
websockify --web /usr/share/novnc 6080 localhost:5900 >/dev/null 2>&1 &

exec node src/main.ts
