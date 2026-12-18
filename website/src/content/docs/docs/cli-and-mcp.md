---
title: CLI and MCP reference
description: Every mintkeep command, MCP tool and exit code.
---

The `mintkeep` command and the MCP server talk to the running app. The MCP tools do the same as the commands. To connect an agent, see [Agents](/docs/agents/#connect-an-agent).

**Settings → CLI & files** shows where the `mintkeep` command is. Your AWS files use its full path, so it doesn't have to be on your PATH.

## Profiles and access

| Command | MCP tool | What it does |
|---|---|---|
| `mintkeep status` | | Shows if MintKeep runs and if the vault is unlocked. |
| `mintkeep profiles` | `list_profiles` | Lists the profiles with their rule, access and next step. |
| `mintkeep status --profile NAME` | `profile_status` | Shows one profile. |
| `mintkeep request --profile NAME` | `request_access` | Asks you for access to a profile. |
| `mintkeep console --profile NAME` | `open_console` | Opens the AWS console in your browser. `--service lambda` opens one service. |

`profiles`, `status --profile` and `request` print JSON with `--json`.

### Example: ask for access and use it

This agent must read the November logs in one S3 bucket.

1. Write the policy to `policy.json`. Name each action and resource:

   ```json
   {
     "Version": "2012-10-17",
     "Statement": [
       {
         "Effect": "Allow",
         "Action": "s3:ListBucket",
         "Resource": "arn:aws:s3:::acme-logs",
         "Condition": { "StringLike": { "s3:prefix": "app/2026-11/*" } }
       },
       {
         "Effect": "Allow",
         "Action": "s3:GetObject",
         "Resource": "arn:aws:s3:::acme-logs/app/2026-11/*"
       }
     ]
   }
   ```

2. Ask for access. The command waits until the user answers in MintKeep:

   ```sh
   mintkeep request --profile prod --reason "Read the November app logs" --session-name "Fix the orders deploy" --policy @policy.json
   ```

3. After exit code 0, use the `.agent` profile:

   ```sh
   aws --profile prod.agent s3 ls s3://acme-logs/app/2026-11/
   ```

### Options of `mintkeep request`

| Option | MCP argument | Meaning |
|---|---|---|
| `--policy JSON` or `--policy @FILE` | `policy` | The IAM policy for the task. Required while **Scoped credentials only** is on. |
| `--reason TEXT` | `reason` | What the agent will do. You see it in the prompt. |
| `--session-name TEXT` | `session_name` (required) | The title of the agent's chat. |
| `--no-wait` | `wait: false` | Fails at once when the request needs you. `MINTKEEP_UNATTENDED=1` does the same for every request. |

### Exit codes of `mintkeep request`

| Code | Meaning |
|---|---|
| 0 | The profile is ready |
| 1 | Failed, for example because of the policy |
| 2 | Wrong command or option |
| 3 | You said no, or the rule is Deny |
| 4 | Nobody answered in time |
| 5 | Unattended, and it needs you |

## Changes in MintKeep

Each action is an MCP tool. On the command line, run `mintkeep do ACTION 'JSON'`. `mintkeep actions` prints each action with its arguments.

| For | Actions |
|---|---|
| Bookmarks | `list_bookmarks`, `save_bookmark`, `delete_bookmark` |
| Groups | `list_groups`, `save_group`, `delete_group`, `move_group` |
| Profiles | `profile_settings`, `save_profile_details`, `update_profile`, `duplicate_profile`, `create_role_profile`, `delete_profile` |
| Accounts | `set_account_name` |
| SSO | `list_sso_sessions`, `list_sso_accounts`, `save_sso_session`, `create_sso_profiles` |
| Sessions | `stop_session` |

An action that changes something needs `user_request`: your own words that asked for the change.

## Setup

`mintkeep setup` prints what an agent installs: `skill`, `mcp`, `agents-md` or `guard-hook`. See [Connect without the install prompt](/docs/agents/#connect-without-the-install-prompt).

## Commands that other programs run

| Command | Who runs it |
|---|---|
| `mintkeep credential-process --profile NAME` | The AWS CLI and SDKs, to get credentials. `--scoped` is for an agent's `.agent` profile. |
| `mintkeep mcp` | The agent, as its MCP server |
| `mintkeep guard` | The agent, as its [guard hook](/docs/agents/#the-guard-hook) |
| `mintkeep shell` and `mintkeep env` | The terminal that the CLI button opens |
