# Neon Launch Viewer-only metadata probe (private runner)

This probe is GET-only. It does not create or retire resources, grant authority, arm recovery, approve spend or test database access. A successful output confirms the authenticated Viewer identity and the exact four-project metadata baseline. The separate observer and scheduler evidence are still required.

Prepare a private reservation JSON outside the checkout from the verified organization and membership metadata:
```json
{"org":"org-REPLACE","protectedIds":["REPLACE-1","REPLACE-2","REPLACE-3","REPLACE-4"],"actorUserId":"VIEWER-USER-UUID","actorMemberId":"VIEWER-MEMBER-UUID","observerUserId":"DISTINCT-OBSERVER-USER-UUID"}
```
Use actual IDs, not names; user ID and member ID are different. Keep the file outside Git and restrict to the private runner (mode 0600). The operator prepares it, not the owner.

One owner action: sign in as the existing Viewer account and use **Account settings > API keys** to make a dedicated personal key if one is not already available. Enter that key into the secure private no-echo prompt below, not into chat, GitHub, a shell command, public CI or a shared Admin environment. Do not issue an organization or project API key, change permissions, or invite another account. Personal keys are valid until revoked; revoke a temporary probe key when no longer needed through the same account settings. Source: https://neon.com/docs/manage/api-keys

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
