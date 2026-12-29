---
name: mintkeep
description: Use the user's AWS profiles through MintKeep. Use this before running any AWS CLI or SDK command against the user's AWS accounts, when you need to know which AWS profiles or accounts exist, which are signed in, or which one to use, or when a command fails with expired, missing or denied AWS credentials.
---

# AWS profiles through MintKeep

MintKeep is the user's desktop app for AWS profiles. It knows every profile in their AWS config, which ones are signed in, and the rule the user set for agents on each one. You never get or see credentials. You ask for access with a policy that names exactly what the task needs; once the user allows it, run `aws --profile <name>.agent …` (the profile in `useProfile`) and the AWS CLI gets credentials cut down to that policy.

If `mintkeep` isn't on the PATH, run it as `{{mintkeep}}`.

## 1. Find a profile

```sh
mintkeep profiles --json
```

Each profile has `name`, `accountId`, `accountName`, `roleName`, `region`, `group`, `note`, and:

- `useProfile`: the profile to run with, set only when it works right now with no human step. Usually `<name>.agent`, which gets your grant's scoped credentials.
- `access`: `allowed` (the user lets agents use it), `granted` (the user said yes to you, until `grantedUntil`; each agent gets its own yes), `ask` (request it first) or `denied` (don't use it; don't ask).
- `grantedPolicy`: what your live grant already allows. If it covers the task, don't ask again.
- `credentials`: `live`, `ready`, `signed-out`, `needs-unlock`, `needs-mfa`, `unknown` or `unavailable`.
- `next`: what has to happen first when there's no `useProfile`.

Pick the profile from the account, role, group and note. Prefer a read-only role (names like `ReadOnly`, `ViewOnly`, `readonly`) unless the task needs to change something. Never guess between production and non-production: when it isn't clear, ask the user which one.

Check one profile:

```sh
mintkeep status --profile <name> --json
```

## 2. Write the policy: only what the task needs

The user reads your policy before they allow it, and AWS gives you exactly that and no more (STS GetScopedCredentials: your permissions are the profile's permissions and the policy's, whichever is less). Ask for the least that does the job:

- Read the project's AWS notes first: earlier chats may have noted what a task here needs (an "AWS notes" heading in AGENTS.md, CLAUDE.md or similar).
- Name each action exactly: `s3:GetObject`, not `s3:*` or `s3:Get*`. A policy with wildcard actions always makes the user answer, and they usually say no. Named actions and resources let the user tick Remember, so your next request for them goes through with no prompt.
- Name each resource by ARN: `arn:aws:s3:::my-bucket/logs/2026-11/*`. Use `"*"` only for actions that take no resource, such as `ec2:DescribeInstances` or `s3:ListAllMyBuckets`.
- Read-only unless the task changes something. Add a `Condition` (a region, a prefix) when it narrows things further.
- Ask once for everything the task needs: every action, including the ones paging or follow-up calls use.
- S3: `s3:ListBucket` goes on the bucket ARN (narrow it with an `s3:prefix` condition); `s3:GetObject` and `s3:PutObject` on object ARNs. Data encrypted with KMS also needs `kms:Decrypt` on the key.
- `sts:GetCallerIdentity` needs no permission.
- At most 2048 characters as minified JSON. No `Principal`, and no `NotAction` or `NotResource` in Allow statements. Deny statements are fine.

Write the policy to a file, for example `policy.json`. To read last month's logs in one bucket:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    { "Effect": "Allow", "Action": "s3:ListBucket", "Resource": "arn:aws:s3:::acme-logs", "Condition": { "StringLike": { "s3:prefix": "app/2026-11/*" } } },
    { "Effect": "Allow", "Action": "s3:GetObject", "Resource": "arn:aws:s3:::acme-logs/app/2026-11/*" }
  ]
}
```

To look at EC2 instances in one region:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    { "Effect": "Allow", "Action": ["ec2:DescribeInstances", "ec2:DescribeInstanceStatus"], "Resource": "*", "Condition": { "StringEquals": { "aws:RequestedRegion": "eu-west-1" } } }
  ]
}
```

## 3. Ask for it

```sh
mintkeep request --profile <name> --reason "<one sentence: what you will do with it>" --session-name "<this chat's title>" --policy @policy.json
```

`--session-name` (required): This chat's title, exactly as the user's app shows it. Before your first request in this chat, look it up; don't invent a title when the lookup returns one. Claude Code: run `grep -o '"customTitle":"[^"]*"' ${CLAUDE_CONFIG_DIR:-~/.claude}/projects/*/$CLAUDE_CODE_SESSION_ID.jsonl | tail -1`. Other apps: use their tools for the chat or thread title. Invent 3 to 5 words only when the lookup returns nothing. Later requests in this chat reuse that title without a new lookup. `--policy` takes the JSON itself or `@file`. The policy is checked before anyone is asked; a bad one fails at once with what to fix. Then the user sees your reason and your policy in MintKeep, and the profile gets ready: unlocking the vault, an MFA code or an SSO sign-in in the browser, as needed. The user has 5 minutes to answer (an MFA code or SSO sign-in after a yes can take a few more), so run it on its own and tell the user you are waiting for them in MintKeep. Don't show the request command or the policy in the chat. The user sees your reason and policy in MintKeep when they have to approve. Show them only when the user asks to see them. Exit codes:

- `0`: ready (or your grant already covered it, and nobody was asked). Run your commands with the profile in `useProfile`.
- `1`: the policy needs fixing, AWS wouldn't scope the credentials, or something else went wrong; the message says what. If it says the user said no to wildcard actions, name each action and ask again.
- `3`: the user said no, or the profile doesn't allow agents. Don't ask again for this profile; tell the user and stop or ask what to do instead.
- `4`: nobody answered in time. Tell the user and ask before trying again.
- `5`: you ran unattended and it needs the user (a yes, an unlock, an MFA code or a sign-in). Do what the message says: when it lists what goes beyond the policies the user remembered, narrow your policy to what they remembered and request again once, if the task still works with it. Otherwise stop and report the message; don't retry in this run.

Running unattended (a scheduled task, nobody at the screen)? Add `--no-wait`, or set `MINTKEEP_UNATTENDED=1` in your env. MintKeep then answers at once: what the user allowed or remembered goes through, the rest exits `5`, and the user can approve and remember it for the next run.

A job that runs on a schedule keeps its policy in a file next to its instructions (its skill or script) and sends exactly that file each time: `--policy @policy.json`, or the file's JSON as `policy` in `request_access`. A policy written anew on each run can ask for more than the user remembered, and then the run is blocked. No file yet? Once the job works, ask the user if you may save the policy there. Never put credentials in it.

A grant lasts 10 minutes, an hour, or until the profile's session ends (12 hours at most), as the user chose; after that, request it again.

## 4. Use it

```sh
aws --profile <name>.agent sts get-caller-identity
AWS_PROFILE=<name>.agent terraform plan
```

Use the profile in `useProfile`, not `<name>` itself: with scoped credentials only (the default) the guard hook blocks the profile's own name.

## 5. AccessDenied later

Your policy missed something. Request again with a policy that has only the missing actions and resources: the user sees just the new part, and your grant grows to cover both. Don't start over, and don't widen it with wildcards. When the task works, ask the user if you may add a note to the project's AGENTS.md (or the file it keeps agent instructions in), so the next request names it the first time, for example "Reading s3://acme-logs also needs kms:Decrypt on its KMS key ARN". Write it only after a yes. Note only profiles, actions and resources, never credentials. Put it under its own "AWS notes" heading, outside the "AWS profiles (MintKeep)" section. ARNs hold account IDs: if the repository is public, say so when you ask. Some services don't take these credentials at all: Amazon MemoryDB, Amazon CloudSearch, Amazon Neptune before engine 1.2.0.0 and some Amazon OpenSearch Service versions; tell the user if you need one of them.

## 6. Show the user the console

```sh
mintkeep console --profile <name> --service <id>
```

This opens the AWS console for the user in their browser (`<id>` like `lambda`, `s3`, `cloudwatch`; leave out `--service` for the console home). You don't get the page.

## 7. Change MintKeep for the user

MintKeep can also make the changes the user makes in its window: bookmarks, groups, profile details (group, note, account name, colour), profiles (edit, rename, duplicate, add role or SSO profiles, delete) and SSO sessions.

```sh
mintkeep actions
mintkeep do list_bookmarks
mintkeep do save_bookmark '{"name":"Prod logs","url":"https://console.aws.amazon.com/cloudwatch/home","user_request":"bookmark the CloudWatch page"}'
```

`mintkeep actions` lists every action with its arguments; `do` takes them as one JSON object in single quotes. Make a change only when the user asked for it in this chat, and quote their words in `user_request`; when it isn't clear, ask first. Confirm the exact profile before `delete_profile`: it can't be undone. Exit codes: `0` done, `1` failed (the message says why), `3` refused: the change would let agents use a profile without asking, so only the user can make it.

Only the user can do these, in the MintKeep window: anything that needs the vault password or vault key (unlock, Settings → Vault), access keys, MFA codes, the agent rules and switches in Settings → Agents, and the app's settings. When no action does what the user wants, tell them they can do it in the MintKeep window, or open an issue at https://github.com/rehanvdm/mintkeep/issues to ask for it.

## 8. gh, git, doppler and depot

When `gh-mk`, `git-mk`, `doppler-mk` or `depot-mk` is on the PATH, use it in place of `gh`, `git` (for GitHub remotes), `doppler` or `depot`, with the same arguments. MintKeep runs it with the user's login, and can ask them before a change or a secret. The command then waits up to 5 minutes, so tell the user to look at MintKeep. An error that starts with `mintkeep:` (exit code 77 when the command did not start) means that it was refused: tell the user, and don't try it another way, such as with the plain command, a token or `curl`.

## Never

- Never print, export, copy or log credentials: no `aws configure export-credentials`, `aws configure get` of keys, `aws sts get-session-token` / `assume-role` / `get-federation-token` / `get-scoped-credentials`, `aws sso get-role-credentials`, `mintkeep credential-process`, `printenv` / `env` of `AWS_*` secrets, or reading the files in `~/.aws` (the config, the credentials, the token caches; `mintkeep profiles --json` has what you need). Whatever you print ends up in the transcript.
- Never put keys in files, commands or environment variables yourself; `--profile` / `AWS_PROFILE` is all you need.
- Never retry a request the user refused, and never use a profile whose `access` is `denied`.
- Don't run commands that change or delete resources unless the user asked for that change.
