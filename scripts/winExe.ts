// Electrobun postBuild hook (electrobun.config.ts). On Windows the app runs as Electrobun's copy of bun.exe, so Task
// Manager lists it as "Bun". This writes our name and icon into that exe and the launcher. src/bun/windowIcon.ts
// reads the icon back for the window.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Data, NtExecutable, NtExecutableResource, Resource } from "resedit";

const NAMES = new Set(["bun.exe", "launcher.exe"]);
const EN_US = 1033;
const UNICODE = 1200;

export function appExes(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((f) => NAMES.has(f.split(/[\\/]/).pop()!.toLowerCase()))
    .map((f) => join(dir, f));
}

/** Drops any signature. */
export function brandExe(exe: Uint8Array, ico: Uint8Array, name: string): ArrayBuffer {
  const pe = NtExecutable.from(exe, { ignoreCert: true });
  const res = NtExecutableResource.from(pe);
  // Replace the exe's own icon group (Windows shows the first one), or add one.
  const group = Resource.IconGroupEntry.fromEntries(res.entries)[0];
  const icons = Data.IconFile.from(ico).icons.map((i) => i.data);
  Resource.IconGroupEntry.replaceIconsForResource(res.entries, group?.id ?? 1, group?.lang ?? EN_US, icons);

  const version = Resource.VersionInfo.fromEntries(res.entries)[0] ?? Resource.VersionInfo.createEmpty();
  const languages = version.getAllLanguagesForStringValues();
  for (const lang of languages.length ? languages : [{ lang: EN_US, codepage: UNICODE }]) {
    version.setStringValues(lang, { FileDescription: name, ProductName: name });
  }
  version.outputToResourceEntries(res.entries);
  res.outputResource(pe);
  return pe.generate();
}

/** Electrobun's hook runner imports this file and calls the default export (so `import.meta.main` is false). */
export default function postBuild(): void {
  const { ELECTROBUN_BUILD_DIR, ELECTROBUN_APP_NAME } = process.env;
  if (process.platform !== "win32" || !ELECTROBUN_BUILD_DIR) return;
  const exes = appExes(ELECTROBUN_BUILD_DIR);
  if (exes.length === 0) throw new Error(`No bun.exe in ${ELECTROBUN_BUILD_DIR}`);
  const ico = readFileSync(join(import.meta.dir, "../assets/icon.ico"));
  const name = ELECTROBUN_APP_NAME || "MintKeep";
  for (const exe of exes) {
    writeFileSync(exe, Buffer.from(brandExe(readFileSync(exe), ico, name)));
    console.log(`Named ${exe} ${name}`);
  }
}
