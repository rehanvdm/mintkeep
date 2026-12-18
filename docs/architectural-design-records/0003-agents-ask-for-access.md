# 3. Agents ask the user for temporary, scoped access

Status: accepted, 2026-12-09

## Context

Coding agents run as the user, so they can use every AWS profile the user has. A prompt injection can misuse that
access. Scheduled agents have nobody to answer a prompt.

## Decision

- Each profile has a rule for agents: Allow, Ask (default) or Deny.
- By default, an agent must send an IAM policy with its request. It gets credentials limited to that policy.
- A grant belongs to one profile, one agent and one chat, and it ends. It is in memory only.
- "Remember" saves an approved policy for one profile and one agent. Later requests inside it need no prompt.
- An unattended request never waits. If it needs the user, it fails with `needs_approval` and shows in Activity.
- Agents can edit bookmarks, groups and profiles. The app refuses an edit that lets an agent use a profile without a
  prompt.

## Consequences

- The agent name and chat ID come from the agent's side, so an agent can fake them. They are labels for the user. IAM
  permissions are the real limit.
- `mintkeep guard` blocks common credential leaks. It prevents mistakes, and an agent can go around it.
- Scoped credentials need `sts:GetScopedCredentials` on the role or user.
- An MCP server that an agent keeps across chats can send an old chat ID. The agent then gets `agent_denied`. The
  user can turn off "Separate access per chat".
