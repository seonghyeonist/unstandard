# Build externally only after reviewing both immutable official image digests.
# Example base families: node:24-bookworm-slim and postgres:17-bookworm.
ARG APPROVED_NODE
ARG APPROVED_PG17
FROM ${APPROVED_NODE} AS bootstrap_node
FROM ${APPROVED_PG17}
USER root
COPY --from=bootstrap_node /usr/local/bin/node /usr/local/bin/node
WORKDIR /app/private-control-db
# Build inputs can come from an intentionally private (umask 077) checkout.
# Normalize only the immutable, non-secret source copied into the image.
COPY --chmod=0444 ops/recovery/private-control-db.mjs ./
COPY --chmod=0555 ops/recovery/private-control-db.sh ./
COPY --chmod=0444 ops/recovery/private-control-db.hba ./pg_hba.conf
COPY --chmod=0444 ops/recovery/private-control-db-local.hba ./pg_hba.local.conf
COPY --chmod=0444 ops/recovery/control.sql ops/recovery/bind-outer-deadline.sql ops/recovery/provision.sql ops/recovery/revoke.sql ./
ARG APPROVED_NODE
ARG APPROVED_PG17
ARG RELEASE_SHA
RUN printf '%s' "$APPROVED_NODE" | grep -Exq '(docker.io/library/)?node:[a-zA-Z0-9._-]+@sha256:[a-f0-9]{64}' && \
    printf '%s' "$APPROVED_PG17" | grep -Exq '(docker.io/library/)?postgres:[a-zA-Z0-9._-]+@sha256:[a-f0-9]{64}' && \
    printf '%s' "$RELEASE_SHA" | grep -Exq '[a-f0-9]{40}' && test "${#RELEASE_SHA}" = 40 && \
    node -e 'if(process.versions.node.split(".")[0]!=="24")process.exit(1)' && \
    test "$PG_MAJOR" = 17 && postgres --version && command -v gosu && command -v timeout && \
    printf '%s' "$RELEASE_SHA" > revision && chmod 0444 revision && chmod 0555 private-control-db.sh
LABEL org.opencontainers.image.revision=$RELEASE_SHA
ENV PGDATA=/var/lib/postgresql/data/control-pg17
EXPOSE 5432
ENTRYPOINT ["/app/private-control-db/private-control-db.sh"]
CMD ["serve"]
