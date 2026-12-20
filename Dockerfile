# syntax=docker/dockerfile:1

# Keep the exact tag for readability and the manifest-list digest for
# reproducible multi-architecture builds. Update both together.
ARG NODE_IMAGE=node:26.14.0-alpine3.24@sha256:0b8e30cad39525bc7475b098af04fae90f37a981945a51bc129288087ec9129f

FROM ${NODE_IMAGE} AS deps
WORKDIR /app
RUN apk add --no-cache libc6-compat
COPY package*.json ./
RUN npm ci

FROM ${NODE_IMAGE} AS prod-deps
WORKDIR /app
RUN apk add --no-cache libc6-compat
COPY package*.json ./
COPY scripts/prune-runtime-tools.cjs ./scripts/prune-runtime-tools.cjs
RUN npm pkg delete scripts.prepare && npm ci --omit=dev && node scripts/prune-runtime-tools.cjs

FROM ${NODE_IMAGE} AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run db:generate
ENV NEXT_TELEMETRY_DISABLED=1
ARG DISABLE_HSTS
ENV DISABLE_HSTS=${DISABLE_HSTS}
# This non-secret placeholder is required while Next.js evaluates server
# modules during the build. Scope it to this instruction so it is not
# persisted as image environment metadata.
RUN DATABASE_URL=postgresql://build-placeholder:5432/build \
    npm run build

FROM ${NODE_IMAGE} AS runner
LABEL org.opencontainers.image.licenses="AGPL-3.0-only"
WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV HOSTNAME=0.0.0.0
ENV PORT=3000
# The application's own command-line tools (prisma, tsx, next) come last on
# PATH for startup and operator commands. The directory stays root-owned.
ENV PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:/app/node_modules/.bin

# The runtime has no package manager. apk upgrade applies Alpine fixes released
# after the base image, and the Node image's bundled npm, npx, corepack and yarn
# are removed: their own dependency trees carried most of the image CVEs (#978).
# postgresql-client supplies pg_dump for pre-migration, scheduled, and manual
# backups. su-exec drops the bootstrap process to the unprivileged application
# account without leaving a shell or supervisor running as root.
RUN apk upgrade --no-cache && \
    apk add --no-cache libc6-compat postgresql-client su-exec && \
    rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx \
      /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-v* && \
    addgroup --system --gid 10001 nodejs && \
    adduser --system --uid 10001 --ingroup nodejs nextjs

COPY --from=builder /app/package*.json ./
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=builder /app/.next/standalone ./
COPY --from=builder /app/.next/static ./.next/static
COPY --from=builder /app/public ./public
COPY --from=builder /app/prisma ./prisma
COPY --from=builder /app/prisma.config.ts ./prisma.config.ts
COPY --from=builder /app/app/generated ./app/generated
COPY --from=builder /app/lib ./lib
COPY --from=builder /app/components/ui/Button.tsx /app/components/ui/Field.tsx /app/components/ui/InlineAlert.tsx ./components/ui/
COPY --from=builder /app/i18n/config.ts /app/i18n/catalogs.ts ./i18n/
COPY --from=builder /app/messages ./messages
COPY --from=builder /app/scripts ./scripts
COPY --from=builder /app/tsconfig.json ./tsconfig.json
# Markdown sources rendered by the in-app Documentation portal (/docs).
COPY --from=builder /app/docs ./docs
COPY --from=builder /app/README.md ./README.md
COPY --from=builder /app/LICENSE ./LICENSE

# admin-recover works from any container shell, including a root terminal.
RUN mkdir -p /app/data /app/.next/cache && \
    chown -R nextjs:nodejs /app/data /app/.next/cache && \
    chmod 0555 /app/scripts/docker-entrypoint.sh /app/scripts/admin-recover.sh && \
    ln -s /app/scripts/admin-recover.sh /usr/local/bin/admin-recover

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=10s --start-period=40s --retries=3 \
  CMD ["su-exec", "nextjs:nodejs", "node", "-e", "fetch('http://127.0.0.1:3000/api/health').then(r => r.ok ? process.exit(0) : process.exit(1)).catch(() => process.exit(1))"]

# The entrypoint needs root only to repair bind-mount ownership. It immediately
# execs the command as 10001:10001 before migrations or application code run.
USER 0:0
ENTRYPOINT ["/app/scripts/docker-entrypoint.sh"]

# The startup shell exits after the migration/seed steps and exec replaces it
# with Next.js, leaving the application process to receive signals directly.
CMD ["sh", "-c", "node --import tsx scripts/recovery-server.tsx && node scripts/migrate-db.js && ./node_modules/.bin/tsx scripts/migrate-config-secrets.ts && ./node_modules/.bin/tsx prisma/seed.ts && exec node server.js"]
