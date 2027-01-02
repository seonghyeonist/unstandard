# Isolated operating rehearsal

This is an execution checklist, not evidence of a completed rehearsal. Run only with a synthetic-only database, protected HTTPS, sandbox-mode payment configuration, AI off, and independently proven cleanup. Do not use live keys, production, P2 or Alpha. Do not recreate a vendor transaction merely to repeat already-passing payment coverage.

1. **Pin and retrieve** candidate and predecessor immutable image digests from the rehearsal runner itself; confirm both are available before changing the runtime. A local Docker image ID or a successful build log is not a remotely retrievable digest. Verify supported migration compatibility. Record the declared thresholds, run ID and UTC times. Confirm public health revision, authenticated readiness (204) and unauthenticated protected access (401). Use one known synthetic paid-order fixture and retain its expected session/card identity for checks.
2. **Supervise** one separate worker running `node scripts/payment-jobs.mts --watch` with `B2C_SANDBOX_WRITE_CONFIRM=reconcile-b2c-sandbox`. Observe three healthy ticks around the configured 60-second period. Stop only the marked worker via the provider supervisor, then verify a new incarnation, one worker, another healthy tick and unchanged app revision. Allow teardown grace for the 110-second child timeout; do not treat app health as worker health.
3. **Receive an alert** in an independent approved test destination. Route one sanitized synthetic record (type `payment_worker_failed`, exit 1) to prove routing, acknowledgement latency and deduplication; report this as a replay, not a real incident. Separately omit the write confirmation from a disposable isolated worker and verify the terminal exit 78 is surfaced and bounded rather than restarting forever. Application attention/lag records require their own check; child exit 2 does not by itself prove the supervisor will alert. Do not disturb the healthy worker, use customer information or make a vendor transaction for this check.
4. **Pause new orders** by deploying the candidate with `B2C_SANDBOX_CHECKOUT_PAUSED=true` only on the isolated Sandbox app. Expected: authorized fresh POST to `/api/b2c/orders` returns 503 `checkout_paused` without order/provider count growth; established POST `/api/b2c/orders/claim` and authenticated card reads still succeed; readiness stays healthy. This proves the application pause, not expiry of already-issued hosted checkouts or Live control activation. Use an independently verified exact-path ingress pause through rollback if the predecessor does not recognize the Sandbox flag; never prefix-block the claim route.
5. **Roll back runtime**, not database schema. Verify compatibility before rolling back; switch to the pinned predecessor digest, check the observed revision and prior order/card continuity, then switch forward and repeat. No reverse SQL or restore into a live database. Keep checkout paused until reconciliation/readiness is verified. Verify the support and deletion requests with synthetic data, then show provider removal of access, resources and trial credentials.

Store only sanitized records, counts, provider statuses and timings in the handoff. Actual supervisor restart, alert receipt and rollback each remain NOT RUN until independently observed.

## When no registry digest is available

Use a portable pair only when both reviewed, pinned builds contain no secrets and there is already an approved private artifact store with independent retention/cleanup. Build both checked-out revisions with the exact `org.opencontainers.image.revision` label, record each full Docker image ID, and use a fresh synthetic-only destination daemon. Do not use a shared production daemon, publish to a public CI artifact, or rely on an existing destination image.

```sh
export B2C_ROLLBACK_ISOLATION_CONFIRM=synthetic-rehearsal
bash apps/b2c/ops/rollback-image-pair.sh export "$NEW_BUNDLE_PATH" "$RUN_ID" "$CANDIDATE_SHA" "$CANDIDATE_ID" "$PREDECESSOR_SHA" "$PREDECESSOR_ID" -
# Transfer images.tar privately; pin the export digest in reviewed evidence, not with the downloaded file.
bash apps/b2c/ops/rollback-image-pair.sh verify-load "$DOWNLOADED_BUNDLE_PATH" "$RUN_ID" "$CANDIDATE_SHA" "$CANDIDATE_ID" "$PREDECESSOR_SHA" "$PREDECESSOR_ID" "$APPROVED_ARCHIVE_SHA256"
```

Record successful import separately from actual predecessor-and-forward rollback. If this provider can only deploy by registry digest, use its approved private registry instead. Confirm removal of the archive, import staging, and the isolated daemon after the rehearsal; an export checksum alone is not availability or teardown evidence.
