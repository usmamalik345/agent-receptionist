# Multi-tenant receptionist API (server/platform/main.ts). The web demo is static (Vite) and
# deploys separately (vercel.json). No secrets are baked into the image.
# NODE_ENV=production refuses to boot without CORS_ORIGINS, AUTH_SECRET (at least 32 characters),
# and DATABASE_URL or ALLOW_MEMORY_STORE=true. LLM_PROVIDER defaults to mock; a key is optional.
# Local Postgres + API: docker compose up --build (docker-compose.yml).
# Admin user: docker compose exec api npm run db:user -- ...
FROM node:24-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
# Playwright is a devDependency used by scripts/dental-ui-leak.mts. Its postinstall downloads
# browsers this API image never runs. Skip that download so the build stays an API image.
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
RUN npm ci --no-audit --no-fund

FROM node:24-slim
ENV NODE_ENV=production PORT=8787 LOG_LEVEL=info
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json tsconfig*.json ./
COPY server ./server
COPY src ./src
COPY config ./config
COPY scripts/db.mts ./scripts/db.mts
RUN mkdir -p /app/logs && chown node:node /app/logs
USER node
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8787)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node_modules/.bin/tsx", "server/platform/main.ts"]
