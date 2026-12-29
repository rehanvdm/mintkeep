# The sandbox of the CLI tools

This folder has the source of the VM that runs `gh-mk`, `git-mk`, `doppler-mk` and `depot-mk`. The app side is in
[`src/core/tools`](../src/core/tools). [CLI_TOOLS.md](../docs/CLI_TOOLS.md) explains how the parts work together.

## Build it

You need a Mac with Apple silicon, the Xcode command line tools, Go, Rust and Docker. Docker is only for the build.

```sh
bun run sandbox:build
```

The first build takes a few minutes, because it makes a Linux kernel. Later builds take about 15 seconds.

The result is in `.sandbox/dist`. The build also writes the checksums to `src/core/tools/runtime.json`. The app accepts
only files with those checksums, so commit `runtime.json` and publish the files of the same build
([Releasing](../docs/RELEASING.md#6-publish-the-sandbox)).

## What is in it

| Path | What it is |
|---|---|
| `build.ts` | Runs the build. It has the versions and checksums of all downloads. |
| `linux.sh` | The Linux part, in a Debian container: the kernel, the AppArmor rule and the disk images |
| `kernel/config` | The options of the kernel |
| `tool.aa` | The AppArmor rule: a file from the caller's folder can't run in the VM |
| `host/krunhost.c` | The program that is the VM: libkrun, with the kernel and the boot file inside |
| `go/guest` | The first program in the VM. It mounts the disks, sends the network traffic to MintKeep and starts the CLIs. |
| `go/mk` | The `-mk` commands on the Mac |
| `go/frame` | The messages between the two |
| `go/testcli` | A fake CLI that keeps its login in a plain file, for `tests/tools/security.test.ts`. It is not in the release. |

## Update a CLI

1. Change the version and the two checksums in `CLIS` in `build.ts`. `linux` is for the VM. `mac` is for the parity tests.
2. Add 1 to `VERSION`.
3. Run `bun run sandbox:build`, then `bun run test:tools`.

## Add a CLI

It must be one Linux arm64 program that takes its token from an environment variable or an argument.

1. Add it to `CLIS` in `build.ts`.
2. Add it to `TOOL_SPECS`, and its login to `SERVICE_SPECS`, in `src/core/tools/catalog.ts`. `asks` decides which requests
   are a change or a secret.
3. Add its texts to `src/shared/tools.ts`, a link for its token page to `src/shared/links.ts`, and an icon to
   `src/ui/components/tools/icons.ts`.
4. Add a fake of its service to `src/core/tools/fixtureServices.ts`.
5. Add cases to `tests/tools/parityCases.ts`, and a `parity-<cli>.test.ts` file.
