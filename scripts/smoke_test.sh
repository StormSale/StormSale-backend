#!/usr/bin/env bash
set -euo pipefail

BASE_URL="${BASE_URL:-http://127.0.0.1:3001}"
TIMEOUT="${SMOKE_TIMEOUT:-10}"
TEST_WALLET="${SMOKE_TEST_WALLET:-GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF}"

echo "[smoke] Target: ${BASE_URL} (timeout=${TIMEOUT}s)"

check_step() {
  local label="$1"
  local method="$2"
  local path="$3"
  local expected_code="$4"
  local body="${5:-}"
  local tmp_body
  tmp_body="$(mktemp)"

  local code
  if [[ -n "$body" ]]; then
    code="$(curl -sS --max-time "$TIMEOUT" -o "$tmp_body" -w '%{http_code}' \
      -X "$method" -H 'Content-Type: application/json' \
      -d "$body" "${BASE_URL}${path}")" || { rm -f "$tmp_body"; echo "[smoke] FAIL ${label}: curl error"; exit 1; }
  else
    code="$(curl -sS --max-time "$TIMEOUT" -o "$tmp_body" -w '%{http_code}' \
      -X "$method" "${BASE_URL}${path}")" || { rm -f "$tmp_body"; echo "[smoke] FAIL ${label}: curl error"; exit 1; }
  fi

  local resp
  resp="$(cat "$tmp_body")"
  rm -f "$tmp_body"

  if [[ "$code" != "$expected_code" ]]; then
    echo "[smoke] FAIL ${label}: expected HTTP ${expected_code}, got HTTP ${code} (body: ${resp})"
    exit 1
  fi

  LAST_BODY="$resp"
  echo "[smoke] PASS ${label} (HTTP ${code})"
}

# 1. GET /health (expect 200 OK)
check_step "GET /health" "GET" "/health" "200"
if [[ "$LAST_BODY" != *'"status":"OK"'* && "$LAST_BODY" != *'"status": "OK"'* ]]; then
  echo "[smoke] FAIL GET /health: unexpected payload: ${LAST_BODY}"
  exit 1
fi

# 2. POST /api/users with test wallet (expect 200)
check_step "POST /api/users" "POST" "/api/users" "200" \
  "{\"walletAddress\":\"${TEST_WALLET}\",\"role\":\"ADVERTISER\"}"
if [[ "$LAST_BODY" != *'"id"'* ]]; then
  echo "[smoke] FAIL POST /api/users: missing user id in response: ${LAST_BODY}"
  exit 1
fi

# 3. GET /api/campaigns (expect 200 JSON array)
check_step "GET /api/campaigns" "GET" "/api/campaigns" "200"
if [[ "${LAST_BODY#"${LAST_BODY%%[![:space:]]*}"}" != \[* ]]; then
  echo "[smoke] FAIL GET /api/campaigns: expected JSON array, got: ${LAST_BODY}"
  exit 1
fi

echo "[smoke] ALL 3 END-TO-END SMOKE CHECKS PASSED"
