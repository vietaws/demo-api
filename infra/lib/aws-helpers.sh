# shellcheck shell=bash
# Shared AWS helpers for infra/deploy-infra.sh and infra/reset-data.sh.
#
# This file is meant to be SOURCED by scripts that run under
# `set -euo pipefail`. It sets no shell options itself, reads every
# optional variable through ${VAR:-}, and works with macOS bash 3.2.
# All error messages go to stderr. No jq: AWS CLI output is parsed with
# --query and --output text.

# Required prefix for every stack name (Requirement 1.3).
REQUIRED_STACK_PREFIX="vietvn-demo-"

# Print an error line to stderr.
_err() {
  printf 'ERROR: %s\n' "$*" >&2
}

# resolve_names
# Sets STACK_NAME (default vietvn-demo-hr-api) and AWS_REGION
# (default ap-southeast-1) and exports AWS_REGION for the AWS CLI.
# Requirements 1.1, 1.2, 1.4, 1.5.
resolve_names() {
  STACK_NAME="${STACK_NAME:-vietvn-demo-hr-api}"
  AWS_REGION="${AWS_REGION:-ap-southeast-1}"
  export STACK_NAME
  export AWS_REGION
}

# require_prefix
# Exits non-zero when STACK_NAME does not start with the required prefix.
# Call before any AWS API that changes resources. Requirement 1.3.
require_prefix() {
  local name="${STACK_NAME:-}"
  case "${name}" in
    "${REQUIRED_STACK_PREFIX}"*) return 0 ;;
  esac
  _err "Stack name '${name}' must start with the prefix '${REQUIRED_STACK_PREFIX}'."
  exit 1
}

# check_tools
# Requires AWS CLI v2 and Node.js 20 or later. Requirement 16.2.
check_tools() {
  local aws_out aws_ver aws_major node_out node_ver node_major

  if ! command -v aws >/dev/null 2>&1; then
    _err "AWS CLI is not installed. Install AWS CLI version 2."
    exit 1
  fi
  # `aws --version` prints e.g. "aws-cli/2.15.30 Python/3.11.8 Darwin/23 ..."
  aws_out="$(aws --version 2>&1)" || aws_out=""
  aws_ver="${aws_out#aws-cli/}"
  if [ "${aws_ver}" = "${aws_out}" ]; then
    _err "AWS CLI version 2 is required, but 'aws --version' returned: ${aws_out}"
    exit 1
  fi
  aws_ver="${aws_ver%% *}"
  aws_major="${aws_ver%%.*}"
  case "${aws_major}" in
    ''|*[!0-9]*)
      _err "AWS CLI version 2 is required, but the version could not be parsed from: ${aws_out}"
      exit 1
      ;;
  esac
  if [ "${aws_major}" -ne 2 ]; then
    _err "AWS CLI version 2 is required, found AWS CLI ${aws_ver}."
    exit 1
  fi

  if ! command -v node >/dev/null 2>&1; then
    _err "Node.js is not installed. Install Node.js 20 or later."
    exit 1
  fi
  # `node --version` prints e.g. "v20.11.1"
  node_out="$(node --version 2>&1)" || node_out=""
  node_ver="${node_out#v}"
  node_major="${node_ver%%.*}"
  case "${node_major}" in
    ''|*[!0-9]*)
      _err "Node.js 20 or later is required, but the version could not be parsed from: ${node_out}"
      exit 1
      ;;
  esac
  if [ "${node_major}" -lt 20 ]; then
    _err "Node.js 20 or later is required, found Node.js ${node_ver}."
    exit 1
  fi
}

# check_identity
# Verifies credentials with STS, exports ACCOUNT_ID, and prints the
# account, region, and stack. Requirements 16.3, 16.4.
check_identity() {
  local account
  if ! account="$(aws sts get-caller-identity --query Account --output text 2>/dev/null)" \
    || [ -z "${account}" ] || [ "${account}" = "None" ]; then
    _err "AWS credentials are missing or invalid. Configure credentials (for example 'aws configure' or 'aws sso login') and try again."
    exit 1
  fi
  ACCOUNT_ID="${account}"
  export ACCOUNT_ID
  printf 'AWS account: %s\n' "${ACCOUNT_ID}"
  printf 'AWS region:  %s\n' "${AWS_REGION:-}"
  printf 'Stack name:  %s\n' "${STACK_NAME:-}"
}

# stack_output <key>
# Prints one Backend_Stack output value. Prints nothing and returns 1 when
# the stack or the output does not exist. Requirement 16.7.
stack_output() {
  local key="${1:-}" value
  case "${key}" in
    ''|*[!A-Za-z0-9]*)
      _err "stack_output: invalid output key '${key}'."
      return 1
      ;;
  esac
  if ! value="$(aws cloudformation describe-stacks \
    --stack-name "${STACK_NAME:-}" \
    --query "Stacks[0].Outputs[?OutputKey=='${key}'].OutputValue | [0]" \
    --output text 2>/dev/null)"; then
    return 1
  fi
  if [ -z "${value}" ] || [ "${value}" = "None" ]; then
    return 1
  fi
  printf '%s\n' "${value}"
}

# run_step <name> <cmd...>
# Runs the command; on failure prints the step name and exits non-zero.
# Requirement 17.10.
run_step() {
  local name="${1:-}" status
  if [ "$#" -lt 2 ]; then
    _err "run_step: usage: run_step <name> <cmd...>"
    exit 1
  fi
  shift
  printf '==> %s\n' "${name}"
  status=0
  "$@" || status=$?
  if [ "${status}" -ne 0 ]; then
    _err "Step failed: ${name} (exit status ${status})."
    exit "${status}"
  fi
}
