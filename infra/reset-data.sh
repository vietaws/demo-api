#!/usr/bin/env bash
# Reset_Script: restores the seed data of the six HR entity tables.
#
# Usage: infra/reset-data.sh [--yes|-y] [--help|-h]
#
#   --yes, -y   skip the confirmation prompt
#   --help, -h  print this help and exit
#
# Environment:
#   STACK_NAME  Backend_Stack name (default vietvn-demo-hr-api, must start with vietvn-demo-)
#   AWS_REGION  AWS region (default ap-southeast-1)
#
# The script reads every table name from the stack outputs before it changes
# any data. Each table is kept in place: its items are deleted, then the seed
# data from infra/seed/<entity>.json is written. Requirements 1.6 and 19.
#
# Exit status: 0 after a reset, 1 on error or when the reset is not
# confirmed (no data changed), 2 on an unknown argument.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=SCRIPTDIR/lib/aws-helpers.sh
. "${SCRIPT_DIR}/lib/aws-helpers.sh"
# shellcheck source=SCRIPTDIR/lib/seed-lib.sh
. "${SCRIPT_DIR}/lib/seed-lib.sh"

usage() {
  cat <<'EOF'
Usage: infra/reset-data.sh [--yes|-y] [--help|-h]

Deletes every item in the six HR entity tables of the Backend_Stack and
writes the seed data again.

  --yes, -y   skip the confirmation prompt
  --help, -h  print this help and exit

Environment:
  STACK_NAME  stack name (default vietvn-demo-hr-api, must start with vietvn-demo-)
  AWS_REGION  AWS region (default ap-southeast-1)
EOF
}

ASSUME_YES=0
while [ "$#" -gt 0 ]; do
  case "$1" in
    -y | --yes) ASSUME_YES=1 ;;
    -h | --help)
      usage
      exit 0
      ;;
    *)
      printf 'ERROR: Unknown argument: %s\n' "$1" >&2
      usage >&2
      exit 2
      ;;
  esac
  shift
done

# Same stack name, region, and prefix rules as deploy-infra.sh (Requirement 1.6).
resolve_names
require_prefix
check_tools
check_identity

# Requirement 19.2: the stack must exist before any data changes.
if ! stack_status="$(aws cloudformation describe-stacks --stack-name "${STACK_NAME}" \
  --query 'Stacks[0].StackStatus' --output text 2>/dev/null)" \
  || [ -z "${stack_status}" ] || [ "${stack_status}" = "None" ]; then
  printf "ERROR: Stack '%s' was not found in region %s. Run infra/deploy-infra.sh first. No data was changed.\n" \
    "${STACK_NAME}" "${AWS_REGION}" >&2
  exit 1
fi

# Requirement 19.1: resolve all six table names before confirming or mutating.
ENTITIES=()
TABLES=()
KEYS=()
missing=0
while read -r entity output_key key_name; do
  [ -z "${entity}" ] && continue
  table="$(stack_output "${output_key}")" || table=""
  if [ -z "${table}" ]; then
    printf "ERROR: Stack '%s' has no output '%s' (table of '%s').\n" \
      "${STACK_NAME}" "${output_key}" "${entity}" >&2
    missing=1
    continue
  fi
  ENTITIES+=("${entity}")
  TABLES+=("${table}")
  KEYS+=("${key_name}")
done < <(entity_specs)

if [ "${missing}" -ne 0 ] || [ "${#TABLES[@]}" -ne 6 ]; then
  printf 'ERROR: Cannot read all six table names from the stack outputs. No data was changed.\n' >&2
  exit 1
fi

printf '\nTables to reset:\n'
i=0
while [ "${i}" -lt "${#TABLES[@]}" ]; do
  printf '  %-13s %s\n' "${ENTITIES[$i]}" "${TABLES[$i]}"
  i=$((i + 1))
done

# Requirements 19.3 and 19.4.
if [ "${ASSUME_YES}" -ne 1 ]; then
  if [ ! -t 0 ]; then
    printf 'ERROR: Confirmation is required, but stdin is not a terminal. Re-run with --yes. No data was changed.\n' >&2
    exit 1
  fi
  printf "\nThis deletes ALL items in the six tables of stack '%s' in region %s\nand replaces them with the seed data.\n" \
    "${STACK_NAME}" "${AWS_REGION}"
  printf 'Continue? [y/N] '
  answer=""
  read -r answer || answer=""
  answer="$(printf '%s' "${answer}" | tr '[:upper:]' '[:lower:]')"
  case "${answer}" in
    y | yes) ;;
    *)
      printf 'Reset cancelled. No data was changed.\n'
      exit 1
      ;;
  esac
fi

# Requirements 19.5 and 19.6: clear each table, then load its seed data.
i=0
while [ "${i}" -lt "${#TABLES[@]}" ]; do
  printf '==> Resetting %s (%s)\n' "${ENTITIES[$i]}" "${TABLES[$i]}"
  clear_table "${TABLES[$i]}" "${KEYS[$i]}"
  load_seed "${ENTITIES[$i]}" "${TABLES[$i]}"
  i=$((i + 1))
done

# Requirement 19.9.
printf '\nItem counts:\n'
print_counts "${TABLES[@]}"
printf '\nReset complete.\n'
