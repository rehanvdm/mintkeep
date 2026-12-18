---
title: FAQ
description: Short answers to common questions. Each one links to the page with the details.
---

## Setup

### Do I still need the AWS CLI?

Yes. You need the AWS CLI v2, and your commands stay the same. MintKeep uses the AWS CLI for its own calls to AWS. If MintKeep can't find it, set its path in **Settings → CLI & files**.

### Does MintKeep change my existing profiles?

Only when you edit a profile or move it into the vault. Until you move it, the profile works with the AWS CLI as before, but you can't use it in MintKeep. See [Move your existing profiles into the vault](/docs/getting-credentials/#move-your-existing-profiles-into-the-vault).

### My AWS files aren't in `~/.aws`

Set their paths in **Settings → CLI & files → AWS files**.

### Why does Windows show a warning when I install it?

The Windows build is not signed yet, so SmartScreen can warn you the first time. If it does, click More info, then Run anyway. The macOS build is signed and notarised.

### On Linux, MintKeep asks for the vault key each time it starts

MintKeep remembers the vault key with the Secret Service, for example GNOME Keyring or KWallet. Without one, it keeps the key in memory until it quits. See [Security](/docs/security/#the-vault-password-and-the-vault-key).

## Daily use

### Must MintKeep be running?

Yes, for profiles in the vault. The `mintkeep` command starts it when it isn't running. See [Use a profile from the AWS CLI and SDKs](/docs/getting-credentials/#use-a-profile-from-the-aws-cli-and-sdks).

### A tool says it has no credentials

The tool doesn't support `credential_process`. Use [Export as](/docs/getting-credentials/#when-a-tool-cant-use-mintkeep) on the profile that the tool needs.

### How do I open several accounts in the console at once?

Use Firefox. Each profile then opens in its own Firefox container. Other browsers hold one AWS console sign-in at a time, so each new sign-in replaces the last one.

1. Install [Firefox](https://www.mozilla.org/firefox/new/).
2. Add [Open external links in a container](https://addons.mozilla.org/firefox/addon/open-url-in-container/).
3. Click **Check** in MintKeep. MintKeep then opens every console in Firefox.
4. Optional: add [Multi-Account Containers](https://addons.mozilla.org/firefox/addon/multi-account-containers/) to see and manage the containers.

MintKeep shows these steps before it opens the first console. The check is necessary because Firefox without the add-on sends the sign-in link, with its AWS token, to your search engine.

If the check fails, you can use Firefox without containers. To change your choice, go to **Settings → Browser**.

### How do I update?

MintKeep downloads new versions in the background. To install one, restart from the menu bar, the tray or **Settings → About**.

## Vault and files

### I lost my vault password or vault key

Nobody can recover them. Start a new vault in **Settings → Vault** and make new access keys in IAM. See [Security](/docs/security/#the-vault-password-and-the-vault-key).

### What are the `.export` and dated files next to my AWS files?

MintKeep made them when you chose "Export plain AWS files" or "Save a dated copy of my AWS files". They hold keys in plain text. See [Files with plain secrets](/docs/security/#files-with-plain-secrets).

### Where are MintKeep's own files?

**Settings → About → Data folder** opens the folder with `vault.json` and the settings.

| | macOS | Windows | Linux |
|---|---|---|---|
| App data folder | `~/Library/Application Support/MintKeep` | `%APPDATA%\MintKeep` | `~/.config/mintkeep` |
| `mintkeep` command | `~/.local/bin/mintkeep` | `%LOCALAPPDATA%\Programs\MintKeep\mintkeep.cmd` | `~/.local/bin/mintkeep` |
| Vault key | Keychain | Credential Manager | Secret Service |

## Agents

### How does MintKeep limit an agent's credentials?

MintKeep calls [`GetScopedCredentials`](https://docs.aws.amazon.com/STS/latest/APIReference/API_GetScopedCredentials.html) in AWS STS with the policy you approved. AWS returns temporary credentials that can do only what that policy allows. See [What happens when an agent asks](/docs/agents/#what-happens-when-an-agent-asks).

### An agent's request fails with AccessDenied on `sts:GetScopedCredentials`

The profile's role or IAM user must allow it. See [Scoped credentials need one IAM permission](/docs/agents/#scoped-credentials-need-one-iam-permission).

## Other

### What does it cost?

Nothing. MintKeep is free and open source under GPL-3.0.

### Where do I report a bug?

Click **Settings → About → Submit an issue**, or open one on [GitHub](https://github.com/rehanvdm/mintkeep/issues). Report security problems privately. See [Security](/docs/security/#report-a-vulnerability).
