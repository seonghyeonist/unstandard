# Synthetic GHCR private registry capability (not product publication)

This opt-in test publishes only a single scratch image containing a harmless fixed-format marker and public run identifiers. It is not an application image, an infrastructure deployment, or permission to use a real secret in public CI. GitHub's current [billing policy](https://docs.github.com/en/billing/concepts/product-billing/github-packages) says GHCR container image storage/bandwidth is free; this does not authorize other paid resources. No card or PAT is used.

Trigger exactly once by a push to the existing Draft PR #102 branch `pivot/p7-p9-recovery` with a separate commit-message line:

```
[b2c-ghcr-fixture]
```

The workflow reserves `unstandard-synthetic-registry-<Actions run ID>-<attempt>-<random 128-bit nonce>`, records timestamp and pinned revision, checks authenticated package-namespace access and refuses an exact existing package, then checks again with the publisher's scoped token before the one push. The name nonce is public, but unpredictable before reservation; a 404 by itself cannot prove absence in a namespace the token cannot see. Both exact metadata paths are checked, one matching authenticated package list must work, and no known/production package name may be used.

Independent GitHub-hosted jobs use only their own ephemeral GITHUB_TOKEN. Publisher has packages:write; reader has packages:read; cleanup has packages:write (GitHub has no separate workflow delete-only scope). No repository secrets, real app images, Docker registry credential, uploaded artifacts or release assets. The reader verifies linked repository/owner IDs, actual private visibility, exactly one version/tag, immutable digest, marker content and anonymous denial. GitHub documents first publication as private and automatically connects workflow GITHUB_TOKEN publications to their repository, granting repository admin permission for package deletion ([Container registry docs](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry)). The actual package metadata and permissions must still be observed; if private-user package endpoints are unavailable, stop rather than infer success.

The independent cleanup job runs even after publisher/reader failure, independently discovers the exact one-version marker by digest, rechecks provider identity/creation time/linkage and only then deletes that individual reserved package. It requires provider 204 and two authenticated subsequent 404 observations plus registry access denial. Never blind-delete after missing/ambiguous GET. GitHub's delete is recoverable for 30 days; verified inaccessibility is not physical erasure ([REST Packages](https://docs.github.com/en/rest/packages/packages), [delete/restore policy](https://docs.github.com/en/packages/learn-github-packages/deleting-and-restoring-a-package)). If the entire workflow is cancelled, GitHub-run cleanup is not guaranteed to start. External observer must monitor the run and use the separate recovery trigger below before the 24-hour deadline. No provider-native durable cleanup claim follows from this capability test.

Recover only the original synthetic reservation (recorded in reserve log, including run/attempt, nonce, revision and epoch time) using a new push to the same branch with the exact line:

```
[b2c-ghcr-retire] <run_id> <attempt> <32-lowercase-hex-nonce> <40-lowercase-hex-original-sha> <10-digit-reserved-epoch>
```

The recovery workflow confirms the original Actions run was completed on this branch and checks the same exact provider metadata, marker and digest before deletion. If inaccessible, preserve failure evidence for owner-side cleanup rather than widening scope. Do not retry a publish under the same reservation or delete any other package.

Even a passing result is **only** a GHCR synthetic capability check. A private package linked to a public repository can have inherited workflow access; GitHub warns that forks may access private packages if a public repository is granted access ([Actions package guidance](https://docs.github.com/en/packages/managing-github-packages-using-github-actions-workflows/publishing-and-installing-a-package-with-github-actions)). Do not put real application images into this public-repository fixture workflow. Actual product artifacts require independently reviewed private package/repository access, immutable provenance, isolated registry reader credentials and separate revocation/cleanup. Render supports private GHCR images by digest with a classic PAT limited to read:packages ([Render docs](https://render.com/docs/deploying-an-image)), but safe PAT provision, registry credential binding/removal, and actual Render pull remain NOT RUN.


## Read-only diagnostic after run 51746637146

The reserve job (159969733967) failed in its authenticated namespace preflight; its identity check had already passed and its token had packages:read. Publish, verify, cleanup and retire jobs were all skipped. No package was created. The original logs did not identify whether exact GET, list HTTP status, or list schema caused the stop, and did not report an existing package. Do not repeat a publish attempt on that evidence.

For a new push to the same draft branch use the separate exact commit-message line:

```
[b2c-ghcr-read-diagnostic]
```

This marker disables reserve/publish/verify/cleanup/retire, even if another marker is present. Only the packages:read job runs. It performs GET requests on both documented authenticated-user and named-owner exact synthetic package paths and the corresponding private container list (one item). It reports fixed endpoint roles, HTTP status, and list schema categories (empty/valid, missing/mismatched visibility, missing/mismatched owner, invalid/nonarray); never package names or response bodies. No Docker commands, package mutation, credentials other than GITHUB_TOKEN, or package publication occur. A completed job with `result=blocked_no_publish` is a diagnosis, not a private registry PASS. `result=preflight_eligible_no_publish` only confirms the preflight; independently authorize a later synthetic capability run.
