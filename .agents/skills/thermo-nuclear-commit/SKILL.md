---
name: thermo-nuclear-commit
description: Run the thermo-nuclear code quality review and ponytail-review, merge and dedupe them, apply all findings (must-fix through nits), pass the `bun run check` gates step-by-step, then commit and push. Use for /thermo-nuclear-commit, thermo commit, review-fix-commit-push, or when the user wants branch changes cleaned up and landed without gate failures.
disable-model-invocation: true
---

# Thermo-Nuclear Commit

Two reviews → merge/dedupe → **post review summary** → fix **all** findings → **report fixes** → gates → screenshot review → commit → push.

**Subagents (HARD):** Parent reviews by default. Launch a subagent only when one dirty area is large (new tree, many files, or a lot of new logic). One subagent per such area, running both reviews. Never spawn an agent whose only job is “no findings” for an untouched area.

**Context hygiene (HARD):**

- If this skill is already inlined in the user message, do not Read it again.
- List untracked with `git ls-files --others --exclude-standard`. Never `find` from repo root (hits `node_modules`).
- Leftover-copy greps: dirty paths first, then `src/` and `tests/`.
- Batch independent Reads / Greps in one turn. Read source with the Read tool (in parallel), not one big multi-file
  `cat`: Bash output over ~30 KB gets cut off and saved to a file, which costs an extra read.
- Long commands (`bun run check`, `bun run smoke`) go to a log in the scratchpad:
  `bun run check > "$SCRATCH/check.log" 2>&1; echo "exit $?"; tail -30 "$SCRATCH/check.log"`. Read the **last 30 lines** only.

**Project rules (HARD, from CLAUDE.md):**

- Never read the user's real AWS config/credentials or run anything against real AWS. Fixture mode and the stub `aws` only. Never run `dev:real` or any `*:real` script.
- `src/core/` stays free of Electrobun/Vue imports.

**Scope:** Every file in staged + unstaged + intended untracked is in scope. Review **all** of it for quality. Do not treat mixed themes as out of scope. Do not ask keep/drop for files already in the tree. Default: keep and review. Local editor junk (`.idea/`, `.DS_Store`) is gitignored and never staged.

**Packages out of scope (HARD):** Do **not** update, bump, align, or re-pin dependencies. Do not edit dependency versions in `package.json` or `bun.lock`, or run `bun update` / `bun outdated`. If the diff already contains package changes, keep them as the author left them. Review may note pin drift as **process advice only**, never as a finding that requires a package edit.

Implement every finding in the merged list (`must-fix` → code-judo → spaghetti → boundaries → file size → nits), except package-update work above. No drive-by work beyond those findings.

**Findings labels (strict):**

- `must-fix`: code-quality issue from the thermo skill’s presumptive-blocker list (structure, spaghetti, wrong layer, 1k lines, cast soup, etc.), a ponytail “Must fix” (bug, security, data loss, breaks at the expected load), or a CLAUDE.md rule violation (credentials logged/written in plain text, `src/core` importing Electrobun/Vue)
- `should-fix`: ponytail “Should fix”, or thermo code judo / maintainability
- `nit`: ponytail “Nice to have”, or thermo low value
- Never call scope, theme mix, or “unrelated file” a blocker / must-fix.
- Never call “product change already in the diff” a blocker / must-fix.
- Prefer these labels over the word `blocker`. If you say `blocker`, it must mean `must-fix` only.

## 1. Review

Run **both** reviews on the same file set, both before any edit:

1. Thermo: follow [thermo-nuclear-code-quality-review](../thermo-nuclear-code-quality-review/SKILL.md).
2. Ponytail: invoke the `ponytail:ponytail-review` skill and pass it the scope below (its default scope is narrower).
   If it isn't available, stop and ask the user to run `/plugin marketplace add DietrichGebert/ponytail` and
   `/plugin install ponytail@ponytail`. Never skip it silently.

What both review:

- On a feature branch: `git diff <base>...HEAD` plus staged, unstaged and untracked files.
- On `main` (the usual case here): `git diff HEAD` (staged + unstaged) plus every file from
  `git ls-files --others --exclude-standard`. Untracked files have no diff, so read them in full.

List findings by priority for **every** touched area. Each area needs findings or an explicit “no findings.”

If an area has **zero dirty files**, write `no findings` for that box. Do not launch a subagent and do not search that tree.

“This looks unrelated / drive-by / split PR” is process advice only. It is **not** a quality finding and **not** `must-fix`. Still review that code for structure, spaghetti, judo, boundaries, and size.

If you split into sub-reviews, merge them too. Do not commit yet.

### Merge and dedupe (required before §1a)

One labeled list from both reviews (and any sub-reviews):

- Same root problem = one finding, even if worded or located differently. Keep the higher label and the better fix.
- Labels: ponytail “Must fix” → `must-fix`, “Should fix” → `should-fix`, “Nice to have” → `nit`.
- Tag each finding `[thermo]`, `[ponytail]` or `[both]`.
- Delete vs refactor of the same code: delete wins.
- Correctness and safety win over other clashes. The thermo 1k-line rule still applies.
- A problem the diff did not cause or break: tag it `suggest-only` and don't fix it.
- Two valid options and no quality default: stop and ask.
- Other conflicting fixes: take the one that keeps behaviour with fewer concepts and less code (a file-size split follows
  jobs, not line counts). Say which you dropped and why.

### Review coverage checklist (required before §2)

- [ ] core (`src/core/`, `src/shared/`)
- [ ] native shell (`src/bun/`, `src/types/`, `scripts/`, `electrobun.config.ts`)
- [ ] UI (`src/ui/`: Vue components, composables, styles, mock `Api`)
- [ ] tests (unit, component, E2E, fixtures, stub `aws`)
- [ ] tooling / hooks / skills / docs (`.claude/`, `.agents/`, `docs/`, lint/ts configs)

No empty box. Do not present the review as done until every box has findings or “no findings.”

## 1a. Post review summary before fixes (HARD)

After §1 and **before** any §2 fix (no edits, no file writes), send a user-visible review summary.

The summary must include:

- The completed review coverage checklist for all five areas
- The merged findings by label (`must-fix` / `should-fix` / `nit`) and area with their source tag, or explicit “no findings” (don’t also post the two raw reports)
- The recommended action for each finding

Write this review summary in the assistant message before your first edit tool call. Then start §2 fixes in the same turn. Do not wait for user input unless a finding meets the stop-and-ask rules.

## 2. Fix

Fix every finding before gates, except `suggest-only` ones. Prefer the review’s recommended fix. Preserve behavior unless the review allows a change. Add or update tests alongside each fix that touches behavior.

While fixing, you may run `bun run typecheck` and the unit tests for the files you touched (`bun test <path>`) to check
your edits. That is part of §2, not the §3 gates; the gates still run in full after the §2a report.

## 2a. Report fixes before gates (HARD)

After §2, **before** the first §3 gate, send a user-visible report.

The report must include:

- Findings by label (`must-fix` / `should-fix` / `nit`) and area, or “no findings”
- What you changed: file + one line each
- What you did not change, and why (local editor junk, package pins, historical docs, etc.)

Write that report in the assistant message that precedes the first §3 tool call, so it shows while gates run. Then continue §3 in the same turn. Do not wait for a go-ahead.

## 3. Gates

Do **not** run `bun run check` as one blob first. Run each step alone, in order.

Sessions run only `bun run check:fast` (no E2E) unless they touched UI, so step 6 is often the first E2E run since the
last commit: expect it to catch breaks the session didn't see.

**On failure:** last 30 lines only → fix → re-run **only** the failing test(s) → when that passes, re-run the **full** step once.

| Step | Command |
|------|---------|
| 1 | `bun run typecheck` |
| 2 | `bun run lint` (re-stage any `--fix` output) |
| 3 | `bun run test:unit` |
| 4 | `bun run test:component` |
| 5 | `bun run test:hooks` (only if `.claude/hooks/` is dirty) |
| 6 | `bun run test:e2e` (Playwright starts its own Vite server; stop on first failure with `-- --max-failures=1`) |

`bun run smoke` needs a native build and is not part of the gates; run it only if native-shell code changed and say whether it passed.

### 3a. Screenshot review (UI changes only)

If any UI file is dirty: after step 6 is green, open the changed flows' screenshots in `test-results/screens/{light,dark}/` with Read and actually look (layout, spacing, light + dark, empty/error states). The "Screenshots" table in `docs/TESTING.md` maps components to screenshot names; update it when you add a screenshot. Fix what looks wrong, then re-run step 6 and look again. Report which screenshots you checked.

### 3b. Final gate

When all steps are green, run `bun run check` once end to end. It must be green before §4.

## 4. Commit and push

After all gates pass and findings are fixed:

1. `git status --short`. When it lists only intended files, `git add -A` (`.idea/`, `test-results/`, build output and
   fixture app data are gitignored). Otherwise stage paths explicitly.
2. `bun run check:secrets` must pass. It scans the staged files for real-looking AWS keys and prints only redacted hits.
   Don't print the flagged lines yourself; unstage the file and tell the user.
3. `git commit` with a concise why-focused message. Include the attribution trailer from the session’s instructions.
4. `git push -u origin HEAD`. Pushing straight to `main` is fine for this repo for now (user's call, 2026-11-11).
   Never force-push.

## 5. Report

Verdict, gate results, screenshots checked, commit hash + branch, push URL, any true product stop-and-ask items (not scope/theme).

## Stop and ask (only these)

- A **recommended fix** would change user-visible behavior, API contract, or design intent **and** the review did not already prescribe that change
- `ponytail:ponytail-review` is unavailable
- Real product/UI test failure you can't resolve after a clean re-run
- True product decision with two valid options and no quality default

Do **not** stop to ask whether to include files that are already dirty. Review and fix them.

## Don’t

- Never launch a subagent for an area with zero dirty files, or coverage agents “just in case”
- Never `find` untracked files (use `git ls-files --others --exclude-standard`)
- Never Read or Grep a full test log. Last 30 lines
- Never Read this skill file when the user already attached it
- Never `git reset` / amend / rewrite the user’s commits. New commit on top only
- Never run tests or the app against real AWS files or real AWS
- Don’t run full `bun run check` first, or commit before gates pass
- Don’t defer findings or skip/weaken tests to get green
- Don’t skip the screenshot review when UI changed
- Don’t label keep/drop, mixed-scope, or “unrelated file” as blockers / must-fix
- Don’t present the review as done before every coverage-checklist box has findings or “no findings”
- Never update packages or rewrite the lockfile to “fix” a review finding
- Never start fixing between the two reviews, or skip either one
- Never start §2 (fixes, code edits) before the §1a review summary is in a user-visible assistant message
- Never start the §3 gates before the §2a fix report is in a user-visible assistant message. Do not wait after that report. Continue gates in the same turn
- Never commit without a green `bun run check:secrets`
