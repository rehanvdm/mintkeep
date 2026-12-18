# 1. Encrypt the vault with a password and a vault key

Status: accepted, 2026-12-04

## Context

The vault (`vault.json`) holds IAM access keys, SSO refresh tokens and security settings. Users want a short password.
With a password only, an attacker who has a copy of the file can guess a short password offline.

## Decision

- The encryption key comes from two inputs: the password (scrypt) and a random 256-bit vault key. HKDF-SHA512
  combines them. AES-256-GCM encrypts the contents and authenticates the header.
- The user saves the vault key, like an MFA backup code. The same key opens the vault on another computer.
- MintKeep remembers the vault key in the OS vault with `Bun.secrets`. If it can't read the key, it asks the user.
- There is no password-only mode. The minimum password length is 4 characters, and the app recommends 12.

## Consequences

- A leaked `vault.json` is useless without the vault key, at any password length.
- Without the password or the vault key, nobody can recover the vault.
- Malware that reads the OS vault must still guess the password. Then the password length matters.
- Malware that logs typing or waits for an unlock is not stopped.
- On macOS, the keychain item trusts the code signature of the bundled `bun`. Each release must sign `bun` with
  MintKeep's Developer ID. If not, any official `bun` can read the vault key. See [RELEASING.md](../RELEASING.md).
- `Bun.secrets` is experimental. The tested replacement is `@napi-rs/keyring`, with its Linux store set to
  `secret-service`.

## Rejected

- **Keys directly in the OS vault, with no password:** any program that can read the OS vault gets the AWS keys.
- **Password-only mode when the OS vault fails:** it adds a weaker path to build and test.
