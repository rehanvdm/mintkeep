---
title: Overview
description: What MintKeep does, and how your AWS tools get credentials from it.
---

MintKeep is a desktop app for your AWS profiles. It runs in the menu bar on macOS and in the tray on Windows and Linux. It signs you in to the AWS console, opens terminals with credentials and keeps your keys in an encrypted vault. Your AWS CLI and SDKs get credentials from MintKeep, so your commands stay the same.

## See all your profiles in one window

- **SSO, roles and access keys.** Profiles that use another tool's `credential_process` show too, but MintKeep can't open the console or a terminal for them.
- **Add SSO accounts in bulk.** Sign in once, pick the accounts and roles, and MintKeep adds a profile for each.
- **Colours, groups and notes.** Make production red and put accounts in groups.
- **Account names.** Type a name, or let MintKeep look it up.
- **Session timers.** See the time left on temporary credentials.

## Open the console without a password

- **One-click sign-in** as any profile.
- **Many accounts side by side** in Firefox containers. See [how to set up Firefox](/docs/faq/#how-do-i-open-several-accounts-in-the-console-at-once).
- **Bookmarks** for console pages, such as a Lambda function or a CloudWatch dashboard. Open a bookmark as any profile, from the app or the command palette.
- **Bookmarks from the clipboard.** Copy a console link and MintKeep offers to save it.

## Open a terminal with a profile's credentials

- **CLI button.** Opens a terminal with the profile's temporary credentials.
- **Copy env vars.** Copies the temporary credentials as shell commands.

## Open anything from the command palette or the menu bar

- **Command palette** (⌘K, or Ctrl+K on Windows and Linux). "prod lambda" finds the Lambda bookmarks in prod.
- **Menu bar or tray.** Open a recent page or the palette, or lock the vault.

## Access keys and SSO sign-ins are encrypted

- **One [vault](/docs/security/) file** holds them. MintKeep asks for an MFA code when a profile needs one.
- **Password and vault key.** A copy of the vault file is useless without both.
- **Auto-lock** after each use, after 1, 6 or 12 hours, or when you quit.

## Import from other tools, and export to leave

- **[Imports](/docs/compare-and-move/#import)** from CloudGlance, aws-vault, Granted and Leapp.
- **[Export as](/docs/getting-credentials/#when-a-tool-cant-use-mintkeep)** for tools that only read the credentials file.
- **[Write the SSO cache](/docs/getting-credentials/#when-a-tool-needs-your-sso-sign-in)** for tools that read the AWS CLI's SSO token.
- **Export plain AWS files** to [leave MintKeep](/docs/compare-and-move/#leave-mintkeep). Your keys are included.
- **Dated copies** of your AWS files before a profile moves into the vault, when you choose it.

## Agents ask before they get credentials

- **[Connect](/docs/agents/)** Claude Code, Codex and other agents with MCP, a skill or an AGENTS.md snippet.
- **Ask, allow or deny** for all profiles, a group or one profile.
- **Scoped credentials.** The agent sends an IAM policy for its task and gets credentials cut down to that policy, with `GetScopedCredentials` in AWS STS.
- **Each chat asks again.** One approval does not carry over to the next chat.
- **Guard hook.** Stops agent commands that print credentials or read your AWS files.
- **Activity.** What each chat asked for, what you said and what the hook blocked.
- **Agent actions.** Agents add bookmarks, groups and profiles when you ask. They can't change their own access.

## Run gh, git, doppler and depot with a login in the vault

- **[CLI tools](/docs/cli-tools/)** on a Mac with Apple silicon. `gh-mk` does what `gh` does, and the login never leaves MintKeep.
- **Approve changes.** An agent can read, and MintKeep asks you before it changes something or reads a secret.
- **Activity.** Each command, with the requests that it made.

## How your AWS tools get credentials from MintKeep

A profile in the vault has a `credential_process` line in place of keys. The AWS CLI and SDKs run the `mintkeep` command, and the command asks the app:

```ini
[profile prod]
credential_process = /Users/you/.local/bin/mintkeep credential-process --profile prod
```

```
  AWS CLI          mintkeep       MintKeep app         You              AWS
     │                │                │                │                │
     │ runs it        │                │                │                │
     │───────────────▶│                │                │                │
     │                │ asks + token   │                │                │
     │                │───────────────▶│                │                │
     │                │                │ unlock, MFA?   │                │
     │                │                │───────────────▶│                │
     │                │                │ types them     │                │
     │                │                │◀───────────────│                │
     │                │                │ STS or SSO     │                │
     │                │                │────────────────────────────────▶│
     │                │                │ credentials    │                │
     │                │                │◀────────────────────────────────│
     │                │ credentials    │                │                │
     │                │◀───────────────│                │                │
     │ credentials    │                │                │                │
     │◀───────────────│                │                │                │
     │                │                │                │                │
```

1. The AWS CLI reads the `credential_process` line and runs the `mintkeep` command.
2. The command connects to the app over a local socket. Each request carries a token from a file only your user can read. If the app isn't running, the command starts it and waits up to 30 seconds.
3. If the app has temporary credentials for the profile in memory, it returns them and stops here.
4. If the app needs a secret from the locked vault, it asks for your password. It asks for an MFA code when the profile needs one.
5. The app gets new temporary credentials:
   - **Access keys**: it calls STS with the keys from the vault.
   - **Roles**: it gets credentials for the source profile, then assumes the role.
   - **SSO**: it uses the SSO sign-in from the vault to get the role's credentials from IAM Identity Center.
6. The app keeps the credentials in memory and returns them. Nothing goes to disk.

The console sign-in and the CLI button get credentials the same way:

- **Console sign-in**: MintKeep turns the profile's temporary credentials into a sign-in link with the AWS federation endpoint. The link opens in your default browser or in the profile's Firefox container. For a container, the add-on gets a one-time link to MintKeep on your computer, which leads to the sign-in link. The link that the add-on gets has no AWS token.
- **CLI button**: MintKeep gets the credentials first, then opens a terminal with a one-time ticket. The terminal swaps the ticket for the credentials over the local socket. The credentials never appear in a command line or a file.

You can't use a normal AWS profile in MintKeep until you move it into the vault. See [Move your existing profiles into the vault](/docs/getting-credentials/#move-your-existing-profiles-into-the-vault).
