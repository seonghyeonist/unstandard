# Standalone synthetic fixture only; NEVER publish as the product / controller.
ARG NODE_BASE=node:24.22.3-bookworm-slim
ARG DB_BASE=debian:trixie-slim
FROM ${NODE_BASE} AS ui
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY scripts/build.mjs scripts/build.mjs
COPY src/ src/
RUN npm run build

# Debian trixie has PG17. Avoid postgres base VOLUME metadata: the fixture
# database must exist only in this disposable container's tmp directory.
FROM ${DB_BASE}
ARG RELEASE_SHA
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates postgresql-17 bash util-linux libstdc++6 libatomic1 \
    && if pg_lsclusters -h | grep -Eq '^17[[:space:]]+main[[:space:]]'; then pg_dropcluster --stop 17 main; fi \
    && rm -rf /var/lib/apt/lists/* \
    && usermod -s /bin/bash postgres
COPY --from=ui /usr/local/bin/node /usr/local/bin/node
WORKDIR /app
RUN printf '%s' "$RELEASE_SHA" | grep -Eq '^[a-f0-9]{40}$' \
    && printf '%s' "$RELEASE_SHA" >/app/revision \
    && node --version | grep -Eq '^v24\.' \
    && /usr/lib/postgresql/17/bin/postgres --version | grep -Eq ' 17\.'
COPY --from=ui /app/package.json ./
COPY --from=ui /app/node_modules/ node_modules/
COPY --from=ui /app/dist/ dist/
COPY src/ src/
COPY server/ server/
COPY db/ db/
COPY scripts/migrate.mts scripts/verify-protected-https.mts scripts/private-recovery-mail.mts scripts/private-resend-scope.mts scripts/private-recovery-receipt.mts scripts/control-client.mts scripts/
COPY ops/rehearsal/private-resend-shell.sh ops/rehearsal/mail-fixture-entry.sh ops/rehearsal/mail-fixture-ingress.mjs ops/rehearsal/
ENV NODE_ENV=production \
    GITHUB_SHA=${RELEASE_SHA} \
    PORT=10000 \
    B2C_PRIVATE_RECOVERY_PORT=18080 \
    B2C_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/unstandard_b2c \
    B2C_DB_FIXTURES=disposable-loopback \
    B2C_PAYMENT_MODE=sandbox \
    B2C_AI_ENABLED=false \
    PATH=/usr/lib/postgresql/17/bin:/usr/local/bin:/usr/bin:/bin
USER postgres
EXPOSE 10000
CMD ["bash","ops/rehearsal/mail-fixture-entry.sh"]
