# Leodis: Outbreak game server.
# Installs the pinned production dependency (ioredis), then copies the server and browser client.
FROM node:20-alpine

ENV NODE_ENV=production \
    PORT=8080 \
    DATA_DIR=/data

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY src ./src
COPY public ./public

# Run as an unprivileged user with a writable data directory for the state snapshot.
RUN addgroup -S leodis && adduser -S leodis -G leodis \
    && mkdir -p /data && chown -R leodis:leodis /data /app

USER leodis

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "src/index.js"]
