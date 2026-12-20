# Neon PITR: evidence required before creating a restore branch

Build one private packet. Each line is a reference to observed evidence, not a checkbox to self-certify. Keep keys, connection strings, customer data and private file paths out of Git and the packet. Do not modify the shared Launch organization, weaken retirement guards, or use an existing candidate based on its name.

| Gate | Traceable evidence required |
| --- | --- |
| Revision and migration | Pinned release SHA, relevant CI and fixture/migration digest. |
| Synthetic source | Exact organization, project, and source branch IDs cross-checked in read-only provider metadata; PostgreSQL 17; clean creation receipt with no customer parent lineage; immutable first-seed receipt binding these IDs and the exact synthetic fixture digest to the seed run. Record only 104 expected expirables and active/settlement control counts; a current empty database is not origin evidence. |
| Chronology | Source history window with margin. First seed committed at or before the exact UTC restore point, which must precede the first deletion commit and the restore request. Preserve the provider's timestamp precision. |
| Scope and duration | Approved run ID, project and source IDs, unique leaf name, exact intended parent timestamp, requested compute ceiling and expiry within the run-wide deadline. |
| Independent cleanup and spend | Before the first resource create: independently observable persisted 20-hour alarm, scoped cleanup authority, 24-hour deadline and all-in worst-case incremental cost below USD 7 (USD 3 or less preferred). Branch TTL, job timeout and budget alerts are not whole-run cleanup proofs. |
| Independent ledger | Distinct authority boundary, signed checkpoint receipt/generation and approved replay mode. References/hashes only. |

1. Stop if any prerequisite lacks evidence. The current restore entry point is not a dry run: `apps/b2c/server/recovery-preflight.mts` contacts the authority and database, and `apps/b2c/server/recovery-neon.mts` checks the restored target's ancestry and timestamp but does not establish original seed provenance.
2. Once the packet passes, submit one [Neon create-branch request](https://neon.com/docs/reference/api/branches/create-project-branch) matching the reservation. For an uncertain response, inspect complete provider metadata only inside the reserved synthetic project. Require a single match on name, project, parent ID, exact normalized parent timestamp, expiry and creation window. An empty/partial list or name alone does not justify another POST. Leave the independent cleanup armed, mark the result ambiguous and stop if unresolved; reconciliation does not grant permission to delete the leaf outside the scoped cleanup.
3. Record returned leaf/direct endpoint IDs, confirm existing approval and fencing checks, then run `node apps/b2c/scripts/replay-neon-recovery.mts --execute <private-approval.json> --rehearsal`. Record restored 104, replay 0 remaining, repeat 0 mutations, preserved controls, observed RTO/RPO and provider-confirmed teardown separately. No PASS from documentation alone.
