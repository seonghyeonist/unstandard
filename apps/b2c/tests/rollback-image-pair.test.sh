#!/usr/bin/env bash
# No Docker daemon required. Exercises the rollback helper against an isolated stub.
set -euo pipefail
script=$(cd -- "$(dirname -- "$0")/../ops" && pwd)/rollback-image-pair.sh
root=$(mktemp -d)
trap 'rm -rf -- "$root"' EXIT
cd -- "$root"
mkdir bin src dest
cat > bin/docker <<'DOCKER'
#!/usr/bin/env bash
set -eu
case "$2" in
  inspect)
    id=${@: -1}
    [[ -f "$FAKE_STATE/$id" ]] || exit 1
    if [[ "$#" -gt 3 ]]; then cat "$FAKE_STATE/$id"; fi
    ;;
  save) cat "$FAKE_STATE/$3" "$FAKE_STATE/$4" ;;
  load)
    echo hit >> "$FAKE_LOG"
    while read -r id sha; do printf '%s %s\n' "$id" "$sha" > "$FAKE_STATE/$id"; done < "$4"
    ;;
  *) exit 3 ;;
esac
DOCKER
chmod +x bin/docker
export PATH="$root/bin:$PATH" B2C_ROLLBACK_ISOLATION_CONFIRM=synthetic-rehearsal FAKE_STATE="$root/src" FAKE_LOG="$root/load.log"
printf -v c '%040d' 1; printf -v p '%040d' 2
printf -v x 'sha256:%064d' 1; printf -v y 'sha256:%064d' 2
printf '%s %s\n' "$x" "$c" > "src/$x"
printf '%s %s\n' "$y" "$p" > "src/$y"
call() { bash "$script" "$1" bundle test "$c" "$x" "$p" "$y" "$2"; }
reject() {
  local reason=$1
  shift
  if "$@" > result 2>&1; then printf 'expected command to fail: %s\n' "$*" >&2; exit 1; fi
  if [[ -n $reason ]]; then grep -Fq "$reason" result; fi
}
unset B2C_ROLLBACK_ISOLATION_CONFIRM
reject 'synthetic-only Docker daemon required' call export -
test ! -e bundle
export B2C_ROLLBACK_ISOLATION_CONFIRM=synthetic-rehearsal
printf '%s %s\n' "$y" "$c" > "src/$y"
reject 'image identity or revision mismatch' call export -
test ! -e bundle
printf '%s %s\n' "$y" "$p" > "src/$y"
call export - > report
digest=$(sed -n 's/^archive_sha256=//p' report)
export FAKE_STATE="$root/dest"
printf -v bad '%064d' 0
reject 'archive digest mismatch' call verify-load "$bad"
test ! -e load.log
call verify-load "$digest" | grep -Fx 'mode=verify-load'
test "$(wc -l < load.log)" = 1
reject 'image already present on destination' call verify-load "$digest"
test "$(wc -l < load.log)" = 1
rm -- "dest/$x" "dest/$y"
printf '%s %s\n' "$x" "$c" > bundle/images.tar
missing=$(sha256sum < bundle/images.tar); missing=${missing%% *}
reject '' call verify-load "$missing"
test "$(wc -l < load.log)" = 2
printf '%s\n' 'PASS: isolation guard, source revision, fresh destination, archive digest, missing image'

