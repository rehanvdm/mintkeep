// Pre-commit guard: scan the staged files for AWS credentials and MintKeep vault keys that aren't obvious fakes.
// Prints file:line and a redacted preview only, never the value.
//   bun run check:secrets
import { spawnSync } from "node:child_process";

/** Fixture / stub / mock values must carry one of these markers so they're recognisably fake. */
const FAKE = /FIXTUR|STUB|MOCK|EXAMPLE|FAKE/i;

const ACCESS_KEY_ID = /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g;
const SECRET_VALUES = [
  // INI / env style: aws_secret_access_key = …, aws_session_token: … (whole key names: the old app's
  // cloudglance_encrypted_aws_secret_access_key holds ciphertext, not a secret)
  /\b(?:aws_secret_access_key|aws_session_token)\s*[=:]\s*([^\s"']{30,})/gi,
  /"(?:SecretAccessKey|SessionToken)"\s*:\s*"([^"]{30,})"/g,
];

/** Fakes have an id starting with 0000. */
const VAULT_KEY = /\bmintkeep_([0-9a-f]{8})_[0-9a-f]{64}\b/gi;

export interface SecretHit {
  line: number;
  preview: string;
}

export function findSecrets(text: string): SecretHit[] {
  const hits: SecretHit[] = [];
  text.split(/\r?\n/).forEach((l, i) => {
    for (const m of l.matchAll(ACCESS_KEY_ID)) {
      if (!FAKE.test(m[0])) hits.push({ line: i + 1, preview: `${m[0].slice(0, 4)}…` });
    }
    for (const m of l.matchAll(VAULT_KEY)) {
      if (!m[1]!.startsWith("0000")) hits.push({ line: i + 1, preview: `mintkeep_${m[1]}_…` });
    }
    for (const re of SECRET_VALUES) {
      for (const m of l.matchAll(re)) {
        if (!FAKE.test(m[1]!)) hits.push({ line: i + 1, preview: "<secret value>" });
      }
    }
  });
  return hits;
}

function git(args: string[]): Buffer {
  const r = spawnSync("git", args, { maxBuffer: 256 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.stderr.toString().trim()}`);
  return r.stdout;
}

if (import.meta.main) {
  const files = git(["diff", "--cached", "--name-only", "-z", "--diff-filter=ACMR"]).toString().split("\0").filter(Boolean);
  let found = 0;
  for (const file of files) {
    const content = git(["show", `:${file}`]);
    if (content.includes(0)) continue;
    for (const hit of findSecrets(content.toString("utf8"))) {
      console.error(`${file}:${hit.line}: looks like a real AWS credential or vault key (${hit.preview})`);
      found++;
    }
  }
  if (found) {
    console.error(
      `check:secrets: ${found} real-looking AWS credential(s) or vault key(s) staged. Unstage them; fake AWS keys must contain FIXTURE/STUB/MOCK/EXAMPLE/FAKE, fake vault keys an id starting with 0000.`,
    );
    process.exit(1);
  }
  console.log(`check:secrets: ${files.length} staged file(s), no real-looking AWS credentials or vault keys`);
}
