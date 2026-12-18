// Builds the app's real UI with the mock Api and the launch video's demo data, for the live app on the page.
// Run from the repo root (`bun run demo` here does). Output: public/demo/.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { mergeConfig, type Plugin } from "vite";
import app from "../../video/vite.config";

/** The website is always dark, and the app follows the system: make its dark styles the only ones. */
const darkOnly: Plugin = {
  name: "dark-only",
  enforce: "post",
  generateBundle(_, bundle) {
    for (const file of Object.values(bundle)) {
      if (file.type !== "asset" || !file.fileName.endsWith(".css")) continue;
      file.source = String(file.source)
        .replaceAll(/\(prefers-color-scheme:\s*dark\)/g, "all")
        .replaceAll(/color-scheme:\s*light dark/g, "color-scheme:dark");
    }
  },
  transformIndexHtml: (html) =>
    html
      .replace('content="light dark"', 'content="dark"')
      // The mode badge and the offer to install the command-line tool mean nothing in a browser.
      .replace("</head>", `<meta name="robots" content="noindex"><style>[data-testid=mode-label],[data-testid=cli-tool-notice]{display:none!important}</style></head>`),
};

/**
 * An IAM user and a role on it, next to the video's SSO profiles. Only here: more rows would move things in the video.
 * The mock vault (tests/fixtures/vault-contents.json) has keys for dev-user.
 */
const IAM_CONFIG = `
[profile dev-user]
credential_process = mintkeep credential-process --profile dev-user
mfa_serial = arn:aws:iam::444444444444:mfa/jane
region = eu-west-1

[profile dev-admin]
mintkeep_role_arn = arn:aws:iam::444444444444:role/Admin
mintkeep_source_profile = dev-user
credential_process = mintkeep credential-process --profile dev-admin
region = eu-west-1
`;
const iamProfiles: Plugin = {
  name: "iam-profiles",
  enforce: "pre",
  load(id) {
    const file = /^(.*\/video\/fixtures\/(aws-config|meta\.json))\?raw$/.exec(id);
    if (!file) return;
    let text = readFileSync(file[1]!, "utf8");
    if (file[2] === "aws-config") text += IAM_CONFIG;
    else {
      const meta = JSON.parse(text);
      meta.accounts["444444444444"] = { name: "Development", group: "side" };
      meta.profiles["dev-user"] = meta.profiles["dev-admin"] = { colour: "yellow" };
      text = JSON.stringify(meta);
    }
    return `export default ${JSON.stringify(text)}`;
  },
};

export default mergeConfig(app, {
  plugins: [darkOnly, iamProfiles],
  build: { outDir: fileURLToPath(new URL("../public/demo", import.meta.url)), emptyOutDir: true },
});
