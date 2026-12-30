---
title: Agents
description: Let coding agents use your AWS profiles with credentials cut down to what each task needs.
---

A coding agent doesn't get your own credentials. It asks MintKeep with a reason and an IAM policy. You approve in MintKeep, and the agent's AWS CLI gets temporary credentials that can do only what the policy allows. MintKeep gets them from AWS STS with [`GetScopedCredentials`](https://docs.aws.amazon.com/STS/latest/APIReference/API_GetScopedCredentials.html).

## Connect an agent

1. Open **Settings → Agents → Setup**.
2. Pick one way to connect, and copy its install prompt:
   - **MCP server** (recommended): for Claude Code, Codex, Cursor and other agents with MCP. It runs from MintKeep, so it stays up to date.
   - **Skill**: for Claude Code and other agents with skills.
   - **AGENTS.md snippet**: for other agents. The agent adds it to the project it works in.
3. Paste the prompt into your agent.

The skill and the snippet are copies. After a MintKeep update, paste the install prompt again to refresh them.

The install prompt also adds the [guard hook](#the-guard-hook), unless you turn off **Add the guard hook in install prompts**.

### Connect without the install prompt

An agent can also get the setup texts itself. These commands only print text. They change no files:

| Command | What it prints |
|---|---|
| `mintkeep setup mcp` | The MCP server's config |
| `mintkeep setup skill` | The skill, a `SKILL.md` file |
| `mintkeep setup agents-md` | The section for `AGENTS.md` |
| `mintkeep setup guard-hook` | How to add the guard hook, with the settings for Claude Code |

The agent needs one of the first three, and the guard hook. It must show you its plan before it changes a file.

If the shell can't find `mintkeep`, use its [full path](/docs/faq/#where-are-mintkeeps-own-files).

## The guard hook

The guard hook runs before each of the agent's commands and file reads. It blocks:

- reading files in `~/.aws`
- commands that print credentials or tokens, for example `aws configure export-credentials`
- printing environment variables that hold AWS secrets
- using a profile by its own name instead of its `.agent` name, while **Scoped credentials only** is on

It stops mistakes. An agent that wants to can find another way. The IAM policy is the real limit.

To pause the hook for every agent, turn off **Settings → Agents → General → Enforce guard hook**.

## Choose what agents may use

Set a rule in **Settings → Agents → Permissions**, for all profiles, a group or one profile:

| Rule | What happens |
|---|---|
| Ask (the default) | MintKeep asks you. |
| Allow | The agent still sends a policy, but gets access for 1 hour with no prompt. A policy with wildcard actions, such as `s3:*`, still asks you. |
| Deny | The agent can't use the profile. |

A profile's own rule comes first, then its group's rule, then the default.

## What happens when an agent asks

```
   Agent           mintkeep       MintKeep app         You              AWS
     │                │                │                │                │
     │ request        │                │                │                │
     │───────────────▶│                │                │                │
     │                │ why + policy   │                │                │
     │                │───────────────▶│                │                │
     │                │                │ shows it       │                │
     │                │                │───────────────▶│                │
     │                │                │ Allow 1 hour   │                │
     │                │                │◀───────────────│                │
     │                │ granted        │                │                │
     │                │◀───────────────│                │                │
     │ granted        │                │                │                │
     │◀───────────────│                │                │                │
     │ prod.agent     │                │                │                │
     │───────────────▶│                │                │                │
     │                │ asks + token   │                │                │
     │                │───────────────▶│                │                │
     │                │                │ policy         │                │
     │                │                │────────────────────────────────▶│
     │                │                │ scoped keys    │                │
     │                │                │◀────────────────────────────────│
     │                │ credentials    │                │                │
     │                │◀───────────────│                │                │
     │ credentials    │                │                │                │
     │◀───────────────│                │                │                │
     │                │                │                │                │
```

1. The agent runs `mintkeep request` or the MCP tool `request_access`, with the profile, a reason and a policy. See a [full example](/docs/cli-and-mcp/#example-ask-for-access-and-use-it).
2. MintKeep shows the reason and the policy. Wildcards and actions that can change something, such as `s3:DeleteObject`, are marked in yellow. You have 5 minutes to answer.
3. You pick how long: **Allow 10 min**, **Allow 1 hour** or **Until session ends** (12 hours at most). The main button gives your default answer, and the menu next to it has the others. Set the default in **Settings → Agents → Permissions**.
4. The agent runs `aws --profile prod.agent …`. That profile gets credentials cut down to the policy, with `sts get-scoped-credentials`.
5. If the agent needs more, it asks again with only the missing actions. You approve, and its access grows.

Access also ends when you stop the profile's session, lock the vault or quit MintKeep.

### Remember a policy

Tick **Remember** to save the policy for that profile and agent. A later request that the policy covers goes through with no prompt, for 1 hour. You can tick it only when the policy names each action, such as `s3:ListBucket` and not `s3:List*`. Resources can have wildcards, such as `arn:aws:s3:::logs/*`.

The saved policies are in **Settings → Agents → Permissions → Remembered**. MintKeep asks you to review them every 30 days.

### Scoped credentials need one IAM permission

The profile's role or IAM user must allow `sts:GetScopedCredentials`, and your AWS CLI must be new enough to have that command:

```json
{ "Effect": "Allow", "Action": "sts:GetScopedCredentials", "Resource": "*" }
```

**Settings → Agents → General → Scoped credentials only** is on by default. When you turn it off, an agent can ask for the profile's full access with no policy.

An access key profile works for agents only after you [move it into the vault](/docs/getting-credentials/#move-your-existing-profiles-into-the-vault).

Some services don't accept scoped credentials: Amazon MemoryDB, CloudSearch, Neptune before engine 1.2.0.0 and some OpenSearch versions.

## Each chat asks again

**Separate access per chat** is on by default. Your approval then covers one agent chat. A new chat asks again, because it can have another task or a prompt injection. A remembered policy works in every chat of that agent.

MintKeep reads the chat ID from Claude Code, Codex, Amp and Goose. In other agents, all chats share access. An agent can fake the chat ID, so the IAM policy is the real limit.

## Agents don't write "Export as"

An agent's request or console never writes an [Export as](/docs/getting-credentials/#when-a-tool-cant-use-mintkeep) profile. The export holds the profile's full access, and your approval can be for a few actions only.

When you start the profile yourself, MintKeep writes the export. Any program that runs as you can then use it, your agents included.

## Unattended agents

For a scheduled job, tell MintKeep that nobody is there to answer. It then allows or blocks each access request at once, and does not wait for you. Use one of these:

- **Environment variable:** set `MINTKEEP_UNATTENDED=1` for the job. It applies to each request, from the command line and from MCP.
- **Command line:** add `--no-wait` to `mintkeep request`.
- **MCP:** send `wait: false` with `request_access`.

Unlock the vault once after each start of MintKeep. MintKeep reads your agent rules and remembered policies from the vault, so it blocks all unattended requests until you unlock it.

After that, MintKeep allows a request when both of these are true:

- You already allowed it, with a remembered policy, an Allow rule or an approval that is still active. An Allow rule does not cover wildcard actions, such as `s3:*`.
- The profile needs nothing from you: no vault unlock, MFA code or SSO sign-in.

### When a request is blocked

MintKeep notifies you when a request needs your approval. To allow it on the next run, click **Approve and remember** in **Settings → Agents → Activity**. You see the button only when the policy names each action and the request needs nothing else from you.

### Use the same policy on each run

Keep the job's policy in a file next to its instructions, and tell the agent to send exactly that file. If the agent writes a new policy on each run, it can add actions or resources that you did not remember. MintKeep then blocks the request.

## Activity

**Settings → Agents → Activity** shows each agent's requests, changes and blocked commands, grouped by chat. It keeps the last 100 of each until you quit MintKeep. CloudTrail shows the chat ID in the description of the scoped credentials.

## Agents can make changes for you

When you ask, an agent can change MintKeep for you:

- bookmarks and groups
- profile details, account names, and new or removed profiles
- SSO sessions and their profiles
- sessions: start and stop

The [reference](/docs/cli-and-mcp/#changes-in-mintkeep) lists each action.

For each change, the agent must give the words you used to ask for it. You see them in **Settings → Agents → Activity**.

MintKeep refuses a change that can give an agent more access than you allowed. For example, an agent can't:

- add a profile that agents can use without a prompt
- move a profile from a group with the rule **Ask** to a group with the rule **Allow**
- copy a **Deny** profile to a name that agents can use
- change the name or sign-in settings of a profile that agents can already use without a prompt, because the profile could then open a different role or account

Only you can make these changes, in the MintKeep window. The same is true for the vault password, access keys, MFA codes, the agent rules and the app settings.

## An agent can't change its own access

An agent runs as your user, so it can edit MintKeep's settings files. MintKeep keeps these in the vault instead:

- the agent rules, remembered policies, "Scoped credentials only" and "Separate access per chat"
- the settings that could give an agent credentials, for example the guard hook switch, the default answer, the auto-lock time and the paths of the AWS CLI and Firefox

A change needs an unlocked vault, and no command or MCP tool can make it.

All commands, MCP tools and exit codes are in the [CLI and MCP reference](/docs/cli-and-mcp/).
