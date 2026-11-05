#!/bin/sh
# One-time (and idempotent) setup for the dev Garage container: assigns the
# single-node cluster layout, creates the bucket, and imports the access key from
# .env so the app's S3_* settings work. Safe to re-run; each step is skipped when
# already done. `pnpm db:up` runs this automatically.
#
#   pnpm storage:init
set -eu

cd "$(dirname "$0")/.."

# Load .env without overriding variables already in the environment.
if [ -f .env ]; then
  while IFS= read -r line; do
    case "$line" in ''|'#'*) continue ;; esac
    key="${line%%=*}"; value="${line#*=}"
    value="${value%\"}"; value="${value#\"}"
    eval "[ -n \"\${$key:-}\" ]" || export "$key=$value"
  done < .env
fi

: "${S3_ACCESS_KEY_ID:?set S3_ACCESS_KEY_ID in .env (GK + 24 hex chars)}"
: "${S3_SECRET_ACCESS_KEY:?set S3_SECRET_ACCESS_KEY in .env (64 hex chars)}"
BUCKET="${S3_BUCKET:-adhd-dashboard}"
CAPACITY="${GARAGE_CAPACITY:-10GB}"

garage() { docker compose exec -T garage /garage "$@" 2>/dev/null; }

# Wait for the RPC to answer (the container can be "started" before it is ready).
tries=0
until garage status >/dev/null; do
  tries=$((tries + 1))
  [ "$tries" -ge 30 ] && { echo "Garage did not become ready." >&2; exit 1; }
  sleep 1
done

# 1) Cluster layout: a single node needs a role before it will store anything.
if garage status | grep -q "NO ROLE ASSIGNED"; then
  node_id="$(garage node id -q | cut -d@ -f1)"
  version="$(garage layout show | sed -n 's/.*layout version: \([0-9][0-9]*\).*/\1/p')"
  garage layout assign -z dc1 -c "$CAPACITY" "$node_id" >/dev/null
  garage layout apply --version "$((version + 1))" >/dev/null
  echo "  ✓ cluster layout applied"
fi

# 2) Bucket.
if ! garage bucket info "$BUCKET" >/dev/null; then
  garage bucket create "$BUCKET" >/dev/null
  echo "  ✓ bucket '$BUCKET' created"
fi

# 3) Access key (imported so the ID/secret match .env exactly).
if ! garage key info "$S3_ACCESS_KEY_ID" >/dev/null; then
  if ! garage key import --yes -n adhd-dashboard "$S3_ACCESS_KEY_ID" "$S3_SECRET_ACCESS_KEY" >/dev/null; then
    echo "Garage rejected the key. S3_ACCESS_KEY_ID must be 'GK' + 24 hex chars and S3_SECRET_ACCESS_KEY 64 hex chars." >&2
    exit 1
  fi
  echo "  ✓ access key imported"
fi

# 4) Grant the key access (idempotent).
garage bucket allow --read --write --owner "$BUCKET" --key "$S3_ACCESS_KEY_ID" >/dev/null

echo "Storage ready: bucket '$BUCKET' on http://localhost:3900"
