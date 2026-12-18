#!/usr/bin/env bash
# Dry-run tests for block-aws-secrets.sh: feeds fake tool-call JSON to the hook, checks block/allow.
# Nothing is read or executed; all paths are fake. Run: bash .claude/hooks/test-block-aws-secrets.sh
set -uo pipefail
HOOK="$(dirname "$0")/block-aws-secrets.sh"
pass=0; fail=0

check() { # expected, json, label
  out="$(printf '%s' "$2" | bash "$HOOK")"
  if [[ "$out" == *'"deny"'* ]]; then got=BLOCK; else got=allow; fi
  if [[ "$got" == "$1" ]]; then pass=$((pass+1)); s=ok; else fail=$((fail+1)); s=FAIL; fi
  printf '%-4s %-5s (expected %-5s) %s\n' "$s" "$got" "$1" "$3"
}

check BLOCK '{"tool_name":"Read","tool_input":{"file_path":"/Users/x/.aws/credentials"}}' "Read ~/.aws/credentials"
check BLOCK '{"tool_name":"Bash","tool_input":{"command":"cat ~/.aws/config"}}'          "cat ~/.aws/config"
check BLOCK '{"tool_name":"Bash","tool_input":{"command":"ls $HOME/.aws"}}'               "ls \$HOME/.aws"
check BLOCK '{"tool_name":"Grep","tool_input":{"pattern":"key","path":"/Users/x/.aws"}}'  "Grep inside .aws"
check BLOCK '{"tool_name":"Glob","tool_input":{"pattern":".aws/*","path":"/Users/x"}}'    "Glob .aws/*"
check BLOCK '{"tool_name":"Bash","tool_input":{"command":"aws configure export-credentials --profile prod"}}' "aws configure export-credentials"
check BLOCK '{"tool_name":"Bash","tool_input":{"command":"aws sts get-session-token"}}'   "aws sts get-session-token"
check BLOCK '{"tool_name":"Write","tool_input":{"file_path":"/Users/x/.aws/config","content":"x"}}' "Write ~/.aws/config"
check BLOCK '{"tool_name":"Bash","tool_input":{"command":"bun run dev:real"}}'            "bun run dev:real"
check BLOCK '{"tool_name":"Bash","tool_input":{"command":"cd app && npm run start:real"}}' "npm run start:real"

check allow '{"tool_name":"Bash","tool_input":{"command":"bun run dev:ui"}}'              "bun run dev:ui"
check allow '{"tool_name":"Bash","tool_input":{"command":"bun run check"}}'               "bun run check"
check allow '{"tool_name":"Write","tool_input":{"file_path":"src/core/awsConfig/paths.ts","content":"join(homedir(), \".aws\", \"config\")"}}' "Write source code mentioning .aws"
check allow '{"tool_name":"Bash","tool_input":{"command":"aws --version"}}'               "aws --version"
check allow '{"tool_name":"Bash","tool_input":{"command":"AWS_CONFIG_FILE=tests/fixtures/aws-config bun test"}}' "tests with fixture config"
check allow '{"tool_name":"Read","tool_input":{"file_path":"/x/mintkeep.aws.ts"}}'     "file named mintkeep.aws.ts"

echo "$pass passed, $fail failed"
[[ $fail -eq 0 ]]
