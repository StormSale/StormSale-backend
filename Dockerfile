# ----------------------------------------------------
# Stage 1: build
# ----------------------------------------------------
FROM node:22-alpine AS builder
WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY prisma ./prisma/
COPY tsconfig.json ./
COPY src ./src/
RUN npm run build

# ----------------------------------------------------
# Stage 2: runtime
# ----------------------------------------------------
FROM node:22-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3000

# Production deps include the pinned prisma CLI, so migrations run with the
# same version as @prisma/client (no unpinned `npx` download at build time).
COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY prisma ./prisma/
RUN npx --no-install prisma generate

COPY --from=builder /app/dist ./dist

USER node
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider http://localhost:3000/health || exit 1

# Apply pending migrations, then start. `exec` makes node PID 1 so SIGTERM
# reaches the graceful-shutdown handler.
CMD ["sh", "-c", "npx --no-install prisma migrate deploy && exec node dist/index.js"]
