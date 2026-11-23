#!/usr/bin/env bash
# Seed the shared MFC RAG corpus (laws / templates / faq) into a running stack.
# Ingestion runs in the worker; documents become searchable once status=ready.
# Idempotent: documents already present (by name+collection) are skipped.
# Resilient to the upload rate limiter (10/min/user): paces uploads and retries
# on 429 using Retry-After, so a single run seeds the whole corpus.
# Needs curl and python3. Usage: API_URL=http://localhost:8080 ./scripts/seed-corpus.sh
set -uo pipefail

API_URL="${API_URL:-http://localhost:8080}"
A="$API_URL/api/v1"
EMAIL="${SEED_EMAIL:-admin@local.dev}"
PASSWORD="${SEED_PASSWORD:-admin12345}"
DIR="$(cd "$(dirname "$0")/corpus" && pwd)"
HDR="$(mktemp)"
trap 'rm -f "$HDR"' EXIT
json() { python3 -c "import sys,json; d=json.load(sys.stdin); print($1)" 2>/dev/null; }

login="$(curl -s -X POST "$A/auth/login" -H 'Content-Type: application/json' \
  -d "{\"email\":\"$EMAIL\",\"password\":\"$PASSWORD\"}")"
TOKEN="$(echo "$login" | json "d['access_token']")"
[ -n "$TOKEN" ] || { echo "login failed: $login"; exit 1; }
H=(-H "Authorization: Bearer $TOKEN")

upload() { # collection subdir
  local coll="$1" subdir="$2" f name existing res id code attempt wait
  for f in "$DIR/$subdir"/*.txt; do
    name="$(basename "$f")"
    existing="$(curl -s "$A/rag/documents?collection=$coll&scope=all&per_page=100" "${H[@]}" \
      | json "any(d['name']=='$name' for d in d['items'])")"
    if [ "$existing" = "True" ]; then echo "  = $coll/$name (exists)"; continue; fi
    attempt=0
    while :; do
      # "collection" must come before "file" (the form is streamed).
      res="$(curl -s -D "$HDR" -X POST "$A/rag/documents" "${H[@]}" -F "collection=$coll" -F "file=@$f")"
      code="$(awk 'NR==1{print $2}' "$HDR")"
      if [ "$code" = "429" ]; then
        attempt=$((attempt + 1))
        if [ "$attempt" -gt 6 ]; then echo "  ! $coll/$name: still rate limited after retries"; break; fi
        wait="$(grep -i '^Retry-After:' "$HDR" | tr -dc '0-9')"
        [ -n "$wait" ] || wait=60
        echo "  … $coll/$name: 429, waiting ${wait}s (attempt $attempt)"
        sleep "$wait"
        continue
      fi
      id="$(echo "$res" | json "d['id']")"
      if [ -n "$id" ]; then echo "  + $coll/$name"; else echo "  ! $coll/$name: $res"; fi
      break
    done
    sleep 7 # stay under the 10/min upload limit (sliding window)
  done
}

echo "Seeding corpus into $API_URL"
upload laws laws
upload templates templates
upload faq faq
echo "done: wait for the worker to mark documents ready (GET /rag/documents?collection=laws)."
