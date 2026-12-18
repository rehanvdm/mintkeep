// Regenerates tests/fixtures/legacy/aws-config: profiles as the old CloudGlance app wrote them, their fake keys
// encrypted with its scheme and the old password from tests/fixtures/legacy/contents.json ("old-fixture-pw").
// Fixture mode appends this to the AWS config when MINTKEEP_FIXTURE_LEGACY=1; the UI mock with ?legacy=1.
// Run: bun scripts/makeLegacyFixture.ts
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import contents from "../tests/fixtures/legacy/contents.json";
import { encryptLegacy } from "../src/core/legacy/crypto";
import { ROOT } from "./fixtureEnv";

const out = ["# Written by the old CloudGlance app: keys encrypted with its master password (\"old-fixture-pw\")."];
for (const [name, p] of Object.entries(contents.profiles)) {
  out.push(
    "",
    `[profile ${name}]`,
    ...p.lines,
    `credential_process = "/Applications/CloudGlance.app/Contents/Resources/cli/cloudglance" "--aws-profile-name=${name}" "--return-credential-process"`,
    "cloudglance_is_encrypted = true",
    `cloudglance_encrypted_aws_access_key_id = ${await encryptLegacy(p.accessKeyId, contents.password)}`,
    `cloudglance_encrypted_aws_secret_access_key = ${await encryptLegacy(p.secretAccessKey, contents.password)}`,
  );
}
const path = join(ROOT, "tests/fixtures/legacy/aws-config");
writeFileSync(path, out.join("\n") + "\n");
console.log(`wrote ${path}`);
