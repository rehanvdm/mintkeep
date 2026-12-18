// Stub aws-vault for tests and fixture mode. Never reads a keychain; it "stores" fake keys for av-ops and av-ci.
//   list --credentials                      -> the stored names, one per line
//   export --no-session --format=json NAME  -> its long-term keys, as aws-vault prints them
//   a stored name containing "session"     -> a SessionToken too (MintKeep must refuse it)
//   AWS_VAULT set                           -> refuses, like the real one inside `aws-vault exec`
const STORED = ["av-ops", "av-ci"];
const args = process.argv.slice(2);
const fail = (message: string) => {
  console.error(`aws-vault: error: ${message}`);
  process.exit(1);
};

if (process.env.AWS_VAULT) fail(`${args[0]}: running in an existing aws-vault subshell; 'exit' from the subshell or unset AWS_VAULT to force`);
if (args[0] === "list" && args.includes("--credentials")) {
  console.log(STORED.join("\n"));
} else if (args[0] === "export") {
  const name = args.at(-1)!;
  if (!args.includes("--no-session") || !args.includes("--format=json")) fail("export: the stub only does --no-session --format=json");
  if (!STORED.includes(name)) fail(`export: no credentials found for profile ${name}`);
  const n = String(STORED.indexOf(name) + 1).padStart(4, "0");
  const out = { Version: 1, AccessKeyId: `AKIAFIXTUREVAULT${n}`, SecretAccessKey: `fixture-aws-vault-secret-${name}`, ...(name.includes("session") ? { SessionToken: "fixture-stub-token" } : {}) };
  console.log(JSON.stringify(out, null, 2));
} else {
  fail(`the stub doesn't do ${args.join(" ")}`);
}
