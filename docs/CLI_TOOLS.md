# CLI tools: how they work, and where they differ

`gh-mk`, `git-mk`, `doppler-mk` and `depot-mk` do the same as `gh`, `git`, `doppler` and `depot`, with a login that only
MintKeep has. This page is for people who change the code. The [user docs](https://mintkeep.dev/docs/cli-tools/) say how
to use them, and [ADR 6](architectural-design-records/0006-cli-tools-run-in-a-vm.md) says why they run in a VM.

## What happens when you run `gh-mk pr list`

```
 terminal            MintKeep                        VM (Linux, no network card)
 ────────            ────────                        ───────────────────────────
 gh-mk ── socket ──▶ broker: login? rule? ─────────▶ gh, with a placeholder as its token
   ▲                 │                                │
   │                 proxy ◀── all its connections ───┘
   │                 │  reads the request, asks you if a rule says so,
   │                 │  puts the real token in
   │                 ▼
   │                 api.github.com
   └── output, and the programs that gh starts (editor, pager, browser, git) run here
```

1. `gh-mk` is a link to `mk`. It sends its arguments, folder and terminal to MintKeep. It has no login.
2. The broker finds the login, and applies the rule for "Agents" or "You".
3. The VM runs the CLI. It sees the project folder and the files that the arguments name. The CLI's own settings stay in
   an encrypted file in MintKeep's data folder.
4. Each connection goes to the proxy in MintKeep. A request that changes something waits for an answer, if the rule says
   so. The proxy replaces the placeholder with the token only in the `Authorization` header, and only for the hosts of
   that service.
5. The VM stops 60 seconds after the last command.

`git-mk` is the git of the Mac. Only `git-remote-https` for github.com and gist.github.com runs in the VM. Remotes with
an ssh address of github.com go over https too.

## The code

| Part | Where |
|---|---|
| Services, rules and texts for the UI | `src/shared/tools.ts` |
| What each CLI and service needs | `src/core/tools/catalog.ts` |
| Start and end of a command | `src/core/tools/broker.ts` |
| Rules, questions and grants | `src/core/tools/access.ts` |
| Requests and the token | `src/core/tools/proxy.ts` |
| Tokens in the vault | `src/core/tools/logins.ts` |
| Download, checks and the `-mk` links | `src/core/tools/runtime.ts` |
| The VM process | `src/core/tools/vm.ts`, `suspended.ts` |
| Fake GitHub, Doppler and Depot | `src/core/tools/fixtureServices.ts`, `fixtureGraphql.ts` |
| The VM itself | [`sandbox/`](../sandbox/README.md) |

## Try it with fake services

```sh
bun run sandbox:build   # once
bun run dev:fixtures
```

1. Open **CLI tools** and click **Set up**.
2. Click **Connect**, then **Use the login of gh**. The vault password is `1234`.
3. Run a command in a terminal: `tests/fixtures/app-data/bin/gh-mk pr list -R acme/demo`

Put `CLAUDECODE=1` before a command to run it as an agent. No request leaves the computer in this mode.

## Where they differ from the real CLIs

`bun run test:tools` runs 99 commands with the official CLI and with ours. It compares the output, the exit code, the
files and the requests. 94 are equal. These 5 differ on purpose, and the test fails if one of them becomes equal:

| Command | Difference |
|---|---|
| `gh auth login`, `logout`, `refresh`, `setup-git`, `switch`, `doppler login`, `depot login` | MintKeep keeps the login, so the command says where to change it |
| `GH_TOKEN=… gh api user` | MintKeep's login wins from `GH_TOKEN` and `GITHUB_TOKEN` |
| `doppler run --mount` | It needs a named pipe between two computers. `doppler-mk` says so. |
| `doppler secrets download <file>` | The passphrase of the encrypted file comes from the token, so another login can't open it |
| `gh config list` | Only in the test: the official CLI has the address of the fake service in its settings |

These do not work, or nobody tested them:

| What | State |
|---|---|
| `depot exec` | Does not work. It needs HTTP/2 to Depot, and the proxy speaks HTTP/1.1. |
| `depot build --push` or a private base image, with the login of `docker login` | Does not work. The VM can't read `~/.docker`. |
| `depot build --load` | Not tested. It needs the Docker of the Mac. |
| A real build on Depot | Not tested. The fake service stops before the build machine. |
| GitHub Enterprise | Does not work. Only github.com is in the list of hosts. |
| `gh` extensions, `gh codespace` and `gh copilot` | Not tested |
| Git LFS, and your own ssh names for github.com | They use the git of the Mac, without MintKeep's login |
| Text that you type before `gh` asks its question | It can get lost. The real `gh` loses it too. |

## What it does not protect

- **An approved command.** Until it ends, it can make more changes than the one you saw. Activity shows each request.
- **Secrets that a command prints or gives to a program.** `doppler run` gives them to your program by design.
- **"Agents" and "You".** The agent's environment decides which rule applies, and an agent can remove that sign. Set
  "You" to **Ask for changes** too if you want a hard limit.
- **The login in the real CLI.** It is still there until you remove it, and MintKeep shows a warning.

## Speed and memory

Measured on an Apple silicon Mac with `gh-mk --version`:

| | |
|---|---|
| The VM runs already | 25 ms |
| The VM must start | 154 ms |
| Memory of the VM after its start | 18 MB |
| Memory after 20 commands at once | 59 MB |
