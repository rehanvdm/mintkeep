// Draws the launch video's frames from index.html and the app footage (capture.ts). Output: video/.out/frames/.
// `bun video/render.ts` draws every frame; `bun video/render.ts 8 20.5 33` only those seconds (to look at).
// CLIP=ask draws that social clip from social.html, into video/.out/ask/.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { chromium, type Page } from "@playwright/test";

const FPS = 60;
const WORKERS = 6;
const here = `${import.meta.dir}/`;
const clip = process.env.CLIP;
const out = `${here}.out/${clip ? `${clip}/` : ""}`;
const boxes = JSON.parse(readFileSync(`${here}.out/${clip ? "social" : "app"}/boxes.json`, "utf8"));
const seconds = process.argv.slice(2).map(Number);
const dir = `${out}${seconds.length ? "look" : "frames"}/`;
mkdirSync(dir, { recursive: true });

const browser = await chromium.launch();

async function open(): Promise<Page> {
  const page = await browser.newPage({ viewport: clip ? { width: 1080, height: 1350 } : { width: 1920, height: 1080 } });
  page.on("pageerror", (e) => console.error(e));
  await page.goto(pathToFileURL(`${here}${clip ? "social" : "index"}.html`).href + (clip ? `?clip=${clip}` : ""));
  const sounds = await page.evaluate((b) => (window as unknown as { setup(b: unknown): unknown }).setup(b), boxes);
  writeFileSync(`${out}sounds.json`, JSON.stringify(sounds));
  return page;
}

async function frame(page: Page, t: number, name: string) {
  await page.evaluate((s) => (window as unknown as { seek(t: number): Promise<void> }).seek(s), t);
  await page.screenshot({ path: `${dir}${name}.jpg`, type: "jpeg", quality: 97 });
}

if (seconds.length) {
  const page = await open();
  for (const t of seconds) await frame(page, t, t.toFixed(2).padStart(6, "0"));
} else {
  const total = Math.round(((await (await open()).evaluate("END")) as number) * FPS);
  let next = 0;
  await Promise.all(
    Array.from({ length: WORKERS }, async () => {
      const page = await open();
      for (let i = next++; i < total; i = next++) {
        await frame(page, i / FPS, String(i).padStart(5, "0"));
        if (i % 600 === 0) console.log(`${i} / ${total}`);
      }
    }),
  );
}
await browser.close();
