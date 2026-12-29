# 6. Run the CLI tools in a small VM

Status: accepted, 2026-12-24

## Context

`gh`, `doppler` and `depot` keep a login that can do all that the user can do. They keep it in a file or in the
Keychain. Every program of the user can read it there, and that includes a coding agent. Unlike AWS, these services
have no short-lived, scoped credentials that MintKeep can give out.

A process of the same user can read the memory and the files of another one in too many ways. Docker isolates better,
but it is a large extra install, and every program that can use Docker can open the containers.

## Decision

- The logins are tokens in the vault. No CLI gets a real token.
- `gh-mk`, `doppler-mk` and `depot-mk` run the official Linux CLI in a VM. MintKeep starts the VM, and holds its only
  connection.
- For `git-mk`, the git of the Mac does the work. Only its https helper for github.com runs in the VM.
- The CLI gets a placeholder that works for one run. All its traffic goes through a proxy in MintKeep. The proxy puts
  the token in the request, only for the hosts of that service.
- The proxy reads each request. The rules for agents and for the user decide if it passes, waits for an answer, or is
  refused. The rules are in the vault ([ADR 4](0004-security-settings-in-the-vault.md)).
- Programs that a CLI starts, such as an editor or the command of `doppler run`, run on the Mac as the caller.
- The VM is [libkrun](https://github.com/containers/libkrun) with our own small kernel. It uses less memory than
  Apple's Virtualization framework, and it also runs on Linux.
- The hashes of all the VM files are in the app (`src/core/tools/runtime.json`). MintKeep checks the VM program after
  the start and before its first instruction. The kernel is inside that program. The VM checks each block of a disk
  image when it reads it.
- The user's own commands stay as they are. Ours have the ending `-mk`.

## Consequences

- An agent can use a login only through MintKeep, for as long as a rule or an answer allows it.
- An answer covers a command, not one exact change. Until the command ends, it can make more changes. Activity shows
  each request.
- A secret that a command prints, or gives to a program, is out of MintKeep's hands. `doppler run` does this by design.
- "Agent" or "you" comes from the caller's environment. An agent can remove that sign. The user can set the rule for
  "You" to ask too.
- A login that stays in the real CLI is a way around MintKeep. The app shows a warning until the user removes it.
- Each CLI needs its own entry, image and tests. We must release a new sandbox for a new CLI version.
- It works only on macOS 14 or later with Apple silicon.
