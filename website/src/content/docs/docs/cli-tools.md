---
title: CLI tools
description: Run gh, git, doppler and depot with a login that stays in the vault, and approve what your agents change.
---

`gh`, `doppler` and `depot` keep a login on your Mac, and every program that runs as you can use it. MintKeep can keep that login in the vault instead. You then run `gh-mk` in place of `gh`, with the same arguments.

| Command | In place of | For |
|---|---|---|
| `gh-mk` | `gh` | Pull requests, issues and releases on GitHub |
| `git-mk` | `git` | Clone, fetch and push with GitHub |
| `doppler-mk` | `doppler` | Secrets in Doppler |
| `depot-mk` | `depot` | Container builds on Depot |

Your own `gh`, `git`, `doppler` and `depot` stay as they are. You need a Mac with Apple silicon and macOS 14 or later.

## Set it up

1. Open **CLI tools** at the top of the window, and click **Set up**. MintKeep downloads about 55 MB.
2. Click **Connect** next to a service.
3. Click **Use the login of gh** to copy the login that you have, or paste a token.
4. Try it in a terminal:

   ```sh
   gh-mk pr list
   ```

5. Remove the old login from the real CLI. MintKeep shows the command. Until you do this, a program can use that login and go around MintKeep.

If the terminal can't find the command, MintKeep shows the line to add to your shell profile.

### Use the names you know

Add aliases to your shell profile:

```sh
alias gh=gh-mk
alias git=git-mk
```

An agent's shell can ignore aliases, so [tell your agents](#tell-your-agents) to use the `-mk` names.

## Choose when MintKeep asks

Each service has two rules. **Agents** is for commands that a coding agent runs. **You** is for all other commands.

| Rule | What happens |
|---|---|
| Allow | The command runs. This is the default for You. |
| Ask for changes | Commands that only read run. MintKeep asks before a change. For Doppler, it also asks before a command reads secrets. This is the default for Agents. |
| Ask every time | MintKeep asks before each command starts. |
| Deny | The command does not run. |

The command waits up to 5 minutes for your answer:

- **Allow this command** is for this command only, until it ends.
- **Allow 1 hour** is for all commands of that agent chat with that service.
- **Deny** refuses it. The agent gets a message to tell you, and to not try another way.

The rules are in the vault, so an agent can't change them.

For a job that runs when you are away, set `MINTKEEP_UNATTENDED=1`. MintKeep then refuses at once when it must ask.

## Tell your agents

Copy the text from **CLI tools → On this Mac → Tell your agents** into your `AGENTS.md` or `CLAUDE.md`. Your agents then use the `-mk` commands.

A refused command ends with exit code 77 when it did not start. The message starts with `mintkeep:`.

## See what a command did

**CLI tools → Activity** shows the last 200 commands. Open one to see each request it made, and the programs it started. The list is in memory and goes away when MintKeep quits.

## How it keeps your login safe

- The token is in the encrypted vault. The command never gets it.
- The CLI runs in a small virtual machine that only MintKeep can use. It sees the folder you run it in, and the files that you name.
- All its traffic goes through MintKeep. MintKeep adds the token to a request only when it goes to that service.
- The virtual machine stops 1 minute after the last command.

MintKeep must run. The `-mk` commands start it if it doesn't.

### What it doesn't protect against

- **An approved command.** It can make more changes until it ends. Activity shows them.
- **Secrets that you give away.** `doppler-mk run` gives secrets to your program, and that program can do anything with them.
- **An agent that pretends to be you.** MintKeep sees an agent by the settings that it starts commands with, and an agent can remove them. Set **You** to **Ask for changes** to be asked in that case too.

## What works differently

- The login commands, such as `gh-mk auth login`, tell you to use MintKeep.
- MintKeep's login is used, also when `GH_TOKEN` or `GITHUB_TOKEN` is set.
- `doppler-mk run --mount` doesn't work. Use `doppler-mk secrets download`.
- `depot-mk exec` doesn't work. `depot-mk build` can't use your `docker login`, for example to push to a private registry.
- Only github.com works. GitHub Enterprise doesn't.

The full list, with how we test it, is [on GitHub](https://github.com/rehanvdm/mintkeep/blob/main/docs/CLI_TOOLS.md).

## Remove it

Click **CLI tools → Remove the CLI tools**. This deletes the virtual machine and the `-mk` commands. Your logins stay in the vault until you remove them.
