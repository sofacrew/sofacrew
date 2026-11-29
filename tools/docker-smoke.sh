#!/bin/sh
# End-to-end check of the Docker image, used by the CI and runnable by hand:
#
#   sh tools/docker-smoke.sh              builds the image, then runs the checks
#   SOFACREW_SMOKE_SKIP_BUILD=1 sh ...    reuses the image already built
#
# It starts the image with the same hardening as compose.yaml (read-only filesystem, no
# capabilities), lets it do real work on a short synthetic video (no file of yours is used),
# and checks: the generated password, the admin lock, a real encode with the ffmpeg inside
# the image, the master playlist, and the room-token protection of the media files.
# Everything it creates (container, volumes) is removed at the end.
set -eu

# Git Bash on Windows would rewrite arguments that look like paths ("/app/media").
export MSYS_NO_PATHCONV=1

IMAGE="${1:-sofacrew:smoke}"
PORT="${SOFACREW_SMOKE_PORT:-18090}"
NAME="sofacrew-smoke-$$"
BASE="http://127.0.0.1:$PORT"
FILE="Smoke Test - S01E01 - Sample.mkv"

cleanup() {
  docker rm -f "$NAME" >/dev/null 2>&1 || true
  docker volume rm "$NAME-media" "$NAME-cache" "$NAME-data" "$NAME-config" >/dev/null 2>&1 || true
}
trap cleanup EXIT

step() { echo "== $*"; }
fail() {
  echo "FAIL: $*" >&2
  echo "--- last container log lines:" >&2
  docker logs "$NAME" 2>&1 | tail -30 >&2 || true
  exit 1
}

# Reads one value from JSON on stdin by a dotted path ("files.0.status").
json() {
  node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{let v=JSON.parse(s);for(const k of process.argv[1].split('.'))v=v?.[k];console.log(v??'')})" "$1"
}
# HTTP status code of a request (the body comes first, the code is the last 3 characters;
# no "-o /dev/null" so that it also works with the native curl of Git Bash on Windows).
status_of() { curl -s -w '%{http_code}' --path-as-is "$@" | tail -c 3; }

if [ "${SOFACREW_SMOKE_SKIP_BUILD:-0}" != "1" ]; then
  step "building the image"
  docker build -q -t "$IMAGE" . >/dev/null
fi

step "making a 12 second synthetic video with two audio tracks"
docker volume create "$NAME-media" >/dev/null
docker run --rm -v "$NAME-media:/app/media" --entrypoint ffmpeg "$IMAGE" -y -loglevel error \
  -f lavfi -i testsrc2=size=1280x720:rate=24:duration=12 \
  -f lavfi -i sine=frequency=440:duration=12 -f lavfi -i sine=frequency=880:duration=12 \
  -map 0:v -map 1:a -map 2:a -c:v libx264 -preset veryfast -pix_fmt yuv420p -c:a aac \
  -metadata:s:a:0 language=eng -metadata:s:a:1 language=jpn \
  "/app/media/$FILE"

step "starting the container (read-only, no capabilities)"
docker run -d --name "$NAME" -p "127.0.0.1:$PORT:8080" \
  -v "$NAME-media:/app/media:ro" -v "$NAME-cache:/app/cache" -v "$NAME-data:/app/data" -v "$NAME-config:/app/config" \
  --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges:true "$IMAGE" >/dev/null

i=0
until curl -fs "$BASE/" >/dev/null; do
  i=$((i + 1))
  [ "$i" -le 60 ] || fail "the server did not answer within 2 minutes"
  sleep 2
done
echo "answers on $BASE"

step "the generated host password"
PASSWORD=$(docker exec "$NAME" node -e "process.stdout.write(JSON.parse(require('fs').readFileSync('config/config.json','utf8')).hostPassword)")
[ "${#PASSWORD}" -ge 20 ] || fail "no strong password was generated"
if docker logs "$NAME" 2>&1 | grep -qF "$PASSWORD"; then fail "the password was written to the logs"; fi
[ "$(status_of "$BASE/api/admin/files")" = "401" ] || fail "the admin API answers without a password"
[ "$(status_of -H 'x-host-password: wrong' "$BASE/api/admin/files")" = "401" ] || fail "the admin API accepts a wrong password"
echo "generated, not in the logs, admin API locked"

step "a real encode with the ffmpeg inside the image"
LISTING=$(curl -fs -H "x-host-password: $PASSWORD" "$BASE/api/admin/files")
[ "$(printf '%s' "$LISTING" | json files.0.relativePath)" = "$FILE" ] || fail "the video is not listed"
MEDIA_ID=$(printf '%s' "$LISTING" | json files.0.mediaId)
curl -fs -X POST -H "x-host-password: $PASSWORD" -H 'content-type: application/json' \
  -d "{\"relativePath\":\"$FILE\"}" "$BASE/api/admin/files/encode" >/dev/null
i=0
while :; do
  STATE=$(curl -fs -H "x-host-password: $PASSWORD" "$BASE/api/admin/files" | json files.0.status)
  [ "$STATE" != "ready" ] || break
  [ "$STATE" != "error" ] || fail "the encode failed"
  i=$((i + 1))
  [ "$i" -le 90 ] || fail "the encode did not finish within 3 minutes (state: $STATE)"
  sleep 2
done
echo "encoded"

step "the master playlist has its video variant (ffmpeg 5.1 leaves it out on its own)"
MASTER=$(docker exec "$NAME" cat "/app/cache/$MEDIA_ID/hls/master.m3u8")
printf '%s\n' "$MASTER" | grep -q '^#EXT-X-STREAM-INF:' || fail "no #EXT-X-STREAM-INF line in master.m3u8"
printf '%s\n' "$MASTER" | grep -q '^#EXT-X-MEDIA:TYPE=AUDIO' || fail "no audio rendition in master.m3u8"
echo "video variant and audio renditions present"

step "room token protection"
ROOM=$(curl -fs -X POST -H "x-host-password: $PASSWORD" -H 'content-type: application/json' \
  -d "{\"mediaId\":\"$MEDIA_ID\"}" "$BASE/api/rooms")
TOKEN=$(printf '%s' "$ROOM" | json token)
[ -n "$TOKEN" ] || fail "no room token returned"
[ "$(status_of "$BASE/media/$MEDIA_ID/hls/master.m3u8?token=$TOKEN")" = "200" ] || fail "the room token does not open the playlist"
[ "$(status_of "$BASE/media/$MEDIA_ID/hls/master.m3u8")" = "403" ] || fail "the playlist opens without a token"
[ "$(status_of "$BASE/media/$MEDIA_ID/..%2F..%2Fconfig%2Fconfig.json?token=$TOKEN")" = "400" ] || fail "a path traversal attempt was not refused"
echo "token required, traversal refused"

echo "Docker smoke test passed."
