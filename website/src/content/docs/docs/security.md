---
title: Security
description: What MintKeep stores, how the vault is encrypted, and what it does not protect against.
---

MintKeep keeps your access keys, SSO sign-ins and CLI logins in one encrypted file. Temporary credentials stay in memory. By default, MintKeep writes no secret to disk in plain text.

## What is stored where

| What | Where | Protection |
|---|---|---|
| Access keys | Vault (`vault.json`) | Encrypted |
| SSO sign-ins (refresh tokens) | Vault | Encrypted |
| Logins of the [CLI tools](/docs/cli-tools/), such as a GitHub token | Vault | Encrypted |
| Agent rules, and settings that could give an agent credentials | Vault | Encrypted |
| Vault key | OS vault | Your OS login |
| Vault password | Nowhere | You type it to unlock |
| Temporary credentials, SSO access tokens, and agents' access and activity | App memory | Gone when the app quits |

The OS vault and the file locations for each OS are in the [FAQ](/docs/faq/#where-are-mintkeeps-own-files).

## How the vault is encrypted

1. MintKeep turns your password into a key with scrypt. Each guess costs about 128 MB of memory.
2. It mixes that key with the 256-bit vault key, with HKDF-SHA512.
3. The result encrypts the vault with AES-256-GCM.

A copy of `vault.json` is useless without the vault key, even with a short password. MintKeep stores no password hash.

## The vault password and the vault key

- **Vault key**: MintKeep makes a random key when you create the vault. Save it in a safe place, such as a password manager. MintKeep remembers it in the OS vault, so you type it only on a new computer.
- **Password**: you choose the length, with a minimum of 4 characters. The vault key protects a stolen copy of the file. The password protects the vault on this computer.

If the OS vault can't give the key, MintKeep asks you for it. If the OS vault can't store it, MintKeep keeps it in memory until it quits.

:::danger
Nobody can recover a lost password or vault key. **Settings → Vault → Lost the password or vault key?** starts a new, empty vault. The access keys, SSO sign-ins, CLI logins and agent rules in the old vault are lost.
:::

## When the vault locks

Pick when the vault locks in **Settings → Vault → Lock the vault**:

- **After each use**. The temporary credentials and SSO sign-ins that you used stay in memory. CLI logins stay for 1 hour. MintKeep asks for the password again when it needs an access key.
- **After 1, 6 or 12 hours** (12 is the default), counted from the unlock, also while you use it.
- **When you quit**.

A lock by hand or after a set time also forgets the temporary credentials, SSO sign-ins and CLI logins in memory, and ends every agent's access. With "After each use", click **Settings → Vault → Forget sessions** to do the same.

## Files with plain secrets

MintKeep writes these files only when you choose it. They hold secrets in plain text:

| File | Made by | How long it stays |
|---|---|---|
| One profile's temporary keys in `~/.aws/credentials` | "Export as", which you turn on per profile in **Edit profile → Advanced** | Until that profile's session stops or expires |
| SSO access token in `~/.aws/sso/cache` | "Write the SSO cache" | The token expires by itself. The refresh token stays in the vault. |
| `config.<date>.export` and `credentials.<date>.export` | "Export plain AWS files" | Until you delete them |
| Dated copies of your AWS files | "Save a dated copy of my AWS files" when you move or import a profile | Until you delete them |

MintKeep reminds you each day about the dated copies and the exports, and can delete them for you. See when to use [Export as](/docs/getting-credentials/#when-a-tool-cant-use-mintkeep), [Write the SSO cache](/docs/getting-credentials/#when-a-tool-needs-your-sso-sign-in) and [Export plain AWS files](/docs/compare-and-move/#leave-mintkeep).

Profiles that you didn't move into the vault also [keep secrets in plain text](/docs/getting-credentials/#move-your-existing-profiles-into-the-vault).

## Agents

An agent runs as your user. By default, MintKeep gives it temporary credentials cut down to an IAM policy you approve. They come from [`GetScopedCredentials`](https://docs.aws.amazon.com/STS/latest/APIReference/API_GetScopedCredentials.html) in AWS STS, so AWS enforces the limit. The agent can't change its own access in MintKeep. See [Agents](/docs/agents/#an-agent-cant-change-its-own-access).

## What MintKeep doesn't protect against

No app can make your credentials impossible to steal. MintKeep makes it much harder: your access keys are encrypted, and your tools get only temporary credentials. These risks stay:

- **Malware that runs as your user.** It can record your password when you type it. While the vault is unlocked or a session is active, it can ask MintKeep for credentials as your AWS CLI does.
- **Someone at your unlocked computer.** They can use each profile that has an active session.
- **Credentials that already left MintKeep.** A program that got temporary credentials can use them until they expire, also after you lock the vault.
- **Someone with your vault file, password and vault key.** They can open the vault on any computer.

### Make it more secure

You choose the balance between security and the number of prompts:

| What to do | What it helps with |
|---|---|
| Use a vault password of 12 characters or more. | Malware that gets the vault file and the vault key must still guess the password. |
| Keep **Lock the vault** on **After each use**. | The access keys are open only while MintKeep reads them. |
| Click **Forget sessions** when you leave your computer, or let the vault lock after 1 hour. | No temporary credentials stay in MintKeep. |
| Use SSO or roles with a short session in place of access keys. | Stolen credentials stop working sooner. |
| Give each profile only the permissions it needs, and use MFA. | Stolen credentials can do less. |
| Keep agents on **Ask** with **Scoped credentials only** on. | An agent gets only what you approve. |

## Network

MintKeep has no account and no tracking. The app talks to AWS and checks for updates. If you set up the [CLI tools](/docs/cli-tools/), it downloads them from GitHub and talks to the services that you connect.

## Report a vulnerability

Report it privately on the [GitHub Security tab](https://github.com/rehanvdm/mintkeep/security). The rules are in [SECURITY.md](https://github.com/rehanvdm/mintkeep/blob/main/SECURITY.md).
