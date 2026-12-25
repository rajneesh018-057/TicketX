# TicketX API (Express + Socket.IO on one port).
#
#   docker build -t ticketx-backend Backend
#   docker run --env-file Backend/.env -p 4000:4000 ticketx-backend
#
# Configuration comes from environment variables only (see .env.example);
# no .env file is copied into the image.
#
# Migrations: run them once per release before the new servers start,
#   docker run --rm --env-file Backend/.env ticketx-backend npx prisma migrate deploy
# or set RUN_MIGRATIONS=true to apply them as the server starts (scripts/start.js),
# for hosts with no release step, such as Render's free plan.

FROM node:24-slim AS base
# Prisma's migration engine needs OpenSSL, and TLS to Supabase needs CA certificates.
RUN apt-get update -y \
 && apt-get install -y --no-install-recommends openssl ca-certificates \
 && rm -rf /var/lib/apt/lists/*

FROM base AS deps
WORKDIR /app
# `npm ci` runs `prisma generate` (postinstall), which needs the schema and config.
COPY package.json package-lock.json prisma7.config.ts ./
COPY prisma ./prisma
# The Prisma CLI (a dev dependency) is kept: it runs the migrations.
RUN npm ci --no-audit --no-fund && npm cache clean --force

FROM base
WORKDIR /app
ENV NODE_ENV=production \
    PORT=4000
COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/generated ./generated
COPY package.json package-lock.json prisma7.config.ts server.js ./
COPY prisma ./prisma
COPY src ./src
COPY scripts ./scripts
COPY loadtest ./loadtest
USER node
EXPOSE 4000
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||4000)+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
# node runs as PID 1 and handles SIGTERM itself (server.js shuts down cleanly).
CMD ["node", "scripts/start.js"]
