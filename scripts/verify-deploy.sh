#!/usr/bin/env bash
# Verify local (default) or public origin: 6 URLs 200, bundle matches dist, SPA/next/sw present.
# Usage: scripts/verify-deploy.sh [BASE_URL [USER PASS]]
set -uo pipefail
cd "$(dirname "$0")/.."
BASE="${1:-http://127.0.0.1:8611}"
USER_="${2:-daybook}"
if [ -n "${3:-}" ]; then PASS="$3"; else PASS="$(grep -oP 'DAYBOOK_BASIC_AUTH_PASS=\K.*' /opt/data/secrets/daybook.env 2>/dev/null || true)"; fi
C=(-sS -m 12)
if [ -n "$PASS" ]; then C+=(-u "$USER_:$PASS"); fi
fail=0
check() {
  local u="$1" want="${2:-200}" code
  code=$(curl "${C[@]}" -o /tmp/vd-body -w '%{http_code}' "$BASE$u" || echo 000)
  if [ "$code" != "$want" ]; then echo "FAIL $code (want $want) $u"; fail=1; else echo "ok   $code $u"; fi
}
ROOT_ASSET=$(grep -oE 'assets/index-[A-Za-z0-9_-]+\.js' dist/index.html | head -1)
NEXT_ASSET=$(grep -oE 'assets/index-[A-Za-z0-9_-]+\.js' dist/next/index.html | head -1)
if [ -z "$NEXT_ASSET" ] || [ ! -f dist/next/index.html ]; then echo "FAIL dist/next/index.html missing or no entry asset (run deploy:next)"; exit 1; fi
check /healthz
if ! curl "${C[@]}" "$BASE/healthz" | grep -q '"ok":true'; then echo "FAIL /healthz is not backend JSON"; fail=1; fi
check /
check /index.html
check /sw.js
check /next/
check /"$ROOT_ASSET" 200
check /next/"$NEXT_ASSET" 200
# Bundle identity: public/local index must point to the built asset
curl "${C[@]}" "$BASE/" -o /tmp/vd-root || true
if ! grep -q "$ROOT_ASSET" /tmp/vd-root; then echo "FAIL root HTML does not reference $ROOT_ASSET"; fail=1; fi
curl "${C[@]}" "$BASE/next/" -o /tmp/vd-next || true
if ! grep -q "$NEXT_ASSET" /tmp/vd-next; then echo "FAIL next HTML does not reference $NEXT_ASSET"; fail=1; fi
if [ "$fail" != 0 ]; then
  echo "--- nginx diagnosis (host container) ---"
  echo "ls /usr/share/nginx/html; readlink -f /usr/share/nginx/html; stat -c '%a %U:G %n' /usr/share/nginx/html /usr/share/nginx/html/assets"
  echo "If root mount points to daybook/dist and dist was recreated: docker restart <daybook-nginx>."
  exit 1
fi
echo "verify-deploy OK: $BASE ($ROOT_ASSET / $NEXT_ASSET)"
