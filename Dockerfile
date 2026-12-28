# Stage 1: Build React frontend
FROM node:22-alpine AS frontend-builder
WORKDIR /app/frontend
COPY frontend/package*.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

# Stage 2: Production Node.js API server
FROM node:22-alpine AS runtime
WORKDIR /app

# Install mysqldump-compatible client for tenant backups
RUN apk add --no-cache mariadb-client curl

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000

COPY package*.json ./
RUN npm ci --omit=dev

COPY src/ ./src/
COPY --from=frontend-builder /app/frontend-dist ./frontend-dist/

# Create runtime data directories owned by non-root node user
RUN mkdir -p /var/lib/security-agency/private-uploads \
             /var/lib/security-agency/public-assets \
             /var/lib/security-agency/backups \
             /app/logs \
    && chown -R node:node /var/lib/security-agency /app/logs /app

USER node
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD curl -fsS http://127.0.0.1:3000/health || exit 1

CMD ["node", "src/index.js"]
