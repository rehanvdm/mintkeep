[![The MintKeep shield. AWS access for you and your agents.](website/public/og.png)](https://mintkeep.dev)

# MintKeep

MintKeep is a desktop app for your AWS profiles. It keeps your access keys and SSO sign-ins in one encrypted vault. The AWS CLI and SDKs get temporary credentials from it, so your commands stay the same.

Free and open source, for macOS, Windows and Linux.

**[Download](https://mintkeep.dev/download/)** · **[Docs](https://mintkeep.dev/docs/overview/)** · **[Releases](https://github.com/rehanvdm/mintkeep/releases)**

## What it does

- **Encrypted vault.** It takes your password and a 256-bit vault key. A stolen copy of the file is useless without both.
- **Console in one click.** Open each account in its own Firefox container, and bookmark console pages.
- **Every kind of profile.** IAM Identity Center (SSO), IAM users with MFA, and roles.
- **Agents ask first.** Claude Code, Codex and other agents get temporary credentials for only what you approve.
- **Other CLIs too.** Run `gh`, `git`, `doppler` and `depot` with a login that stays in the vault ([macOS](https://mintkeep.dev/docs/cli-tools/)).
- **Import and export.** Import from aws-vault, Granted, Leapp or CloudGlance. Export plain AWS files if you leave.
- **No account, no tracking.** The app talks to AWS and the services you connect, and checks for updates.

![The profile list. Three agents have access to prod-admin, each with a time limit.](website/src/assets/agent-grant.png)

## Get started

1. Install the [AWS CLI v2](https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html).
2. [Download MintKeep](https://mintkeep.dev/download/).
3. Click **Move to vault** on a profile, or **Add → Profiles…** for a new one.
4. Save the vault key that MintKeep shows you. Nobody can recover it.
5. Use the profile as before:

```sh
aws s3 ls --profile prod
```

MintKeep puts a `credential_process` line in your AWS config. The AWS CLI and SDKs use it to [get credentials from the app](https://mintkeep.dev/docs/overview/#how-your-aws-tools-get-credentials-from-mintkeep).

## Security

Read [how the vault works and what it does not protect against](https://mintkeep.dev/docs/security/). Report a vulnerability privately, as [SECURITY.md](SECURITY.md) explains.

## Develop

You need [Bun](https://bun.sh) and Node.js 22.

```sh
bun install
bun run dev:ui        # the UI in a browser, with mock data
bun run dev:fixtures  # the desktop app, with fake AWS files and a stub AWS CLI
bun run check:fast    # typecheck, lint, unit and component tests
```

- [Testing](docs/TESTING.md)
- [CLI tools and their sandbox](docs/CLI_TOOLS.md)
- [Releasing](docs/RELEASING.md)
- [Security design decisions](docs/architectural-design-records)

## License

[GPL-3.0](LICENSE)
