import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NtExecutable, NtExecutableResource, Resource } from "resedit";
import { appExes, brandExe } from "./winExe";

test("finds bun.exe and launcher.exe anywhere in the build", () => {
  const dir = mkdtempSync(join(tmpdir(), "mintkeep-winexe-"));
  mkdirSync(join(dir, "MintKeep", "bin"), { recursive: true });
  for (const f of ["bun.exe", "launcher.exe", "bspatch.exe", "libNativeWrapper.dll"]) writeFileSync(join(dir, "MintKeep", "bin", f), "");
  expect(appExes(dir).sort()).toEqual([join(dir, "MintKeep", "bin", "bun.exe"), join(dir, "MintKeep", "bin", "launcher.exe")]);
});

test("writes the name and icon into the exe", () => {
  const empty = new Uint8Array(NtExecutable.createEmpty().generate());
  const ico = readFileSync(join(import.meta.dir, "../assets/icon.ico"));
  const res = NtExecutableResource.from(NtExecutable.from(brandExe(empty, ico, "MintKeep")));
  const [version] = Resource.VersionInfo.fromEntries(res.entries);
  const [lang] = version!.getAllLanguagesForStringValues();
  expect(version!.getStringValues(lang!)).toMatchObject({ FileDescription: "MintKeep", ProductName: "MintKeep" });
  expect(Resource.IconGroupEntry.fromEntries(res.entries)[0]!.icons.length).toBeGreaterThan(0);
});
