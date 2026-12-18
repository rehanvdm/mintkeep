// Draws public/og.png, the picture a shared link shows. Chats show it small, so the text is big. Run: bun run og
// Needs a Mac, for the same font as the video, and the repo root's Playwright.
import { readFileSync } from "node:fs";
import { chromium } from "@playwright/test";
import { OUTLINE } from "../src/lib/outline";

const shield = readFileSync("src/assets/shield.png").toString("base64");
const rings = [1.2, 1.6, 2, 2.4, 2.8, 3.2, 3.6, 4].map((s) => `<path d="${OUTLINE}" transform="translate(245 315) scale(${s})" vector-effect="non-scaling-stroke" opacity="${0.6 - s * 0.12}"/>`);

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
await page.setContent(`
  <style>
    body { margin: 0; height: 630px; display: flex; align-items: center; background: rgb(10 46 28); color: #f3f3f3; font-family: -apple-system, system-ui, sans-serif; }
    svg { position: absolute; inset: 0; }
    img { position: relative; width: 430px; margin: 0 20px 0 30px; }
    div { position: relative; }
    h1 { margin: 0; font-size: 148px; line-height: 1; font-weight: 700; letter-spacing: -0.05em; }
    p { margin: 26px 0 30px; font-size: 68px; line-height: 1.15; font-weight: 600; letter-spacing: -0.03em; }
    b { font-size: 56px; font-weight: 650; letter-spacing: -0.02em; color: #52e05a; }
  </style>
  <svg width="1200" height="630" fill="none" stroke="#46c878">${rings.join("")}</svg>
  <img src="data:image/png;base64,${shield}">
  <div><h1>MintKeep</h1><p>AWS access for you<br>and your agents.</p><b>mintkeep.dev</b></div>`);
await page.screenshot({ path: "public/og.png" });
await browser.close();
