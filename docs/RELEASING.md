# Releasing MintKeep

Builds come from `bun run build` (stable) or `bun run build:canary`, on the OS you're building for (Electrobun
doesn't cross-compile). The first build downloads the Electrobun 2 toolchain (Hutch) into `~/.hutch`; the version is
pinned in `hutch.config.ts`. Everything secret comes from the environment; see `electrobun.config.ts`.

## 1. Pick where updates live (once)

Auto-update downloads from a static URL: an S3 bucket, a CDN, or anything that serves files over HTTPS.

```sh
export MINTKEEP_RELEASE_URL=https://downloads.example.com/mintkeep
```

It's baked into the build. Without it the app never looks for updates and no delta patches are made. Dev builds
(`build:dev`, `bun run dev:fixtures`) never update.

## 2. macOS: sign and notarise

macOS builds need [uv](https://docs.astral.sh/uv/): `scripts/dmg.ts` runs `uvx dmgbuild` to give the DMG its
"drag onto Applications" background. That step replaces Electrobun's DMG, so it signs, notarises and staples the new
DMG itself with the credentials below.

Needs an Apple Developer account with a "Developer ID Application" certificate in the login keychain.

```sh
export ELECTROBUN_DEVELOPER_ID="Developer ID Application: Your Name (TEAMID1234)"
# Notarisation, either an app-specific password …
export ELECTROBUN_TEAMID=TEAMID1234
export ELECTROBUN_APPLEID=you@example.com
export ELECTROBUN_APPLEIDPASS=xxxx-xxxx-xxxx-xxxx
# … or an App Store Connect API key
export ELECTROBUN_APPLEAPIISSUER=… ELECTROBUN_APPLEAPIKEY=… ELECTROBUN_APPLEAPIKEYPATH=/path/AuthKey.p8
bun run build
```

Signing turns on when `ELECTROBUN_DEVELOPER_ID` is set, notarisation when one of the credential sets is complete
too. Electrobun adds the hardened-runtime entitlements Bun needs (JIT, unsigned executable memory, library
validation off). Check the result:

```sh
codesign --verify --deep --strict --verbose=2 "build/stable-macos-arm64/MintKeep.app"
spctl --assess --type execute --verbose "build/stable-macos-arm64/MintKeep.app"
codesign -dv "build/stable-macos-arm64/MintKeep.app/Contents/MacOS/bun" 2>&1 | grep TeamIdentifier
```

The last line must show MintKeep's team ID, not Oven's `7FRXF46ZSN`. The keychain item that holds the vault key trusts
the program that created it by its code signature. With Oven's signature, any official `bun` on the
computer, for example one that runs an npm postinstall script, can read the vault key without a prompt. Stop the
release if the check fails.

Build once per architecture (arm64 and x64) on a matching Mac.

## 3. Windows and Linux

Windows builds aren't signed yet, so SmartScreen warns on first run. Electrobun 2.0.8 can sign them (experimental:
`build.win.codesign` with a certificate-store or Azure Artifact Signing provider, see
https://docs.electrobun.dev/electrobun/guides/code-signing/); MintKeep doesn't turn it on yet. Linux builds aren't signed.

## 4. Publish

The build writes everything to upload into `artifacts/`: the installer (DMG / Windows setup ZIP / Linux archive), the
compressed app bundle, `<channel>-<os>-<arch>-update.json`, and a delta patch from the previous release when the
previous `update.json` was reachable at `MINTKEEP_RELEASE_URL`. Upload the whole folder to that URL, keeping the
file names. Running apps check about 30 seconds after start and then every 6 hours; users can also use
Settings → About → Check now. Updates download in the background and install when the user picks Restart (which
locks the vault).

Bump `version` in `package.json` for every release.

## 5. CI (GitHub Actions)

`.github/workflows/release.yml` has jobs for Linux x64, Windows x64, macOS arm64 and macOS x64.

Each job runs `check:fast`, then `bun run build`. A tag build adds `artifacts/` to the draft release; a manual run keeps
it as a workflow artifact for 1 day. The macOS jobs sign and notarise with these repository secrets, then run the checks
from section 2:

| Secret | Value |
|---|---|
| `MACOS_CERT_P12` | The "Developer ID Application" certificate and key, exported as `.p12`, then `base64 -i cert.p12` |
| `MACOS_CERT_PASSWORD` | The `.p12` export password |
| `ELECTROBUN_DEVELOPER_ID` | `Developer ID Application: Your Name (TEAMID1234)` |
| `ELECTROBUN_APPLEAPIISSUER` | App Store Connect → Users and Access → Integrations → Issuer ID |
| `ELECTROBUN_APPLEAPIKEY` | The API key's Key ID (Access: Developer) |
| `APPLE_API_KEY_P8` | The text of the downloaded `AuthKey_<KEYID>.p8` |

1. Bump `version` in `package.json` and commit.
2. Push a tag: `git tag v0.1.0 && git push origin v0.1.0`.
3. The workflow makes a **draft** GitHub Release with the files. Check it, then publish it.

The website's download page links to 4 files of the latest published release: `macos-arm64-MintKeep.dmg`,
`macos-x64-MintKeep.dmg`, `win-x64-MintKeep-Setup.zip` and `linux-x64-MintKeep-Setup.tar.gz`. A release without one of
them breaks that download. Publish a release only when it has all 4.

A manual run (Actions → Release → Run workflow) builds without making a release. `MINTKEEP_RELEASE_URL` comes
from the repository variable of the same name (Settings → Secrets and variables → Actions → Variables). GitHub
Releases can be the host for stable builds: `https://github.com/rehanvdm/mintkeep/releases/latest/download`
([Electrobun updates guide](https://docs.electrobun.dev/electrobun/guides/updates/)). Downloads from a private repo
need a login, so the updater only works with that URL once the repo is public.

## 6. Publish the sandbox

The app downloads the VM for the [CLI tools](CLI_TOOLS.md) from a GitHub release of its own, `sandbox-<version>`. The
version and the checksums are in `src/core/tools/runtime.json`. Without that release, **Set up** fails.

Do this before you release an app with a new `runtime.json`:

1. Add 1 to `VERSION` in `sandbox/build.ts`, if that version is published already. Published files must not change.
2. Run `bun run sandbox:build`, then `bun run test:tools`.
3. Commit `runtime.json`. A second build gives other checksums, so publish the files of this build.
4. Publish them. `--latest=false` is necessary: the updater and the download page use the latest release.

   ```sh
   cd .sandbox/dist
   gh release create sandbox-1 --latest=false --prerelease --title "Sandbox 1" \
     --notes "The VM for the CLI tools. MintKeep downloads it. Source: sandbox/ in this repository." \
     krunhost.gz mk.gz base.sqfs gh.sqfs doppler.sqfs depot.sqfs ../dl/linux-*.tar.xz
   ```

The Linux source goes with it because the kernel in `krunhost` is under GPL-2.0.
