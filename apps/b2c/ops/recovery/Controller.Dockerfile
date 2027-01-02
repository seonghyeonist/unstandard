FROM node:24.22.3-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-fund --no-audit
COPY scripts/control-client.mts scripts/
COPY server/recovery-coordinator.mjs server/recovery-receipt.mjs server/
COPY ops/recovery/ingress.mjs ops/recovery/gateway.mjs ops/recovery/pg-authority.mjs ops/recovery/control.mjs ops/recovery/render-retirement.mjs ops/recovery/
ARG RELEASE_SHA
RUN printf '%s' "$RELEASE_SHA" | grep -Exq '[a-f0-9]{40}' && test "${#RELEASE_SHA}" = 40 && printf '%s' "$RELEASE_SHA" > /app/revision
LABEL org.opencontainers.image.revision=$RELEASE_SHA
ENV NODE_ENV=production PORT=8080
USER node
CMD ["node","ops/recovery/ingress.mjs"]
