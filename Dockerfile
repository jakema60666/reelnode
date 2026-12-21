FROM node:22-slim

RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg ca-certificates curl fonts-noto-cjk fontconfig \
  && fc-cache -fv && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json ./
RUN mkdir -p /data/projects && chown -R node:node /app /data

COPY . .
RUN chown -R node:node /app

USER node
ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=8787
ENV DATA_DIR=/data

VOLUME ["/data"]
EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD curl -fsS http://127.0.0.1:${PORT}/api/health || exit 1

CMD ["node", "server/index.mjs"]
