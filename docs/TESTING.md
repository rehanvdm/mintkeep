# Testing & verification

The app is built mostly unsupervised, so every change is proven by tests and by looking at the running UI.

| Layer | Tool | What |
|---|---|---|
| Unit | `bun test` | `src/core/**` against fixture files in `tests/fixtures/` (INI parse/write round-trips, vault crypto, URL normalising, …) |
| AWS CLI | stub `aws` script (`tests/stubs/aws`, code in `aws.ts`; compiled to `aws.exe` on Windows), selected via `MINTKEEP_AWS_BIN` | Returns canned JSON per subcommand and logs the args it got (`AWS_STUB_LOG`); `AWS_STUB_VERSION` / `AWS_STUB_FAIL` and profile names (`*expired*`) drive error cases; `sso login` writes a fake token into `MINTKEEP_SSO_CACHE_DIR` (refuses without it; `AWS_STUB_LOGIN_MS` delays it, names containing `fail` fail); never real AWS |
| SSO portal | `tests/fixtures/sso-portal.json` via `src/core/sso/fixturePortal.ts` | Fake accounts/roles with real pagination; used by fixture mode (`MINTKEEP_SSO_PORTAL_FILE`), unit tests and the UI mock; `/federation/credentials` hands out fake role credentials (session token `fixture-sso-session-<account>-<role>`, 403 for a role that isn't assigned) |
| SSO sign-in in the vault | `fixtureOidcFetch` in `src/core/sso/fixturePortal.ts`, routed by `src/core/fixtureIo.ts` | Fake OIDC: the device code is approved at the first poll, the browser URL is `https://device.sso.fixture.example/?user_code=FIXT-URE1` (in `$MINTKEEP_OPEN_LOG`), tokens are `fixture-sso-access-N` / `fixture-sso-refresh-N`, a refresh token containing `expired` is refused. `src/core/backend.ssoVault.test.ts` runs move in → `credential_process` → cache copy → sign in again → move out |
| STS / IAM | `src/core/sts/fixtureSts.ts`, used by the stub `aws` and the UI mock | Key IDs with `INVALID` → bad keys, `NOMFA` → no MFA device, `DENY` → GetFederationToken denied, `GOVCLOUD` / `CHINA` → keys of that partition (only valid with a `us-gov-*` / `cn-*` `--region`; ARNs follow the region's partition); MFA code `999999` is wrong, any other 6 digits work |
| Old CloudGlance | `tests/fixtures/legacy/`: `aws-config` (from `contents.json` via `bun scripts/makeLegacyFixture.ts`; old password `old-fixture-pw`; old-ops with MFA, old-ci without) and `cloudglance/{local,managed/acme-team}/*.json` (8 bookmarks) | Appended / copied in by fixture mode only with `MINTKEEP_FIXTURE_LEGACY=1` (`MINTKEEP_LEGACY_DIR` = `<data>/old-cloudglance`, empty otherwise); the mock with `?legacy=1` |
| aws-vault, Granted, Leapp | `tests/fixtures/imports/`: `aws-config` (Granted SSO gr-dev / gr-prod, Granted IAM user gr-ops, aws-vault av-ops / av-admin), `app-secrets.json` (fake keychain items of Granted and Leapp), `leapp-workspace.json`; stub `tests/stubs/aws-vault` (stores av-ops, av-ci) | Only with `MINTKEEP_FIXTURE_IMPORTS=1`: the config is appended, `MINTKEEP_AWS_VAULT_BIN` = the stub (a missing file otherwise, so the real aws-vault never runs), `<data>/leapp/Leapp-lock.json` encrypted with the fixture computer ID, the keychain items in `<data>/fixture-app-secrets.json`; the mock with `?imports=1` |
| Vault + credential_process | `tests/fixtures/vault.json` (from `vault-contents.json` via `bun scripts/makeFixtureVault.ts`; password `1234`, the fake vault key in `vault-contents.json`, cheap scrypt), copied into the data dir on every fixture start, with the vault key in `fixture-os-vault.json` (the stand-in for the OS vault; empty with `MINTKEEP_FIXTURE_NO_VAULT_KEY=1`). Fake vault keys have an id starting with `0000`, so `check:secrets` lets them through | The stub's `configure export-credentials` really runs our `credential_process` (bare `mintkeep` → `MINTKEEP_BIN_DIR`), also through role chains, so `src/core/backend.vault.test.ts` covers stub CLI → shim → socket → unlock + MFA prompts end to end |
| Sessions | `MINTKEEP_CLI_CACHE_DIR` (fixture data dir `cli-cache/`, emptied on every start) | The stub's `configure export-credentials` writes SSO / role credentials there with botocore's file names and reuses them while > 15 min are left; `src/core/sessions/cliCache.test.ts` checks the file names against Python-computed hashes |
| Organising | `tests/fixtures/meta.json` also has groups Acme (111…, 222…; blue initials) + Personal (555…, 777…, tooling; a picture from `tests/fixtures/group-picture.png`), account names, a note on prod-admin and colours on prod-admin (red), prod-readonly (orange), staging-dev (green), dev-admin (purple) | Default for fixture mode and the mock; `?groups=none` strips them for the "no groups yet" state |
| Bookmarks | `tests/fixtures/meta.json` (2 global, 2 pinned to prod-admin, 1 to staging-dev; no recents), copied into the data dir on every fixture start; `MINTKEEP_FIREFOX` = where "Firefox" is, `MINTKEEP_CLIPBOARD` = the clipboard text in fixture mode | Fixture mode logs `ext+container:` links to `$MINTKEEP_OPEN_LOG` instead of starting Firefox. It acts as Firefox with the container add-on: it follows the local link and logs where that leads |
| CLI tools, without the VM | `src/core/tools/*.test.ts`, `src/core/backend.tools.test.ts` | The rules, the proxy, the logins, the download and its checks. The stub CLIs with a login are in `tests/stubs/cli/` (`gh`, `doppler`) |
| CLI tools, in the VM | `bun run test:tools [name …]` (`tests/tools/`, about 30 s; needs `bun run sandbox:build` once, on a Mac with Apple silicon) | The real `gh`, `git`, `doppler` and `depot` in the real VM, against fake services: `parity-*` compares them with the official Mac builds ([gaps](CLI_TOOLS.md#where-they-differ-from-the-real-clis)), `security` is what a tricked agent can try, `app` is the whole app in fixture mode. Each file has its own VM. They never run the CLIs or logins of your computer. Not part of `check` |
| Fake GitHub, Doppler, Depot | `src/core/tools/fixtureServices.ts`, used by fixture mode and `test:tools` | One user `octocat`, the repository `acme/demo` (a real git repository in the data dir), the Doppler project `shop`, two Depot projects. Tokens: `FIXTURE_TOKENS` in that file, all others get 401. In fixture mode every host is a fake, so nothing goes to the internet |
| Component | Vitest + Vue Test Utils (happy-dom) | Non-trivial components (palette, add-profile flow) |
| E2E + visual | Playwright against the Vite dev server with the mock `Api` | Clicks through flows; saves screenshots to `test-results/screens/` (gitignored); light + dark |
| Shell smoke | `bun run smoke`: builds the dev app, launches it with fixture env, waits for the UI's `ready()` ping over RPC (reports mode, profile count, CLI status, vault status, the output of the installed `mintkeep status`, the tray menu, the registered hotkey and the update status), then quits | Proves the native app starts, is wired to the fixtures, and that the bundled CLI client + shim + socket work. Not part of `check` (needs a native build) |

- `bun run check:fast` = typecheck + lint + unit + component: run while working and before saying something is done.
- `bun run check` = `check:fast` + E2E (~2 min). Must be green before any commit. Agents run E2E only in the
  commit skill, or after the user agrees.
- `bun run check:secrets` scans the staged files for real-looking AWS keys (redacted output) and must pass before any
  commit. Fake credentials in fixtures, stubs and mocks must contain FIXTURE / STUB / MOCK / EXAMPLE / FAKE.
- Mock scenarios for `dev:ui` / E2E via the URL: `?scenario=empty|no-cli|cli-v1|warnings|load-error`, `?delay=ms`,
  `?sso=signed-out|vault|vault-signed-out`, `?login=pending|fail`, `?portal=fail`, `?vault=none|unlocked|key-needed` (default: fixture vault, locked; `key-needed`: the OS vault doesn't have the vault key),
  `?autolock=15`, `?bookmarks=none`, `?firefox=missing|unchecked|no-addon` (default: Firefox found and checked; `unchecked`: the setup dialog asks, `no-addon`: its check fails), `?clipboard=<url>`, `?shell=fish|powershell|cmd`,
  `?hotkey=on|taken`, `?update=available|ready|error|none` (default: up to date), `?legacy=1`, `?imports=1` (aws-vault, Granted and Leapp to import), `?account=deny` (account-name Look up denied), `?groups=none` (no groups,
  account names or notes), `?sessions=1` (prod-admin 52 min, staging-dev 6 min left), `?tools=none|downloading|failed|new|refused|unsupported` (CLI tools; default: set up, with GitHub and Doppler connected; `new`: set up without a login), `?plainrole=1` (dev-admin still a plain role on its vault profile), `?backups=1` (dated copies of both AWS files exist; copies in `window.__mkMock.backups`). `window.__mkMock.copied` is what
  "Copy env vars" put on the clipboard, `window.__mkMock.installs` counts update restarts. `window.__mkMock.opened` lists the console URLs the mock "opened"; `window.__mkMock.configText` is the
  mock's AWS config after edits; `window.__mkMock.requestCredentials("dev-user")` plays a terminal's `credential_process`
  call (outcomes in `window.__mkMock.cliResults`; `requestCredentials("dev-user", "Claude Code")` plays it from an agent); `window.__mkMock.requestAgentAccess("prod-admin", "reason", "Codex")` plays `mintkeep request` (outcomes in `window.__mkMock.agentResults`; a 7th argument `false` plays `--no-wait`); `window.__mkMock.runTool(…)` plays a CLI tool's command (outcomes in `window.__mkMock.toolResults`); the mock's vault starts locked and locks after each use, so a change to a setting in the vault opens the unlock dialog (`unlockForChange` in the E2E helpers); `?remembered=due` seeds a 40-day-old remembered approval so the review banner shows; `?claude=missing|fail` makes Add to Claude Code fail; `window.__mkMock.credentialsText` is the mock's credentials file; `window.__mkMock.metaText` its meta.json;
  set `window.__mkMock.clipboard` and fire `focus` to "copy" something.
- **Visual loop for UI work:** run the E2E/screenshot suite, then open the screenshots with the Read tool and look at them
  (layout, spacing, dark mode, empty/error states). Fix what looks wrong, repeat. Optional: `bun run dev:ui` and the
  preview browser tools for interactive checks.
- Every flow gets an E2E test with screenshots of its key states when it's built, not later. Add new ones to this table.

**Screenshots** (`test-results/screens/{light,dark}/<name>.png`), by the UI they cover:

| UI | Screenshots |
|---|---|
| `App.vue` shell (header with mode badge + bookmarks button, no footer, loading / error) | `profile-list`, `loading`, `load-error` |
| `ProfileList` / `ProfileRow` (groups, account names, notes, folding, hover actions, console menu, ⋯ menu) | `profile-list`, `list-no-groups`, `organised-list`, `row-hover`, `row-menu`, `row-menu-low`, `row-context-menu`, `group-folded`, `group-menu`, `group-context-menu`, `console-menu` |
| Group boxes + avatars, Edit group (picture, colour), row colour stripe / ⋯ → Colour, Edit profile colour | `group-boxes`, `group-edit-picture`, `group-picture-ring`, `group-new-colour`, `row-colour-menu`, `details-colour` |
| `ProfileEditDialog` (account name, group, note), `GroupDialog`, row ⋯ → Move to group, header Add menu | `details-dialog`, `group-new`, `group-new-empty`, `move-to-group`, `add-menu` |
| Drag a row onto a group, Settings → General → Click on a row | `drag-to-group`, `drag-moved`, `settings-row-click` |
| `SessionTimer`, start / stop, ⌘K Stop all sessions | `session-active`, `session-active-narrow`, `session-active-hover-640`, `session-stopped`, `palette-stop-all` |
| `AgentGrantBadge` / `AgentGrantList` on the row | `agent-grants-badge`, `agent-grants-open`, `agent-grants-ended`, `agents-requests-focus`, `agents-request-open` |
| Settings → SSO sessions / Vault | `settings-sso-vault`, `vault-locked`, `vault-unlocked`, `vault-each-use` |
| Console sign-in + `Toaster` (errors, SSO sign-in toast) | `console-opened`, `console-error`, `cli-missing`, `sso-auto-sign-in` |
| `CommandPalette` | `palette`, `palette-filtered`, `palette-empty`, `palette-bookmarks`, `palette-recent` |
| `EmptyState` | `empty-state` |
| `CliNotice` | `cli-missing` |
| `WarningsNotice` | `warnings` |
| `SsoSessions` (Settings → SSO sessions), old-format SSO rows + `SsoSwitchDialog` | `sso-signed-out`, `sso-signing-in`, `sso-legacy-row`, `sso-switch-dialog`, `sso-switch-on-start` |
| `AddProfilesDialog` + `SsoSessionForm` / `SsoSignIn` / `SsoAccountPicker` | `add-method`, `add-session`, `add-session-errors`, `add-session-new`, `add-sign-in`, `add-sign-in-unlock`, `add-sign-in-waiting`, `add-sign-in-error`, `add-accounts`, `add-accounts-invalid`, `add-accounts-error` |
| `SsoSessionDialog` (edit session) | `session-edit` |
| Settings → Vault, command-line tool notice above the list | `vault-locked`, `vault-unlocked`, `vault-each-use-session` |
| Vault key: Settings rows, Show and Change vault key, start a new vault from Settings → Vault, unlock with the vault key | `vault-settings-key`, `vault-show-key`, `vault-change-key`, `vault-reset`, `unlock-vault-key`, `agent-vault-key` |
| `UnlockDialog` / `MfaDialog` (via `PromptHost`) | `unlock`, `unlock-error`, `mfa-prompt`, `mfa-error` |
| `AccessKeysDialog` | `add-keys-vault`, `add-keys-vault-key`, `add-keys-vault-existing-key`, `add-keys`, `add-keys-error`, `add-keys-details`, `add-keys-govcloud` |
| `RoleProfileDialog` | `add-role` |
| `ProfileRow` menu, `ProfileEditDialog` (edit per kind, rename), `ProfileDeleteDialog`, `MoveRoleDialog` | `profile-menu`, `rename-profile`, `delete-profile`, `delete-blocked`, `edit-sso`, `edit-sso-top`, `edit-sso-session`, `edit-role`, `edit-role-app-assumed`, `move-role-dialog`, `move-role-source-first`, `edit-keys`, `edit-vault-user`, `edit-keys-rotate`, `edit-command`, `edit-all-settings` |
| Export as: Edit profile field, Start toast + row details, clash error toast | `edit-export`, `export-started`, `export-error`, `export-row` |
| Unnamed accounts, `AccountNameDialog` (Look up, denied), row ⋯ copy items, Duplicate (row and Add profiles) | `unnamed-accounts`, `account-name-dialog`, `account-name-looked-up`, `account-name-denied`, `row-copy-menu`, `duplicate`, `duplicate-pick`, `duplicate-picked` |
| SSO in the vault: `MoveSsoDialog`, the session's ⋯ in Settings → SSO sessions | `move-sso-dialog`, `move-sso-unlock`, `sso-session-vault-menu` |
| Imports: `ImportNotice`, `ImportDialog` (list, skipped, vault step), `ImportHideDialog`; Settings → General → Import section (only when there is something to import), `ExportPlainDialog` | `import-notices`, `import-rows`, `import-dialog`, `import-vault`, `import-done`, `import-hide`, `settings-import`, `export-plain`, `export-plain-done`, `export-plain-notice` |
| `ImportKeysDialog` (move to vault, `BackupOption`), `BackupsNotice`, `BackupsDeleteDialog` | `import-keys`, `backups-notice`, `backup-existing`, `backups-delete` |
| `ChangePasswordDialog` | `change-password` |
| `BookmarkDialog` (add / edit) | `bookmark-add`, `bookmark-add-error` |
| Settings → Bookmarks (`BookmarksPage`), `CopyBookmarkDialog` | `bookmarks`, `bookmarks-empty`, `bookmarks-copy` |
| `ClipboardNotice` | `clipboard-notice` |
| `FirefoxSetupDialog` (+ `FirefoxSteps`) | `firefox-setup`, `firefox-setup-ready`, `firefox-setup-failed` |
| `SettingsDialog` pages (+ `HotkeyInput`, `PathSetting`) | `settings-general`, `settings-about`, `settings-custom-data-dir`, `settings-security`, `settings-narrow`, `settings`, `settings-browser`, `settings-no-firefox`, `settings-shortcuts`, `settings-hotkey-taken`, `settings-update-error`, `settings-aws-cli-error`, `settings-aws-cli-missing`, `settings-terminal-custom` |
| `SettingsDialog` → AWS files | `settings-aws-files`, `settings-aws-files-error`, `settings-aws-files-custom` |
| Copy env vars, CLI button (`ProfileRow`) | `profile-menu-env`, `env-copied`, `cli-row-hover`, `cli-opened`, `cli-error` |
| Update header pill | `update-ready` |
| `VaultButton` (the header's lock), `TitleTooltips` (every `title` as a styled tooltip; the `title` is empty while the pointer is on it) | `header-locked`, `header-unlocked` |
| Agents: `AgentDialog`, Settings → Agents (`AgentGeneralPage`, `AgentSetupPage`, `AgentPermissionsPage`, `AgentActivityPage`, `AgentBlockedLine`, `AgentTextView`), Edit profile → Advanced → Coding agents | `agent-prompt`, `agent-prompt-no-reason`, `agent-then-unlock`, `agent-unlock-wrong`, `agents-permissions`, `agents-permissions-rules`, `agents-requests`, `agents-requests-ended`, `agents-activity-empty`, `agents-blocked`, `agents-blocked-open`, `agents-groups`, `agents-request-open`, `agents-setup`, `agents-setup-skill`, `agents-setup-mcp`, `agents-general-guard-off`, `settings-info-tip`, `edit-agent-rule` |
| `AgentPolicyView` (in the prompt and Requests), scoped credentials in Settings → Agents → General | `agent-prompt-policy`, `agent-prompt-policy-json`, `agent-prompt-wildcards`, `agent-prompt-widen`, `agent-prompt-long-policy`, `agents-request-policy`, `agents-scoped-denied`, `agents-general-scoped`, `agents-general-scoped-off`, `agents-general-iam` |
| Settings kept in the vault: the unlock a change asks for, Remember in `AgentDialog`, `AgentRememberedSection`, `RememberedNotice`, "Approve and remember" in Activity, `AgentBlockedNotice` | `agents-rule-unlock`, `agent-remember`, `agents-remembered`, `agents-activity-unattended`, `remembered-notice`, `agent-blocked-notice`, `agents-request-gaps` |
| CLI tools tab (`ToolsView`, `ToolsSetup`, `ToolServiceRow`, `ToolRunLine`), `ConnectToolDialog`, `ToolDialog` | `tools-setup`, `tools-setup-failed`, `tools-connect`, `tools-connected`, `tools`, `tools-refused`, `tools-prompt` |
| `LegacyNotice` / `ImportLegacyDialog` / legacy rows | `legacy-notice`, `legacy-rows`, `legacy-import`, `legacy-import-error` |
- Fixture mode is the default for `dev`, tests and smoke runs: `AWS_CONFIG_FILE`, `AWS_SHARED_CREDENTIALS_FILE` and the
  app-data dir point into `tests/fixtures/`. Only `bun run dev:real` uses the real files; that's for the user, and the
  agent hook blocks it.
