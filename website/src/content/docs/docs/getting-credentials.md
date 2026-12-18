---
title: Getting credentials
description: Add profiles, use them from the AWS CLI, SDKs and terminals, and what to do when a tool can't use MintKeep.
---

Put a profile in the vault once, then use `aws --profile <name>` as before. [Overview](/docs/overview/#how-your-aws-tools-get-credentials-from-mintkeep) shows how it works.

## Install

1. Install the [AWS CLI v2](https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html).
2. [Download MintKeep](/download/).
3. [Move your existing profiles into the vault](#move-your-existing-profiles-into-the-vault), or [add new ones](#add-profiles).

MintKeep creates the vault the first time it needs one. Save the vault key it shows you, because [nobody can recover it](/docs/security/#the-vault-password-and-the-vault-key).

## Add profiles

Click **Add → Profiles…** and pick one:

| Method | What MintKeep does |
|---|---|
| IAM Identity Center (SSO) | Lists your accounts and roles, and adds a profile for each one you pick. |
| Access keys | Puts the IAM user's keys in the vault. |
| Role | Adds a role that MintKeep assumes from a source profile. |
| Duplicate a profile | Copies a profile under a new name. |

To bring in profiles from aws-vault, Granted, Leapp or CloudGlance, see [Import](/docs/compare-and-move/#import).

## Move your existing profiles into the vault

**You can't use a normal AWS profile in MintKeep until you move it into the vault.** MintKeep lists the profiles in your AWS files, but shows **Move to vault** in place of the console and terminal buttons.

The AWS CLI still works with a profile that you don't move. Its secrets then stay on disk in plain text:

| Profile | What stays in plain text |
|---|---|
| IAM user | Its access keys, in `~/.aws/credentials` |
| SSO | The AWS CLI's sign-in tokens, in `~/.aws/sso/cache` |
| Role on an IAM user or an SSO profile | The role's temporary credentials, which the AWS CLI caches in `~/.aws/cli/cache` |

To move a profile, click **Move to vault**. MintKeep shows what changes in your AWS files before it writes them.

- An SSO move takes every profile in the same SSO session, and the roles on them.
- For a role on an IAM user, move the IAM user first.
- A new SSO session goes into the vault only when you already have a vault. If not, move it later.

## Use a profile from the AWS CLI and SDKs

Run `aws --profile prod s3 ls`, or set `AWS_PROFILE=prod`.

When MintKeep needs the vault password or an MFA code, the command waits for you: 1 minute for the password and 5 minutes for the code. The next commands use the same temporary credentials, until 20 minutes before they expire.

The `mintkeep` command starts the app when it isn't running. To skip that wait, turn on **Settings → General → Open at login**.

## Use a profile in a terminal

- **CLI button**: opens a terminal with the profile's temporary credentials in its environment.
- **⋯ → Copy env vars**: copies the credentials as commands for bash, zsh, fish, PowerShell or Command Prompt.

Pick the terminal app and the shell in **Settings → Terminal**.

## When a tool can't use MintKeep

Some tools don't support `credential_process`. They read keys from `~/.aws/credentials` themselves. For such a tool, use **Export as** on the one profile that it needs.

:::caution
"Export as" writes the profile's temporary keys to disk in plain text. Any program that runs as you can read them.
:::

1. Open **Edit profile → Advanced**. In **Export temporary credentials as**, enter a new profile name, such as `prod-export`.
2. Start the profile in MintKeep. MintKeep writes the temporary keys to `~/.aws/credentials` under the new name.
3. Use the new name in the tool.

MintKeep updates the keys each time it gets new credentials for the profile. It removes them when the session stops or expires.

"Export as" never writes over a profile that MintKeep didn't create. An agent's request or console never writes it.

## When a tool needs your SSO sign-in

Some tools don't use a profile's credentials. They read the AWS CLI's SSO token from `~/.aws/sso/cache`, and get credentials with it themselves. For such a tool, open **Settings → SSO sessions** and turn on **Write the SSO cache** in the session's ⋯ menu.

:::caution
This setting applies to the whole SSO session. It writes the access token to disk in plain text. Until the token expires, any program that runs as you can use it for every account and role that you have in that session.
:::

The refresh token stays in the vault. If the tool can use a profile, use [Export as](#when-a-tool-cant-use-mintkeep).

All commands are in the [CLI and MCP reference](/docs/cli-and-mcp/).
