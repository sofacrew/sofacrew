# Sofacrew image: Node.js + ffmpeg, running as an unprivileged user.
#
# Build:  docker build -t sofacrew .
# Run:    see compose.yaml (recommended), or
#         docker run -p 127.0.0.1:8080:8080 -e SOFACREW_HOST_PASSWORD=... \
#           -v /path/to/videos:/app/media:ro -v sofacrew-cache:/app/cache -v sofacrew-data:/app/data sofacrew
#
# Encoding uses the software encoder (libx264) by default, which works everywhere.
# Hardware encoders need the GPU to be passed to the container (see compose.yaml).
FROM node:26-bookworm-slim

# ffmpeg (with ffprobe) from Debian: libx264 for software encoding, VAAPI support for Intel
# and AMD GPUs on Linux. No other tool is needed.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Dependencies first, so that a code change does not reinstall them.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY server ./server
COPY client ./client
COPY tools ./tools
COPY config/config.example.json ./config/config.example.json

# The folders Sofacrew writes to, owned by the unprivileged "node" user.
RUN mkdir -p /app/media /app/cache /app/data /app/config /app/posters \
 && chown -R node:node /app/media /app/cache /app/data /app/config /app/posters
USER node

# Inside a container the server must listen on every interface to be reachable through the
# published port; the compose file publishes it on 127.0.0.1 only.
# SOFACREW_TRUST_PROXY is left at its default (loopback): if you put your own proxy in front,
# set it to the proxy's address or network, never wider (see server/trustProxy.js).
ENV NODE_ENV=production \
    SOFACREW_HOST=0.0.0.0 \
    SOFACREW_PORT=8080

EXPOSE 8080
VOLUME ["/app/cache", "/app/data", "/app/config"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.SOFACREW_PORT || 8080) + '/').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"

CMD ["node", "server/index.js"]
