// Electrobun postPackage hook (electrobun.config.ts). On macOS it rebuilds the DMG with a background that shows
// "drag MintKeep onto Applications": Electrobun's own DMG is a blank window with no hint. dmgbuild writes the
// Finder layout without driving Finder, so it works the same in CI. Needs uv (`uvx`).
// Replacing the DMG drops Electrobun's signature and notarisation staple on it, so this signs, notarises and staples
// the new DMG with the same credentials (electrobun.config.ts).
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { ELECTROBUN_OS, ELECTROBUN_BUILD_ENV, ELECTROBUN_ARTIFACT_DIR, ELECTROBUN_BUILD_DIR, ELECTROBUN_APP_NAME } = process.env;
// Not in dev: `artifacts/` can still hold a DMG from an earlier release build, and the dev build has no app of that name.
const dmg =
  ELECTROBUN_OS === "macos" && ELECTROBUN_BUILD_ENV !== "dev" && ELECTROBUN_ARTIFACT_DIR
    ? readdirSync(ELECTROBUN_ARTIFACT_DIR).find((f) => f.endsWith(".dmg"))
    : undefined;

if (dmg && ELECTROBUN_ARTIFACT_DIR && ELECTROBUN_BUILD_DIR && ELECTROBUN_APP_NAME) {
  const tmp = mkdtempSync(join(tmpdir(), "mintkeep-dmg-"));
  const app = `${ELECTROBUN_APP_NAME}.app`;
  // appdmg-style spec. x/y are icon centres on the 600x400 background (scripts/makeIcons.ts draws it).
  const spec = {
    title: ELECTROBUN_APP_NAME,
    background: join(import.meta.dir, "../assets/dmg-background.png"),
    "icon-size": 112,
    window: { position: { x: 200, y: 150 }, size: { width: 600, height: 400 } },
    format: "ULFO",
    contents: [
      { x: 160, y: 170, type: "file", path: join(ELECTROBUN_BUILD_DIR, app) },
      { x: 440, y: 170, type: "link", path: "/Applications" },
      // Outside the window, for users whose Finder shows hidden files.
      { x: 900, y: 170, type: "position", path: ".background.tiff" },
    ],
  };
  const specFile = join(tmp, "dmg.json");
  const out = join(tmp, dmg);
  writeFileSync(specFile, JSON.stringify(spec));
  const r = spawnSync("uvx", ["dmgbuild@1.6.5", "-s", specFile, ELECTROBUN_APP_NAME, out], { stdio: "inherit" });
  if (r.status !== 0) throw new Error(`dmgbuild failed (${r.error?.message ?? `exit ${r.status}`}); is uv installed?`);
  signAndNotarise(out);
  renameSync(out, join(ELECTROBUN_ARTIFACT_DIR, dmg));
  rmSync(tmp, { recursive: true, force: true });
  console.log(`rebuilt ${dmg} with the install background`);
}

function run(cmd: string, args: string[]) {
  const r = spawnSync(cmd, args, { stdio: "inherit" });
  if (r.status !== 0) throw new Error(`${cmd} ${args[0]} failed (${r.error?.message ?? `exit ${r.status}`})`);
}

function signAndNotarise(file: string) {
  const e = process.env;
  if (!e.ELECTROBUN_DEVELOPER_ID) return;
  run("codesign", ["--force", "--timestamp", "--sign", e.ELECTROBUN_DEVELOPER_ID, file]);
  const auth =
    e.ELECTROBUN_APPLEAPIISSUER && e.ELECTROBUN_APPLEAPIKEY && e.ELECTROBUN_APPLEAPIKEYPATH
      ? ["--issuer", e.ELECTROBUN_APPLEAPIISSUER, "--key-id", e.ELECTROBUN_APPLEAPIKEY, "--key", e.ELECTROBUN_APPLEAPIKEYPATH]
      : e.ELECTROBUN_TEAMID && e.ELECTROBUN_APPLEID && e.ELECTROBUN_APPLEIDPASS
        ? ["--team-id", e.ELECTROBUN_TEAMID, "--apple-id", e.ELECTROBUN_APPLEID, "--password", e.ELECTROBUN_APPLEIDPASS]
        : undefined;
  if (!auth) return;
  run("xcrun", ["notarytool", "submit", file, ...auth, "--wait"]);
  run("xcrun", ["stapler", "staple", file]);
}
