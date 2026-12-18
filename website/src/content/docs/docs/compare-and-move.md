---
title: Import and leave
description: Import your profiles and keys from aws-vault, Granted, Leapp or CloudGlance, and take them with you when you leave MintKeep.
---

MintKeep imports your profiles and keys from [aws-vault](https://github.com/99designs/aws-vault), [Granted](https://granted.dev), [Leapp](https://github.com/Noovolari/leapp) and [CloudGlance](https://cloudglance.dev). When you leave, it writes plain AWS files that work without it.

## Import

You can import everything from a tool, or one profile at a time. MintKeep doesn't change the other tool's files or keychain items, so that tool still has your keys after the import.

### Import everything from a tool

1. Click **Import…** on the notice that MintKeep shows when it finds the tool. If you closed the notice, go to **Settings → General → Import**.
2. Check the list. It shows each profile that MintKeep will import, and the reason for each profile that it will skip.
3. Click **Import**. MintKeep asks you to unlock the vault, or to create it the first time.

aws-vault can ask for its keychain password, and your OS can ask you to allow each key read. For CloudGlance keys, you need your old CloudGlance password.

### Import one profile

Click **Import from…** on the profile's row. The other profiles stay with the old tool until you import them. A Leapp role also brings the profiles that it gets its credentials from.

CloudGlance has no import for one profile. The button on its rows imports all its keys and bookmarks.

### What you get from each tool

| Tool | Access keys | Roles | SSO profiles | Bookmarks |
|---|---|---|---|---|
| aws-vault | Yes | Yes | Yes | |
| Granted | Yes | Yes\* | Yes | |
| Leapp | Yes | Yes | Yes | |
| CloudGlance | Yes | | | Yes |

*\* Granted uses the roles in your AWS config file, so MintKeep already shows them. There is nothing to import.*

Access keys go into the vault. Roles and SSO profiles go into your AWS config file. MintKeep can ask you to sign in to each SSO session once, because it doesn't import the other tool's sign-in.

### What MintKeep skips

- A Leapp session with the same name as a profile in your AWS files
- Leapp's SAML sessions, because MintKeep has no SAML sign-in
- A profile that already has keys in the AWS files, or another tool's `credential_process`
- Temporary keys, which come with a session token

aws-vault's `include_profile`, `session_tags` and `mfa_process` stay in your config. MintKeep ignores them.

## Leave MintKeep

:::caution
The exported credentials file holds your access keys in plain text. Delete the export files after you use them.
:::

Do this before you remove the app:

1. Open **Settings → General → Export plain AWS files**.
2. Unlock the vault. MintKeep writes `config.<date>.export` and `credentials.<date>.export` next to your AWS files. Only your user can read them.
3. Replace `~/.aws/config` and `~/.aws/credentials` with the export files.
4. Run `aws sso login` once for each SSO session. The SSO sign-ins stay in the vault and don't go into the files.
5. Delete the export files.

The exports leave out MintKeep's own lines: its `credential_process` lines, the "Export as" profiles and the agents' `.agent` profiles.
