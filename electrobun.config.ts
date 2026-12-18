import type { ElectrobunConfig } from "electrobun/bun";
import pkg from "./package.json";

// The UI is built by Vite (`bun run build:ui` → dist/ui) and copied in as a static view; the `mintkeep` CLI
// client is bundled by scripts/app.ts (→ dist/cli) and run by the app's own Bun.
// Native system webview everywhere (no bundled CEF) to keep the app small.
//
// Releases (docs/RELEASING.md), all from the environment so nothing secret is in the repo:
//   MINTKEEP_RELEASE_URL   where the update files are hosted; without it the app never looks for updates
//   ELECTROBUN_DEVELOPER_ID   "Developer ID Application: …" → macOS code signing
//   ELECTROBUN_TEAMID + ELECTROBUN_APPLEID + ELECTROBUN_APPLEIDPASS, or ELECTROBUN_APPLEAPIISSUER +
//   ELECTROBUN_APPLEAPIKEY + ELECTROBUN_APPLEAPIKEYPATH → notarisation (needs signing)
const env = process.env;
const releaseUrl = env.MINTKEEP_RELEASE_URL?.trim() ?? "";
const codesign = Boolean(env.ELECTROBUN_DEVELOPER_ID);
const notarize =
  codesign &&
  Boolean(
    (env.ELECTROBUN_TEAMID && env.ELECTROBUN_APPLEID && env.ELECTROBUN_APPLEIDPASS) ||
      (env.ELECTROBUN_APPLEAPIISSUER && env.ELECTROBUN_APPLEAPIKEY && env.ELECTROBUN_APPLEAPIKEYPATH),
  );

export default {
  app: {
    name: "MintKeep",
    identifier: "dev.mintkeep.app",
    version: pkg.version,
    description: pkg.description,
  },
  build: {
    mainProcess: "bun",
    bun: { entrypoint: "src/bun/index.ts" },
    copy: {
      "dist/ui": "views/mainview",
      "dist/cli/mintkeep.js": "cli/mintkeep.js",
      "assets/tray-mac.png": "views/tray/tray-mac.png",
      "assets/tray.png": "views/tray/tray.png",
      "assets/icon.ico": "views/tray/tray.ico",
      "assets/prompt.wav": "sounds/prompt.wav",
    },
    // "expanded": the DMG holds the real app. The default self-extractor fails when run from the DMG.
    mac: { bundleMode: "expanded", bundleCEF: false, codesign, notarize, icons: "assets/icon.iconset" },
    win: { bundleCEF: false, icon: "assets/icon.ico" },
    linux: { bundleCEF: false, icon: "assets/icon.png" },
  },
  scripts: { postBuild: "scripts/winExe.ts", postPackage: "scripts/dmg.ts" },
  runtime: { exitOnLastWindowClosed: false },
  release: { baseUrl: releaseUrl, generatePatch: Boolean(releaseUrl) },
} satisfies ElectrobunConfig;
