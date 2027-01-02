# Neon Launch Viewer-only metadata probe (private runner)

This probe is GET-only. It does not create or retire resources, grant authority, arm recovery, approve spend or test database access. A successful output confirms the authenticated Viewer identity and the exact four-project metadata baseline. The separate observer and scheduler evidence are still required.

Prepare a private reservation JSON outside the checkout from the verified organization and membership metadata:
```json
{"org":"org-REPLACE","protectedIds":["REPLACE-1","REPLACE-2","REPLACE-3","REPLACE-4"],"actorUserId":"VIEWER-USER-UUID","actorMemberId":"VIEWER-MEMBER-UUID","observerUserId":"DISTINCT-OBSERVER-USER-UUID"}
```
Use actual IDs, not names; user ID and member ID are different. Keep the file outside Git and restrict to the private runner (mode 0600). The operator prepares it, not the owner.

V25 does not request a login, invitation or new key. The earlier Viewer key was revoked. Without an already approved independent Viewer credential, stop with BLOCKED. The following historical inventory-only procedure cannot establish compute visibility.

Use only a trusted, isolated cloud runner with an owner-accessible private terminal; no other processes/users, command tracing, secret capture, browser screenshots or session recording. If no suitable private interactive terminal exists, stop and use an approved private secret injector instead. Never ask the owner to reveal the key to the assistant. From a pinned checkout's repository root, type this Bash block. Only the private reservation's file path is passed in argv; the key is read without echo and exported only to the short-lived process. No token is written to disk or output.

```bash
(
  set +x
  set +o history 2>/dev/null || true
  ulimit -c 0
  unset NEON_API_KEY NEON_API_TOKEN UNSTANDARD_NEON_LAUNCH_VIEWER_API_KEY UNSTANDARD_NEON_LAUNCH_OBSERVER_TOKEN NODE_OPTIONS NODE_DEBUG
  trap 'unset UNSTANDARD_NEON_LAUNCH_VIEWER_API_KEY' EXIT
  read -r -p 'Private reservation JSON path: ' reservation < /dev/tty || exit 1
  read -r -s -p 'Existing Viewer personal API key (hidden): ' UNSTANDARD_NEON_LAUNCH_VIEWER_API_KEY < /dev/tty || exit 1
  printf '\n' > /dev/tty
  export UNSTANDARD_NEON_LAUNCH_VIEWER_API_KEY
  node --input-type=module - "$reservation" <<'NODE'
try {
  const {readFile}=await import("node:fs/promises");
  const {readLaunchViewerActor}=await import("./apps/b2c/ops/recovery/launch-viewer-api.mjs");
  const reservation=JSON.parse(await readFile(process.argv[2],"utf8"));
  await readLaunchViewerActor(reservation);
  process.stdout.write("VIEWER_METADATA_PASS\n");
} catch {
  process.stdout.write("VIEWER_METADATA_BLOCKED\n");
  process.exitCode=1;
} finally {
  delete process.env.UNSTANDARD_NEON_LAUNCH_VIEWER_API_KEY;
}
NODE
)
```

Never paste raw responses, error stacks, provider identities, keys or environment output into chat. Record only the redacted status, run time, pinned commit and trusted private evidence reference. A BLOCKED result is not evidence that an identity or project is absent; stop rather than switch to the Admin credential or bypass checks. The key is needed only in an independently controlled runtime; revoking it is separate from later retirement evidence. Never reuse the probe result as a signed arm receipt.

## V25 compute visibility (separate, currently unmeasured)

In a private Viewer process only, call verifyLaunchViewerCompute(reservation, observer, pin) with the independently attested observer packet. Pin exactly one existing protected projectId, branchId, endpointId and the historical five-minute creation window start (UTC epoch milliseconds from independent records) before the request. Missing records block the test. Never derive the window from the response. Preserve only the returned mode or the generic failure. No credentials, IDs, timestamps or raw objects go to logs.

After identity, paginated inventory and membership checks, the same Viewer reader may GET only the pinned [endpoint list](https://neon.com/docs/reference/api/endpoints/list-project-endpoints). Require one endpoint, one writable compute, size 1, no readable secondary, and both UTC creation times in the window. Any pagination or extra envelope fields stop the probe. The public schema does not guarantee nested group metadata. An Admin result or a project creation example cannot supply this evidence. A pass does not authorize DB access, creation, PITR or spend. The separate Launch envelope still enforces capacity and same-UTC-month limits.

## V27 observer packet consistency

The separate observer adapter requires effective ADMIN on the four baseline projects while the runtime must independently enforce GET-only access. The actor-side packet check now independently requires the same effective ADMIN on the observer's inventory and its row in each project's membership list. The member IDs must be valid and unique within each list, and the observer's organization member ID must remain the same across all four projects and distinct from actor/observer user IDs and actor member ID. The attested `readOnly` flag alone is never sufficient and ADMIN metadata does not grant a credential or actual write authority. Negative regressions prove that inconsistent packets cannot reach the protected endpoint GET. No new Viewer credential or provider write was used.
