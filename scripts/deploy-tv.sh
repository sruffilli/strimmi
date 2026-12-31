#!/usr/bin/env bash
# Install (or upgrade) a packaged IPK on an LG webOS TV through its Glasshouse
# HTTP API, close any stale app instance, and optionally cold-launch the app.
# Usage: ./scripts/deploy-tv.sh <tv-ip> [--ipk <path>] [--launch]
#
# Glasshouse token is read transiently over SSH from /var/lib/tvweb/config.json
# using WEBOS_SSH_KEY (default: ~/.ssh/id_ed25519). It is never printed
# or stored on disk locally.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"

usage() {
  echo "usage: $0 <tv-ip> [--ipk <path>] [--launch]" >&2
  exit 2
}

[ $# -ge 1 ] || usage
TV="$1"
shift

case "$TV" in
  ""|-*) usage ;;
esac

IPK=""
LAUNCH=0
while [ $# -gt 0 ]; do
  case "$1" in
    --ipk)
      [ $# -ge 2 ] || usage
      IPK="$2"
      shift 2
      ;;
    --launch)
      LAUNCH=1
      shift
      ;;
    *)
      usage
      ;;
  esac
done

APP_ID=$(node -e 'console.log(require(process.argv[1]).id)' "$REPO_ROOT/appinfo.json")
APP_VERSION=$(node -e 'console.log(require(process.argv[1]).version)' "$REPO_ROOT/package.json")

if [ -z "$IPK" ]; then
  IPK="$REPO_ROOT/${APP_ID}_${APP_VERSION}_all.ipk"
fi
[ -f "$IPK" ] || { echo "deploy: IPK not found: $IPK" >&2; exit 1; }

SSH_KEY="${WEBOS_SSH_KEY:-$HOME/.ssh/id_ed25519}"
SSH_CMD=(ssh -i "$SSH_KEY" -o IdentitiesOnly=yes -o BatchMode=yes -o ConnectTimeout=6
         -o StrictHostKeyChecking=accept-new "root@$TV")

api() { curl -fsS --max-time 60 "$@"; }

json_field() {
  node -e '
    var fs = require("fs");
    var key = process.argv[1];
    try {
      var data = JSON.parse(fs.readFileSync(0, "utf8"));
      var val = data && data[key];
      process.stdout.write(val == null ? "" : String(val));
    } catch (_) {}
  ' "$1"
}

TOKEN=$("${SSH_CMD[@]}" "/usr/bin/node -e 'console.log(require(\"/var/lib/tvweb/config.json\").token||\"\")'")
[ -n "$TOKEN" ] || { echo "deploy: no Glasshouse token found on $TV" >&2; exit 1; }

BASE="http://$TV:8080"
echo "uploading $(basename "$IPK") to $TV ..."
api -X POST -H 'Content-Type: application/octet-stream' --data-binary "@$IPK" \
  "$BASE/api/apps/install/upload?k=$TOKEN" >/dev/null

STATE=""
ST=""
for _ in $(seq 1 90); do
  ST=$(api "$BASE/api/apps/install/status?k=$TOKEN")
  STATE=$(printf '%s' "$ST" | json_field state)
  case "$STATE" in awaiting-confirm|installed|error|interrupted) break ;; esac
  sleep 2
done

if [ "$STATE" = "awaiting-confirm" ]; then
  JOB_ID=$(printf '%s' "$ST" | json_field jobId)
  [ -n "$JOB_ID" ] || { echo "deploy: missing jobId in awaiting-confirm status: $ST" >&2; exit 1; }
  CONFIRM_BODY=$(node -e 'process.stdout.write(JSON.stringify({ jobId: process.argv[1] }))' "$JOB_ID")
  api -X POST -H 'Content-Type: application/json' -d "$CONFIRM_BODY" \
    "$BASE/api/apps/install/confirm?k=$TOKEN" >/dev/null

  for _ in $(seq 1 90); do
    ST=$(api "$BASE/api/apps/install/status?k=$TOKEN")
    STATE=$(printf '%s' "$ST" | json_field state)
    case "$STATE" in installed|error|interrupted) break ;; esac
    sleep 2
  done
fi

[ "$STATE" = "installed" ] || { echo "deploy: install on $TV ended as '$STATE': $ST" >&2; exit 1; }
echo "installed $(basename "$IPK") on $TV"

# webOS keeps the previous instance suspended across in-place upgrades; close
# it via luna-send (wrapped in node so stdout works over SSH) so the next
# launch loads the new bundle.
echo "closing stale ${APP_ID} instance on $TV ..."
"${SSH_CMD[@]}" "node -e '
  var cp = require(\"child_process\");
  var id = process.argv[1];
  try {
    var out = cp.execFileSync(
      \"/usr/bin/luna-send\",
      [\"-n\", \"1\", \"-f\", \"luna://com.webos.applicationManager/closeByAppId\", JSON.stringify({ id: id })],
      { encoding: \"utf8\" }
    );
    process.stdout.write(out);
  } catch (err) {
    var msg = (err.stdout || \"\") + (err.stderr || \"\");
    if (msg) process.stdout.write(msg);
  }
' '$APP_ID'"

if [ "$LAUNCH" -eq 1 ]; then
  sleep 1
  echo "launching ${APP_ID} on $TV ..."
  LAUNCH_BODY=$(node -e 'process.stdout.write(JSON.stringify({ action: "launch_app", value: process.argv[1] }))' "$APP_ID")
  api -X POST -H 'Content-Type: application/json' -d "$LAUNCH_BODY" \
    "$BASE/api/control?k=$TOKEN"
  echo
fi
