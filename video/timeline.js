// What the launch video shows at each second. Loaded by index.html. 100 BPM: a beat is 0.6 s, a bar 2.4 s.
const BAR = 2.4;
/**
 * The scenes in order: name, length in bars, and how the music plays (the kinds are in soundtrack.py). To move a scene
 * or change its length, change it here: everything in it is timed from T.<name>, its start in seconds.
 */
const SCENES = [
  ["files", 3, "hush"],
  ["logo", 2, "lift"],
  ["humans", 1, "title"],
  ["list", 2, "groove"],
  ["search", 2, "groove"],
  ["firefox", 3, "lead"],
  ["bookmarks", 3, "lead"],
  ["import", 2, "groove"],
  ["export", 2, "groove"],
  ["agents", 1, "title"],
  ["connect", 3, "build"],
  ["vault", 2, "soft"],
  ["move", 2, "groove"],
  ["hook", 3, "tense"],
  ["ask", 4, "build"],
  ["count", 2, "groove"],
  ["remember", 3, "lead"],
  ["activity", 2, "lead"],
  ["end", 4, "end"],
];
const T = {};
let bars = 0;
for (const [name, n] of SCENES) {
  T[name] = bars * BAR;
  bars += n;
}
const END = bars * BAR;
/** Shown on the last screen. Change it if the download lives somewhere else. */
const URL_TEXT = "github.com/rehanvdm/mintkeep";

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

/** Sounds for soundtrack.py: what, when. */
const SOUNDS = [];
const sound = (type, t) => SOUNDS.push({ type, t });

// --- Text: each caption from a to b (seconds in its scene), word by word. ---
const CAPTIONS = [
  ["files", 0.3, 3.5, "Your AWS secrets sit in plain text files."],
  ["files", 3.6, 6.9, "Your coding agent can read them."],
  ["list", 0.2, 4.7, "All your AWS accounts in one list."],
  ["search", 0.1, 2.9, "Press ⌘K and type what you want."],
  ["search", 3.0, 6.5, "MintKeep signs you in and opens it."],
  ["firefox", 1.8, 7.1, "Open a second account in the same window.", "Each profile has its own Firefox container."],
  ["bookmarks", 0.1, 3.4, "Copy a console link. Save it as a bookmark."],
  ["bookmarks", 3.5, 7.1, "Your bookmarks are one click away."],
  ["import", 0.1, 4.7, "Import from aws-vault, Granted and Leapp."],
  ["export", 0.1, 4.7, "Export plain AWS files if you need them."],
  ["connect", 0.1, 4.2, "Connect your agent with MCP, a skill or AGENTS.md."],
  ["connect", 4.3, 7.1, "Paste one prompt. Your agent sets itself up."],
  ["vault", 0.1, 4.8, "Every secret moves into one vault.", "Long-lived secrets are encrypted. Short-lived ones stay in memory."],
  ["move", 0.1, 4.7, "By default, nothing stays on disk in plain text."],
  ["hook", 0.1, 4.1, "A hook keeps agents out of your AWS files."],
  ["hook", 4.2, 7.1, "So your agent has to ask you."],
  ["ask", 0.1, 5.9, "You see the reason and each permission."],
  ["ask", 6.0, 9.5, "You choose how long."],
  ["count", 0.1, 2.9, "Agents get short-lived credentials."],
  ["count", 3.0, 4.7, "Then the access ends."],
  ["remember", 0.1, 3.3, "Remember the permissions you trust."],
  ["remember", 3.4, 7.1, "Next time, that agent gets them with no prompt.", "You can forget them at any time."],
  ["activity", 0.1, 4.8, "The activity log shows each request and block."],
];
const TITLES = [
  ["humans", 0, 2.4, "Made for humans."],
  ["agents", 0, 2.4, "Ready for agents."],
];
const texts = [];
for (const [list, cls] of [[CAPTIONS, "caption"], [TITLES, "big"]]) {
  for (const [scene, from, to, text, sub] of list) {
    const el = document.createElement("div");
    el.className = `abs ${cls}`;
    el.innerHTML = text.split(" ").map((w) => `<span class="word">${w} </span>`).join("") + (sub ? `<small>${sub}</small>` : "");
    $("texts").append(el);
    texts.push({ a: T[scene] + from, b: T[scene] + to, top: scene === "files" ? 170 : sub && scene !== "vault" ? 36 : 0, el, words: [...el.querySelectorAll(".word")], small: el.querySelector("small") });
  }
}
function drawTexts(t) {
  for (const { a, b, top, el, words, small } of texts) {
    show(el, t < a || t > b ? 0 : 1 - inOut(prog(t, b - 0.25, 0.25)));
    words.forEach((w, i) => {
      const p = out(prog(t, a + i * 0.055, 0.45));
      w.style.opacity = p;
      w.style.transform = `translateY(${(1 - p) * 0.35}em)`;
    });
    if (top) el.style.top = `${top}px`;
    if (small) small.style.opacity = out(prog(t, a + 1, 0.5));
  }
}

// --- The plain-text files (opening, and again when they move into the vault). ---
const DOTS = "•".repeat(14);
const FILES = [
  ["Access keys", "~/.aws/credentials", `aws_access_key_id\n  ${DOTS}\naws_secret_access_key\n  ${DOTS}${DOTS}`],
  ["SSO tokens", "~/.aws/sso/cache", `"accessToken":\n  ${DOTS}${DOTS}\n"refreshToken":\n  ${DOTS}${DOTS}`],
  ["Session credentials", "~/.aws/cli/cache", `"SecretAccessKey":\n  ${DOTS}${DOTS}\n"SessionToken":\n  ${DOTS}${DOTS}`],
].map(([title, path, body], i) => {
  const el = document.createElement("div");
  el.className = "abs card";
  el.innerHTML = `<h3>${title}</h3><p class="mono">${path}</p><pre class="mono">${body}</pre><b>Read</b>`;
  $("cards").append(el);
  sound("pop", 0.6 + i * 0.6);
  sound("bad", 4.2 + i * 0.6);
  sound("into", T.vault + 1.6 + i * 0.6);
  return el;
});
sound("whoosh", 6.75);
function drawFiles(t) {
  FILES.forEach((el, i) => {
    const home = 170 + i * 540;
    let x = home;
    let y = 420;
    let s;
    let o;
    let r = 0;
    if (t < 8) {
      o = out(prog(t, 0.6 + i * 0.6, 0.4));
      s = mix(0.94, 1, spring(prog(t, 0.6 + i * 0.6, 0.8)));
      const bad = prog(t, 4.2 + i * 0.6, 0.2);
      el.style.borderColor = bad > 0 ? `rgb(239 68 68 / ${0.2 + 0.7 * bad})` : "#333";
      el.lastChild.style.opacity = bad;
      const gone = inOut(prog(t, 6.7, 0.5));
      x = mix(x, 710, gone);
      s *= 1 - gone * 0.8;
      o *= 1 - prog(t, 6.95, 0.25);
    } else {
      el.style.borderColor = "#333";
      el.lastChild.style.opacity = 0;
      const p = inOut(prog(t, T.vault + 1.3 + i * 0.6, 0.45));
      o = t < T.vault ? 0 : out(prog(t, T.vault + 0.1 + i * 0.1, 0.4)) * (1 - prog(p, 0.8, 0.2));
      y = mix(310, 620, p * p);
      x = mix(x, 710, p);
      s = 0.86 * (1 - p * 0.85);
      r = [-8, 0, 8][i] * p;
    }
    show(el, o);
    el.style.transform = `translate(${x}px, ${y}px) scale(${s}) rotate(${r}deg)`;
  });
}

// --- The shield: the logo, the vault, the last screen. ---
sound("logo", T.logo);
sound("logo", T.end);
function drawShield(t) {
  let cx = 960;
  let cy = 420;
  let size = 340;
  let o = 0;
  let halo = 0;
  if (t < T.humans) {
    o = span(t, T.logo, T.humans, 0.15);
    size *= spring(prog(t, T.logo, 1.1));
    halo = prog(t, T.logo, 1);
  } else if (t < T.move + 0.2) {
    const v = t - T.vault;
    const grow = inOut(prog(v, 3.2, 0.9));
    cy = mix(800, 660, grow);
    size = mix(300, 440, grow);
    o = span(v, 0.2, 4.8, 0.3);
    for (let i = 0; i < 3; i++) {
      const p = prog(v, 1.7 + i * 0.6, 0.5);
      if (p > 0 && p < 1) {
        halo = p;
        size *= 1 + 0.12 * Math.sin(p * Math.PI) * (1 - p);
      }
    }
  } else if (t >= T.end) {
    o = out(prog(t, T.end, 0.15));
    size *= spring(prog(t, T.end, 1.1));
    halo = prog(t, T.end, 1);
  }
  const s = $("shield");
  show(s, o);
  s.style.transform = `translate(${cx - size / 2}px, ${cy - size / 2}px) scale(${size / 512})`;
  const h = $("halo");
  const d = mix(size, size + 420, out(halo));
  show(h, o && halo > 0 && halo < 1 ? (1 - halo) * 0.5 : 0);
  Object.assign(h.style, { left: `${cx - d / 2}px`, top: `${cy - d / 2}px`, width: `${d}px`, height: `${d}px` });

  const brand = (a, b) => {
    const n = out(prog(t, a, 0.6));
    show($("name"), n * (1 - inOut(prog(t, b - 0.3, 0.3))));
    $("name").style.transform = `translateY(${(1 - n) * 40}px)`;
  };
  if (t < T.list) brand(T.logo + 0.4, T.humans);
  else brand(T.end + 0.4, END + 9);
  const tag = $("tag");
  tag.textContent = t < T.list ? "AWS access for you and your agents" : "Made for humans. Ready for agents.";
  show(tag, t < T.list ? span(t, T.logo + 1.2, T.humans) : out(prog(t, T.end + 1.2, 0.6)));
  $("url").innerHTML = `<span style="color:#f5f5f5;font-weight:600">${URL_TEXT}</span><br>macOS, Windows and Linux`;
  show($("url"), out(prog(t, T.end + 2.4, 0.6)));
}

/** When each minute of the agents' ten passes, every one faster than the one before. */
const TICKS = Array.from({ length: 10 }, (_, i) => T.count + 0.6 + (2.4 * (1 - 0.8 ** i)) / (1 - 0.8 ** 9));

// --- The background: the shield's outline again and again, growing slowly. Grey, then red while secrets lie around and
// when a read is blocked; MintKeep is green. ---
const OUTLINE = "M0 -254 C74 -196 146 -172 214 -164 Q228 -160 228 -146 C236 44 184 174 0 250 C-184 174 -236 44 -228 -146 Q-228 -160 -214 -164 C-146 -172 -74 -196 0 -254Z";
const RINGS = 14;
$("lines").innerHTML = `<path d="${OUTLINE}" vector-effect="non-scaling-stroke"/>`.repeat(RINGS);
// Each mood: the background, the lines.
const GREY = [[24, 24, 26], [150, 150, 155]];
const RED = [[52, 14, 16], [239, 90, 90]];
const GREEN = [[10, 46, 28], [70, 200, 120]];
const MOODS = [[0, GREY], [4, GREY], [4.8, RED], [7, RED], [7.4, GREEN], [T.hook + 1.75, GREEN], [T.hook + 1.85, RED], [T.hook + 4, RED], [T.hook + 4.3, GREEN], [END + 9, GREEN]];
function drawLines(t) {
  const i = MOODS.findLastIndex((m) => m[0] <= t);
  const [a, from] = MOODS[i];
  const [b, to] = MOODS[i + 1];
  const [back, line] = from.map((rgb, j) => `rgb(${rgb.map((c, k) => Math.round(mix(c, to[j][k], prog(t, a, b - a))))})`);
  document.documentElement.style.setProperty("--bg", back);
  [...$("lines").children].forEach((path, n) => {
    const p = (n + t * 0.16) % RINGS;
    path.setAttribute("transform", `translate(960 540) scale(${0.35 + p * 0.36})`);
    path.setAttribute("stroke", line);
    path.setAttribute("stroke-opacity", 0.27 * Math.min(1, p) * (1 - p / RINGS) ** 0.6);
  });
}

// --- Under the section titles: what comes next. And large, while the agents' access runs out. ---
const ICONS = {
  human: '<circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0 1 16 0" />',
  agent: '<path d="M12 8V4H8" /><rect width="16" height="12" x="4" y="8" rx="2" /><path d="M2 14h2M20 14h2M15 13v2M9 13v2" />',
};
let BOXES = {};
let BADGES = []; // what the app's badge says after each minute: how many agents, the longest time left
sound("whoosh", T.humans - 0.25);
sound("whoosh", T.agents - 0.25);
function drawChip(t) {
  const counting = t > T.hook;
  const tick = TICKS.findLastIndex((x) => x <= t);
  const ended = tick === TICKS.length - 1;
  const [n, left] = BADGES[tick] ?? [3, "10m"];
  const chip = $("chip");
  show(chip, counting ? span(t, T.count + 0.1, T.remember - 0.1) : t < T.list ? span(t, T.humans + 0.5, T.list) : span(t, T.agents + 0.5, T.connect));
  chip.style.top = counting ? "910px" : "676px";
  chip.querySelector("svg").innerHTML = t < T.list ? ICONS.human : ICONS.agent;
  const [bg, fg] = counting && ended ? ["#2e2e2e", "#c4c4c4"] : counting && tick >= 7 ? ["#3d2a0a", "#fcd34d"] : ["#0d3527", "#6ee7b7"];
  Object.assign(chip.firstChild.style, { background: bg, color: fg, boxShadow: counting ? "0 14px 34px rgb(0 0 0 / 0.6)" : "none" });
  $("chiptext").textContent = !counting
    ? t < T.list ? "Search, Firefox containers and bookmarks" : "Claude Code, Codex, Cursor, Gemini CLI"
    : ended ? "No agent has access" : `${n} ${n === 1 ? "agent" : "agents"} · ${left.replace("m", " min")} left`;
}

// --- The browser: two accounts, two tabs, one window. ---
const CONSOLE = "us-east-1.console.aws.amazon.com/console/home?region=us-east-1";
const TABS = [
  { page: "production", profile: "prod-admin", colour: "#ff4f5e", user: "AdministratorAccess/jane @ 1111-1111-1111" },
  { page: "data-platform", profile: "data-engineer", colour: "#37adff", user: "DataEngineer/jane @ 9999-9999-9999" },
].map((tab) => {
  const el = document.createElement("div");
  el.className = "tab";
  el.textContent = "Console Home | AWS";
  el.style.setProperty("--c", tab.colour);
  $("tabs").append(el);
  const page = document.createElement("div");
  page.className = "page";
  page.style.backgroundImage = `url(console/${tab.page}.webp)`;
  page.innerHTML = `<span>${tab.user} ▾</span>`;
  $("fox").append(page);
  return { ...tab, el, page };
});
/** The window shows twice: with one account, then with both. */
const FOX = [[T.firefox - 1, T.firefox + 1.8], [T.firefox + 3.1, T.firefox + 7.1]];
const FIRST_TAB = T.firefox + 5.2; // the click back to the first account
function drawFirefox(t) {
  const w = FOX.find(([a, b]) => t >= a && t < b);
  show($("fox"), w ? span(t, w[0], w[1], 0.3, 0.25) : 0);
  if (!w) return;
  $("fox").style.transform = `translateY(${(1 - out(prog(t, w[0], 0.6))) * 160 + inOut(prog(t, w[1] - 0.3, 0.3)) * 80}px)`;
  const both = w === FOX[1];
  const on = both && t < FIRST_TAB ? 1 : 0;
  TABS.forEach((tab, i) => {
    show(tab.el, i === 0 || both ? 1 : 0);
    tab.el.classList.toggle("on", i === on);
    show(tab.page, i === on ? 1 : 0);
  });
  const [url, name] = $("url-bar").querySelectorAll("span, b");
  url.textContent = CONSOLE;
  name.textContent = TABS[on].profile;
  name.style.setProperty("--c", TABS[on].colour);
}

// --- The app's window: which screenshot, where the camera looks, where the cursor goes. ---
const VIEWS = []; // { t, img, fade }
const CAM = []; // { t, d, x, y, z }: from t, in d seconds, centre on x,y zoomed z
const CURSOR = []; // { t, d, x, y }
const CLICKS = [];
const WINDOW = [[T.list, T.agents], [T.connect, T.vault], [T.move, T.hook], [T.ask, T.end]];
const KEYS = [[T.search + 0.2, T.search + 0.95, ["⌘", "K"]], [T.search + 2.75, T.search + 3.5, ["⏎"]], [T.bookmarks + 0.1, T.bookmarks + 0.95, ["⌘", "C"]], [T.move + 3.35, T.move + 4.05, ["⏎"]]];
/** The frame around one way to connect: scene second, box. */
const MARKS = [[0.8, "setup-mcp"], [1.7, "setup-skill"], [2.5, "setup-md"], [3.3, null]];

function setup(B) {
  BOXES = B;
  BADGES = B.badges;
  const mid = (name) => [B[name].x + B[name].w / 2, B[name].y + B[name].h / 2];
  // Times below are seconds in the scene that scene() started.
  let s = 0;
  const scene = (name) => (s = T[name]);
  const say = (type, t) => sound(type, s + t);
  const view = (t, img, fade = 0.2) => VIEWS.push({ t: s + t, img, fade });
  const cam = (t, [x, y], z, d = 0.9) => CAM.push({ t: s + t, d, x, y, z });
  const move = (t, to, d = 0.6) => {
    const [x, y] = typeof to === "string" ? mid(to) : to;
    CURSOR.push({ t: s + t, d, x, y: y + 4 });
  };
  const click = (t) => {
    CLICKS.push(s + t);
    say("click", t);
  };
  /** The mouse goes to a thing, over it, and clicks at t. The boxes and the shots have the same names. */
  const press = (t, name, d = 0.6) => {
    move(t - 0.35 - d, name, d);
    view(t - 0.4, `${name}-hover`, 0.1);
    click(t);
  };
  /** A point on the 1920x1080 picture, in the app's own pixels (with the camera at its start). */
  const onPicture = (x, y) => [(x - 345) / W, (y - 242) / W];
  const all = [520, 345];
  const pad = (n) => String(n).padStart(2, "0");

  scene("list");
  view(0, "list");
  cam(0, all, 1, 0.01);
  cam(1, [430, 250], 1.3, 3.6);

  scene("search");
  cam(0, all, 1.02, 0.6);
  say("key", 0.3);
  view(0.5, "k00");
  cam(0.6, [520, 200], 1.5, 0.7);
  for (let i = 1; i <= 10; i++) {
    view(0.95 + i * 0.12, `k${pad(i)}`, 0);
    say("key", 0.95 + i * 0.12);
  }
  say("enter", 3);
  view(3, "k-opened", 0.25);
  cam(3.1, all, 1, 0.6);

  scene("firefox");
  say("whoosh", -1);
  move(0, [980, 560], 0.01);
  press(2.8, "second");
  view(2.9, "second-opened", 0.15);
  say("whoosh", 3.1);
  move(4.0, onPicture(640, 266), 0.9);
  click(5.2);
  move(5.8, onPicture(900, 700), 0.9);

  scene("bookmarks");
  view(-0.3, "bm-start", 0);
  say("key", 0.25);
  view(0.8, "clip");
  say("notify", 0.8);
  cam(0.8, [560, 130], 1.1, 0.7);
  move(0, [640, 520], 0.01);
  move(1.0, "clip-save");
  view(1.55, "clip-hover", 0.1);
  click(1.95);
  view(2.05, "bm-dialog");
  cam(2.05, [520, 360], 1.2, 0.6);
  move(2.3, "bm-save");
  view(2.85, "bm-dialog-hover", 0.1);
  click(3.2);
  view(3.3, "bm-saved");
  cam(3.4, [565, 270], 1.1, 0.9);
  move(3.5, "fox", 0.7);
  view(4.1, "bm-row-hover", 0.1);
  click(4.5);
  view(4.6, "bm-menu", 0.15);
  move(4.8, "bm-item", 0.5);
  view(5.2, "bm-menu-hover", 0.1);
  click(6.6);
  say("ok", 6.7);

  scene("import");
  view(0, "im-list", 0.3);
  cam(0, [520, 170], 1.2, 0.9);
  move(0, [760, 420], 0.4);
  press(1.5, "im-open");
  view(1.6, "im-dialog");
  cam(1.6, [520, 360], 1.35, 0.7);
  press(3.0, "im-submit");
  view(3.1, "im-done", 0.25);
  say("ok", 3.1);
  cam(3.1, all, 1, 0.7);

  scene("export");
  view(0, "ex-settings", 0.3);
  cam(0, [606, 330], 1.3, 0.8);
  press(1.4, "ex-open", 0.8);
  view(1.5, "ex-dialog");
  cam(1.5, [520, 345], 1.45, 0.7);
  press(3.0, "ex-confirm");
  view(3.1, "ex-done", 0.25);
  say("ok", 3.1);

  scene("connect");
  view(0, "setup", 0);
  cam(-0.1, all, 1, 0.01);
  cam(0.3, [610, 290], 1.45, 1);
  for (const [t, name] of MARKS) if (name) say("mark", t);
  move(0, [760, 600], 0.01);
  press(4.1, "setup-copy");
  view(4.2, "setup-copied");
  say("whoosh", 4.5);
  say("key", 4.7);
  say("pop", 5);
  say("key", 5.5);
  say("ok", 5.8);

  scene("move");
  view(0, "mv-list", 0);
  cam(-0.1, all, 1, 0.01);
  move(-0.2, [640, 560], 0.01);
  cam(0.1, [565, 230], 1.1, 0.7);
  move(0.2, "mv-button");
  view(0.75, "mv-hover", 0.1);
  click(1.05);
  view(1.15, "mv-dialog");
  cam(1.15, all, 1, 0.6);
  move(1.4, "mv-move");
  view(1.95, "mv-dialog-hover", 0.1);
  click(2.3);
  view(2.4, "mv-unlock");
  cam(2.4, mid("mv-unlock"), 1.5, 0.6);
  for (let i = 1; i <= 12; i++) {
    view(2.6 + i * 0.065, `mv-pw${pad(i)}`, 0);
    if (i % 2) say("key", 2.6 + i * 0.065);
  }
  say("enter", 3.55);
  view(3.6, "mv-done", 0.25);
  say("ok", 3.7);
  cam(3.6, [565, 460], 1.1, 0.7);

  scene("hook");
  say("whoosh", -0.1);
  say("type", 0.4);
  say("key", 1.2);
  say("blocked", 1.8);
  say("key", 4.2);

  scene("ask");
  view(0, "ag-list", 0);
  cam(-0.1, all, 1, 0.01);
  move(-0.6, [760, 600], 0.01);
  view(0.6, "ask", 0.25);
  say("notify", 0.6);
  cam(1.3, [520, 290], 1.62, 1);
  cam(3.6, [520, 400], 1.62, 1.6);
  cam(5.9, [520, 520], 1.6, 0.8);
  move(6.4, "ask-allow", 0.9);
  view(7.2, "ask-hover", 0.1);
  click(7.8);
  view(7.9, "grant-10", 0.25);
  say("ok", 7.9);
  cam(8.0, [515, 260], 1.2, 0.9);

  scene("count");
  TICKS.slice(0, -1).forEach((t, i) => {
    VIEWS.push({ t, img: `grant-${pad(9 - i)}`, fade: 0 });
    sound("tick", t);
  });
  VIEWS.push({ t: TICKS.at(-1), img: "grant-00", fade: 0.3 });
  sound("end", TICKS.at(-1));

  scene("remember");
  view(0, "re-ask", 0.25);
  say("notify", 0);
  cam(0, [520, 420], 1.55, 0.8);
  move(-0.3, [700, 620], 0.01);
  move(0.4, "re-box", 0.7);
  view(1.05, "re-box-hover", 0.1);
  click(1.5);
  view(1.55, "re-ticked", 0.1);
  press(2.9, "re-allow");
  view(3.1, "re-list", 0.3);
  say("ok", 3.1);
  cam(3.1, all, 1, 0.01);
  cam(3.5, [610, 520], 1.4, 1);

  scene("activity");
  view(0, "activity", 0.3);
  cam(0, [606, 235], 1.4, 0.01);
  cam(2.2, [606, 400], 1.4, 1.6);

  for (const name of new Set(VIEWS.map((v) => v.img))) {
    const img = new Image();
    img.src = `.out/app/${name}.png`;
    img.style.display = "none";
    img.id = `img-${name}`;
    $("cam").append(img);
  }
  for (const [a] of WINDOW) sound("whoosh", a - 0.2);
  return { end: END, scenes: SCENES, sounds: SOUNDS };
}

const CURSOR_ON = [
  [T.firefox + 1.6, T.firefox + 6.9],
  [T.bookmarks + 1, T.bookmarks + 7.1],
  [T.import + 0.2, T.import + 3.4],
  [T.export + 0.1, T.export + 3.4],
  [T.connect + 3.1, T.connect + 4.5],
  [T.move + 0.1, T.move + 2.4],
  [T.ask + 6.2, T.ask + 8.3],
  [T.remember + 0.3, T.remember + 3.2],
];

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

const W = 1230 / 1040;
async function drawApp(t) {
  const app = $("app");
  const w = WINDOW.find(([a, b]) => t >= a && t < b);
  show(app, w ? span(t, w[0], w[1], 0.5, 0.25) : 0);
  if (w) {
    const p = out(prog(t, w[0], 0.8));
    const q = inOut(prog(t, w[1] - 0.3, 0.3));
    app.style.transform = `translateY(${(1 - p) * 120 - q * 30}px) scale(${mix(0.97, 1, p)})`;
  }
  const i = VIEWS.findLastIndex((v) => v.t <= t);
  const cur = VIEWS[i];
  const f = cur && cur.fade ? prog(t, cur.t, cur.fade) : 1;
  const used = w && cur ? [[cur.img, f], ...(f < 1 && i > 0 ? [[VIEWS[i - 1].img, 1]] : [])] : [];
  for (const img of $("cam").querySelectorAll("img")) if (!used.some(([n]) => img.id === `img-${n}`)) img.style.display = "none";
  for (const [n, o] of used) {
    const img = $(`img-${n}`);
    await img.decode();
    Object.assign(img.style, { display: "block", opacity: o, zIndex: n === cur.img ? 2 : 1 });
  }
  const c = at(CAM, t, ["x", "y", "z"]) ?? { x: 520, y: 345, z: 1 };
  const z = c.z * W;
  const tx = Math.min(0, Math.max(1230 - 1040 * z, 615 - c.x * z));
  const ty = Math.min(0, Math.max(816 - 690 * z, 408 - c.y * z));
  $("cam").style.transform = `translate(${tx}px, ${ty}px) scale(${z})`;

  const s = t - T.connect;
  const step = MARKS.findLastIndex((m) => m[0] <= s);
  const box = MARKS[step]?.[1] && BOXES[MARKS[step][1]];
  show($("mark"), box ? 1 : 0);
  if (box) {
    const from = BOXES[MARKS[step - 1]?.[1]] ?? box;
    const p = out(prog(s, MARKS[step][0], 0.35));
    Object.assign($("mark").style, { left: `${box.x + 4}px`, width: `${box.w - 8}px`, top: `${mix(from.y, box.y, p) + 4}px`, height: `${mix(from.h, box.h, p) - 8}px` });
  }

  const on = CURSOR_ON.find(([a, b]) => t >= a && t < b);
  const m = on && at(CURSOR, t, ["x", "y"]);
  const o = on ? span(t, on[0], on[1], 0.2, 0.2) : 0;
  show($("cursor"), o);
  show($("ring"), 0);
  if (!m) return;
  const x = 345 + tx + m.x * z;
  const y = 204 + 38 + ty + m.y * z;
  const hit = CLICKS.find((k) => t >= k - 0.1 && t < k + 0.45);
  const press = hit === undefined ? 0 : Math.sin(Math.PI * prog(t, hit - 0.1, 0.25));
  $("cursor").style.transform = `translate(${x - 7}px, ${y - 4}px) scale(${1.35 - press * 0.22})`;
  if (hit !== undefined && t >= hit) {
    const p = prog(t, hit, 0.45);
    show($("ring"), (1 - p) * 0.35 * o);
    $("ring").style.transform = `translate(${x}px, ${y}px) scale(${0.3 + out(p) * 0.9})`;
  }
}

function drawKeys(t) {
  const k = KEYS.find(([a, b]) => t >= a && t < b);
  show($("keys"), k ? span(t, k[0], k[1], 0.15, 0.2) : 0);
  if (k) {
    $("keys").innerHTML = k[2].map((x) => `<kbd>${x}</kbd>`).join("");
    $("keys").style.transform = `translateY(${(1 - spring(prog(t, k[0], 0.5))) * 24}px)`;
  }
}

/** A terminal window from a to b; its lines come in at their own times. */
function drawTerminal(t, id, a, b, lines, jolt = 0) {
  const el = $(id);
  show(el, span(t, a, b, 0.4));
  el.style.transform = `translate(${jolt}px, ${(1 - out(prog(t, a, 0.8))) * 120}px)`;
  for (const [line, at] of lines) show($(line), out(prog(t, a + at, 0.25)));
}

function drawTerminals(t) {
  drawTerminal(t, "term2", T.connect + 4.5, T.vault, [["c0", 0.2], ["c1", 0.5], ["c2", 1], ["c3", 1.3]]);
  const hit = T.hook + 1.8;
  const jolt = t >= hit && t < hit + 0.45 ? Math.sin((t - hit) * 70) * 9 * (1 - prog(t, hit, 0.45)) : 0;
  drawTerminal(t, "term", T.hook, T.ask, [["l0", 0.4], ["l1", 1.2], ["blocked", 1.8], ["l2", 4.2], ["l3", 5]], jolt);
  $("d1").style.color = t >= hit ? "#dc2626" : "#999";
}

async function seek(t) {
  drawLines(t);
  drawTexts(t);
  drawFiles(t);
  drawShield(t);
  drawChip(t);
  drawFirefox(t);
  drawKeys(t);
  drawTerminals(t);
  show($("white"), Math.max(1 - prog(t, 0, 0.3), prog(t, END - 1, 0.9)));
  await drawApp(t);
}

Object.assign(window, { END, setup, seek });
