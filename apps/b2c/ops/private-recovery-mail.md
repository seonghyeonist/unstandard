# Private recovery rehearsal

**V25 status — synthetic only.** No provider action is authorized here. The V17 fixture and V24 receipt protocol below govern any future actual run. The filesystem examples for `openRecoveryLedger` apply only to synthetic unit tests. The actual verifier rejects `B2C_PRIVATE_MAIL_LEDGER`, even when a file manifest exists. The ledger confirmation string alone proves nothing.

## Resume criteria for one later approved send

| Stage | Required evidence and stop conditions |
| --- | --- |
| 1. Reserve | Verify the independent retirement schedule, cost ceiling, immutable run UUID, sender, approved inbox, pinned SHA and service identity. Require the [dedicated fixture](rehearsal/mail-fixture.md), empty migrated loopback PG17, exact run-derived HTTPS origin and protected ingress. No public CI, tunnel, production image or Live/Polar credentials. |
| 2. Arm the ledger | Verify the independent SQL control role, trusted TLS host and run-scoped reservation outside the app DB. Bind the scope to the run, origin, inbox, sender and revision. Require `B2C_PRIVATE_MAIL_LEDGER_CONFIRM=same-private-durable-run-ledger`. The verifier must claim this slot atomically before the provider attempt. Never reset it or substitute a new run after uncertainty. |
| 3. Protect inputs | Require [owner-only Shell](rehearsal/private-resend-shell.md) dummy non-capture, independent runner noninheritance, current quota, observer proof and an independent revoker for the exact temporary key ID. Use only the verified-domain Sending Access scope and `rehearsal@unstandard.app`. Require `B2C_PRIVATE_RECOVERY_CONFIRM=single-recovery-email-to-approved-inbox`. Use the wrapper's hidden prompts exclusively. Never persist keys or recovery URLs in configuration, arguments, files, transcripts or logs. |
| 4. Accept once | Suppress the purchase notice. Allow one recovery attempt. The first acceptance marker carries the pinned revision, `resendAccepted=1` and provider UUID. Preserve that non-bearer ID even if the worker later fails. HTTP 429, lost response, invalid receipt or interrupted attempt means stop and reconcile without resending. |
| 5. Correlate privately | Match the accepted UUID against Resend metadata-only listing. If an independently verified RFC Message-ID is available, use Gmail `rfc822msgid:` IDs-only lookup. Never infer an RFC ID from the UUID, retrieve bodies through a connector or persist full responses. Missing correlation remains unconfirmed. The matching `waitingForPrivateInboxReceipt` marker permits the owner alone to enter the newly received link. Acceptance alone cannot prove delivery. |
| 6. Verify and retire | Require matching revision and UUID on `privateReceiptClaimVerified`, the same card, simultaneous claims 200/404, replay 404 and expiry 404. Expiry uses a second **locally captured** token and an advanced fixture clock, with no second send or 15-minute wall-clock evidence. Then require `privateLoopbackClosed`, `providerTeardownRequired` and a clean exit. Foreign, duplicate or misplaced proof fails closed. Independently verify key withdrawal, provider and subordinate resource removal, control retirement and actual cost. |

## Local evidence

- `tests/private-recovery-mail.integration.mts` uses the protected loopback app, synthetic payment jobs, the one-attempt guard, a memory-only HTTP adapter and receipt reader. It exercises worker retries after ambiguity and after known acceptance. It never launches the private verifier or a provider service.
- `tests/private-resend-shell.test.mjs` drives a fake child in a local PTY and checks marker order, exact revision, UUID continuity and suppression of raw output. This cannot establish confidentiality of a hosted terminal.
- The mock branch in `scripts/verify-protected-https.mts` is separate from the actual-send branch. No local or mock result grants real-send readiness.
