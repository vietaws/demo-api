#!/usr/bin/env bash
# Deploy_Script for the HR demo backend.
#
# Usage:
#   infra/deploy-infra.sh            interactive menu
#   infra/deploy-infra.sh deploy     same as menu choice 1 (also: DEPLOY_ACTION=1)
#   infra/deploy-infra.sh delete     same as menu choice 2 (also: DEPLOY_ACTION=2)
#
# Environment overrides: STACK_NAME (default vietvn-demo-hr-api, must start
# with vietvn-demo-) and AWS_REGION (default ap-southeast-1).
#
# Delete always asks you to type the stack name. When stdin is not a
# terminal, set CONFIRM_STACK_NAME to the stack name instead; otherwise
# Delete cancels. Exit status 1 when Delete is cancelled (nothing changed).
#
# Requires AWS CLI v2 and Node.js 20+. No jq: AWS CLI output is parsed with
# --query/--output text, and JSON is written through Node.js.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"

# shellcheck source=lib/aws-helpers.sh
. "${SCRIPT_DIR}/lib/aws-helpers.sh"
# shellcheck source=lib/seed-lib.sh
. "${SCRIPT_DIR}/lib/seed-lib.sh"

TEMPLATE_FILE="${SCRIPT_DIR}/cfn.yaml"
CONFIG_FILE="${REPO_DIR}/js/config.js"
API_STAGE="prod"

# Default_User (Requirement 4). The password is printed only in the final
# deploy summary (Requirement 4.4, 26.3). Tracing is off for the assignment
# so `bash -x` does not print it (Requirement 26.4).
DEFAULT_USERNAME="aws@cloud.vn"
case "$-" in *x*) _xtrace_on=1 ;; *) _xtrace_on=0 ;; esac
{ set +x; } 2>/dev/null
DEFAULT_PASSWORD="DemoPassword123"
if [ "${_xtrace_on}" -eq 1 ]; then set -x; fi
unset _xtrace_on

MENU_DEPLOY="1) Deploy (create or update)"
MENU_DELETE="2) Delete all stack"

TMP_DIR=""
ARTIFACT_BUCKET=""
API_URL=""
API_ID=""
USER_POOL_ID=""
CLIENT_ID=""
OUTPUT_REGION=""
SEED_RESULT="not checked"

cleanup() {
  if [ -n "${TMP_DIR}" ] && [ -d "${TMP_DIR}" ]; then
    rm -rf "${TMP_DIR}"
  fi
}
trap cleanup EXIT

# Runs a command with stdout discarded (stderr is kept for error messages).
_quiet() {
  "$@" >/dev/null
}

# Sets ARTIFACT_BUCKET to ${STACK_NAME}-artifacts-${ACCOUNT_ID}-${AWS_REGION}.
# S3 bucket names must be 3-63 characters of lowercase letters, digits, dots,
# and hyphens, so a stack name that breaks those rules stops the script here
# (no truncation, so the name stays predictable for Delete all).
artifact_bucket_name() {
  local name="${STACK_NAME}-artifacts-${ACCOUNT_ID}-${AWS_REGION}"
  if [ "${#name}" -gt 63 ]; then
    _err "Artifact bucket name '${name}' is ${#name} characters; S3 allows at most 63. Use a shorter STACK_NAME."
    exit 1
  fi
  if ! [[ "${name}" =~ ^[a-z0-9][a-z0-9.-]*[a-z0-9]$ ]]; then
    _err "Artifact bucket name '${name}' is not a valid S3 bucket name. Use a STACK_NAME with only lowercase letters, digits, and hyphens."
    exit 1
  fi
  ARTIFACT_BUCKET="${name}"
}

# Creates the Artifact_Bucket when absent, then (re)applies Block Public Access
# and SSE-S3 default encryption. Requirement 17.1.
ensure_bucket() {
  local err
  artifact_bucket_name
  printf '==> %s\n' "Check artifact bucket ${ARTIFACT_BUCKET}"
  if err="$(aws s3api head-bucket --bucket "${ARTIFACT_BUCKET}" \
    --expected-bucket-owner "${ACCOUNT_ID}" 2>&1 >/dev/null)"; then
    printf 'Artifact bucket exists: %s\n' "${ARTIFACT_BUCKET}"
  else
    case "${err}" in
      *"(404)"*|*NotFound*|*NoSuchBucket*)
        local -a create_args=(s3api create-bucket --bucket "${ARTIFACT_BUCKET}" --region "${AWS_REGION}")
        # us-east-1 rejects an explicit LocationConstraint.
        if [ "${AWS_REGION}" != "us-east-1" ]; then
          create_args+=(--create-bucket-configuration "LocationConstraint=${AWS_REGION}")
        fi
        run_step "Create artifact bucket" _quiet aws "${create_args[@]}"
        run_step "Wait for artifact bucket" aws s3api wait bucket-exists \
          --bucket "${ARTIFACT_BUCKET}" --expected-bucket-owner "${ACCOUNT_ID}"
        ;;
      *)
        _err "Step failed: Check artifact bucket. ${err}"
        exit 1
        ;;
    esac
  fi
  run_step "Block public access on artifact bucket" aws s3api put-public-access-block \
    --bucket "${ARTIFACT_BUCKET}" \
    --expected-bucket-owner "${ACCOUNT_ID}" \
    --public-access-block-configuration \
    "BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true"
  run_step "Enable SSE-S3 encryption on artifact bucket" aws s3api put-bucket-encryption \
    --bucket "${ARTIFACT_BUCKET}" \
    --expected-bucket-owner "${ACCOUNT_ID}" \
    --server-side-encryption-configuration \
    '{"Rules":[{"ApplyServerSideEncryptionByDefault":{"SSEAlgorithm":"AES256"}}]}'
}

# Prints one required stack output, or stops with the missing key.
_required_output() {
  local key="$1" value
  if ! value="$(stack_output "${key}")"; then
    _err "Step failed: Read stack outputs (output '${key}' not found on stack '${STACK_NAME}')."
    exit 1
  fi
  printf '%s\n' "${value}"
}

# Requirement 17.5.
read_outputs() {
  printf '==> %s\n' "Read stack outputs"
  API_URL="$(_required_output ApiUrl)"
  API_ID="$(_required_output ApiId)"
  USER_POOL_ID="$(_required_output UserPoolId)"
  CLIENT_ID="$(_required_output UserPoolClientId)"
  OUTPUT_REGION="$(_required_output Region)"
}

# Creates the Default_User when absent and sets its permanent password.
# Tracing is off while the password is in use. Requirements 4.1-4.3, 26.3, 26.4.
ensure_user() {
  local xtrace_on=0 err
  case "$-" in *x*) xtrace_on=1 ;; esac
  { set +x; } 2>/dev/null

  printf '==> %s\n' "Check default user ${DEFAULT_USERNAME}"
  if err="$(aws cognito-idp admin-get-user \
    --user-pool-id "${USER_POOL_ID}" \
    --username "${DEFAULT_USERNAME}" 2>&1 >/dev/null)"; then
    printf 'Default user exists: %s\n' "${DEFAULT_USERNAME}"
  else
    case "${err}" in
      *UserNotFoundException*)
        run_step "Create default user" _quiet aws cognito-idp admin-create-user \
          --user-pool-id "${USER_POOL_ID}" \
          --username "${DEFAULT_USERNAME}" \
          --user-attributes "Name=email,Value=${DEFAULT_USERNAME}" "Name=email_verified,Value=true" \
          --message-action SUPPRESS
        ;;
      *)
        _err "Step failed: Check default user. ${err}"
        exit 1
        ;;
    esac
  fi

  run_step "Set default user password" aws cognito-idp admin-set-user-password \
    --user-pool-id "${USER_POOL_ID}" \
    --username "${DEFAULT_USERNAME}" \
    --password "${DEFAULT_PASSWORD}" \
    --permanent

  if [ "${xtrace_on}" -eq 1 ]; then set -x; fi
}

# write_config <apiBaseUrl> <region> <userPoolId> <clientId>
# Writes js/config.js with exactly these four keys (Requirements 17.6, 26.2).
# Values reach Node as argv, never as JS source, and are emitted as escaped
# single-quoted literals so empty values match the committed file exactly.
write_config() {
  node -e '
    const fs = require("fs");
    const [file, apiBaseUrl, region, userPoolId, clientId] = process.argv.slice(1);
    const q = (v) =>
      "\x27" + JSON.stringify(String(v)).slice(1, -1).replace(/\\"/g, "\"").replace(/\x27/g, "\\\x27") + "\x27";
    const line =
      "export const APP_CONFIG = { apiBaseUrl: " + q(apiBaseUrl) + ", region: " + q(region) +
      ", userPoolId: " + q(userPoolId) + ", clientId: " + q(clientId) + " };\n";
    const tmp = file + ".tmp-" + process.pid;
    fs.writeFileSync(tmp, line);
    fs.renameSync(tmp, file);
  ' "${CONFIG_FILE}" "$1" "$2" "$3" "$4"
}

# Loads the Seed_Data only when all six Entity_Tables are empty; otherwise
# keeps the existing data. Uses the shared seed-lib.sh functions, the same
# ones infra/reset-data.sh uses. Requirements 17.7, 17.8, 19.10.
seed_if_empty() {
  local -a entities=() tables=()
  local entity output_key _key table status i non_empty=""

  printf '==> %s\n' "Check entity tables for existing data"
  while read -r entity output_key _key; do
    [ -z "${entity}" ] && continue
    if ! table="$(stack_output "${output_key}")"; then
      _err "Step failed: Check entity tables (output '${output_key}' not found on stack '${STACK_NAME}')."
      exit 1
    fi
    entities+=("${entity}")
    tables+=("${table}")
  done <<EOF
$(entity_specs)
EOF

  if [ "${#tables[@]}" -ne 6 ]; then
    _err "Step failed: Check entity tables (expected 6 tables, found ${#tables[@]})."
    exit 1
  fi

  i=0
  while [ "${i}" -lt "${#tables[@]}" ]; do
    status=0
    table_is_empty "${tables[$i]}" || status=$?
    case "${status}" in
      0) ;;
      1) non_empty="${non_empty} ${tables[$i]}" ;;
      *)
        _err "Step failed: Check entity tables (cannot read table ${tables[$i]})."
        exit 1
        ;;
    esac
    i=$((i + 1))
  done

  if [ -n "${non_empty}" ]; then
    printf 'Existing data kept: at least one table has items (%s). Seed data was not loaded.\n' "${non_empty# }"
    printf 'To restore the seed data, run: infra/reset-data.sh\n'
    SEED_RESULT="existing data kept (run infra/reset-data.sh to restore the seed data)"
    return 0
  fi

  # load_seed is called outside if/|| so `set -e` stops at its first failure.
  i=0
  while [ "${i}" -lt "${#tables[@]}" ]; do
    printf '==> %s\n' "Load seed data: ${entities[$i]} (${tables[$i]})"
    load_seed "${entities[$i]}" "${tables[$i]}"
    i=$((i + 1))
  done
  SEED_RESULT="seed data loaded into the six tables"
}

# The only place the Default_User password is printed (Requirements 4.4, 17.9).
print_summary() {
  local xtrace_on=0
  case "$-" in *x*) xtrace_on=1 ;; esac
  { set +x; } 2>/dev/null
  cat <<EOF

Deploy complete.
  Stack:     ${STACK_NAME} (${OUTPUT_REGION})
  API URL:   ${API_URL}
  Username:  ${DEFAULT_USERNAME}
  Password:  ${DEFAULT_PASSWORD}
  Data:      ${SEED_RESULT}

Run the app locally (from ${REPO_DIR}):
  npx serve .
  (or: python3 -m http.server 8080, then open http://localhost:8080)

Reset the demo data:
  infra/reset-data.sh
EOF
  if [ "${xtrace_on}" -eq 1 ]; then set -x; fi
}

# Menu choice 1. Requirements 17.1-17.10.
deploy_all() {
  TMP_DIR="$(mktemp -d)"
  local packaged="${TMP_DIR}/packaged.yaml"

  ensure_bucket

  # Local paths in the template (Code: lambda/) resolve relative to the
  # template file, so the current directory does not matter.
  run_step "Package template" aws cloudformation package \
    --template-file "${TEMPLATE_FILE}" \
    --s3-bucket "${ARTIFACT_BUCKET}" \
    --s3-prefix "${STACK_NAME}" \
    --output-template-file "${packaged}"

  # --s3-bucket is required because the packaged template exceeds the
  # 51,200-byte inline template limit.
  run_step "Deploy stack" aws cloudformation deploy \
    --template-file "${packaged}" \
    --stack-name "${STACK_NAME}" \
    --s3-bucket "${ARTIFACT_BUCKET}" \
    --s3-prefix "${STACK_NAME}" \
    --capabilities CAPABILITY_IAM \
    --no-fail-on-empty-changeset

  read_outputs

  run_step "Create API deployment (${API_STAGE})" _quiet aws apigateway create-deployment \
    --rest-api-id "${API_ID}" \
    --stage-name "${API_STAGE}" \
    --description "deploy-infra.sh $(date -u +%Y-%m-%dT%H:%M:%SZ)"

  ensure_user

  run_step "Write js/config.js" write_config "${API_URL}" "${OUTPUT_REGION}" "${USER_POOL_ID}" "${CLIENT_ID}"

  seed_if_empty

  print_summary
}

# Asks the user to type STACK_NAME. Returns 0 only on an exact match.
# Reads from a terminal on stdin. Without a terminal it uses
# CONFIRM_STACK_NAME when set, otherwise it cancels. Requirements 18.1, 18.2.
confirm_delete() {
  local typed=""
  printf '\nThis deletes stack %s, its data, and artifact bucket %s.\n' \
    "${STACK_NAME}" "${ARTIFACT_BUCKET}" >&2
  if [ -t 0 ]; then
    read -r -p "Type the stack name (${STACK_NAME}) to confirm: " typed || typed=""
  elif [ -n "${CONFIRM_STACK_NAME:-}" ]; then
    typed="${CONFIRM_STACK_NAME}"
    printf 'Using CONFIRM_STACK_NAME for the confirmation (stdin is not a terminal).\n' >&2
  else
    printf 'stdin is not a terminal and CONFIRM_STACK_NAME is not set.\n' >&2
  fi
  [ "${typed}" = "${STACK_NAME}" ]
}

# Deletes the Backend_Stack and waits for DELETE_COMPLETE. A missing stack
# is reported and skipped. Requirements 18.3, 18.6.
delete_stack() {
  local err
  printf '==> %s\n' "Check stack ${STACK_NAME}"
  if ! err="$(aws cloudformation describe-stacks --stack-name "${STACK_NAME}" \
    --query 'Stacks[0].StackStatus' --output text 2>&1 >/dev/null)"; then
    case "${err}" in
      *"does not exist"*)
        printf 'Stack %s not found, skipping.\n' "${STACK_NAME}"
        return 0
        ;;
      *)
        _err "Step failed: Check stack. ${err}"
        exit 1
        ;;
    esac
  fi
  run_step "Delete stack ${STACK_NAME}" aws cloudformation delete-stack --stack-name "${STACK_NAME}"
  printf '==> %s\n' "Wait for stack deletion"
  if ! aws cloudformation wait stack-delete-complete --stack-name "${STACK_NAME}"; then
    _err "Step failed: Wait for stack deletion. The stack may be in DELETE_FAILED."
    _err "See why with: aws cloudformation describe-stack-events --stack-name ${STACK_NAME} --region ${AWS_REGION}"
    exit 1
  fi
  printf 'Stack deleted: %s\n' "${STACK_NAME}"
}

# Deletes every object version and delete marker in ARTIFACT_BUCKET, one
# listed page at a time, until a listing comes back empty. Node turns each
# page into delete-objects batches of at most 1000 keys (no jq). Works for
# unversioned buckets too: their objects list with VersionId "null", which
# DeleteObjects accepts. Requirement 18.4.
empty_bucket() {
  local page="${TMP_DIR}/versions.json" count batch errors deleted=0 rounds=0
  while :; do
    rounds=$((rounds + 1))
    if [ "${rounds}" -gt 10000 ]; then
      _err "Step failed: Empty artifact bucket (bucket is still not empty after ${rounds} rounds)."
      exit 1
    fi
    run_step "List object versions" _to_file "${page}" aws s3api list-object-versions \
      --bucket "${ARTIFACT_BUCKET}" \
      --expected-bucket-owner "${ACCOUNT_ID}" \
      --max-items 1000 \
      --query '{Objects: [Versions[].{Key:Key,VersionId:VersionId}, DeleteMarkers[].{Key:Key,VersionId:VersionId}][]}' \
      --output json
    # Writes batch-<n>.json files and prints the number of entries found.
    count="$(node -e '
      const fs = require("fs");
      const path = require("path");
      const [file, dir] = process.argv.slice(1);
      const text = fs.readFileSync(file, "utf8").trim();
      const data = text ? JSON.parse(text) : null;
      const list = (data && Array.isArray(data.Objects) ? data.Objects : []).filter(
        (o) => o && typeof o.Key === "string"
      );
      for (const f of fs.readdirSync(dir)) if (/^batch-\d+\.json$/.test(f)) fs.unlinkSync(path.join(dir, f));
      for (let i = 0; i * 1000 < list.length; i++) {
        const Objects = list.slice(i * 1000, (i + 1) * 1000).map((o) =>
          o.VersionId ? { Key: o.Key, VersionId: String(o.VersionId) } : { Key: o.Key }
        );
        fs.writeFileSync(path.join(dir, "batch-" + i + ".json"), JSON.stringify({ Objects, Quiet: true }));
      }
      process.stdout.write(String(list.length));
    ' "${page}" "${TMP_DIR}")" || {
      _err "Step failed: Empty artifact bucket (cannot parse the object version listing)."
      exit 1
    }
    case "${count}" in
      ''|*[!0-9]*)
        _err "Step failed: Empty artifact bucket (unexpected listing result '${count}')."
        exit 1
        ;;
    esac
    if [ "${count}" -eq 0 ]; then
      break
    fi
    for batch in "${TMP_DIR}"/batch-*.json; do
      [ -f "${batch}" ] || continue
      printf '==> %s\n' "Delete object versions"
      # With Quiet, the response lists only the keys that failed.
      if ! errors="$(aws s3api delete-objects \
        --bucket "${ARTIFACT_BUCKET}" \
        --expected-bucket-owner "${ACCOUNT_ID}" \
        --delete "file://${batch}" \
        --query 'Errors[0].[Key,Code,Message]' \
        --output text)"; then
        _err "Step failed: Delete object versions."
        exit 1
      fi
      if [ -n "${errors}" ] && [ "${errors}" != "None" ]; then
        _err "Step failed: Delete object versions. First error: ${errors}"
        exit 1
      fi
    done
    deleted=$((deleted + count))
  done
  printf 'Deleted %s object versions and delete markers.\n' "${deleted}"
}

# Runs a command with stdout written to the file in $1.
_to_file() {
  local out="$1"
  shift
  "$@" >"${out}"
}

# Empties and deletes ARTIFACT_BUCKET. A missing bucket is reported and
# skipped. Requirements 18.4, 18.6.
delete_bucket() {
  local err
  printf '==> %s\n' "Check artifact bucket ${ARTIFACT_BUCKET}"
  if ! err="$(aws s3api head-bucket --bucket "${ARTIFACT_BUCKET}" \
    --expected-bucket-owner "${ACCOUNT_ID}" 2>&1 >/dev/null)"; then
    case "${err}" in
      *"(404)"*|*NotFound*|*NoSuchBucket*)
        printf 'Bucket %s not found, skipping.\n' "${ARTIFACT_BUCKET}"
        return 0
        ;;
      *)
        _err "Step failed: Check artifact bucket. ${err}"
        exit 1
        ;;
    esac
  fi
  empty_bucket
  run_step "Delete artifact bucket ${ARTIFACT_BUCKET}" aws s3api delete-bucket \
    --bucket "${ARTIFACT_BUCKET}" \
    --expected-bucket-owner "${ACCOUNT_ID}"
  printf 'Bucket deleted: %s\n' "${ARTIFACT_BUCKET}"
}

# Menu choice 2: confirm, delete the stack, empty and delete the artifact
# bucket, reset js/config.js. Requirements 18.1-18.6.
delete_all() {
  artifact_bucket_name
  if ! confirm_delete; then
    printf 'Deletion cancelled: the typed text does not match %s. Nothing was changed.\n' "${STACK_NAME}"
    exit 1
  fi
  TMP_DIR="$(mktemp -d)"

  delete_stack
  delete_bucket
  run_step "Reset js/config.js" write_config "" "" "" ""

  cat <<EOF

Delete complete.
  Stack:   ${STACK_NAME} (${AWS_REGION})
  Bucket:  ${ARTIFACT_BUCKET}
  Config:  js/config.js reset to empty values
EOF
}

# Prints the chosen action (1 or 2) from $1, DEPLOY_ACTION, or the menu.
choose_action() {
  local choice="${1:-${DEPLOY_ACTION:-}}"
  if [ -z "${choice}" ]; then
    printf '\n%s\n%s\n' "${MENU_DEPLOY}" "${MENU_DELETE}" >&2
    read -r -p "Choose an option [1-2]: " choice || choice=""
  fi
  case "${choice}" in
    1|deploy) printf '1\n' ;;
    2|delete) printf '2\n' ;;
    *)
      _err "Invalid choice '${choice}'. Enter 1 or 2."
      return 1
      ;;
  esac
}

main() {
  local action
  resolve_names
  require_prefix
  check_tools
  check_identity

  action="$(choose_action "${1:-}")" || exit 1
  case "${action}" in
    1) deploy_all ;;
    2) delete_all ;;
  esac
}

main "$@"
