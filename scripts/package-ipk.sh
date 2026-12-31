#!/usr/bin/env bash
# Lint, build, smoke-test, package, and verify the webOS IPK and Homebrew
# manifest for com.1010010.iptv without requiring a global @webos-tools/cli.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$REPO_ROOT"

info()  { printf '[INFO] %s\n' "$1"; }
error() { printf '[ERROR] %s\n' "$1" >&2; exit 1; }

command -v node >/dev/null 2>&1 || error "Node.js is required."
command -v npm >/dev/null 2>&1 || error "npm is required."
command -v npx >/dev/null 2>&1 || error "npx is required."
command -v ar >/dev/null 2>&1 || error "ar is required to inspect the packaged IPK."
command -v tar >/dev/null 2>&1 || error "tar is required to inspect the packaged IPK."

APP_ID=$(node -e 'const a = require("./appinfo.json"); console.log(a.id);')
APP_VERSION=$(node -e 'const p = require("./package.json"); console.log(p.version);')
SERVICE_ID="${APP_ID}.service"
IPK="${APP_ID}_${APP_VERSION}_all.ipk"

info "Linting..."
npm run lint

info "Building app..."
npm run build

info "Building bundled service..."
npm run service:build

info "Running bundled service smoke test..."
npm run service:smoke

info "Packaging IPK with @webos-tools/cli@3.2.6..."
npx -y -p "@webos-tools/cli@3.2.6" ares-package --no-minify -e "*preview-libs.js" dist build/bundled-service -o .

[ -f "$IPK" ] || error "Expected IPK not found: $IPK"

info "Generating Homebrew Channel manifest..."
npm run manifest -- "$IPK"

info "Verifying IPK contents..."
AR_MEMBERS=$(ar -t "$IPK")
DATA_ARCHIVE=$(printf '%s\n' "$AR_MEMBERS" | grep -E '^data\.tar\.(gz|xz|bz2|zst)$' | head -n 1 || true)
[ -n "$DATA_ARCHIVE" ] || error "IPK is missing data.tar.* archive (members: $AR_MEMBERS)"

TAR_FLAG="-tzf"
case "$DATA_ARCHIVE" in
  *.tar.xz)  TAR_FLAG="-tJf" ;;
  *.tar.bz2) TAR_FLAG="-tjf" ;;
  *.tar.zst) TAR_FLAG="--zstd -tf" ;;
esac

# shellcheck disable=SC2086
IPK_ENTRIES=$(ar -p "$IPK" "$DATA_ARCHIVE" | tar $TAR_FLAG -)
printf '%s\n' "$IPK_ENTRIES" | grep -q "usr/palm/applications/${APP_ID}/" \
  || error "IPK is missing app directory for ${APP_ID}"
printf '%s\n' "$IPK_ENTRIES" | grep -q "usr/palm/services/${SERVICE_ID}/" \
  || error "IPK is missing service directory for ${SERVICE_ID}"

SIZE=$(ls -lh "$IPK" | awk '{print $5}')
info "Verified ${IPK} (${SIZE}) contains ${APP_ID} and ${SERVICE_ID}"
