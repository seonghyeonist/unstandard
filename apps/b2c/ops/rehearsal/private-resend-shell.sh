#!/usr/bin/env bash
# Run only in the paid, independently reserved Render web service's provider Shell.
# The owner types the temporary sending credential and actual Gmail receipt directly.
# OAuth is distinct: only a signed independently held-access receipt is accepted by the fixture.
set +x
set -uo pipefail
umask 077
fail() { printf '%s\n' "$1" >&2; exit 1; }
[[ -t 0 && -t 1 && -t 2 ]] || fail "private_mail_shell_requires_tty"
[[ ${RENDER:-} == true && ${RENDER_SERVICE_ID:-} =~ ^srv-[a-z0-9]+$ &&
   ${RENDER_SERVICE_ID:-} == "${B2C_PRIVATE_EXPECT_SERVICE_ID:-}" ]] || fail "private_mail_service_mismatch"
[[ ! -v CI && ! -v GITHUB_ACTIONS && ! -v B2C_TEST_RESEND_KEY &&
   ! -v B2C_PRIVATE_MAIL_LEDGER &&
   -n ${B2C_MAIL_CONTROL_URL:-} && -n ${B2C_MAIL_CONTROL_HOST:-} &&
   ${B2C_PRIVATE_MAIL_LEDGER_CONFIRM:-} == same-private-durable-run-ledger &&
   ${B2C_PRIVATE_SHELL_CONFIRM:-} == owner-approved-provider-shell-dummy-verified &&
   ${B2C_PRIVATE_OBSERVER_RECEIPT_SHA256:-} =~ ^[a-f0-9]{64}$ &&
   ${B2C_PRIVATE_RECOVERY_CONFIRM:-} == single-recovery-email-to-approved-inbox &&
   ${B2C_PAYMENT_MODE:-} == sandbox &&
   ${B2C_TEST_MAIL_FROM:-} == rehearsal@unstandard.app &&
   ${B2C_PRIVATE_RESEND_KEY_SCOPE:-} =~ ^(verified-domain-sending-access|verified-domain-oauth-emails-send)$ &&
   ${B2C_PRIVATE_RESEND_DOMAIN_ID:-} =~ ^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$ &&
   ${NODE_TLS_REJECT_UNAUTHORIZED:-} != 0 &&
   ${GITHUB_SHA:-} =~ ^[a-f0-9]{40}$ &&
   ${B2C_PRIVATE_MAIL_RUN_ID:-} =~ ^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$ ]] ||
  fail "private_mail_shell_preflight_failed"
expected_origin="https://unstandard-rehearsal-${B2C_PRIVATE_MAIL_RUN_ID//-/}.onrender.com"
[[ ${B2C_ORIGIN:-} == "$expected_origin" && ${RENDER_EXTERNAL_URL:-} == "$expected_origin" &&
   ${RENDER_EXTERNAL_HOSTNAME:-} == "${expected_origin#https://}" ]] ||
  fail "private_mail_origin_mismatch"
[[ -f scripts/verify-protected-https.mts ]] || fail "private_mail_fixture_missing"
# Check the same Gmail-only envelope as the observer before accepting secrets.
[[ ${B2C_TEST_INBOX:-} =~ ^[a-zA-Z0-9_+-]+(\.[a-zA-Z0-9_+-]+)*@[gG][mM][aA][iI][lL]\.[cC][oO][mM]$ &&
   ${#B2C_TEST_INBOX} -le 254 ]] || fail "private_mail_shell_preflight_failed"
for name in $(compgen -e); do
  case "$name" in B2C_*REFRESH_TOKEN*|B2C_*CLIENT_SECRET*|B2C_LIVE_*|B2C_POLAR_*|B2C_CLOUDFLARED|B2C_PINGGY_FREE|B2C_LOCALHOST_RUN|B2C_LOCAL_MAIL_SINK)
    fail "private_mail_forbidden_configuration";;
  esac
done

pid= input= output=
tty_state=$(stty -g) || fail "private_mail_tty_state_unavailable"
cleanup() {
  stty "$tty_state" 2>/dev/null || :
  unset key receipt line
  if [[ -n $input ]]; then exec {input}>&-; fi
  if [[ -n $output ]]; then exec {output}<&-; fi
  if [[ -n $pid ]]; then
    if kill -TERM "$pid" 2>/dev/null; then
      for _ in {1..10}; do
        kill -0 "$pid" 2>/dev/null || break
        sleep 1
      done
      kill -KILL "$pid" 2>/dev/null || :
    fi
    wait "$pid" 2>/dev/null || :
  fi
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
# Disable echo before emitting the prompt, not after it.
stty -echo || fail "private_mail_tty_echo_disable_failed"
if [[ $B2C_PRIVATE_RESEND_KEY_SCOPE == verified-domain-oauth-emails-send ]]; then
  printf '%s' 'Paste the independently held, temporary OAuth access token ONLY (hidden), then Enter: ' >&2
else
  printf '%s' 'Paste the temporary Resend Sending Access key (hidden), then Enter: ' >&2
fi
IFS= read -r -s -t 180 key || fail "private_mail_key_input_unavailable"
stty "$tty_state" || fail "private_mail_tty_restore_failed"
printf '\n' >&2
if [[ $B2C_PRIVATE_RESEND_KEY_SCOPE == verified-domain-oauth-emails-send ]]; then
  [[ ${#key} -le 8192 && $key =~ ^[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+$ ]] || fail "private_mail_key_input_invalid"
else
  [[ $key =~ ^re_[a-zA-Z0-9_-]{8,256}$ ]] || fail "private_mail_key_input_invalid"
fi
# The key is not in the command line or in the service configuration. Only the
# short-lived harness child gets it. Do not log raw child stdout/stderr.
coproc MAIL_FIXTURE {
  export B2C_TEST_RESEND_KEY="$key"
  unset key
  exec node scripts/verify-protected-https.mts --private-resend-recovery
} 2>/dev/null
unset key
pid=${MAIL_FIXTURE_PID:-}
[[ -n $pid && -v MAIL_FIXTURE[0] && -v MAIL_FIXTURE[1] ]] || fail "private_mail_fixture_launch_failed"
exec {output}<&"${MAIL_FIXTURE[0]}"
exec {input}>&"${MAIL_FIXTURE[1]}"
accepted_prefix='{"revision":"'${GITHUB_SHA}'","resendAccepted":1,"providerReceiptId":"'
accepted_suffix='"}'
receipt_id= waiting= verified=
closed='{"revision":"'${GITHUB_SHA}'","privateLoopbackClosed":true,"providerTeardownRequired":true}'
receipt_prompted=0
receipt_verified=0
loopback_closed=0
printf '%s\n' 'Fixture started; leave this Shell open until it completes.'
deadline=$((SECONDS + 900))
while :; do
  remaining=$((deadline - SECONDS))
  (( remaining > 0 )) || fail "private_mail_fixture_timeout_do_not_retry"
  read_status=0
  IFS= read -r -t "$remaining" line <&"$output" || read_status=$?
  if (( read_status != 0 )); then
    (( read_status == 1 )) || fail "private_mail_fixture_timeout_do_not_retry"
    break
  fi
  if [[ $line == "$accepted_prefix"*"$accepted_suffix" ]]; then
    [[ -z $receipt_id && $receipt_prompted == 0 && $loopback_closed == 0 ]] ||
      fail "private_mail_duplicate_provider_receipt"
    receipt_id=${line#"$accepted_prefix"}
    receipt_id=${receipt_id%"$accepted_suffix"}
    [[ ${#receipt_id} == 36 && $receipt_id =~ ^[a-fA-F0-9]{8}(-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}$ ]] ||
      fail "private_mail_provider_receipt_invalid"
    waiting='{"revision":"'${GITHUB_SHA}'","resendAccepted":1,"providerReceiptId":"'$receipt_id'","waitingForPrivateInboxReceipt":true}'
    verified='{"revision":"'${GITHUB_SHA}'","transport":"resend","resendAccepted":1,"providerReceiptId":"'$receipt_id'","privateReceiptClaimVerified":true,"simultaneousClaims":[200,404],"replay":404,"sameCard":true,"expiredAfter15m":404,"expiry":"same-fixture-clock-advanced-local-capture"}'
    # Preserve a known non-bearer ID even if a later worker assertion fails.
    printf 'Resend accepted receipt ID: %s\n' "$receipt_id"
  elif [[ -n $waiting && $line == "$waiting" ]]; then
    [[ $receipt_prompted == 0 && $loopback_closed == 0 ]] || fail "private_mail_duplicate_receipt_prompt"
    receipt_prompted=1
    stty -echo || fail "private_mail_tty_echo_disable_failed"
    printf '%s' 'Open the actual approved Gmail message; paste its complete recovery URL (hidden), then Enter: ' >&2
    IFS= read -r -s -t 450 receipt || fail "private_mail_receipt_input_unavailable"
    stty "$tty_state" || fail "private_mail_tty_restore_failed"
    printf '\n' >&2
    [[ ${#receipt} -le 512 && $receipt == "$expected_origin/recover?lang=ko#token="* ]] ||
      fail "private_mail_receipt_input_invalid"
    printf '%s\n' "$receipt" >&"$input" || fail "private_mail_receipt_pipe_closed"
    unset receipt
    exec {input}>&-
    input=
  elif [[ -n $verified && $line == "$verified" ]]; then
    [[ $receipt_prompted == 1 && $receipt_verified == 0 && $loopback_closed == 0 ]] ||
      fail "private_mail_receipt_order_invalid"
    receipt_verified=1
  elif [[ $line == "$closed" ]]; then
    [[ $receipt_verified == 1 && $loopback_closed == 0 ]] || fail "private_mail_receipt_order_invalid"
    loopback_closed=1
  elif [[ $line == *'"resendAccepted"'* || $line == *'"providerReceiptId"'* ||
          $line == *'"waitingForPrivateInboxReceipt"'* || $line == *'"privateReceiptClaimVerified"'* ||
          $line == *'"privateLoopbackClosed"'* || $line == *'"providerTeardownRequired"'* ]]; then
    # Unrelated diagnostics are suppressed. A foreign or malformed proof cannot
    # be ignored and then repaired by a second sequence for the expected run.
    fail "private_mail_unexpected_marker_do_not_retry"
  fi
done
status=0
wait "$pid" || status=$?
pid=
[[ $status == 0 && $receipt_verified == 1 && $loopback_closed == 1 ]] ||
  fail "private_mail_fixture_failed_or_unconfirmed_do_not_retry"
printf '%s\n' 'Actual receipt and same-card recovery verified; duplicate/replay rejected; expiry verified with fixture clock/local capture; loopback closed.'
printf '%s\n' 'Do not retry. Independent provider credential revocation and resource disposal still required.'
