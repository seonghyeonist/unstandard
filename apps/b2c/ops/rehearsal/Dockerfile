# Build via build.sh, with this directory only as context.
ARG APPROVED_PRODUCT
FROM ${APPROVED_PRODUCT}
WORKDIR /app
ARG PRODUCT_SHA
USER root
RUN printf '%s' "$PRODUCT_SHA" > /app/product.sha && chmod 0444 /app/product.sha
COPY runtime.mjs entry.mjs ./
USER node
CMD ["node","entry.mjs","web"]
