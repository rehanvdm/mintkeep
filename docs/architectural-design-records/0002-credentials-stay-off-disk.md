# 2. Keep AWS credentials off the disk in plain text

Status: accepted, 2026-12-06

## Context

The AWS CLI caches SSO tokens and session credentials on disk in plain text. Any process of the user can read them,
coding agents included. An SSO refresh token can renew access for up to 90 days.

## Decision

- Profiles in the vault get credentials through `credential_process`, which calls the running app.
- MintKeep signs in to SSO itself. The refresh token is in the encrypted vault. Access tokens and session credentials
  stay in memory.
- The AWS SDKs prefer `role_arn` and `sso_*` to `credential_process`. MintKeep renames those keys to `mintkeep_*`, so
  the config file stays valid.

These options write credentials in plain text. Each one is off until the user chooses it:

| Option | Writes |
|---|---|
| Write the SSO cache | The SSO access token, without the refresh token |
| Export as | A profile's temporary credentials |
| Save a dated copy of my AWS files | A copy of the AWS files, with any keys in them |
| Export plain AWS files | Both AWS files without MintKeep's changes, with the vault's access keys |

## Consequences

- MintKeep must run for each AWS call that uses a profile in the vault.
- Before users uninstall MintKeep, they must run "Export plain AWS files". If not, those profiles stop working.
- A role on an SSO profile in the vault uses role chaining. AWS limits its session to 1 hour.
- SSO profiles that the user did not move to the vault still use the AWS CLI and its plain-text caches.
- A process of the same user can still call `credential_process`. [ADR 3](0003-agents-ask-for-access.md) covers agents.
