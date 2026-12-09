#!/usr/bin/env bash
set -euo pipefail

BASE_URL="${BASE_URL:-http://127.0.0.1:3000}"
BASE_URL="${BASE_URL%/}"
TIMEOUT_SEC="${TIMEOUT_SEC:-4}"
SMOKE_WALLET="${SMOKE_WALLET:-GSMOKE7TEST7WALLET7ADDR7777777777777777777777777777777777}"

START_MS=$(date +%s%3N 2>/dev/null || echo $(( $(date +%s) * 1000 )))

fail() {
  echo "[SMOKE FAIL] $1" >&2
  exit 1
}

request() {
  local method="$1"
  local path="$2"
  local data="${3:-}"
  local tmp_body
  tmp_body=$(mktemp)
  local code
  if [ -n "$data" ]; then
    code=$(curl -sS --max-time "$TIMEOUT_SEC" -o "$tmp_body" -w "%{http_code}"       -X "$method" -H "Content-Type: application/json" -d "$data" "${BASE_URL}${path}") || {
      rm -f "$tmp_body"
      fail "${method} ${path} connection/timeout error"
    }
  else
    code=$(curl -sS --max-time "$TIMEOUT_SEC" -o "$tmp_body" -w "%{http_code}"       -X "$method" "${BASE_URL}${path}") || {
      rm -f "$tmp_body"
      fail "${method} ${path} connection/timeout error"
    }
  fi
  RESP_CODE="$code"
  RESP_BODY=$(cat "$tmp_body")
  rm -f "$tmp_body"
}

echo "[SMOKE] Target: ${BASE_URL}"

# 1. GET /health (expect 200)
request GET "/health"
if [ "$RESP_CODE" != "200" ]; then
  fail "GET /health expected 200, got ${RESP_CODE}: ${RESP_BODY}"
fi
echo "[SMOKE PASS] 1/3 GET /health -> 200"

# 2. POST /api/users with test wallet (expect 200 or 201)
request POST "/api/users" "{"walletAddress":"${SMOKE_WALLET}","role":"AFFILIATE"}"
if [ "$RESP_CODE" != "200" ] && [ "$RESP_CODE" != "201" ]; then
  fail "POST /api/users expected 200/201, got ${RESP_CODE}: ${RESP_BODY}"
fi
echo "[SMOKE PASS] 2/3 POST /api/users -> ${RESP_CODE}"

# 3. GET /api/campaigns (expect 200 JSON array)
request GET "/api/campaigns"
if [ "$RESP_CODE" != "200" ]; then
  fail "GET /api/campaigns expected 200, got ${RESP_CODE}: ${RESP_BODY}"
fi
trimmed=$(printf '%s' "$RESP_BODY" | tr -d '[:space:]')
case "$trimmed" in
  \[*\]) ;;
  *) fail "GET /api/campaigns expected JSON array, got: ${RESP_BODY}" ;;
esac
echo "[SMOKE PASS] 3/3 GET /api/campaigns -> 200 (JSON array)"

END_MS=$(date +%s%3N 2>/dev/null || echo $(( $(date +%s) * 1000 )))
ELAPSED_MS=$(( END_MS - START_MS ))
echo "[SMOKE OK] All 3 checks passed in ${ELAPSED_MS}ms"
exit 0
