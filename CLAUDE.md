# MintKeep

Lean rewrite of CloudGlance: AWS profile management, console login, bookmarks, encrypted IAM keys, credential_process.

## While working (you build mostly unsupervised — prove it works)
- Write tests with the code, not after. Stubs, fixtures, mock scenarios and screenshot names: `docs/TESTING.md`.
- Run `bun run check:fast` (no E2E) before saying anything is done; report failures with their output. The full
  `bun run check` runs before a commit (the thermo-nuclear-commit skill does it).
- Do not run E2E tests (`bun run test:e2e`, any spec file) unless the thermo-nuclear-commit skill runs them. After a UI
  change, suggest an E2E run and wait for the user to agree. When it runs, open the screenshots with Read and check
  layout, dark mode and empty/error states.
- Never run the app or tests against real `~/.aws` files or real AWS. Use fixture mode and the stub `aws`. `dev:real` is for the user only.

## Conventions
- Commit only when the user asks.
- `docs/architectural-design-records/` holds only decisions that shape the security model or are hard to reverse, one short ADR each
  (`NNNN-title.md`). Don't write one for a feature. Code comments say the reason itself, not a decision number.
- TypeScript everywhere. `src/core/` must stay free of Electrobun/Vue imports.
- Never read the user's real `~/.aws` files or print AWS credentials (enforced by `.claude/hooks/block-aws-secrets.sh`).
  Tests use fixture files (e.g. `tests/fixtures/aws-config`) via `AWS_CONFIG_FILE` / `AWS_SHARED_CREDENTIALS_FILE`;
  app code must never log profile contents or credentials to stdout. Hook tests: `bash .claude/hooks/test-block-aws-secrets.sh`.
- Never write long-term AWS keys, the vault key or the encryption key to disk in plain text; the vault password is never
  stored. The vault key is the random key the user saves; MintKeep remembers it only in the OS vault. The
  encryption key is what MintKeep derives from the password and the vault key. Tests and fixture mode never touch the
  real OS vault (fixture mode uses `fixture-os-vault.json` in its data dir).
  Two exceptions, both only when the user opts in: "Save a dated copy of my AWS files" (`src/core/awsConfig/backups.ts`)
  copies the user's own AWS files, keys included, and "Export plain AWS files" (`src/core/plainFiles.ts`) writes
  them with the vault's keys in plain text. Nothing else may do this.
- Old code for behaviour reference only: `~/Rehan/Projects/boundaries-private` (e.g. `src/main/ipc/aws.ts` for STS flows and federation sign-in). Don't port its structure or the dropped features.
