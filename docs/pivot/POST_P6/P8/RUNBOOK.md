# P8 · product rehearsal

Run `cd apps/b2c && npm run check` and the B2C synthetic CI described in `.github/workflows/b2c-product-ci.yml`. Use no real payment actions. Check readiness at the internal authenticated route, and liveness separately. A readiness 503 keeps the candidate out of service. A successful probe proves one read under the app role. Verify worker, write role, schedule, alert delivery and reconciliation separately. If deployment starts returning 503, keep the service out of traffic and verify configuration and migration lineage before rolling back.
