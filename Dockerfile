# syntax=docker/dockerfile:1.7
# Portable multi-stage production image for DORMEX
# Supports API server (default), continuous background worker, cron tick, and controlled migrations.

FROM node:22-alpine AS builder
WORKDIR /app

# Install full dependencies (dev + prod) for deterministic Vite + esbuild compilation
COPY package.json package-lock.json* ./
RUN npm ci --no-audit --no-fund

# Copy source and build frontend (dist/) + server/worker/cron/migrate bundles (dist-server/)
COPY . .
ARG VITE_API_BASE_URL=""
ENV VITE_API_BASE_URL=${VITE_API_BASE_URL}
RUN npm run build

# Prune devDependencies so production runtime layer stays minimal and excludes Vite dev server
RUN npm prune --omit=dev --no-audit --no-fund

FROM node:22-alpine AS runtime
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3000

# Copy pruned production dependencies and compiled artifacts only
COPY --from=builder --chown=node:node /app/package.json ./package.json
COPY --from=builder --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/dist ./dist
COPY --from=builder --chown=node:node /app/dist-server ./dist-server

# Run as unprivileged user
USER node

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/healthz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

# Override CMD per service role:
#   API Server:        ["node", "dist-server/server.mjs"]
#   Background Worker: ["node", "dist-server/worker.mjs"]
#   Scheduled Tick:    ["node", "dist-server/cron.mjs"]
#   DB Migrations:     ["node", "dist-server/migrate.mjs", "up"]
CMD ["node", "dist-server/server.mjs"]
