// Shared by the launch video (timeline.js) and the social clips (social.js): easing, the background, the cursor.
/* eslint-disable @typescript-eslint/no-unused-vars -- the pages load this as a plain script before theirs */
const $ = (id) => document.getElementById(id);
const clamp = (x) => Math.min(1, Math.max(0, x));
const prog = (t, a, d) => clamp((t - a) / d);
const inOut = (x) => (x < 0.5 ? 4 * x ** 3 : 1 - (-2 * x + 2) ** 3 / 2);
const out = (x) => 1 - (1 - x) ** 4;
/** Overshoots a little, then settles at 1. */
const spring = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : 1 - Math.exp(-7 * x) * Math.cos(9 * x) * (1 - x));
const mix = (a, b, x) => a + (b - a) * x;
const span = (t, a, b, inD = 0.4, outD = 0.3) => out(prog(t, a, inD)) * (1 - inOut(prog(t, b - outD, outD)));
const show = (el, o) => {
  el.style.opacity = o;
  el.style.visibility = o > 0.001 ? "visible" : "hidden";
};

/** The value of keyframes {t, d, …} at t: each one eases from wherever the one before got to. */
function at(keys, t, fields) {
  let v = null;
  for (const k of keys) {
    if (k.t > t) break;
    const p = inOut(prog(t, k.t, k.d));
    const from = v ?? k;
    v = Object.fromEntries(fields.map((f) => [f, mix(from[f], k[f], p)]));
  }
  return v;
}

// The background: the shield's outline again and again.
const OUTLINE = "M0 -254 C74 -196 146 -172 214 -164 Q228 -160 228 -146 C236 44 184 174 0 250 C-184 174 -236 44 -228 -146 Q-228 -160 -214 -164 C-146 -172 -74 -196 0 -254Z";
const RINGS = 14;
$("lines").innerHTML = `<path d="${OUTLINE}" vector-effect="non-scaling-stroke"/>`.repeat(RINGS);
// Each mood: the background, the lines.
const GREY = [[24, 24, 26], [150, 150, 155]];
const RED = [[52, 14, 16], [239, 90, 90]];
const GREEN = [[10, 46, 28], [70, 200, 120]];
/** The background at t. Each mood is [second, colours], and x,y is the middle of the picture. */
function drawLines(t, moods, x, y) {
  const i = moods.findLastIndex((m) => m[0] <= t);
  const [a, from] = moods[i];
  const [b, to] = moods[i + 1] ?? moods[i];
  const [back, line] = from.map((rgb, j) => `rgb(${rgb.map((c, k) => Math.round(mix(c, to[j][k], prog(t, a, b - a || 1))))})`);
  document.documentElement.style.setProperty("--bg", back);
  [...$("lines").children].forEach((path, n) => {
    const p = (n + t * 0.16) % RINGS;
    path.setAttribute("transform", `translate(${x} ${y}) scale(${0.35 + p * 0.36})`);
    path.setAttribute("stroke", line);
    path.setAttribute("stroke-opacity", 0.27 * Math.min(1, p) * (1 - p / RINGS) ** 0.6);
  });
}

/** The cursor at x,y, as opaque as o. It dips on each click, with a ring around it. */
function drawCursor(t, x, y, o, clicks) {
  const hit = clicks.find((k) => t >= k - 0.1 && t < k + 0.45);
  const press = hit === undefined ? 0 : Math.sin(Math.PI * prog(t, hit - 0.1, 0.25));
  $("cursor").style.transform = `translate(${x - 7}px, ${y - 4}px) scale(${1.35 - press * 0.22})`;
  if (hit !== undefined && t >= hit) {
    const p = prog(t, hit, 0.45);
    show($("ring"), (1 - p) * 0.35 * o);
    $("ring").style.transform = `translate(${x}px, ${y}px) scale(${0.3 + out(p) * 0.9})`;
  }
}
