#!/usr/bin/env bash
# E2E for the RFQ send/quote/reminder/close slice, against the running compose stack.
# Exits non-zero on the first failed check. Safe to run repeatedly (each run makes its own RFQ).
# Needs: curl, jq, docker compose. Job and RFQ status are read from Mongo because no API route lists jobs.
set -euo pipefail
cd "$(dirname "$0")/.."
BASE="http://localhost:${WEB_PORT:-8080}/api"
PW="${SEED_PASSWORD:-demo1234}"  # demo mode only (make up)
n=0
ok()   { n=$((n+1)); echo "ok $n - $*"; }
fail() { echo "FAIL - $*" >&2; exit 1; }
# req TOKEN METHOD PATH [JSON]  -> sets CODE and BODY
req() { local t=$1 m=$2 p=$3 d=${4:-}; local out
  out=$(curl -s -w '\n%{http_code}' -X "$m" "$BASE$p" ${t:+-H "Authorization: Bearer $t"} ${d:+-H 'Content-Type: application/json' -d "$d"})
  CODE=${out##*$'\n'}; BODY=${out%$'\n'*}; }
expect() { [ "$CODE" = "$1" ] || fail "$2: expected HTTP $1, got $CODE: $BODY"; ok "$2"; }
login() { req "" POST /auth/login "{\"email\":\"$1\",\"password\":\"$PW\"}"; [ "$CODE" = 200 ] || fail "login $1 ($CODE)"; jq -r .token <<<"$BODY"; }
mongo() { docker compose exec -T mongo mongosh --quiet portal --eval "$1" | tail -1; }
waitfor() { local what=$1 cmd=$2 want=$3 got; for _ in $(seq 40); do got=$(eval "$cmd"); [ "$got" = "$want" ] && { ok "$what = $want"; return; }; sleep 1; done; fail "$what: wanted $want, last got $got"; }

until curl -sf "$BASE/health" >/dev/null; do n=$((n+1)); [ $n -gt 30 ] && fail "stack not healthy at $BASE (run make up)"; sleep 2; done; n=0
docker compose exec -T api node dist/seed.js >/dev/null; ok "seed (idempotent)"

BUYER=$(login buyer@demo.test); MGR=$(login manager@demo.test)
BRAVO=$(login bravo@demo.test); CHARLIE=$(login charlie@demo.test); DELTA=$(login delta@demo.test)
ok "logins"

req "$BUYER" GET /suppliers; ID() { jq -r --arg n "$1" '.[]|select(.name==$n)|._id' <<<"$BODY"; }
ALPHA_ID=$(ID "Alpha Castings Ltd"); BRAVO_ID=$(ID "Bravo Stampings Co"); CHARLIE_ID=$(ID "Charlie Plastics GmbH")
req "$BUYER" GET /parts; PART=$(jq -r '.[0]._id' <<<"$BODY")

# Simulated "now" (the clock offset persists across runs, so never use the wall clock). 0.001 h = 3.6 s.
req "$MGR" POST /dev/clock/advance '{"hours":0.001}'; expect 200 "clock advance (manager)"
NOW=$(jq -r .now <<<"$BODY")
DEADLINE=$(date -u -d "$NOW + 72 hours" +%Y-%m-%dT%H:%M:%S.000Z)
req "$BUYER" POST /dev/clock/advance '{"hours":1}'; expect 403 "buyer cannot advance clock"

req "$BUYER" POST /rfqs "{\"parts\":[{\"partId\":\"$PART\",\"qty\":10}],\"currency\":\"EUR\",\"deadlineAt\":\"$DEADLINE\"}"; expect 201 "buyer creates RFQ"
RFQ=$(jq -r ._id <<<"$BODY")
req "$BUYER" POST /rfqs/$RFQ/bidlist "{\"supplierId\":\"$ALPHA_ID\"}"; expect 422 "candidate supplier rejected from bid list"
req "$BUYER" POST /rfqs/$RFQ/bidlist "{\"supplierId\":\"$BRAVO_ID\"}"; [[ $CODE = 20? ]] || fail "add Bravo ($CODE)"; ok "add Bravo"
req "$BUYER" POST /rfqs/$RFQ/bidlist "{\"supplierId\":\"$CHARLIE_ID\"}"; [[ $CODE = 20? ]] || fail "add Charlie ($CODE)"; ok "add Charlie"
req "$BUYER" POST /rfqs/$RFQ/send; [ "$CODE" != 200 ] || fail "send must fail before approval"; ok "send before approval rejected ($CODE)"
req "$BUYER" POST /rfqs/$RFQ/request-approval; expect 200 "buyer requests approval"
req "$BUYER" POST /rfqs/$RFQ/approve-bidlist; expect 403 "buyer cannot approve"
req "$MGR" POST /rfqs/$RFQ/approve-bidlist; expect 200 "manager approves bid list"
req "$BRAVO" POST /me/rfqs/$RFQ/quote "{\"currency\":\"EUR\",\"lines\":[{\"lineId\":\"$PART\",\"unitPrice\":1}]}"; expect 409 "quote before send rejected (RFQ_NOT_OPEN)"
req "$BUYER" GET /rfqs; expect 200 "staff lists RFQs"
[ "$(jq -r --arg i "$RFQ" '.[]|select(.id==$i)|.status' <<<"$BODY")" = bid_approved ] || fail "RFQ missing from list or wrong status"; ok "list shows RFQ as bid_approved"
req "$BUYER" GET /rfqs/$RFQ; expect 200 "staff reads RFQ detail"
[ "$(jq -r .canSend <<<"$BODY")" = true ] || fail "canSend should be true: $BODY"; ok "canSend true for buyer on bid_approved"
req "$BUYER" GET /rfqs/$RFQ/compare; expect 409 "compare sealed before close"
[[ "$BODY" == *RFQ_NOT_CLOSED* ]] || fail "expected RFQ_NOT_CLOSED, got $BODY"; ok "sealed error is RFQ_NOT_CLOSED"
req "$BUYER" POST /rfqs/$RFQ/send; expect 200 "buyer sends RFQ"

Q() { mongo "db.jobs.countDocuments({\"payload.rfqId\":\"$RFQ\",$1})"; }
[ "$(Q '"type":"send_email","payload.subject":/^Invitation/')" = 2 ] || fail "expected 2 invitation jobs"; ok "2 invitation email jobs queued"
[ "$(Q '"type":"reminder"')" = 1 ] && [ "$(Q '"type":"close_rfq"')" = 1 ] || fail "expected 1 reminder + 1 close_rfq job"; ok "reminder and close_rfq jobs queued"
waitfor "invitation jobs done" "Q '\"type\":\"send_email\",\"status\":\"done\"'" 2

req "$BRAVO" POST /me/rfqs/$RFQ/quote "{\"currency\":\"EUR\",\"lines\":[{\"lineId\":\"$PART\",\"unitPrice\":12.5,\"leadTimeDays\":30}]}"; expect 201 "Bravo submits quote v1"
[ "$(jq .version <<<"$BODY")" = 1 ] || fail "v1 version number"
req "$BRAVO" POST /me/rfqs/$RFQ/quote "{\"currency\":\"EUR\",\"lines\":[{\"lineId\":\"$PART\",\"unitPrice\":11.9,\"leadTimeDays\":28}]}"; expect 201 "Bravo submits quote v2"
[ "$(jq .version <<<"$BODY")" = 2 ] || fail "v2 version number"
req "$BRAVO" GET /me/quotes/$RFQ/versions; [ "$(jq length <<<"$BODY")" = 2 ] || fail "both versions kept"; ok "both versions kept"

# Reminder: Bravo has quoted, Charlie has not, so exactly one reminder (to Charlie).
req "$MGR" POST /dev/clock/advance '{"hours":48}'; expect 200 "advance clock to deadline-24h"
waitfor "reminder jobs done" "Q '\"type\":\"reminder\",\"status\":\"done\"'" 1
waitfor "reminder emails" "Q '\"type\":\"send_email\",\"payload.subject\":/^Reminder/'" 1
req "$MGR" POST /dev/clock/advance '{"hours":0.5}'; expect 200 "advance a little more"
sleep 7; [ "$(Q '"type":"send_email","payload.subject":/^Reminder/')" = 1 ] || fail "reminder sent more than once"; ok "reminder sent once"

# Close
req "$MGR" POST /dev/clock/advance '{"hours":25}'; expect 200 "advance clock past deadline"
waitfor "RFQ status" "mongo 'db.rfqs.findOne({_id:ObjectId(\"$RFQ\")}).status'" closed
req "$BRAVO" POST /me/rfqs/$RFQ/quote "{\"currency\":\"EUR\",\"lines\":[{\"lineId\":\"$PART\",\"unitPrice\":10}]}"; expect 409 "submit after close rejected"
[[ "$BODY" == *RFQ_CLOSED* ]] || fail "expected RFQ_CLOSED, got $BODY"; ok "error is RFQ_CLOSED"

req "$BUYER" GET /rfqs/$RFQ/compare; expect 200 "compare opens after close"
[ "$(jq '.suppliers|length' <<<"$BODY")" = 2 ] && [ "$(jq -r --arg b "$BRAVO_ID" '.suppliers[]|select(.supplierId==$b)|.currentVersion' <<<"$BODY")" = 2 ] || fail "compare content: $BODY"; ok "compare lists both suppliers, Bravo at v2"

# Isolation: Charlie (on the list, no quote) and Delta (not on the list) cannot see Bravo's quote.
req "$BRAVO" GET /me/quotes/$RFQ; expect 200 "Bravo reads own quote"
# By design a bid-list supplier with no quote of their own reads an empty "none" record, never Bravo's.
req "$CHARLIE" GET /me/quotes/$RFQ; expect 200 "Charlie reads own (empty) quote record"
[ "$(jq -r '.status,.currentVersion' <<<"$BODY" | tr '\n' ' ')" = "none 0 " ] || fail "Charlie saw data: $BODY"; ok "Charlie sees none, not Bravo's quote"
req "$CHARLIE" GET /me/quotes/$RFQ/versions; [ "$CODE" = 404 ] || [ "$BODY" = "[]" ] || fail "Charlie saw Bravo's versions: $BODY"; ok "Charlie sees no versions ($CODE)"
req "$DELTA" GET /me/quotes/$RFQ; expect 404 "Delta (not invited) cannot read the quote"
echo "E2E PASSED ($n checks)"
