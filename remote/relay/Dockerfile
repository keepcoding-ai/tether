# Public relay of the remote wire. The build context is the REPOSITORY ROOT (the relay imports `src/remote/`):
#   docker build -f remote/relay/Dockerfile -t tether-relay:<git-sha> .
# What goes in is decided by remote/relay/Dockerfile.dockerignore (deny by default).

# --- deps: the only place with npm; the final image never sees it run -----------------------------------------------
FROM node:24-alpine AS deps
WORKDIR /app/remote/relay
COPY remote/relay/package.json remote/relay/package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force

# --- runtime ---------------------------------------------------------------------------------------------------------
FROM node:24-alpine
ENV NODE_ENV=production \
    RELAY_HOST=0.0.0.0 \
    RELAY_PORT=8787
WORKDIR /app
# Node 24 runs the .ts files as they are; they must not live under node_modules (type stripping is off there).
COPY src/remote ./src/remote
COPY remote/relay/package.json ./remote/relay/package.json
COPY remote/relay/src ./remote/relay/src
COPY --from=deps /app/remote/relay/node_modules ./remote/relay/node_modules

# The relay keeps everything in memory and writes nothing: `docker run --read-only` works. Files the operator mounts
# (RELAY_BANS, RELAY_DENY_PREFIXES) are only read.
USER node
EXPOSE 8787

# /healthz answers 200 "ok" on the relay itself. The address is the loopback of the container, which RELAY_HOST
# (0.0.0.0) always covers.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.RELAY_PORT||8787)+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]

# Exec form: node is PID 1 and receives SIGTERM, which closes every socket and exits 0.
CMD ["node", "remote/relay/src/main.ts", "serve"]
