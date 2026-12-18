#!/usr/bin/env bash
# PreToolUse guard: never let the agent read the user's real AWS files or print AWS credentials,
# so they can't end up in the model context (= sent to the cloud).
# Blocks: any path/command touching a `.aws` directory, and AWS CLI commands that print secrets.
# Tests must use fixture files (e.g. tests/fixtures/aws-config) via AWS_CONFIG_FILE, never a `.aws` dir.
set -euo pipefail

input="$(cat)"
tool="$(jq -r '.tool_name // ""' <<<"$input")"

case "$tool" in
  # For writes, only the target path matters (source code may legitimately contain ".aws").
  Write|Edit|NotebookEdit)
    haystack="$(jq -r '.tool_input | [.file_path, .notebook_path] | map(select(. != null)) | join("\n")' <<<"$input")" ;;
  # Everything else (Read, Grep, Glob, Bash, ...): check every string in the input.
  *)
    haystack="$(jq -r '[.tool_input | .. | strings] | join("\n")' <<<"$input")" ;;
esac

deny() {
  jq -n --arg r "$1" '{hookSpecificOutput: {hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: $r}}'
  exit 0
}

if grep -Eiq '(^|[^A-Za-z0-9_-])\.aws([/\\"'"'"'[:space:]*]|$)' <<<"$haystack"; then
  deny "Blocked by project hook: access to a .aws directory is forbidden (the user's AWS config/credentials must never enter the model context). Use test fixtures outside any .aws dir via AWS_CONFIG_FILE / AWS_SHARED_CREDENTIALS_FILE."
fi

if grep -Eiq 'aws[[:space:]]+(configure[[:space:]]+(export-credentials|get|list)|sts[[:space:]]+(get-session-token|assume-role|get-federation-token)|sso[[:space:]]+get-role-credentials)' <<<"$haystack"; then
  deny "Blocked by project hook: AWS CLI commands that print credentials or config values are forbidden for the agent. Ask the user to run it themselves if needed."
fi

if [[ "$tool" == "Bash" ]] && grep -Eq '(^|[^A-Za-z0-9_-])[A-Za-z0-9_-]+:real([^A-Za-z0-9_-]|$)' <<<"$haystack"; then
  deny "Blocked by project hook: *:real scripts use the user's real AWS files and are for the user only. Use fixture mode (bun run dev:fixtures / dev:ui / tests)."
fi

exit 0
