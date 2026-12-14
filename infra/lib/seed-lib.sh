# shellcheck shell=bash
# Shared seeding logic for infra/deploy-infra.sh and infra/reset-data.sh
# (Requirement 19.10). Source this file; do not execute it.
#
# Works with `set -euo pipefail` and macOS bash 3.2. Uses no `jq`: JSON is
# handled by infra/scripts/ddb-json.mjs and small `node -e` snippets.
# Every function prints errors to stderr and returns non-zero on failure, so a
# caller running under `set -e` stops at the first failed step.
#
# Functions:
#   entity_specs                 lines "<entity> <OutputKey> <keyName>" for the six entities
#   seed_file <entity>           path of infra/seed/<entity>.json
#   table_is_empty <table>       status 0 when the table has no items, 1 when it has items
#   clear_table <table> <key>    delete every item, keeping the table
#   load_seed <entity> <table>   write the entity's seed data into the table
#   batch_write <doc>            send one batch-write-item request document with retries
#   print_counts <table>...      print "<table>: <count>" for each table
#
# Typical use:
#   entity_specs | while read -r entity output key; do ...; done

SEED_LIB_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SEED_INFRA_DIR="$(cd "${SEED_LIB_DIR}/.." && pwd)"
SEED_DIR="${SEED_INFRA_DIR}/seed"
SEED_CONVERTER="${SEED_INFRA_DIR}/scripts/ddb-json.mjs"
# Total batch-write attempts per request document (Requirement 19.8).
SEED_MAX_ATTEMPTS=5

_seed_err() {
  printf 'ERROR: %s\n' "$*" >&2
}

# Entity name, stack output key of its table, and the table's partition key.
entity_specs() {
  cat <<'EOF'
employees EmployeesTableName employee_id
job-listings JobListingsTableName job_id
time-off TimeOffTableName request_id
tickets TicketsTableName ticket_id
emails EmailsTableName message_id
calendar CalendarTableName event_id
EOF
}

seed_file() {
  printf '%s/%s.json\n' "$SEED_DIR" "$1"
}

# Status 0 when <table> is empty, 1 when it has items, 2 when the scan fails.
table_is_empty() {
  local table="$1" count
  if ! count="$(aws dynamodb scan --table-name "$table" --select COUNT \
    --max-items 1 --query Count --output text)"; then
    _seed_err "Cannot scan table ${table}."
    return 2
  fi
  case "$count" in
    '' | *[!0-9]*)
      _seed_err "Unexpected item count for table ${table}: ${count}"
      return 2
      ;;
  esac
  [ "$count" -eq 0 ]
}

# Extracts UnprocessedItems from a batch-write-item response on stdin and
# prints {"RequestItems": <unprocessed>} when any items remain, else nothing.
_seed_unprocessed() {
  node -e '
    let s = "";
    process.stdin.on("data", (c) => (s += c));
    process.stdin.on("end", () => {
      const u = (s.trim() ? JSON.parse(s) : {}).UnprocessedItems || {};
      const left = Object.values(u).some((r) => Array.isArray(r) && r.length > 0);
      if (left) process.stdout.write(JSON.stringify({ RequestItems: u }));
    });
  '
}

# Sends one request document. Resends UnprocessedItems after 1, 2, 4, 8 s,
# up to SEED_MAX_ATTEMPTS attempts in total (Requirement 19.8).
batch_write() {
  local doc="$1" attempt=1 delay=1 response
  while :; do
    if ! response="$(aws dynamodb batch-write-item --cli-input-json "$doc" --output json)"; then
      _seed_err "batch-write-item failed (attempt ${attempt})."
      return 1
    fi
    if ! doc="$(printf '%s' "$response" | _seed_unprocessed)"; then
      _seed_err "Cannot parse the batch-write-item response."
      return 1
    fi
    [ -z "$doc" ] && return 0
    if [ "$attempt" -ge "$SEED_MAX_ATTEMPTS" ]; then
      _seed_err "Items remain unprocessed after ${SEED_MAX_ATTEMPTS} attempts."
      return 1
    fi
    sleep "$delay"
    attempt=$((attempt + 1))
    delay=$((delay * 2))
  done
}

# Sends every request document read from stdin, one per line.
_seed_send_docs() {
  local doc
  while IFS= read -r doc; do
    [ -z "$doc" ] && continue
    batch_write "$doc" || return 1
  done
}

# Deletes every item of <table> by its partition key <key> (Requirement 19.5).
clear_table() {
  local table="$1" key="$2" names scan docs
  names="$(node -e 'process.stdout.write(JSON.stringify({ "#k": process.argv[1] }))' "$key")"
  if ! scan="$(aws dynamodb scan --table-name "$table" --projection-expression '#k' \
    --expression-attribute-names "$names" --output json)"; then
    _seed_err "Cannot scan the keys of table ${table}."
    return 1
  fi
  if ! docs="$(printf '%s' "$scan" | node "$SEED_CONVERTER" delete - "$table" "$key")"; then
    _seed_err "Cannot build delete requests for table ${table}."
    return 1
  fi
  [ -z "$docs" ] && return 0
  _seed_send_docs <<EOF || { _seed_err "Cannot clear table ${table}."; return 1; }
${docs}
EOF
}

# Writes infra/seed/<entity>.json into <table> (Requirement 19.6).
load_seed() {
  local entity="$1" table="$2" file docs
  file="$(seed_file "$entity")"
  if [ ! -f "$file" ]; then
    _seed_err "Seed file not found: ${file}"
    return 1
  fi
  if ! docs="$(node "$SEED_CONVERTER" put "$file" "$table")"; then
    _seed_err "Cannot build put requests from ${file}."
    return 1
  fi
  [ -z "$docs" ] && return 0
  _seed_send_docs <<EOF || { _seed_err "Cannot load seed data into ${table}."; return 1; }
${docs}
EOF
}

# Prints the item count of each table (Requirement 19.9).
print_counts() {
  local table count
  for table in "$@"; do
    if ! count="$(aws dynamodb scan --table-name "$table" --select COUNT \
      --query Count --output text)"; then
      _seed_err "Cannot count the items of table ${table}."
      return 1
    fi
    printf '%s: %s items\n' "$table" "$count"
  done
}
