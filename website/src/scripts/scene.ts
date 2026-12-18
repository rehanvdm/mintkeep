// While the hero is on screen, the background takes its colour from the video's own pixels and draws the same outlines
// on the same clock, so the video has no visible edge.

import { OUTLINE } from "../lib/outline";

type Point = [number, number];
type Rgb = [number, number, number];

const $ = <T extends Element>(selector: string) => document.querySelector<T>(selector)!;
const mix = (a: number, b: number, x: number) => a + (b - a) * x;

const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
const root = document.documentElement;
const themeColor = $<HTMLMetaElement>("meta[name=theme-color]");
const canvas = $<HTMLCanvasElement>("#lines");
const ctx = canvas.getContext("2d")!;
// Only the home page has the hero and its video.
const hero = document.querySelector<HTMLElement>("#hero");
const header = $<HTMLElement>("header");
const video = $<HTMLVideoElement>("#launch");
const sections = [...document.querySelectorAll<HTMLElement>("[data-mood]")];

const MOODS: Record<string, Rgb> = { green: [10, 46, 28], red: [52, 14, 16], ink: [9, 20, 14] };

/** The video's background at each second: the same as MOODS in video/timeline.js, where T.hook is 67.2 s. */
const VIDEO_MOODS: [number, Rgb][] = [
  [0, [24, 24, 26]], [4, [24, 24, 26]], [4.8, MOODS.red!], [7, MOODS.red!], [7.4, MOODS.green!],
  [68.95, MOODS.green!], [69.05, MOODS.red!], [71.2, MOODS.red!], [71.5, MOODS.green!], [Infinity, MOODS.green!],
];
function videoMood(t: number): Rgb {
  const i = VIDEO_MOODS.findLastIndex(([at]) => at <= t);
  const [a, from] = VIDEO_MOODS[i]!;
  const [b, to] = VIDEO_MOODS[i + 1]!;
  return from.map((c, k) => mix(c, to[k]!, Math.min(1, (t - a) / (b - a)))) as Rgb;
}

// The count and the growth are the same as in video/timeline.js.
const RINGS = 14;
const outlinePath = document.createElementNS("http://www.w3.org/2000/svg", "path");
outlinePath.setAttribute("d", OUTLINE);
/** Enough that the lines stay smooth where the mouse bends them. */
const POINTS = 360;
const outlineLength = outlinePath.getTotalLength();
const outline = Array.from({ length: POINTS }, (_, i): Point => {
  const { x, y } = outlinePath.getPointAtLength((i / POINTS) * outlineLength);
  return [x, y];
});

const pointer = { x: -9999, y: -9999, push: 0 };
addEventListener("pointermove", (e) => {
  if (e.pointerType === "mouse") Object.assign(pointer, { x: e.clientX, y: e.clientY });
});

let width = 0;
let height = 0;
/** What the canvas shows now: the same again is not drawn again. */
let drawn = "";
function resize() {
  const dpr = Math.min(2, devicePixelRatio);
  width = innerWidth;
  height = canvas.clientHeight;
  canvas.width = width * dpr;
  canvas.height = height * dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  drawn = "";
}
new ResizeObserver(resize).observe(canvas);
resize();

const copy = $<HTMLCanvasElement>("#launch-copy");
const sampler = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;

/** Returns the background: the darkest of three corners, as an outline (lighter) crosses the top two together. */
function drawVideo(): Rgb | undefined {
  const copyCtx = copy.getContext("2d")!;
  // Before it first plays, the poster shows.
  if (video.readyState < 2 || (video.paused && !video.currentTime)) return;
  // The canvas has the size it shows at. If the page makes it smaller, the text in it gets rough.
  const w = Math.min(1920, Math.round(copy.clientWidth * devicePixelRatio));
  if (copy.width !== w) {
    copy.width = w;
    copy.height = Math.round((w * 9) / 16);
    copyCtx.imageSmoothingQuality = "high";
  }
  copyCtx.drawImage(video, 0, 0, copy.width, copy.height);
  // Sample the copy, not the video: Android Chrome draws a video into a willReadFrequently canvas as black.
  const k = copy.width / 1920;
  [[4, 4], [1908, 4], [4, 1068]].forEach(([x, y], i) => sampler.drawImage(copy, x! * k, y! * k, 8 * k, 8 * k, i, 0, 1, 1));
  const d = sampler.getImageData(0, 0, 3, 1).data;
  // The video has no black in it, so black means the read failed (Android Chrome). The video's timeline is then used.
  if (!d.some((v, i) => i % 4 !== 3 && v > 0)) return videoMood(video.currentTime);
  const corners = [0, 4, 8].map((i): Rgb => [d[i]!, d[i + 1]!, d[i + 2]!]);
  return corners.sort((a, b) => a[0] + a[1] + a[2] - (b[0] + b[1] + b[2]))[0];
}

const colour: Rgb = [...MOODS.green!];
/** In the document, so a scroll doesn't drag them. */
const centre = { x: 0, y: 0, unit: 0 };
let clock = 0;
let fade = 0;
let wasHero = false;

function drawLines(dt: number) {
  const isHero = !!hero && hero.getBoundingClientRect().bottom > height * 0.15;
  const section = sections.findLast((s) => s.getBoundingClientRect().top < height * 0.5) ?? sections[0]!;

  const target = (isHero && drawVideo()) || MOODS[section.dataset.mood!]!;
  const far = Math.max(...colour.map((c, i) => Math.abs(c - target[i]!)));
  const ease = reduced || (isHero && far < 12) ? 1 : 1 - Math.exp(-dt * 5);
  colour.forEach((c, i) => (colour[i] = mix(c, target[i]!, ease)));
  const css = `rgb(${colour.map(Math.round).join(" ")})`;
  if (root.style.getPropertyValue("--bg") !== css) {
    root.style.setProperty("--bg", css);
    themeColor.content = css;
  }

  if (isHero !== wasHero) fade = 0;
  wasHero = isHero;
  fade = Math.min(1, fade + dt * 1.5);
  clock = isHero ? video.currentTime : clock + (reduced ? 0 : dt);

  const anchor = isHero ? video : (section.querySelector("[data-rings]") ?? section);
  const box = anchor.getBoundingClientRect();
  const to = { x: box.left + box.width / 2, y: box.top + box.height / 2 + scrollY, unit: isHero ? box.width / 1920 : Math.max(0.6, width / 1920) };
  const follow = isHero || reduced || !centre.unit ? 1 : 1 - Math.exp(-dt * 4);
  for (const k of ["x", "y", "unit"] as const) centre[k] = mix(centre[k], to[k], follow);
  pointer.push = mix(pointer.push, isHero || reduced ? 0 : 1, 1 - Math.exp(-dt * 3));

  const next = [clock, centre.x, centre.y - scrollY, centre.unit, pointer.x, pointer.y, pointer.push, fade].map((v) => v.toFixed(2)).join() + css;
  if (next === drawn) return;
  drawn = next;

  ctx.clearRect(0, 0, width, height);
  ctx.lineWidth = Math.max(1, 1.5 * centre.unit);
  const line = colour.map((c) => Math.min(255, Math.round(c * 4.4))).join(" ");
  const light = ctx.createRadialGradient(pointer.x, pointer.y, 0, pointer.x, pointer.y, 320);
  light.addColorStop(0, `rgb(${line} / 0.75)`);
  light.addColorStop(1, `rgb(${line} / 0)`);
  for (let n = 0; n < RINGS; n++) {
    const p = (n + clock * 0.16) % RINGS;
    const scale = (0.35 + p * 0.36) * centre.unit;
    const opacity = Math.min(1, p) * (1 - p / RINGS) ** 0.6 * fade;
    ctx.beginPath();
    for (const [ox, oy] of outline) {
      let x = centre.x + ox * scale;
      let y = centre.y - scrollY + oy * scale;
      const dx = x - pointer.x;
      const dy = y - pointer.y;
      const d = Math.hypot(dx, dy);
      if (d < 320 && d > 0) {
        const push = ((1 - (d / 320) ** 2) ** 2 * 26 * pointer.push) / Math.max(d, 60);
        x += dx * push;
        y += dy * push;
      }
      ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.strokeStyle = `rgb(${line} / ${0.27 * opacity})`;
    ctx.stroke();
    ctx.globalAlpha = opacity;
    ctx.strokeStyle = light;
    ctx.stroke();
    ctx.globalAlpha = 1;
  }
}

let last = performance.now();
function frame(now: number) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  header.toggleAttribute("data-top", scrollY < 8);
  drawLines(dt);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);