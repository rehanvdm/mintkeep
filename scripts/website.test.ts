// The website's live demos drive the app by test ID (website/src/components). A renamed ID breaks a demo without a
// build error, so check them against the app here.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");
const app = [...new Bun.Glob("src/ui/**/*.{vue,ts}").scanSync(root)].map(read).join("\n");
/** IDs the app builds, e.g. `settings-nav-${id}`. */
const prefixes = [...app.matchAll(/`([a-z][a-z-]*-)\$\{/g)].map((m) => m[1]!);
const exists = (id: string) => app.includes(`"${id}"`) || prefixes.some((p) => id.startsWith(p));

test("every test ID the website's demos use is in the app", () => {
  const demos = read("website/src/components/demos.ts") + read("website/src/components/LiveApp.vue") + read("website/demo/vite.config.ts");
  const used = [...demos.matchAll(/(?:\bid\("|inRow\("[\w-]+", "|data-testid="?=?"?)([a-z][a-z-]+)/g)].map((m) => m[1]!);
  expect(used.length).toBeGreaterThan(20);
  expect([...new Set(used)].filter((id) => !exists(id))).toEqual([]);
});
