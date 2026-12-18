// Regenerates every icon from assets/logo-source.png (the shield on white): the white is keyed out and cropped
// away, so the shield fills each icon. Rendered by Playwright's Chromium so no image tooling is needed.
// Run: bun scripts/makeIcons.ts
//   assets/icon.iconset/   macOS app icon (iconutil makes the .icns during the build). On a white tile:
//                          macOS puts any other shape on a grey tile of its own.
//   assets/icon.ico        Windows app icon (PNG-in-ICO: 16 to 256)
//   assets/icon.png        Linux app icon (512)
//   assets/tray-mac.png    macOS menu bar "template" icon (black + alpha; macOS tints it), 32 px for 16 pt
//   assets/tray.png        Windows / Linux tray icon, 32 px
//   src/ui/assets/logo.png the header logo (96)
//   assets/dmg-background(@2x).png  the macOS DMG window background (scripts/dmg.ts)
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "@playwright/test";
import { ROOT } from "./fixtureEnv";

const ASSETS = join(ROOT, "assets");
const browser = await chromium.launch();
const page = await browser.newPage();
const source = `data:image/png;base64,${readFileSync(join(ASSETS, "logo-source.png")).toString("base64")}`;

// Runs in the page. A string, because the scripts are typechecked without DOM types.
const SETUP = `(async (src) => {
  const img = new Image();
  img.src = src;
  await img.decode();
  const { width: w, height: h } = img;
  const canvas = (cw, ch) => Object.assign(document.createElement("canvas"), { width: cw, height: ch });
  const full = canvas(w, h);
  const ctx = full.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(img, 0, 0);
  const data = ctx.getImageData(0, 0, w, h);
  const px = data.data;

  // The background is the near-white area connected to the border.
  const bg = new Uint8Array(w * h);
  const stack = [];
  const visit = (i) => {
    if (!bg[i] && Math.min(px[i * 4], px[i * 4 + 1], px[i * 4 + 2]) > 235) { bg[i] = 1; stack.push(i); }
  };
  for (let x = 0; x < w; x++) { visit(x); visit((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { visit(y * w); visit(y * w + w - 1); }
  while (stack.length) {
    const i = stack.pop();
    const x = i % w;
    if (x > 0) visit(i - 1);
    if (x < w - 1) visit(i + 1);
    if (i >= w) visit(i - w);
    if (i < w * (h - 1)) visit(i + w);
  }

  // Soft edge: un-blend the pixels next to the background from white, so no pale halo shows on dark.
  const orig = px.slice();
  let x0 = w, y0 = h, x1 = 0, y1 = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (bg[i]) { px[i * 4 + 3] = 0; continue; }
    x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
    let edge = false, ref = i;
    for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
      const j = (y + dy) * w + x + dx;
      if (bg[j]) edge ||= Math.abs(dx) <= 2 && Math.abs(dy) <= 2;
      else if (orig[j * 4] < orig[ref * 4]) ref = j;
    }
    if (!edge) continue;
    const a = Math.min(1, (255 - orig[i * 4]) / (255 - orig[ref * 4]));
    for (let c = 0; c < 3; c++) px[i * 4 + c] = (orig[i * 4 + c] - 255 * (1 - a)) / a;
    px[i * 4 + 3] = 255 * a;
  }
  ctx.putImageData(data, 0, 0);

  // Menu bar template: the light parts (rim and leaves) in black, the dark inside see-through.
  const mono = canvas(w, h);
  const m = new ImageData(new Uint8ClampedArray(px), w, h);
  for (let i = 0; i < m.data.length; i += 4) {
    const light = Math.min(1, Math.max(0, (m.data[i + 1] - 160) / 30));
    m.data[i + 3] *= light;
    m.data[i] = m.data[i + 1] = m.data[i + 2] = 0;
  }
  mono.getContext("2d").putImageData(m, 0, 0);

  const cw = x1 - x0 + 1, ch = y1 - y0 + 1;
  window.render = (size, style) => {
    // Halve repeatedly before the last step: one big downscale aliases at tray sizes.
    let cur = canvas(cw, ch);
    cur.getContext("2d").drawImage(style === "template" ? mono : full, x0, y0, cw, ch, 0, 0, cw, ch);
    // On the tile: Apple's icon grid (824 of 1024, radius 185), the shield 80% of it.
    const th = style === "tile" ? (size * 824 * 0.8) / 1024 : size, tw = (th * cw) / ch;
    const draw = (to, ...at) => {
      const c = to.getContext("2d");
      c.imageSmoothingQuality = "high";
      c.drawImage(cur, ...at);
      return to;
    };
    while (cur.height > th * 2) {
      const half = canvas(Math.round(cur.width / 2), Math.round(cur.height / 2));
      cur = draw(half, 0, 0, half.width, half.height);
    }
    const out = canvas(size, size);
    if (style === "tile") {
      const c = out.getContext("2d"), k = size / 1024;
      const g = c.createLinearGradient(0, 100 * k, 0, 924 * k);
      g.addColorStop(0, "#ffffff");
      g.addColorStop(1, "#e9ecea");
      c.fillStyle = g;
      c.roundRect(100 * k, 100 * k, 824 * k, 824 * k, 185 * k);
      c.fill();
    }
    // The shield is taller than wide: centred.
    return draw(out, (size - tw) / 2, (size - th) / 2, tw, th).toDataURL("image/png");
  };
})`;
await page.evaluate(`${SETUP}(${JSON.stringify(source)})`);

async function render(size: number, style: "shield" | "tile" | "template" = "shield"): Promise<Buffer> {
  const url = await page.evaluate<string>(`window.render(${size}, "${style}")`);
  return Buffer.from(url.slice(url.indexOf(",") + 1), "base64");
}

function ico(images: { size: number; png: Buffer }[]): Buffer {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = 6 + 16 * images.length;
  const entries = images.map(({ size, png }) => {
    const e = Buffer.alloc(16);
    e.writeUInt8(size >= 256 ? 0 : size, 0);
    e.writeUInt8(size >= 256 ? 0 : size, 1);
    e.writeUInt16LE(1, 4); // colour planes
    e.writeUInt16LE(32, 6); // bits per pixel
    e.writeUInt32LE(png.length, 8);
    e.writeUInt32LE(offset, 12);
    offset += png.length;
    return e;
  });
  return Buffer.concat([header, ...entries, ...images.map((i) => i.png)]);
}

const iconset = join(ASSETS, "icon.iconset");
rmSync(iconset, { recursive: true, force: true });
mkdirSync(iconset, { recursive: true });
for (const pt of [16, 32, 128, 256, 512]) {
  writeFileSync(join(iconset, `icon_${pt}x${pt}.png`), await render(pt, "tile"));
  writeFileSync(join(iconset, `icon_${pt}x${pt}@2x.png`), await render(pt * 2, "tile"));
}
writeFileSync(join(ASSETS, "icon.png"), await render(512));
const icoImages: { size: number; png: Buffer }[] = [];
for (const size of [16, 24, 32, 48, 64, 128, 256]) icoImages.push({ size, png: await render(size) });
writeFileSync(join(ASSETS, "icon.ico"), ico(icoImages));
writeFileSync(join(ASSETS, "tray-mac.png"), await render(32, "template"));
writeFileSync(join(ASSETS, "tray.png"), await render(32));
writeFileSync(join(ROOT, "src/ui/assets/logo.png"), await render(96));

// The DMG window background (scripts/dmg.ts places the icons at x 160 and 440, y 170 over it).
const DMG_BACKGROUND = `<body style="margin:0;width:600px;height:400px;background:#fafafa;font:13px -apple-system,system-ui,sans-serif">
<svg width="600" height="400" style="position:absolute">
  <path d="M248 170 H348 M336 160 L350 170 L336 180" fill="none" stroke="#16a34a" stroke-width="2.5"
    stroke-linecap="round" stroke-linejoin="round"/>
</svg>
<p style="position:absolute;top:300px;width:100%;margin:0;text-align:center;color:#525252">
  Drag <b>MintKeep</b> onto <b>Applications</b> to install it.</p></body>`;
for (const scale of [1, 2]) {
  const dmgPage = await browser.newPage({ viewport: { width: 600, height: 400 }, deviceScaleFactor: scale });
  await dmgPage.setContent(DMG_BACKGROUND);
  await dmgPage.screenshot({ path: join(ASSETS, `dmg-background${scale === 2 ? "@2x" : ""}.png`) });
  await dmgPage.close();
}
await browser.close();
console.log(`wrote icons to ${ASSETS}`);
