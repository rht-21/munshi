FROM node:24-bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    NODE_ENV=production

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      xvfb pulseaudio pulseaudio-utils ffmpeg x11vnc novnc websockify rclone \
      ca-certificates fonts-noto-color-emoji fonts-noto-cjk \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev \
 && npx playwright install --with-deps chromium \
 && npm install -g @anthropic-ai/claude-code @google/gemini-cli \
 && npm cache clean --force \
 && rm -rf /var/lib/apt/lists/*

COPY src ./src
COPY docker/entrypoint.sh ./docker/entrypoint.sh

ENV HOME=/data/home \
    XDG_RUNTIME_DIR=/tmp/runtime-node \
    DISPLAY=:99 \
    TZ=UTC

USER node
EXPOSE 8080 6080
ENTRYPOINT ["/app/docker/entrypoint.sh"]
