#!/usr/bin/env bash
# Synthetic image smoke only. Runtime has no network and cannot send.
set -Eeuo pipefail
[[ ${B2C_MAIL_FIXTURE_SMOKE_CONFIRM:-} == synthetic-network-none ]] || exit 1
sha=$(git rev-parse HEAD)
[[ $sha =~ ^[a-f0-9]{40}$ ]] || exit 1
suffix="$(date +%s)-$$-${RANDOM}"
image="unstandard-mail-fixture-smoke:$suffix"
name="unstandard-mail-fixture-smoke-$suffix"
cleanup() {
  docker rm -f "$name" >/dev/null 2>&1 || :
  docker image rm "$image" >/dev/null 2>&1 || :
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
docker build -f ops/rehearsal/MailFixture.Dockerfile --build-arg RELEASE_SHA="$sha" -t "$image" .
[[ $(docker image inspect --format '{{json .Config.Volumes}}' "$image") == null ]]
[[ $(docker image inspect --format '{{.Config.User}}' "$image") == postgres ]]
run="11111111-1111-4111-8111-111111111111"
host="unstandard-rehearsal-${run//-/}.onrender.com"
origin="https://$host"
docker run -d --name "$name" --network none --memory 512m \
  -e RENDER=true -e RENDER_SERVICE_ID=srv-smoke -e B2C_PRIVATE_EXPECT_SERVICE_ID=srv-smoke \
  -e B2C_PRIVATE_MAIL_RUN_ID="$run" -e RENDER_EXTERNAL_HOSTNAME="$host" \
  -e RENDER_EXTERNAL_URL="$origin" -e B2C_ORIGIN="$origin" "$image" >/dev/null
probe() {
  docker exec "$name" node --input-type=module -e '
import {request} from "node:http";
const path=process.argv[1], want=Number(process.argv[2]);
const req=request({host:"127.0.0.1",port:10000,path,headers:{
host:process.env.RENDER_EXTERNAL_HOSTNAME,"x-forwarded-proto":"https"},
signal:AbortSignal.timeout(3000)},res=>{
const good=res.statusCode===want &&
(path!=="/healthz" || res.headers["x-mail-fixture-revision"]===process.env.GITHUB_SHA);
res.resume();res.on("end",()=>process.exit(good?0:1));
});req.on("error",()=>process.exit(1));req.end();
' "$1" "$2"
}
ready=false
for _ in {1..60}; do
  if probe /healthz 204 >/dev/null 2>&1; then ready=true; break; fi
  sleep 2
done
[[ $ready == true ]] || { docker logs --tail 10 "$name" >&2; exit 1; }
probe /readyz 503
docker exec "$name" bash -c '
set -e
test -f /app/scripts/verify-protected-https.mts
test -f /app/ops/rehearsal/private-resend-shell.sh
test ! -e /app/ops/recovery
test -z "${B2C_TEST_RESEND_KEY+x}"
test "$(psql -X -h 127.0.0.1 -p 5432 -U postgres -d unstandard_b2c -Atc "select current_setting('\''server_version_num'\'')::int/10000=17 and current_setting('\''listen_addresses'\'')='\''127.0.0.1'\''")" = t
test "$(psql -X -h 127.0.0.1 -p 5432 -U postgres -d unstandard_b2c -Atc "select count(*) from b2c.orders")" = 0
'
[[ $(docker inspect --format '{{.HostConfig.NetworkMode}}' "$name") == none ]]
docker stop -t 20 "$name" >/dev/null
printf '%s\n' 'mail_fixture_synthetic_image_smoke_pass_no_mail_attempted'
