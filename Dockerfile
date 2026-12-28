# syntax=docker/dockerfile:1
#
# MBoard production images (Milestone 12a, ADR-026). Three targets, all linux/amd64:
#   web     Next.js standalone server on 0.0.0.0:3000 (non-root)
#   worker  the long-lived BMW/heartbeat worker, run from TypeScript sources with tsx (non-root)
#   tools   migrations, storage verification, backups, restore drills and transfers: PostgreSQL 18.7
#           client tools, restic, Node and the worker's workspace (non-root, uid 1000)
#
# No secret is needed or accepted at build time. `next build` evaluates route modules, so the web
# build gets placeholder values that all contain "build-sentinel"; the build fails if that marker
# appears anywhere in the output, which proves no build-time value was baked into the image.
# Base images are pinned by version and digest; bump both together. Each one is a plain FROM line,
# not a build argument, because that is the form Dependabot updates (.github/dependabot.yml).

ARG PNPM_VERSION=12.23.0

FROM node:24.24.0-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS node
FROM postgres:18.7-bookworm@sha256:d010eedf02d9fddccef1645e12d6ea4154b2b412606e130bc2149740613fcbc0 AS postgres
FROM restic/restic:0.20.0@sha256:93999df80d4ac6cb148e82d2ef1fe6a81996f17ff535e772723538211b31555a AS restic

# ---------------------------------------------------------------------------------------------
FROM node AS pnpm
ARG PNPM_VERSION
ENV PNPM_HOME=/pnpm CI=true NEXT_TELEMETRY_DISABLED=1
ENV PATH=/pnpm:$PATH
RUN npm install --global --no-audit --no-fund "pnpm@${PNPM_VERSION}" \
  && pnpm --version
WORKDIR /app

# Every workspace manifest first, so dependency layers are cached until a manifest changes.
FROM pnpm AS manifests
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json apps/web/
COPY apps/worker/package.json apps/worker/
COPY packages/db/package.json packages/db/
COPY packages/domain/package.json packages/domain/
COPY packages/integrations/package.json packages/integrations/

# ---------------------------------------------------------------------------------------------
FROM manifests AS web-build
RUN pnpm install --frozen-lockfile
COPY . .
# Placeholders only, given to this one command (never ENV): the running container validates its
# real environment at startup.
RUN MBOARD_STANDALONE_BUILD=1 \
    APP_ENV=development \
    APP_BASE_URL=http://127.0.0.1:3000 \
    BETTER_AUTH_URL=http://127.0.0.1:3000 \
    BETTER_AUTH_SECRET=mboard-build-sentinel-auth-0000000000000000 \
    MBOARD_INTERNAL_AUTH_SECRET=mboard-build-sentinel-internal-000000000000 \
    DATABASE_URL=postgres://mboard_build_sentinel:unused@127.0.0.1:1/mboard_build_sentinel \
    EMAIL_DELIVERY_MODE=capture \
    EMAIL_FROM="MBoard Build <no-reply@build-sentinel.invalid>" \
    pnpm --filter @mboard/web exec next build \
  && if grep -rlF "build-sentinel" apps/web/.next; then \
       echo "A build-time placeholder leaked into the build output." >&2; exit 1; \
     fi \
  && mkdir -p apps/web/.next/standalone/apps/web/.next \
  && cp -R apps/web/.next/static apps/web/.next/standalone/apps/web/.next/static \
  && cp -R apps/web/public apps/web/.next/standalone/apps/web/public

# ---------------------------------------------------------------------------------------------
# The worker's production dependency closure (worker, @mboard/db, domain, integrations and tsx).
FROM manifests AS worker-deps
RUN pnpm install --frozen-lockfile --prod --filter "@mboard/worker..."
COPY tsconfig.base.json ./
COPY packages/db packages/db
COPY packages/domain packages/domain
COPY packages/integrations packages/integrations
COPY apps/worker apps/worker
# Tests and development-only files never reach the image.
RUN find apps packages -name "*.test.ts" -delete \
  && rm -rf packages/integrations/icons packages/db/src/cli/seed.ts

# ---------------------------------------------------------------------------------------------
FROM node AS web
ARG MBOARD_VERSION=dev
ENV NODE_ENV=production HOSTNAME=0.0.0.0 PORT=3000 NEXT_TELEMETRY_DISABLED=1 \
    MBOARD_VERSION=${MBOARD_VERSION}
WORKDIR /app
COPY --from=web-build /app/apps/web/.next/standalone ./
# Next's runtime cache is the only place the server writes; the storage volume is mounted below.
RUN mkdir -p apps/web/.next/cache /var/lib/mboard/storage \
  && chown node:node apps/web/.next/cache /var/lib/mboard/storage \
  && chmod 700 /var/lib/mboard/storage
USER node
EXPOSE 3000
STOPSIGNAL SIGTERM
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3000/api/health').then((r)=>process.exit(r.status===200?0:1),()=>process.exit(1))"]
CMD ["node", "apps/web/server.js"]
LABEL org.opencontainers.image.source="https://github.com/karljoepere/MBoard" \
      org.opencontainers.image.title="mboard-web" \
      org.opencontainers.image.version="${MBOARD_VERSION}"

# ---------------------------------------------------------------------------------------------
FROM node AS worker
ARG MBOARD_VERSION=dev
ENV NODE_ENV=production MBOARD_VERSION=${MBOARD_VERSION}
WORKDIR /app
COPY --from=worker-deps /app ./
# tsx is a dependency of the worker package, so Node resolves `--import tsx` from its directory.
WORKDIR /app/apps/worker
USER node
STOPSIGNAL SIGTERM
CMD ["node", "--import", "tsx", "src/index.ts"]
LABEL org.opencontainers.image.source="https://github.com/karljoepere/MBoard" \
      org.opencontainers.image.title="mboard-worker" \
      org.opencontainers.image.version="${MBOARD_VERSION}"

# ---------------------------------------------------------------------------------------------
FROM postgres AS tools
ARG MBOARD_VERSION=dev
ENV NODE_ENV=production MBOARD_VERSION=${MBOARD_VERSION} TZ=Europe/Tallinn \
    MBOARD_STORAGE_DIR=/var/lib/mboard/storage
RUN apt-get update \
  && apt-get install --yes --no-install-recommends ca-certificates curl tzdata \
  && rm -rf /var/lib/apt/lists/*
COPY --from=pnpm /usr/local/bin/node /usr/local/bin/node
COPY --from=restic /usr/bin/restic /usr/local/bin/restic
WORKDIR /app
COPY --from=worker-deps /app ./
COPY infra/ops /opt/mboard-ops
# uid/gid 1000 matches the `node` user of the web image, which owns every stored file, so backups
# can read the storage volume and restores write files the web can use. No root at runtime.
RUN groupadd --gid 1000 mboard \
  && useradd --uid 1000 --gid 1000 --create-home --shell /usr/sbin/nologin mboard \
  && chmod 0755 /opt/mboard-ops/*.sh \
  && ln -s /opt/mboard-ops/mboard-ops.sh /usr/local/bin/mboard-ops \
  && mkdir -p /var/lib/mboard/storage /var/lib/mboard/work \
  && chown mboard:mboard /var/lib/mboard/storage /var/lib/mboard/work \
  && chmod 700 /var/lib/mboard/storage /var/lib/mboard/work \
  && node --version && restic version && pg_dump --version
USER mboard
ENTRYPOINT ["/opt/mboard-ops/mboard-ops.sh"]
CMD ["help"]
LABEL org.opencontainers.image.source="https://github.com/karljoepere/MBoard" \
      org.opencontainers.image.title="mboard-tools" \
      org.opencontainers.image.version="${MBOARD_VERSION}"
