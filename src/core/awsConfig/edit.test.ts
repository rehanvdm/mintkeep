import { describe, expect, test } from "bun:test";
import { lstat, mkdir, mkdtemp, readFile, readdir, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendSections, ConfigEditError, copySection, createConfigWriter, parseIni, parseProfiles, removeSection, renameKeys, renameSection, sectionValues, upsertSection } from ".";

const FIXTURE = join(import.meta.dir, "../../../tests/fixtures/aws-config");

describe("parseIni end lines", () => {
  test("entries and sections know where they end", () => {
    const doc = parseIni("[a]\nx = 1\ns3 =\n  m = 2\n\n  n = 3\n# trailing comment\n[b]\n");
    const [x, s3] = doc.sections[0]!.entries;
    expect([x!.line, x!.end, s3!.line, s3!.end]).toEqual([1, 1, 2, 5]);
    expect(doc.sections[0]!.end).toBe(5);
    expect(doc.sections[1]!.end).toBe(7);
  });
});

describe("upsertSection", () => {
  test("rewrites only the changed line and keeps everything else byte for byte", async () => {
    const before = await readFile(FIXTURE, "utf8");
    const after = upsertSection(before, "sso-session acme", { sso_region: "us-east-1" });
    const a = before.split("\n");
    const b = after.split("\n");
    expect(b).toHaveLength(a.length);
    const changed = a.flatMap((l, i) => (l === b[i] ? [] : [[l, b[i]]]));
    expect(changed).toEqual([["sso_region = eu-west-1", "sso_region = us-east-1"]]);
  });

  test("adds new keys after the section's last setting, before the next section's comment", () => {
    const text = "[a]\nx = 1\nnested =\n  y = 2\n\n# about b\n[b]\nz = 3\n";
    expect(upsertSection(text, "a", { w: "4" })).toBe("[a]\nx = 1\nnested =\n  y = 2\nw = 4\n\n# about b\n[b]\nz = 3\n");
  });

  test("removes keys (including their nested lines) with null", () => {
    const text = "[a]\nx = 1\nnested =\n  y = 2\nkeep = 1\n";
    expect(upsertSection(text, "a", { nested: null, missing: null })).toBe("[a]\nx = 1\nkeep = 1\n");
  });

  test("replaces a multi-line value and collapses duplicate keys to one", () => {
    const text = "[a]\nnote = one\n  two\nx = 1\nx = 2\n";
    expect(upsertSection(text, "a", { note: "three", x: "9" })).toBe("[a]\nnote = three\nx = 9\n");
  });

  test("creates the section at the end with one blank line before it", () => {
    expect(upsertSection("[a]\nx = 1\n\n\n", "b", { y: "2", z: null })).toBe("[a]\nx = 1\n\n[b]\ny = 2\n");
    expect(upsertSection("", "b", { y: "2" })).toBe("[b]\ny = 2\n");
    expect(upsertSection("[a]\nx = 1", "b", { y: "2" })).toBe("[a]\nx = 1\n\n[b]\ny = 2\n");
  });

  test("keeps CRLF line endings and a BOM", () => {
    const out = upsertSection("﻿[a]\r\nx = 1\r\n", "a", { y: "2" });
    expect(out).toBe("﻿[a]\r\nx = 1\r\ny = 2\r\n");
  });

  test("works with the `key: value` style and header whitespace", () => {
    expect(upsertSection("[ a ]\nx: 1\n", "a", { x: "2" })).toBe("[ a ]\nx = 2\n");
  });

  test("refuses bad input and ambiguous sections", () => {
    expect(() => upsertSection("", "a", { x: "1\n[evil]" })).toThrow(ConfigEditError);
    expect(() => upsertSection("", "a", { "bad key": "1" })).toThrow(ConfigEditError);
    expect(() => upsertSection("", "a", { x: " padded" })).toThrow(ConfigEditError);
    expect(() => upsertSection("", "a]\n[b", { x: "1" })).toThrow(ConfigEditError);
    expect(() => upsertSection("[a]\n[a]\n", "a", { x: "1" })).toThrow(/more than once/);
  });

  test("the fixture still parses the same after an edit round-trip", async () => {
    const before = await readFile(FIXTURE, "utf8");
    const after = upsertSection(upsertSection(before, "profile tooling", { region: "us-east-2" }), "profile tooling", {
      region: "eu-west-1",
    });
    expect(after).toBe(before);
  });
});

describe("appendSections", () => {
  test("appends several sections and parses back", async () => {
    const before = await readFile(FIXTURE, "utf8");
    const after = appendSections(before, [
      { name: "profile new-a", values: { sso_session: "acme", sso_account_id: "666666666666", sso_role_name: "Admin" } },
      { name: "profile new-b", values: { sso_session: "acme", sso_account_id: "666666666666", sso_role_name: "Dev" } },
    ]);
    expect(after.startsWith(before.trimEnd())).toBe(true);
    const parsed = parseProfiles(after, "");
    expect(parsed.warnings).toEqual([]);
    expect(parsed.profiles.find((p) => p.name === "new-b")).toMatchObject({ kind: "sso", accountId: "666666666666", roleName: "Dev" });
    const services = parseIni(after).sections.find((s) => s.name === "services local-dynamo")!;
    expect(services.entries[0]!.children).toEqual({ endpoint_url: "http://localhost:8000" });
  });

  test("refuses existing or repeated sections", () => {
    expect(() => appendSections("[profile a]\n", [{ name: "profile a", values: {} }])).toThrow(/already exists/);
    expect(() =>
      appendSections("", [
        { name: "profile b", values: {} },
        { name: "profile b", values: {} },
      ]),
    ).toThrow(/already exists/);
  });
});

describe("createConfigWriter", () => {
  const tmp = () => mkdtemp(join(tmpdir(), "mk-write-"));

  test("returns the edit's result and doesn't write unchanged text", async () => {
    const dir = join(await tmp(), "missing");
    const file = join(dir, "config");
    expect(await createConfigWriter().update(file, (t) => ({ text: t, result: "nothing to do" }))).toBe("nothing to do");
    expect(await readdir(join(dir, "..")).then((e) => e.length)).toBe(0); // not even the folder
  });

  test("creates a missing folder and an owner-only file", async () => {
    const dir = join(await tmp(), "nested", "aws");
    const file = join(dir, "config");
    await createConfigWriter().update(file, (t) => ({ text: upsertSection(t, "default", { region: "eu-west-1" }), result: undefined }));
    expect(await readFile(file, "utf8")).toBe("[default]\nregion = eu-west-1\n");
    if (process.platform !== "win32") expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(await readdir(dir)).toEqual(["config"]); // no temp files left behind
  });

  test("keeps the existing permissions", async () => {
    if (process.platform === "win32") return;
    const file = join(await tmp(), "config");
    await writeFile(file, "[a]\n", { mode: 0o644 });
    await createConfigWriter().update(file, (t) => ({ text: upsertSection(t, "a", { x: "1" }), result: undefined }));
    expect((await stat(file)).mode & 0o777).toBe(0o644);
  });

  test("writes through a symlink instead of replacing it", async () => {
    if (process.platform === "win32") return;
    const dir = await tmp();
    await mkdir(join(dir, "dotfiles"));
    const real = join(dir, "dotfiles", "config");
    const link = join(dir, "config");
    await writeFile(real, "[a]\n");
    await symlink(real, link);
    await createConfigWriter().update(link, (t) => ({ text: upsertSection(t, "a", { x: "1" }), result: undefined }));
    expect((await lstat(link)).isSymbolicLink()).toBe(true);
    expect(await readFile(real, "utf8")).toBe("[a]\nx = 1\n");
  });

  test("serialises concurrent updates so none is lost", async () => {
    const file = join(await tmp(), "config");
    const w = createConfigWriter();
    await Promise.all(["a", "b", "c", "d"].map((n) => w.update(file, (t) => ({ text: upsertSection(t, `profile ${n}`, { region: "x-1" }), result: undefined }))));
    const names = parseIni(await readFile(file, "utf8")).sections.map((s) => s.name);
    expect(names.sort()).toEqual(["profile a", "profile b", "profile c", "profile d"]);
  });

  test("a failing edit leaves the file alone and doesn't block later writes", async () => {
    const file = join(await tmp(), "config");
    await writeFile(file, "[a]\nx = 1\n");
    const w = createConfigWriter();
    await expect(w.update(file, () => { throw new ConfigEditError("nope"); })).rejects.toThrow("nope");
    expect(await readFile(file, "utf8")).toBe("[a]\nx = 1\n");
    await w.update(file, (t) => ({ text: upsertSection(t, "a", { x: "2" }), result: undefined }));
    expect(sectionValues(parseIni(await readFile(file, "utf8")).sections[0]!)).toEqual({ x: "2" });
  });
});

describe("copySection", () => {
  test("appends the section's lines as written under the new name; the source stays", () => {
    const text = "[a]\nx = 1\n# about s3\ns3 =\n  m = 2\n\n[b]\ny = 2\n";
    expect(copySection(text, "a", "c")).toBe("[a]\nx = 1\n# about s3\ns3 =\n  m = 2\n\n[b]\ny = 2\n\n[c]\nx = 1\n# about s3\ns3 =\n  m = 2\n");
    expect(copySection("[a]\r\nx = 1\r\n", "a", "b")).toBe("[a]\r\nx = 1\r\n\r\n[b]\r\nx = 1\r\n");
  });

  test("fails when the source is missing or the target exists", () => {
    expect(() => copySection("[a]\n[b]\n", "a", "b")).toThrow(ConfigEditError);
    expect(() => copySection("[a]\n", "x", "b")).toThrow(ConfigEditError);
    expect(() => copySection("[a]\n", "a", "bad]name")).toThrow(ConfigEditError);
  });
});

describe("removeSection / renameSection", () => {
  test("removing takes the attached comment and collapses the gap; other comments stay", () => {
    const text = "[a]\nx = 1\n\n# about b\n[b]\ny = 2\nz =\n  n = 1\n\n# about c\n[c]\n";
    expect(removeSection(text, "b")).toBe("[a]\nx = 1\n\n# about c\n[c]\n");
    expect(removeSection(text, "a")).toBe("# about b\n[b]\ny = 2\nz =\n  n = 1\n\n# about c\n[c]\n");
    expect(removeSection("# my config\n[a]\nx = 1\n\n[b]\n", "a")).toBe("# my config\n\n[b]\n");
    expect(removeSection(text, "nope")).toBe(text);
    expect(removeSection("[only]\nk = v\n", "only")).toBe("");
  });

  test("removing from the fixture changes nothing else", async () => {
    const before = await readFile(FIXTURE, "utf8");
    const after = removeSection(before, "profile prod-admin");
    expect(after).not.toContain("prod-admin");
    expect(after).not.toContain("; Production account (SSO)");
    expect(parseProfiles(after, "").profiles.map((p) => p.name)).toEqual(
      parseProfiles(before, "").profiles.map((p) => p.name).filter((n) => n !== "prod-admin"),
    );
    expect(after.replace(/\n+/g, "\n")).toBe(before.replace(/\n; Production account \(SSO\)\n\[profile prod-admin\]\n(.+\n){4}/, "\n").replace(/\n+/g, "\n"));
  });

  test("renaming changes only the header", () => {
    expect(renameSection("[a] \nx = 1\n[b]\n", "a", "c")).toBe("[c] \nx = 1\n[b]\n");
    expect(() => renameSection("[a]\n[b]\n", "a", "b")).toThrow(ConfigEditError);
    expect(() => renameSection("[a]\n", "x", "b")).toThrow(ConfigEditError);
  });
});

describe("as the AWS CLI reads it", () => {
  test("a header with a trailing comment starts its own section", () => {
    const doc = parseIni("[a]\nx = 1\n[b] # work\ny = 2\n");
    expect(doc.sections.map((s) => [s.name, sectionValues(s)])).toEqual([["a", { x: "1" }], ["b", { y: "2" }]]);
    expect(removeSection("[a]\nx = 1\n[b] # work\ny = 2\n", "a")).toBe("[b] # work\ny = 2\n");
    expect(doc.issues).toEqual([]);
  });

  test("an evenly indented section has separate keys, and edits keep the indent", () => {
    const text = "[a]\n  region = x\n  output = json\n";
    expect(sectionValues(parseIni(text).sections[0]!)).toEqual({ region: "x", output: "json" });
    expect(upsertSection(text, "a", { region: "y", cli_pager: "off" })).toBe("[a]\n  region = y\n  output = json\n  cli_pager = off\n");
  });

  test("renaming keys keeps both delimiters", () => {
    expect(renameKeys("[a]\nsso_account_id: 1111\nsso_session:acme\n", "a", { sso_account_id: "mintkeep_sso_account_id", sso_session: "mintkeep_sso_session" })).toBe(
      "[a]\nmintkeep_sso_account_id: 1111\nmintkeep_sso_session:acme\n",
    );
  });

  test("[profile default] is the default profile", () => {
    expect(removeSection("[profile default]\nregion = x\n\n[profile b]\n", "default")).toBe("[profile b]\n");
  });

  test("a warning never quotes the line: it can be a pasted secret", () => {
    const issues = parseIni("fake-secret-outside = 1\n[a]\nfake-secret-alone\ns3 =\n  fake-secret-nested\n").issues;
    expect(issues).toHaveLength(3);
    expect(JSON.stringify(issues)).not.toContain("fake-secret");
  });
});
