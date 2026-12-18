# 4. Keep security settings in the vault

Status: accepted, 2026-12-09

## Context

An agent runs as the user, so it can edit `settings.json` and `meta.json`. There, it could set its own rule to Allow, or
make MintKeep run another program with credentials.

## Decision

- A setting that can give an agent credentials, or hide that it has them, goes in the encrypted vault. Examples are
  agent rules, remembered approvals, the auto-lock time and the paths of the programs MintKeep runs.
- MintKeep reads these settings at the first unlock and keeps them in memory until it quits. Before that, strict
  defaults apply.
- The user changes them in the app, with an unlocked vault. The CLI and the MCP server can't change them.

Put a new setting of this kind in `src/shared/agentSecurity.ts`.

## Consequences

- The vault must be unlocked once per run before an agent's request can use a rule.
- An agent that controls the mouse is out of scope.
- An agent can still replace the `aws` program if the user can write to its folder.
- An agent can still edit the AWS config file. IAM permissions are the limit there.
