# P8 · readiness and product checks

On the latest pre-change verified revision, CI passed EN/KO 360px Chromium through synthetic purchase, card, invite, agreement and check-in, plus replay and entitlement regressions. Existing loopback TLS probes cover six protected pages, anonymous session gates, sample CSP, AI OFF, and synthetic-paid route absence.

The candidate adds protected GET /readyz. It verifies database connectivity and visibility of the current funnel schema using the app role. It returns empty 204 or 503, without connection details. The existing liveness route is independent. CI tests are extended for successful readiness on migrated PG17 and authenticated/anonymous behavior when the Docker smoke has no database. Broader observability (queue delay, purge generation, alerts, cost) and manual assistive technology/large-screen review remain open.
