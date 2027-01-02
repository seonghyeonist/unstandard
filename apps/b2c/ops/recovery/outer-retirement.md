# Outer bootstrap retirement (independent executor contract; preparation only)

**NOT ARMED / NOT RUN at any provider.** Local mock regression only. No resource, credential, schedule, card or charge is created by these files. The Render controller cannot delete its own gateway, Cron, private control DB or disk. The inner product retirement adapter is intentionally separate; it matches only `unstandard-rehearsal-RUNHEX`. The outside path never deletes a protected or production asset.

## Current exact scope and provider facts

Only the already-created synthetic workspace `tea-dcm80n61egvs73dgg64g`, project `prj-dcn0ubcipgvc73au2rmg` (unstandard-rehearsal) and environment `evm-dcn0ubcipgvc73au2rn0` (synthetic), Ohio. Connected read-only list showed the one project and zero services including previews. Do not use operating P2, Alpha, DNS, Polar Live, existing Neon projects or other workspaces. The empty workspace/project/environment are retained; no automatic deleting/moving them.

[Render API keys](https://render.com/docs/api-keys) confirms newly scoped keys are one-workspace only. Service Read & write includes create/update/delete, not delete-only; Projects Read suffices for reads. Read-only inventory needs Services, Projects, Postgres instances, Key Value, Workflows, Environment groups, Blueprints, Build sources where supported, and relevant workspace metadata read scopes. Do not grant secret/environment value read, deploy, production access or full classic key. The public scope table does not document explicit disk/registry-credential write permissions. Render's human support answer (2026-12-30) confirms the narrowest registry DELETE scope is **Read & write on Members, notifications, webhooks, and log and metric streams** in Workspaces, not Services R/W. This is still broader than delete-only: use a separate short-lived cleanup key limited to the isolated synthetic workspace; never exercise its member/webhook/notification/log write access or give it to the normal product runner. The workspace owner identity must also be authorized. Actual scoped DELETE, key withdrawal, and independent observation must be verified before relying on it; no classic/full-access key. The connected MCP can list resources, not delete a Render service or disk. Owner must create/revoke exact temporary scoped keys in Dashboard when a verified private injection and independent withdrawal exist. Revocation is immediate; never put a key into chat, Drive, repository, public CI, image, or command arguments.

[OpenAPI spec](https://api-docs.render.com/openapi/render-public-api-1.json) defines:
- service list/detail with ownerId, environmentId, id, name, type, createdAt, serviceDetails.region/runtime and imagePath. Only exact image-backed reserved bootstrap services can be eligible.
- disk list/detail with id/name/mountPath/sizeGB/createdAt and serviceId (no workspace field in object). Require workspace-filtered list plus the exact, still-attached synthetic DB service observed in matching independent inventory; never delete an orphan/ambiguous disk. Disk delete is destructive, so first export ledger evidence, revoke and terminate control roles, quiesce all services from outside, observe exact suspended service status, then delete only the bound disposable disk while its parent identity is still present. [Disk deletion](https://api-docs.render.com/reference/delete-disk).
- registry credential list is a bare array; credential detail has id/name/username/registry/updatedAt, **not ownerId or createdAt**. Even if the exact name/ID/updatedAt appears through the workspace filter, that does not independently prove original owner or creation attestation. No registry deletion is authorized by the service/disk phase or manifest alone. The separate V42 registry release phase below requires independent provenance, exact owner-scoped revocation and durable CAS. Human support confirms insufficient DELETE authority can return **404 instead of 403**, in-use credential returns 400, success returns 204. A 404 alone is never proof of absence; first establish that no service uses the credential, then independently verify exact scoped list/detail and upstream-key withdrawal. A 204 is only an action receipt, not final proof.
- Environment detail has projectId, serviceIds, databasesIds, redisIds, envGroupIds. Compare complete workspace service list (includePreviews=true) with exact environment serviceIds rather than hiding unexpected assets with environment-only filters. For each unexpected/unsupported inventory (including managed PG, Key Value, workflows, blueprints, env groups, build sources and dedicated IPs) the adapter stops, never assumes empty on a denied endpoint. The cursor endpoints must reach a terminal empty page even after a short page; up to eight pages and fewer than 100 unique resources are allowed. Missing/repeated cursors, duplicate IDs, malformed entries, and cap exhaustion fail closed. Dedicated IP list is documented as unpaginated. Registry credentials are a separate, documented-by-human-support exception (2026-12-30): GET /v1/registrycredentials?ownerId=tea-dcm80n61egvs73dgg64g&limit=100 returns an unwrapped array with no cursor. Fewer than 100 entries constitutes the full list; count ≥100, duplicate or malformed IDs fail closed. Do not name-filter the workspace inventory, even though the endpoint supports name filtering: that would hide unrelated credentials. Do not invent cursor from credential ID. See [Render pagination](https://api-docs.render.com/reference/pagination) and [registry list](https://api-docs.render.com/reference/list-registry-credentials). Raw no-access/429/5xx/timeout/404 disagreement is unconfirmed. Use provider-authorized fallback dashboard read only when necessary; do not weaken API gate absent independently justified implementation and proof.

## External executor and independent evidence, before any bootstrap POST

Use an **outside Render control domain** executor with separately approved scoped service write authority and read-only observer. Keep signing keys, exact manifest, immutable attempt/absence ledger and evidence outside Render and outside the product database. Both the signed manifest and gate verify against independently pinned Ed25519 PUBLIC keys, which must differ. Owner-only code can prepare the manifest and review actual receipt; do not record bearer values or private signing keys. The signature and digest checks do not establish truth of provider receipts: an independent actor must verify the originals.

A scheduled Dot cloud/private execution route is preferred only after actual dummy demonstration of durable scheduler, distinct execution identity, private credential delivery, durable external CAS after restart, independent withdrawal and a working provider API action path. Current Dot wake can make connected read-only inventory checks and send alerts; it has no proven unattended raw Render secret storage/injection or DELETE connector. **A reminder, GitHub schedule, free-VM timer or successful local script is not guaranteed independent cleanup.** Public CI never receives an external key. V34 measured scheduled pg_cron→pg_net→Edge Function launch on the existing isolated Supabase Free project, HTTP 200 after 1.662 seconds; function, schema and jobs were withdrawn. [V34 evidence](https://docs.google.com/document/d/1yyz7f-FvjDesjNmNQdAihjGwYPIdZQ5uytGX-trnLcc/edit). This proves a no-privilege scheduled invocation outside Render, not independent scheduler/worker fault domains, a production-grade credential handoff, or actual CAS-linked Render deletion. The scheduler and runtime share Supabase's failure domain. No registry or actual provider credential was sent. Do not provision again merely to shift the circular dependency. An existing trusted private scheduled executor with durable secret store is an acceptable alternative if actually attested and no unapproved cost; no user PC.

Before creating anything, establish outside run reservation and schedule receipt, 20h default review/15-minute read retry/23h30 last review and 24h external deadline, missing-tick alert (actual external receipt), independent fallback operator able to act if executor/provider unavailable, fixed all-in cost and external billing/receipt check. **Controller deadline dominates every descendant.** The former per-descendant reserved_at+24h fallback could outlive its bootstrap. The new boot-bound SQL policy in [outer-cutoff.md](outer-cutoff.md) caps descendant absolute deadlines at outer deadline minus two hours, advances first/final sweeps, rejects late reserve/arm and makes every actual remote control connection require the immutable bound policy. Validate actual PG17 CI and provider boot/identity before arming; code-level margin alone is not proof of a real cleanup scheduler. Request early finish and ensure independent clearance well before cutoff. A separately approved longer-lived controller may use a different bounded pilot only after policy review. Stop new admission immediately on missed progress; if unresolved at cutoff, report a breach and retain evidence; never destroy the controller while any descendant still requires its ledger. No automatic deletion at elapsed deadline alone.

## Signed manifest format and gates

`outer-retirement.mjs` is a library, not a deployed runner. Manifest envelope is `{payload,signature}` where signature is standard-base64 Ed25519 over UTF-8 `unstandard-outer-manifest-v1\n` plus `canonical(payload)` (exported function, keys sorted). Trust config carries public PEM fields plannerPublicKey/observerPublicKey plus their independently pinned SHA-256 SPKI fingerprints plannerFingerprint/observerFingerprint. Do not put private keys in trust config. Payload exact fields: version=1, workspace/project/environment/region constants above, lowercase run UUID, suffix=16–32 lowercase hex prefix from UUID with hyphens removed, revision=40hex, startedAt/deadline UTC ISO (maximum 24h), services array up to 3 exact roles, disk=null or exact disk, registryCredentials array.
- service fields: role (cron/gateway/database), id with corresponding crn-/srv- plus provider 20 lowercase alnum characters, exact names `unstandard-retire-SUFFIX`, `unstandard-control-SUFFIX`, `unstandard-control-db-SUFFIX`; reservedAt/createdAt exact UTC timestamp (creation in its independently reserved 5 min window), immutable registry imagePath with sha256 digest and registryCredentialId exact observed ID. No mutable tag, Git source, build-source association or autodeploy.
- disk: role=disk, id=dsk-* provider 20 lowercase alnum, name=control-ledger, serviceId exact database ID, mountPath=/var/lib/postgresql/data, sizeGB=1, exact reservedAt/createdAt. The DB service must still be present and independently confirmed as its parent.
- registryCredentials: exact id/name/registry/updatedAt observed metadata; new dedicated names `unstandard-registry-SUFFIX-ROLE`. Every service must use one listed credential. No token values. Digest originals outside.
- Partial creation: list only signed exact bound assets. If a POST response was lost, the outside observer must reconcile exact unique reserved name/time and provider ID via independent list/detail, then sign revised binding. Any unbound/unknown resource blocks destructive steps. Never issue another create or delete guessed ID.

Read-only command from an independently approved non-CI, non-Render host with private read credential injected by an approved mechanism (not a chat value; current mechanism NOT PROVEN):
```sh
OUTER_EXECUTOR_CONFIRM=outside-render-read-only node ops/recovery/outer-inspect.mjs inspect manifest-envelope.json pinned-trust.json
```
The process expects OUTER_RENDER_READ_KEY in its private environment. It calls only fixed Render GET URLs, never accepts arbitrary service/disk/registry IDs beyond the signed manifest; outputs sanitized presence states and finalProof=false. Source/API shape unit tests use mocks only. Read-only ability is not write authority.

Before provisioning, the independent observer must see the external schedule and automatic credential cleanup, retain the original evidence and sign an arm envelope using the observer key and purpose `unstandard-outer-arm-v1` (same newline and canonical encoding as the manifest). The exact payload contains provider=render, workspace, project, environment, region, run, suffix, revision, startedAt, deadline, executorId, armedAt before startedAt, and scheduleDigest (lowercase SHA-256 of the verified reservation). Carry the entire signed envelope in gate.arm. The later signed gate joins this reservation to the exact manifest and sightings. A signature cannot establish that a scheduler actually launched. Never issue a receipt from a queued event alone. Old gates without arm fail closed. After deadline, use read-only reconciliation and escalate any residue.

For a future outside retirement step, use a separate freshly signed observer gate envelope (purpose `unstandard-outer-gate-v1\n`), exact fields version=1, manifestHash, run, observedAt/expiresAt (maximum 10 minutes), outside executorId, arm, seenIds exactly all manifest service/disk IDs, and evidence with eight named SHA-256 receipt digests: allDescendantAbsence, ledgerArchive, roleWithdrawal, innerKeyWithdrawal, schedulerQuiescence, providerSighting, outsideFence, billingReconciliation. These bind outside provider proof of product and Neon entities absent (including temporary endpoints, branches, project/registry credentials), signed SQL archive/heads, control role NOLOGIN + session termination, inner key withdrawal, no active inner jobs/future creates, all bootstrap IDs previously sighted, deterministic outside CAS and latest cost status. Quiesce (suspend) exact Cron/gateway/DB externally only after descendant absence and export; check actual provider suspended state on every present service. No product or Neon descendant may remain. Do not let an application or inner controller sign its own outside gate.

`outerRetirementStep` requires actual verified external executor ID, external durable CAS callbacks guard.claim(action) and guard.markAbsent(manifestHash,id,proof), and a separately implemented provider-approved exact delete callback deleteExact(action). The shipped code has **no real network DELETE transport**. In future, callback must accept only the exact manifest-bound action (method DELETE, path services/<ID> or disks/<ID>) after signature/gate and durable claim, not arbitrary URLs, never expose API key or retry blindly. Exact official API scoped authorization and actual disposable-resource test must be evidenced first. Neither a mock callback nor on-controller/local disposable filesystem can provide external durability. The step reads complete inventory twice 1.5 s apart, checks earlier signed sighting, persists observed absence externally, then one at a time **Cron → gateway → attached disk → private DB service**. Every write consumes durable CAS; an uncertain acknowledgement is not a retry grant. It rechecks all metadata immediately after committing the deletion claim. Any changed/missing/ambiguous inventory stops. The next run performs read-only reconciliation; a new destructive attempt requires independently reviewed new authorization/record, not blind rerun. Once all manifest IDs have twice-verified absence, result still says finalProof=false. Phase "delete requested" is not deletion confirmation.

## Final independent follow-through and outage handling

- Separate observer rechecks actual workspace/project/environment inventory, earlier observed service/disk absence (two scoped full list/detail reads), registry image/digests and storage, provider registry credential deletion and upstream credential withdrawal, key and CA material removal, controller API key revocation, no recoverable or access-retaining resources, provider billing and residual spend. Render raw API cannot attest final physical erasure or invoice; retain originals outside. Keep workspace/project/environment as baseline with no resources. No auto-delete of registry or unrelated assets. If registry scope or source image ownership is ambiguous, stop and report. The external executor's own credential must be revoked from an outside admin **after** final readback. Its own disposable infrastructure also needs separate cleanup if any; do not shift circular dependency to another service.
- If provider 429/5xx, use bounded read-only retries, honor Retry-After; no automatic repeated DELETE after ambiguous response. Missing heartbeat or unconfirmed deletion requires outside operator notification with exact signed resource IDs and time, no credential or application personal data. If 24h elapses, record breach even if eventual cleanup succeeds; resume safe reconciliation, never falsely report PASS. A dashboard status or two unauthenticated 404s do not count without prior exact authenticated sighting and scoped inventory. On outage preserve ledger/archive before any control teardown and keep independent receipt; ensure owner understands potential ongoing charge. No upgrade or extra budget without approval.
- Current verified state: existing empty synthetic workspace/project/environment read-only; adapter test mock 6/6 PASS. No actual scheduler, key, DELETE, registry credential, disk or control resources. V17 P0 remains BLOCKED until outside scheduler/credential/right/cost evidence. Owner's later payment/identity step is only after this preparation and approved decision, no card or purchase now.

## V20 update — NOT ARMED

`outer-executor.mjs` now implements the separate service/disk DELETE transport.
The read-only inspector is unchanged. No schedule, live secrets, registry
deletion or production entry point is installed. Do not supply live credentials
until the external scheduler, independent observer, spending bounds, registry
revocation and deletion receipts have been verified. The gate signer must
validate independent sightings. Repeated reads here are from one executor.

Install outer-claims.sql once in a dedicated independent PG17 database with
synchronous durability. Use a separate owner, an INSERT-only writer with
schema USAGE, and independent readback. Never reuse the product or control DB. V22 replaces the external caller-supplied Pool with a dedicated pinned journal described below.
A target ID remains consumed across re-signing. Lost acknowledgements require
read-only reconciliation. A 204 is provisional. A missing detail and empty
list still require independent access denial and billing proof. No automatic
registry deletion is authorized by this manifest.

Reproduce offline from apps/b2c with node --test tests/outer-retirement.test.mjs.
Use npm run test:db only in disposable loopback CI. The PG fixture uses the
disposable DB owner and tests concurrency, not production role separation.

## V22 external journal connection gate — NOT ARMED

The executor now accepts `journalTrust` with exactly `host, port, database, user, role, caSha256` and a separate private `journalCredentials` containing exactly `ca` (single CA certificate PEM) and `password`. Obtain trust pins independently from the deployment's original provider evidence; do not derive pins from a caller-supplied URI or an unverified received certificate. The CA pin is the lowercase SHA-256 fingerprint of the DER certificate, without separators. If connection username and SQL role differ (e.g. a provider proxy login), both the connection username and actual SQL role must be independently known and pinned. No connection string, TLS options, custom identity callback, caller Pool, environment overrides, or implicit credentials are accepted.

`outer-journal.mjs` creates its own dedicated node-postgres 8.23.1 Pool. Verification requires an authenticated TLS 1.2/1.3 frontend socket with the pinned CA and correct peer hostname, and an authenticated PG17 backend session reporting TLS and synchronous_commit=on/fsync=on, primary/writable status, the exact database and same current/session login role, no role memberships or elevated role flags, separate journal schema/table ownership, INSERT-only grants, a fixed transaction-local pg_catalog search path, exact column types/defaults and durable exact primary keys. Inherited/partitioned tables, user rules or triggers are refused. A proxy that cannot show backend TLS evidence fails closed; successful TLS to a proxy alone is not proof of the backend. Never turn off verification or substitute administrative SET ROLE test evidence.

Before any provider action, perform a verified journal transaction. Each claim and observation uses its own checked-out client with an initially idle transaction state, BEGIN, fixed SET LOCAL search_path TO pg_catalog, session checks, one exact INSERT, COMMIT, and confirmed idle state. This binds the evidence and the INSERT to the same backend even with transaction routing; no enclosing transaction or Pool.query is accepted for actual execution. A lost acknowledgement never returns CAS=true. The connection is discarded rather than recycled. Use independently provisioned read-only observer evidence, and verify outside scheduling, cost, registry cleanup and exact provider operations separately. The existing PG17 loopback test exercises shared raw INSERT statements and uniqueness only; mocked test fixtures establish fail-closed code behavior, not live authenticated PostgreSQL or provider P0 PASS.

References: https://node-postgres.com/features/ssl (connection string TLS options can override the supplied SSL object), https://node-postgres.com/apis/client (transaction status), https://www.postgresql.org/docs/17/monitoring-stats.html (pg_stat_ssl).

## V42 registry-specific outside retirement — code/fixture only, NOT ARMED

V40 verified the real Render registry credential scope (POST 200, GET 200,
DELETE 204, independent list/detail absence and key revoke 401). V41 verified
an actual isolated metadata reader, but `GET /v1/build-sources` returned HTTP
403 `insufficient_token_scope` requiring `buildsources.read`. The permission
group is not offered in this workspace's key UI; support follow-up is pending.
Do not treat an unavailable feature or denied endpoint as an empty inventory.
V42 supplies the missing exact registry phase while preserving that strict gate.
No live provider operation, permission expansion, paid resource or deployment
is authorized by this change.

After all bootstrap services and disks have verified absence, invoke
`retireRegistryOne` from a separately authorized outside runner, with the
ordinary pinned read key and a distinct, short-lived registry cleanup key.
It does NOT run inside `retireOne` or the service/disk step.
The normal signed manifest and fresh independent outer gate/arm are still
mandatory. In addition, the independent observer must sign the following
exact payload with the same pinned observer key, purpose
`unstandard-outer-registry-release-v1\n` followed by canonical JSON:

- `version: 1`, `manifestHash`, `outerGateHash` (SHA-256 of canonical outer
  gate payload), `run`, `executorId`.
- `target`: the exact manifest credential's id/name/registry/updatedAt.
  Only provider-shaped `rgc-` plus 20 lowercase alphanumeric characters
  is write-eligible. The manifest's broader metadata ID grammar alone is
  never deletion authority.
- `reservedAt` within the run, `creationObservedAt` at or after updatedAt,
  each within the same original five-minute reservation window. The
  independent observer must verify actual successful POST receipt,
  exact workspace, reserved name, ID, pre-create full inventory and
  authenticated independent sighting. updatedAt alone is NOT creation proof.
- `observedAt` after creation and the outer gate sighting, `expiresAt`
  within 10 minutes and not past deadline.
- `preCreateInventoryHash`, `creationReceiptHash`, `upstreamWithdrawalHash`,
  `serviceDiskAbsenceHash` are lowercase SHA-256 digests of independently
  checked original receipts, kept outside Render. Verify upstream registry
  token expiry/revocation and actual service/disk absence before signing.
  A digest or signature alone does not prove provider receipt truth.

The service/disk stage must not consume the registry claim. The separate
registry stage reads the complete scoped inventory twice, requires every
service/disk absent (including the previously signed sighting and all
unsupported/extra inventory checks), checks the exact registry record,
commits a one-time CAS keyed by the actual registry ID, then rereads the
complete inventory and stable signed release immediately before sending
only `DELETE /v1/registrycredentials/<exact rgc ID>`. 204 is provisional.
404, 400, timeout and lost responses consume the claim and MUST NOT be
blindly retried. A later fresh read/release may persist list/detail absence
only, never report final proof. If a credential is present after a consumed
attempt, escalate for independent reconciliation. Do not delete arbitrary
credentials, update member/webhook/log settings, or broaden scopes.

For a newly installed dedicated journal, `outer-claims.sql` now accepts
`rgc` IDs in addition to the already permitted service/cron/disk IDs. The
same unique target key and exact durable transaction are used. An existing
V20–V41 journal with the old constraint is not automatically migrated;
an attempted rgc INSERT fails closed. Do not alias a registry ID to a
service ID or alter a live journal without reviewing, preserving and
testing the migration in isolation. The disposable PG17 test verifies the
actual new constraint, competing pools, duplicate denial across gate
rotation and absence observation, not real provider deletion.

No automatic registry deletion is activated in existing resources. After
V41 scope resolution, the actual independent executor/observer, schedule,
cost cap, fixture provenance, scoped keys, full read and retirement
receipts still require real integration evidence; `finalProof:false`
remains mandatory. P0-B/P0-C and operational/commercial readiness are not
closed by code or mock tests.

## V43: provider-confirmed build-source N/A path (preparation; not provider execution)

Human Render support directly checked the **one synthetic workspace** above at 2026-12-30 19:49 UTC; build reuse is disabled and there have never been linked or standalone build sources in that workspace. The feature cannot be created there through Dashboard, API or Blueprint; the scoped key form has no Build sources group. The support response is retained privately in the operator handoff. The normalized plain-text message SHA-256 (CRLF → LF, trim surrounding whitespace) is pinned in the code; this is **not** a provider-signed assertion, and it is not perpetual. Official references: [build reuse](https://render.com/docs/build-reuse), [API key permissions](https://render.com/docs/api-keys), [list build sources](https://api-docs.render.com/reference/list-build-sources).

Before every relevant inspection and retirement phase, an outside observer rechecks the exact workspace's current **unsaved** permission form. Do not generate a key simply for this check; do not enable early access or use a classic account-wide key. The current feature state and original provider answer must both support N/A. If Build sources appears, state is uncertain, evidence expires, or another workspace is used, require actual scoped inventory or stop. The signed proof is valid for no more than ten minutes and expires no later than seven days from the supplier observation or the run deadline. Renew it from a fresh independent observation for later phases; never refresh an old observation solely by signing again.

An optional separately observer-signed envelope uses purpose `unstandard-outer-build-source-na-v1` and the same Ed25519 canonical envelope as the outer gate. Payload fields: version (1), workspace, manifestHash, run, executorId, status (`feature-disabled-no-linked-or-standalone`), supportCheckedAt (`2026-12-30T19:49:00Z`), supportEvidenceHash (pinned normalized digest), featureObservationHash (actual fresh independently archived unsaved-key-form evidence), observedAt, expiresAt. The observer must actually verify the evidence, not merely sign a claim. Provide `buildSourceAttestationEnvelope` to both external executors; GET-only inspection accepts optional attestation path and executor ID after manifest/trust paths. The read adapter still queries the full list; an actual 200 must be fully paged/empty. Only the exact **first-page** 403 `insufficient_token_scope` with required scope `buildsources.read` may be combined with the independently signed N/A evidence. N/A is represented explicitly in the inventory and hashed across observations, not converted to an empty array. Wrong/malformed errors, second-page denial, a visible build source, proof change/expiry, unrelated inventory denial or CAS uncertainty block writes. All existing scope, independent pre-arm, absence, deadline, CAS and separate registry provenance requirements remain. No claim of provider PASS until the actual new adapter is read back and independent integrated execution is verified.

