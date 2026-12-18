import { describe, expect, test } from "bun:test";
import { createCipheriv, createHmac, randomBytes } from "node:crypto";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decryptLegacy, encryptLegacy } from "./crypto";
import { decryptLegacyEntries, legacyEntries, parseLegacyBookmarks } from ".";
import { planKeysToVault } from "../profileEdits";
import { legacyDir, readLegacyConfigFiles } from "./files";
import { parseProfiles } from "../awsConfig/profiles";
import { planImportBookmarks, emptyMeta } from "../meta";

const F = join(import.meta.dir, "../../../tests/fixtures");
const legacyConfig = readFileSync(join(F, "legacy/aws-config"), "utf8");
const contents = JSON.parse(readFileSync(join(F, "legacy/contents.json"), "utf8"));
const PASSWORD: string = contents.password;

/** The old app's AES.encrypt, verbatim in behaviour (boundaries-private src/main/encryption.ts). */
function oldAppEncrypt(data: string, password: string): string {
  const key = password.padEnd(32, "=");
  const iv = randomBytes(16);
  const cipher = createCipheriv("aes-256-cbc", Buffer.from(key), iv);
  const encrypted = Buffer.concat([cipher.update(data), cipher.final()]);
  const hmac = createHmac("sha256", key).update(encrypted).digest();
  return Buffer.concat([iv, hmac, encrypted]).toString("base64");
}

describe("legacy crypto", () => {
  test("decrypts what the old app wrote; a wrong password or damaged value gives nothing", async () => {
    const value = oldAppEncrypt("AKIAFIXTUREFAKE00099", "2358");
    expect(await decryptLegacy(value, "2358")).toBe("AKIAFIXTUREFAKE00099");
    expect(await decryptLegacy(value, "2359")).toBeUndefined();
    expect(await decryptLegacy(value.slice(0, 40), "2358")).toBeUndefined();
    expect(await decryptLegacy("not base64 !!", "2358")).toBeUndefined();
    expect(await decryptLegacy(value, "x".repeat(33))).toBeUndefined();
  });

  test("encryptLegacy (for fixtures) writes the same format", async () => {
    const value = await encryptLegacy("fixture-fake-secret", "a password");
    expect(await decryptLegacy(value, "a password")).toBe("fixture-fake-secret");
    expect(Buffer.from(value, "base64").length).toBe(16 + 32 + 32);
  });
});

describe("legacy profiles", () => {
  const config = `[default]\nregion = eu-west-1\n\n${legacyConfig}`;

  test("found in the config; the parser marks them so they can't be used until imported", () => {
    expect(legacyEntries(config).map((e) => e.profile)).toEqual(["old-ops", "old-ci"]);
    const old = parseProfiles(config, "").profiles.find((p) => p.name === "old-ops");
    expect(old).toMatchObject({ kind: "iam-user", legacy: true, vault: false, canOpenConsole: false, accountId: "777777777777", mfa: true });
    expect(parseProfiles(config, "").profiles.find((p) => p.name === "default")).not.toHaveProperty("legacy");
  });

  test("decrypt all with the old password", async () => {
    expect(await decryptLegacyEntries(legacyEntries(config), "wrong")).toBeUndefined();
    expect(await decryptLegacyEntries(legacyEntries(config), PASSWORD)).toEqual([
      { profile: "old-ops", secret: { accessKeyId: "AKIAFIXTUREFAKE00011", secretAccessKey: "fixture-fake-secret-value-0011" } },
      { profile: "old-ci", secret: { accessKeyId: "AKIAFIXTURENOMFA0012", secretAccessKey: "fixture-fake-secret-value-0012" } },
    ]);
  });

  test("something that isn't an access key is reported, not imported", async () => {
    const odd = `[profile odd]\ncloudglance_is_encrypted = true\ncloudglance_encrypted_aws_access_key_id = ${await encryptLegacy("hello", PASSWORD)}\ncloudglance_encrypted_aws_secret_access_key = ${await encryptLegacy("x", PASSWORD)}\n`;
    expect(await decryptLegacyEntries(legacyEntries(odd), PASSWORD)).toEqual([{ profile: "odd", problem: expect.stringContaining("AKIA") }]);
  });

  test("the files: our credential_process in, the old lines out, everything else kept", () => {
    const credentials = "[old-ops]\n\n[keep]\naws_access_key_id = AKIAFIXTUREFAKE00001\n";
    const after = planKeysToVault({ configText: config, credentialsText: credentials }, ["old-ops"], "/bin/mintkeep");
    expect(after.config).toContain(
      "[profile old-ops]\nregion = eu-west-2\nmfa_serial = arn:aws:iam::777777777777:mfa/user-00011\ncredential_process = /bin/mintkeep credential-process --profile old-ops\n\n[profile old-ci]",
    );
    expect(after.config).not.toMatch(/old-ops[\s\S]*cloudglance_encrypted[\s\S]*\[profile old-ci\]/);
    expect(legacyEntries(after.config).map((e) => e.profile)).toEqual(["old-ci"]);
    expect(after.credentials).toBe("[keep]\naws_access_key_id = AKIAFIXTUREFAKE00001\n");
    const imported = parseProfiles(after.config, "").profiles.find((p) => p.name === "old-ops");
    expect(imported).toMatchObject({ vault: true, mfa: true });
    expect(imported).not.toHaveProperty("legacy");
  });
});

describe("legacy bookmarks", () => {
  const files = [
    readFileSync(join(F, "legacy/cloudglance/local/personal.json"), "utf8"),
    readFileSync(join(F, "legacy/cloudglance/managed/acme-team/team.json"), "utf8"),
  ];

  test("pinned (aws[].bookmarks) and global (bookmarks[].items); junk skipped", () => {
    const all = parseLegacyBookmarks([...files, "not json", "[]", '{"x": [null, {"aws": "nope"}]}']);
    expect(all).toHaveLength(8);
    expect(all[0]).toEqual({ name: "Ops functions", url: "https://eu-west-2.console.aws.amazon.com/lambda/home?region=eu-west-2#/functions", profile: "old-ops" });
    expect(all.filter((b) => !b.profile).map((b) => b.name)).toEqual(["IAM users", "Billing (old)"]);
  });

  test("import: normalised, pins kept for known profiles, duplicates and non-console links skipped", () => {
    const profiles = parseProfiles(`${readFileSync(join(F, "aws-config"), "utf8")}\n${legacyConfig}`, "").profiles;
    const meta = JSON.parse(readFileSync(join(F, "meta.json"), "utf8"));
    let id = 0;
    const { meta: after, result } = planImportBookmarks(meta, parseLegacyBookmarks(files), profiles, () => `new-${++id}`);
    // Skipped: example.com, "Billing (old)" (already saved as Billing).
    expect(result).toEqual({ added: 6, skipped: 2 });
    const added: { name: string; url: string; profile?: string }[] = after.bookmarks.slice(meta.bookmarks.length);
    expect(added.map((b) => [b.name, b.profile])).toEqual([
      ["Ops functions", "old-ops"],
      ["Prod alarms", "prod-admin"],
      ["IAM users", undefined],
      ["Staging queues", "staging-dev"],
      ["Gone profile's page", "staging-dev"],
      ["Retired dashboards", undefined],
    ]);
    expect(added[0]!.url).toBe("https://console.aws.amazon.com/lambda/home?region=eu-west-2#/functions");
    expect(planImportBookmarks(after, parseLegacyBookmarks(files), profiles, () => "x").result).toEqual({ added: 0, skipped: 8 });
    expect(planImportBookmarks(emptyMeta(), [], profiles, () => "x").meta).toEqual(emptyMeta());
  });
});

describe("legacy files", () => {
  test("the folder from the old app's settings, else ~/.cloudglance; JSON one folder deep", async () => {
    const home = await mkdtemp(join(tmpdir(), "mk-home-"));
    expect(await legacyDir({}, "linux", home)).toBe(join(home, ".cloudglance"));
    const store = join(home, ".config", "CloudGlance");
    await mkdir(store, { recursive: true });
    await writeFile(join(store, "config.json"), JSON.stringify({ "settings/application": { settingsDirectory: "/somewhere/else" } }));
    expect(await legacyDir({}, "linux", home)).toBe("/somewhere/else");
    expect(await legacyDir({ MINTKEEP_LEGACY_DIR: "/fixture" }, "linux", home)).toBe("/fixture");

    expect(await readLegacyConfigFiles(join(home, "nothing-here"))).toEqual([]);
    const files = await readLegacyConfigFiles(join(F, "legacy/cloudglance"));
    expect(files).toHaveLength(2);
    expect(parseLegacyBookmarks(files)).toHaveLength(8);
  });
});
