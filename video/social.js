// What each social clip shows at each second. Loaded by social.html. Same music as the launch video: a bar is 2.4 s.
// The footage is .out/social (a narrow window). The activity log needs the launch video's wide one.
/* global $, prog, inOut, out, spring, mix, span, show, at, GREY, RED, GREEN, drawLines, drawCursor -- from lib.js */
const BAR = 2.4;
const layers = []; // each draws itself at second t
const SOUNDS = [];
const VIEWS = []; // { t, img, fade }
const CAM = []; // { t, d, x, y, z }: from t, in d seconds, centre on x,y zoomed z
const CURSOR = []; // { t, d, x, y }
const CURSOR_ON = [];
const CLICKS = [];
const WINDOW = []; // when the app shows
const FOX = []; // when the browser shows: { a, b, tabs, first: when it goes back to the first tab }
let MOODS = [[0, GREEN]];
let BOXES = {};
const pad = (n) => String(n).padStart(2, "0");

const say = (type, t) => SOUNDS.push({ type, t });
const view = (t, img, fade = 0.2) => VIEWS.push({ t, img, fade: t && fade });
const cam = (t, x, y, z, d = 0.8) => CAM.push({ t, d, x, y, z });
const move = (t, to, d = 0.6) => {
  const b = BOXES[to];
  const [x, y] = b ? [b.x + b.w / 2, b.y + b.h / 2] : to;
  CURSOR.push({ t, d, x, y: y + 4 });
};
const click = (t) => {
  CLICKS.push(t);
  say("click", t);
};
/** The mouse goes to a thing, over it, and clicks at t. The boxes and the shots have the same names. */
const press = (t, name, d = 0.6) => {
  move(t - 0.35 - d, name, d);
  view(t - 0.4, `${name}-hover`, 0.1);
  click(t);
};
const app = (a, b) => {
  WINDOW.push([a, b]);
  if (a) say("whoosh", a - 0.1);
};

function add(cls, html, draw) {
  const el = document.createElement("div");
  el.className = `abs ${cls}`;
  el.innerHTML = html;
  $(cls === "caption" ? "texts" : "stage").append(el);
  layers.push((t) => draw(el, t));
}

/** Word by word. The first one is there from the start: a feed shows the first frame as the picture. */
function caption(a, b, text) {
  add("caption", `<div>${text.split(" ").map((w) => `<span class="word">${w} </span>`).join("")}</div>`, (el, t) => {
    show(el, t < a || t > b ? 0 : 1 - inOut(prog(t, b - 0.2, 0.2)));
    [...el.firstChild.children].forEach((w, i) => {
      const p = a ? out(prog(t, a + i * 0.05, 0.4)) : 1;
      w.style.opacity = p;
      w.style.transform = `translateY(${(1 - p) * 0.35}em)`;
    });
  });
}

/** An agent's terminal, until b. Lines: [when, html]. One that starts with "!" is what the guard says. */
function terminal(b, title, lines) {
  const html = lines.map(([, l]) => (l[0] === "!" ? `<div class="blocked">${l.slice(1)}</div>` : `<div class="line">${l}</div>`)).join("");
  const hit = lines.find(([, l]) => l[0] === "!")?.[0];
  for (const [when, l] of lines) if (when) say(l[0] === "!" ? "blocked" : "key", when);
  add("frame term", `<div class="bar"><i style="background:#ff5f57"></i><i style="background:#febc2e"></i><i style="background:#28c840"></i><span>${title}</span></div><div class="mono body">${html}</div>`, (el, t) => {
    show(el, 1 - inOut(prog(t, b - 0.3, 0.3)));
    const jolt = hit && t >= hit && t < hit + 0.45 ? Math.sin((t - hit) * 70) * 9 * (1 - prog(t, hit, 0.45)) : 0;
    el.style.transform = `translateX(${jolt}px)`;
    [...el.lastChild.children].forEach((line, i) => show(line, lines[i][0] ? out(prog(t, lines[i][0], 0.25)) : 1));
  });
}
const you = (text) => `<span class="dot" style="color:#9a9a9a">&gt;</span><span style="color:#9a9a9a">${text}</span>`;
const does = (tool, what) => `<span class="dot" style="color:#4ade80">●</span><b>${tool}</b>(${what})`;

const SHIELD_Y = 1090;
/** A card at x,y from a to b. With `into`, it then flies into the shield. `each` draws what changes inside. */
function card(cls, x, y, a, b, html, { into = false, each } = {}) {
  if (a) say("pop", a);
  if (into) say("into", b - 0.1);
  add(`card ${cls}`, html, (el, t) => {
    const p = into ? inOut(prog(t, b - 0.45, 0.45)) : 0;
    const gone = into ? prog(p, 0.75, 0.25) : inOut(prog(t, b - 0.25, 0.25));
    show(el, t < a ? 0 : (a ? out(prog(t, a, 0.35)) : 1) * (1 - gone));
    const s = (a ? mix(0.94, 1, spring(prog(t, a, 0.8))) : 1) * (1 - p * 0.85);
    el.style.transform = `translate(${x}px, ${mix(y, SHIELD_Y - el.offsetHeight / 2, p * p)}px) scale(${s})`;
    each?.(el, t);
  });
}
const DOTS = "•".repeat(14);
const plainFile = (b, bad) =>
  card("wide", 140, 420, 0, b, `<h3>Access keys</h3><p class="mono">~/.aws/credentials</p><pre class="mono">aws_access_key_id\n  ${DOTS}\naws_secret_access_key\n  ${DOTS}${DOTS}</pre><b>Plain text</b>`, {
    into: true,
    each: (el, t) => {
      const p = bad ? prog(t, bad, 0.2) : 1;
      el.style.borderColor = p ? `rgb(239 68 68 / ${0.2 + 0.7 * p})` : "#333";
    },
  });

function drawShield(cy, size, o, halo) {
  show($("shield"), o);
  $("shield").style.transform = `translate(${540 - size / 2}px, ${cy - size / 2}px) scale(${size / 512})`;
  const d = mix(size, size + 380, out(halo));
  show($("halo"), o && halo > 0 && halo < 1 ? (1 - halo) * 0.5 : 0);
  Object.assign($("halo").style, { left: `${540 - d / 2}px`, top: `${cy - d / 2}px`, width: `${d}px`, height: `${d}px` });
}
/** The shield under the cards, from a to b. It grows a little when something goes in, at `hit`. */
function shield(a, b, hit) {
  layers.push((t) => {
    if (t < a || t >= b) return;
    const p = prog(t, hit, 0.5);
    drawShield(SHIELD_Y, 300 * (1 + 0.14 * Math.sin(p * Math.PI)), span(t, a, b), p);
  });
}

const icon = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const LOCK = icon('<rect width="18" height="11" x="3" y="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>');
const KEY = icon('<circle cx="7.5" cy="15.5" r="5.5"/><path d="m21 2-9.600 9.600M15.500 7.500l3 3L22 7l-3-3"/>');

// Each clip: its scenes (length in bars, and how the music plays: the kinds are in soundtrack.py), then what happens.
const CLIPS = {
  ask: {
    scenes: [[2, "tense"], [2, "build"], [1, "groove"], [1, "groove"], [2, "end"]],
    play() {
      caption(0, 3.5, "Your coding agent wants into prod.");
      terminal(3.5, "Claude Code", [
        [0, you("Why did the orders deploy fail?")],
        [0, does("Bash", "mintkeep request --profile prod-admin")],
        [1, '<span style="color:#9a9a9a">Waiting for you in MintKeep</span>'],
      ]);
      app(3.4, 14.4);
      view(0, "ag-list");
      cam(0, 320, 300, 1);
      view(4, "ask", 0.25);
      say("notify", 4);
      caption(3.6, 6.4, "You see the reason.");
      cam(4.6, 308, 250, 1.22);
      caption(6.5, 9.4, "And each permission it wants.");
      cam(6.4, 308, 430, 1.22);
      caption(9.5, 11.9, "You choose how long.");
      cam(9.3, 320, 560, 1.12);
      CURSOR_ON.push([9.5, 11.8]);
      move(9.3, [520, 440], 0.01);
      move(9.85, "ask-allow", 0.8);
      view(10.6, "ask-hover", 0.1);
      click(11);
      view(11.1, "grant-10", 0.25);
      say("ok", 11.1);
      cam(11.2, 320, 230, 1);
      caption(12, 14.3, "Then the access ends.");
      // Each minute is faster than the one before.
      for (let i = 0; i < 10; i++) {
        const t = 11.9 + (1.7 * (1 - 0.8 ** i)) / (1 - 0.8 ** 9);
        view(t, `grant-${pad(9 - i)}`, i === 9 ? 0.25 : 0);
        say(i === 9 ? "end" : "tick", t);
      }
    },
  },
  log: {
    scenes: [[2, "tense"], [2, "build"], [2, "lead"], [2, "end"]],
    play() {
      MOODS = [[0, GREY], [1.3, GREY], [1.4, RED], [3.3, RED], [3.6, GREEN]];
      caption(0, 3.5, "What did your agent try today?");
      terminal(3.5, "Codex", [
        [0, you("Clean up old reports")],
        [0, does("shell", "printenv")],
        [1.35, "!MintKeep guard: this would print AWS secrets from the environment."],
      ]);
      app(3.4, 14.4);
      view(0, "grant-00");
      cam(0, 320, 300, 1);
      view(4, "deny-ask", 0.25);
      say("notify", 4);
      caption(3.6, 6.7, "It asks to delete a bucket.");
      cam(4.6, 320, 330, 1.12);
      caption(6.8, 9.3, "You say no.");
      cam(6.7, 320, 420, 1.12);
      CURSOR_ON.push([6.8, 8.7]);
      move(6.6, [420, 420], 0.01);
      press(8.1, "deny", 0.8);
      view(8.7, "activity", 0.3);
      say("whoosh", 8.7);
            caption(9.5, 14.3, "The log shows each request and block.");
      cam(8.71, 320, 0, 1, 0.01);
      cam(11.4, 320, 600, 1, 1.6);
    },
  },
  console: {
    scenes: [[2, "groove"], [2, "lead"], [2, "lead"], [2, "end"]],
    play() {
      app(0, 3.2);
      caption(0, 3.1, "Type an account. Press Enter.");
      view(0, "list");
      cam(0, 320, 300, 1);
      say("key", 0.5);
      view(0.6, "k00");
            for (let i = 1; i <= 10; i++) {
        view(0.9 + i * 0.11, `k${pad(i)}`, 0);
        say("key", 0.9 + i * 0.11);
      }
      say("enter", 2.8);
      caption(3.2, 5, "You're in the AWS console.");
      FOX.push({ a: 3, b: 5.1, tabs: 1 });
      say("whoosh", 3);
      app(4.9, 6.9);
      view(3.5, "k-opened", 0);
      cam(3.5, 320, 220, 1, 0.01);
      caption(5.1, 7.3, "Open a second account.");
      CURSOR_ON.push([5.1, 9.5], [9.7, 14.2]);
      move(5, [420, 420], 0.01);
      press(6.4, "second", 0.7);
      view(6.5, "second-opened", 0.15);
      FOX.push({ a: 6.7, b: 9.7, tabs: 2, first: 8.2 });
      say("whoosh", 6.7);
      caption(7.4, 9.5, "No signing out.");
      move(7.2, [130, 45], 0.8); // the browser's first tab, in the app's pixels
      click(8.2);
      app(9.6, 14.4);
      view(9.4, "bm-saved", 0);
      cam(9.4, 320, 260, 1, 0.01);
      caption(9.7, 14.3, "Bookmark the pages you use most.");
      move(9.5, [420, 420], 0.01);
      move(10, "fox", 0.7);
      view(10.6, "bm-row-hover", 0.1);
      click(11);
      view(11.1, "bm-menu", 0.15);
      cam(11.2, 400, 240, 1.25);
      move(11.5, "bm-item", 0.6);
      view(12, "bm-menu-hover", 0.1);
      click(13);
      say("ok", 13.1);
    },
  },
  security: {
    scenes: [[2, "tense"], [2, "build"], [2, "groove"], [2, "end"]],
    play() {
      MOODS = [[0, RED], [3.6, RED], [4.1, GREEN]];
      caption(0, 2.7, "No credentials app can stop malware.");
      caption(2.8, 4.7, "But it can leave less to steal.");
      plainFile(4.1);
      shield(2.7, 4.8, 4);
      caption(4.9, 6.7, "Your keys sit in an encrypted vault.");
      card("wide", 140, 440, 4.9, 9.5, `<h3>The vault</h3><p class="mono">vault.json</p><pre class="mono" style="color:#6ee7b7">9f3a c17e 04bd 88e1 5c2f a690 7d\n1be4 f05a 3392 c8d7 6e0b 41fa 95</pre>`);
      caption(6.8, 9.5, "It takes both of these to open it.");
      card("half", 50, 870, 6.8, 9.5, `${LOCK}<h3>Your password</h3><p>Never stored</p>`);
      card("half", 550, 870, 7.2, 9.5, `${KEY}<h3>The vault key</h3><p>In your OS vault</p>`);
      caption(9.7, 12.2, "Your tools only get temporary credentials.");
      caption(12.3, 14.3, "Steal those, and they expire.");
      // Hours left at each moment, 12 at the most (SESSION_SECONDS in src/core/sts).
      const hours = (t) => Math.ceil(12 * (1 - prog(t, 10.2, 2.7)));
      card("wide", 140, 520, 9.7, 14.3, `<h3>Session credentials</h3><p>For the AWS CLI and SDKs</p><div class="count"></div>`, {
        each: (el, t) => {
          const left = hours(t);
          const c = el.querySelector(".count");
          c.textContent = left ? `${left} h left` : "Expired";
          c.style.color = left > 3 ? "#6ee7b7" : left ? "#fcd34d" : "#a3a3a3";
        },
      });
      for (let h = 1; h < 12; h++) say("tick", 10.2 + (2.7 * h) / 12);
      say("end", 12.9);
    },
  },
  move: {
    scenes: [[2, "tense"], [2, "groove"], [2, "groove"], [2, "end"]],
    play() {
      MOODS = [[0, GREY], [0.7, GREY], [1.1, RED], [2.8, RED], [3.6, GREEN]];
      caption(0, 2.6, "Are your AWS keys in a plain text file?");
      caption(2.7, 4.7, "Move them into a vault.");
      plainFile(3.7, 0.8);
      say("bad", 0.8);
      shield(2.5, 4.8, 3.6);
      app(4.7, 14.4);
      view(0, "im-list");
      cam(0, 320, 300, 1);
      caption(4.9, 9.4, "Import from aws-vault, Granted or Leapp.");
            CURSOR_ON.push([5.4, 8.5], [9.8, 13.1]);
      move(5.2, [400, 420], 0.01);
      press(6.7, "im-open", 0.8);
      view(6.8, "im-dialog");
      cam(6.8, 320, 350, 1.12);
      press(8.2, "im-submit", 0.7);
      view(8.3, "im-done", 0.25);
      say("ok", 8.3);
      cam(8.3, 320, 600, 1);
      view(9.5, "ex-settings", 0.3);
      caption(9.6, 14.3, "Want to leave? Export plain AWS files.");
      cam(9.7, 420, 450, 1.15);
      move(9.6, [420, 380], 0.01);
      press(11, "ex-open", 0.8);
      view(11.1, "ex-dialog");
      cam(11.1, 320, 350, 1.1);
      press(12.7, "ex-confirm", 0.8);
      view(12.8, "ex-done", 0.25);
      say("ok", 12.8);
    },
  },
};

const clip = CLIPS[new URLSearchParams(location.search).get("clip")];
const CLOSE = BAR * clip.scenes.slice(0, -1).reduce((n, [bars]) => n + bars, 0); // when the last screen starts
const END = CLOSE + BAR * clip.scenes.at(-1)[0];

// --- The browser: two accounts, two tabs, one window. ---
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
function drawFirefox(t) {
  const w = FOX.find(({ a, b }) => t >= a && t < b);
  show($("fox"), w ? span(t, w.a, w.b, 0.3, 0.25) : 0);
  if (!w) return;
  $("fox").style.transform = `translateY(${(1 - out(prog(t, w.a, 0.6))) * 160}px)`;
  const on = w.tabs === 2 && t < w.first ? 1 : 0;
  TABS.forEach((tab, i) => {
    show(tab.el, i < w.tabs ? 1 : 0);
    tab.el.classList.toggle("on", i === on);
    show(tab.page, i === on ? 1 : 0);
  });
  const [url, name] = $("url-bar").querySelectorAll("span, b");
  url.textContent = "us-east-1.console.aws.amazon.com/console/home";
  name.textContent = TABS[on].profile;
  name.style.setProperty("--c", TABS[on].colour);
}

// --- The app's window. ---
const W = 1000 / 640;
async function drawApp(t) {
  const w = WINDOW.find(([a, b]) => t >= a && t < b);
  show($("app"), w ? (w[0] ? out(prog(t, w[0], 0.4)) : 1) * (1 - inOut(prog(t, w[1] - 0.25, 0.25))) : 0);
  if (w) $("app").style.transform = `translateY(${w[0] ? (1 - out(prog(t, w[0], 0.7))) * 120 : 0}px)`;
  const i = VIEWS.findLastIndex((v) => v.t <= t);
  const cur = VIEWS[i];
  const f = cur?.fade ? prog(t, cur.t, cur.fade) : 1;
  const used = w && cur ? [[cur.img, f], ...(f < 1 && i > 0 ? [[VIEWS[i - 1].img, 1]] : [])] : [];
  for (const img of $("cam").children) if (!used.some(([n]) => img.id === `img-${n}`)) img.style.display = "none";
  for (const [n, o] of used) {
    const img = $(`img-${n}`);
    await img.decode();
    Object.assign(img.style, { display: "block", opacity: o, zIndex: n === cur.img ? 2 : 1 });
  }
  const c = at(CAM, t, ["x", "y", "z"]) ?? { x: 320, y: 300, z: 1 };
  const z = c.z * W;
  const tx = Math.min(0, Math.max(1000 - 640 * z, 500 - c.x * z));
  const ty = Math.min(0, Math.max(960 - 690 * z, 480 - c.y * z));
  $("cam").style.transform = `translate(${tx}px, ${ty}px) scale(${z})`;

  const on = CURSOR_ON.find(([a, b]) => t >= a && t < b);
  const m = on && at(CURSOR, t, ["x", "y"]);
  const o = on ? span(t, on[0], on[1], 0.2, 0.2) : 0;
  show($("cursor"), o);
  show($("ring"), 0);
  if (m) drawCursor(t, 40 + tx + m.x * z, 312 + 38 + ty + m.y * z, o, CLICKS);
}

function drawEnd(t) {
  if (t >= CLOSE) drawShield(480, 360 * spring(prog(t, CLOSE, 1.1)), out(prog(t, CLOSE, 0.15)), prog(t, CLOSE, 1));
  [["name", 0.3], ["tag", 0.8], ["url", 1.3]].forEach(([id, d]) => {
    const p = out(prog(t, CLOSE + d, 0.5));
    show($(id), p);
    $(id).style.transform = `translateY(${(1 - p) * 30}px)`;
  });
}

function setup(boxes) {
  BOXES = boxes;
  clip.play();
  say("logo", CLOSE);
  VIEWS.sort((a, b) => a.t - b.t);
  for (const name of new Set(VIEWS.map((v) => v.img))) {
    const img = new Image();
    // The wide window's settings page, moved left so its menu doesn't show. Its lines are too long for the narrow one.
    const wide = name === "activity";
    img.src = `.out/${wide ? "app" : "social"}/${name}.png`;
    Object.assign(img.style, { display: "none", left: wide ? "-284px" : "0", width: wide ? "1019px" : "640px" });
    img.id = `img-${name}`;
    $("cam").append(img);
  }
  return { end: END, scenes: clip.scenes.map(([bars, kind]) => ["", bars, kind]), sounds: SOUNDS };
}

async function seek(t) {
  drawLines(t, MOODS, 540, 675);
  show($("shield"), 0);
  show($("halo"), 0);
  for (const draw of layers) draw(t);
  drawFirefox(t);
  drawEnd(t);
  await drawApp(t);
}

Object.assign(window, { END, setup, seek });
