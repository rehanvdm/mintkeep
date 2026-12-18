<script setup lang="ts">
import { onMounted, onUnmounted, reactive, ref } from "vue";
import { MousePointer2, RotateCcw } from "@lucide/vue";
import { Button } from "@/components/ui/button";
import { parseProfiles } from "../../../src/core/awsConfig/profiles";
import type { ColourId } from "../../../src/shared/colours";
import { regionOf, suggestBookmarkName } from "../../../src/shared/consoleUrl";
import { windowBanner } from "../../../src/shared/terminal";
import type { MockLog } from "../../../src/ui/api/mockLog";
// AWS's own pictures of the console, from the launch video (video/index.html says where they come from).
import dataPlatform from "../../../video/console/data-platform.webp?url";
import production from "../../../video/console/production.webp?url";
import { APP, demos, listBuckets, type AppWindow, type Demo, type Line, type Player } from "./demos";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const box = ref<HTMLElement>();
const app = ref<HTMLElement>();
const pointer = reactive({ x: 0, y: 0, on: false, down: false });
const running = ref("");
const caption = ref("");
const above = ref<"Claude Code" | "Terminal" | "Firefox">();
const lines = ref<Line[]>([]);
const tabs = ref<Tab[]>([]);
const tab = ref(0);

// What the app opens shows as a window on top of it.
interface Tab {
  title: string;
  url: string;
  /** Not the console's home: there is no picture of that page. */
  deep: boolean;
  profile: string;
  colour: string;
  picture: string;
  region: string;
  user: string;
}
const CONTAINER: Record<ColourId, string> = { blue: "#37adff", turquoise: "#00c79a", green: "#51cd00", yellow: "#ffcb00", orange: "#ff9f00", red: "#ff4f5e", pink: "#ff4bda", purple: "#af51f5" };
const REGIONS: Record<string, string> = { "us-east-1": "N. Virginia", "eu-west-1": "Ireland" };

function openFirefox(mock: MockLog, link: string) {
  if (!link.startsWith("ext+container:")) return;
  const container = new URLSearchParams(link.slice("ext+container:".length));
  const destination = new URL(container.get("url")!).searchParams.get("Destination");
  // The sign-out page has none.
  if (!destination) return;
  const name = container.get("name")!;
  const profile = parseProfiles(mock.configText, mock.credentialsText).profiles.find((p) => p.name === name);
  const account = profile?.accountId;
  const region = regionOf(destination) ?? "us-east-1";
  const deep = !new URL(destination).pathname.startsWith("/console/home");
  tabs.value.push({
    title: deep ? suggestBookmarkName(destination) : "Console Home | AWS",
    url: destination.replace("https://console.", `${region}.console.`).replace("https://", ""),
    deep,
    profile: name,
    colour: CONTAINER[container.get("color") as ColourId],
    picture: account === "111111111111" ? production : dataPlatform,
    region: REGIONS[region] ?? region,
    user: `${profile?.roleName ? `${profile.roleName}/jane` : name}${account ? ` @ ${account.replace(/(\d{4})(?=\d)/g, "$1-")}` : ""}`,
  });
  tab.value = tabs.value.length - 1;
  pointer.on = false;
  above.value = "Firefox";
}
function openTerminal(terminal: MockLog["terminals"][number]) {
  lines.value = [
    { kind: "out", text: windowBanner({ ...terminal, profile: terminal.profile! }).trim() },
    { kind: "you", text: "" },
  ];
  pointer.on = false;
  above.value = "Terminal";
  // A demo types its own lines.
  if (scripted) return;
  stop();
  listBuckets(player(run), terminal.profile!).catch(ignoreStop);
}
/** The mock app writes each link and terminal it opens to a list. */
function watchOpens(i: number) {
  const mock = win(i).__mkMock!;
  const onPush = <T,>(list: T[], show: (item: T) => void) => {
    list.push = (...items) => {
      if (front.value === i) items.forEach(show);
      return Array.prototype.push.apply(list, items);
    };
  };
  onPush(mock.opened, (link) => openFirefox(mock, link));
  onPush(mock.terminals, openTerminal);
}

// Two copies of the app: each demo starts in a fresh one, and the next one loads out of sight.
const frames: HTMLIFrameElement[] = [];
const front = ref(0);
const copies: ({ src: string; ready: Promise<void> } | undefined)[] = [];
let loads = 0;

const win = (i = front.value) => frames[i]!.contentWindow as AppWindow;
const el = (selector: string, i?: number) => win(i).document.querySelector<HTMLElement>(selector);

async function whenReady(i: number, mark: string) {
  for (let n = 0; n < 200; n++) {
    if (win(i).location.search.includes(mark) && el('[data-testid="profile-row"]', i)) break;
    await sleep(50);
  }
  const doc = win(i).document;
  // A focus() or scrollIntoView() in the app also scrolls this page, and on a phone that moves the app off screen.
  const keepPageStill = <F extends (...args: never[]) => void>(original: F) =>
    function (this: Element, ...args: Parameters<F>) {
      const { scrollX, scrollY } = window;
      original.apply(this, args);
      window.scrollTo({ left: scrollX, top: scrollY, behavior: "instant" });
    };
  const { HTMLElement: H, Element: E } = win(i);
  H.prototype.focus = keepPageStill(H.prototype.focus);
  E.prototype.scrollIntoView = keepPageStill(E.prototype.scrollIntoView);
  // A row shows its buttons under the mouse. This is for the mouse that the page draws.
  doc.head.insertAdjacentHTML("beforeend", "<style>[data-hover]{background:rgb(255 255 255/.06)}[data-hover] .opacity-0{opacity:1!important}</style>");
  doc.addEventListener("pointerdown", (e) => e.isTrusted && scripted && stop(), true);
  watchOpens(i);
}
function load(i: number, src: string) {
  const mark = `n=${++loads}`;
  win(i).location.replace(`${src}&${mark}`);
  copies[i] = { src, ready: whenReady(i, mark) };
}

// A new demo, or a click in the app, stops the one that plays.
const STOP = Symbol("stop");
const ignoreStop = (e: unknown) => {
  if (e !== STOP) throw e;
};
let run = 0;
/** The page moves the mouse now. It does not while a demo waits for you. */
let scripted = false;
function stop() {
  run++;
  scripted = false;
  pointer.on = false;
  running.value = "";
}
onMounted(() => {
  void whenReady(0, "");
  load(1, APP);
  for (const src of [production, dataPlatform]) new Image().src = src;
});
onUnmounted(stop);

function player(mine: number) {
  const wait = async (ms: number) => {
    await sleep(ms);
    if (mine !== run) throw STOP;
  };
  const find = async (selector: string) => {
    for (let n = 0; n < 80; n++) {
      const it = el(selector);
      if (it) return it;
      await wait(50);
    }
    // The app changed and the demo did not: stop, and say so in the console.
    stop();
    throw new Error(`The demo can't find ${selector}`);
  };
  const moveTo = async (it: HTMLElement) => {
    const a = app.value!.getBoundingClientRect();
    const f = frames[front.value]!;
    const r = f.getBoundingClientRect();
    const scale = r.width / f.clientWidth;
    const b = it.getBoundingClientRect();
    if (!pointer.on) Object.assign(pointer, { x: a.width * 0.6, y: a.height * 0.75 });
    await wait(60);
    Object.assign(pointer, { on: true, x: r.left - a.left + (b.left + b.width / 2) * scale, y: r.top - a.top + (b.top + b.height / 2) * scale });
    await wait(650);
  };
  return {
    wait,
    find,
    win: () => win(),
    async fresh(src = APP) {
      scripted = true;
      const back = 1 - front.value;
      if (copies[back]?.src !== src) load(back, src);
      await copies[back]!.ready;
      await wait(0);
      const old = front.value;
      front.value = back;
      copies[old] = undefined;
      above.value = undefined;
      lines.value = [];
      tabs.value = [];
      // After the fade (see .copy).
      setTimeout(() => copies[old] || front.value === old || load(old, APP), 400);
      await wait(350);
    },
    async click(selector: string) {
      const it = await find(selector);
      el("[data-hover]")?.removeAttribute("data-hover");
      it.closest("[data-profile]")?.setAttribute("data-hover", "");
      await moveTo(it);
      pointer.down = true;
      await wait(140);
      pointer.down = false;
      (await find(selector)).click();
      await wait(350);
    },
    async type(selector: string, text: string) {
      const input = (await find(selector)) as HTMLInputElement;
      for (const letter of text) {
        input.value += letter;
        input.dispatchEvent(new (win().Event)("input", { bubbles: true }));
        await wait(65);
      }
    },
    async open(name: NonNullable<typeof above.value>) {
      pointer.on = false;
      above.value = name;
      await wait(500);
    },
    async back() {
      above.value = undefined;
      await wait(500);
    },
    async opened() {
      for (let n = 0; n < 80 && !above.value; n++) await wait(50);
      await wait(500);
    },
    async line(line: Line, after = 700) {
      lines.value.push(line);
      await wait(after);
    },
    async typed(text: string) {
      if (lines.value.at(-1)?.text !== "") lines.value.push({ kind: "you", text: "" });
      for (let n = 1; n <= text.length; n++) {
        lines.value.at(-1)!.text = text.slice(0, n);
        await wait(28);
      }
      await wait(500);
    },
    prompt: () => void lines.value.push({ kind: "you", text: "" }),
    dropLine: () => void lines.value.pop(),
    handOver: () => void (scripted = false),
    say: (text: string) => void (caption.value = text),
  } satisfies Player & { fresh(src?: string): Promise<void> };
}

async function play(demo?: Demo) {
  const mine = ++run;
  const p = player(mine);
  running.value = demo?.label ?? "";
  caption.value = demo?.caption ?? "";
  pointer.on = false;
  box.value!.scrollIntoView({ block: "nearest" });
  try {
    await p.fresh(demo?.src);
    await demo?.run(p);
    await p.wait(700);
    stop();
  } catch (e) {
    ignoreStop(e);
  }
}

function toTab(n: number) {
  stop();
  tab.value = n;
}
function toMintKeep() {
  stop();
  above.value = undefined;
}
</script>

<template>
  <div ref="box" class="scroll-mt-24 scroll-mb-4">
    <div class="-mx-5 flex gap-2 overflow-x-auto px-5 [scrollbar-width:none] sm:mx-0 sm:flex-col sm:overflow-visible sm:px-0">
      <!-- On a phone, the buttons make 2 rows that scroll sideways together. -->
      <div class="flex w-[62rem] shrink-0 flex-wrap gap-2 sm:mx-auto sm:w-auto sm:max-w-3xl sm:justify-center">
        <Button
          v-for="d in demos"
          :key="d.label"
          variant="outline"
          size="lg"
          :class="['rounded-full', running === d.label && 'border-primary/60! bg-primary/15!']"
          :aria-pressed="running === d.label"
          @click="play(d)"
        >
          <component :is="d.icon" />{{ d.label }}
        </Button>
        <Button variant="ghost" size="icon-lg" class="rounded-full" aria-label="Start again" title="Start again" @click="play()"><RotateCcw /></Button>
      </div>
    </div>
    <p class="my-5 min-h-12 text-center text-pretty text-muted-foreground sm:min-h-6" aria-live="polite">{{ caption }}</p>

    <div class="window" data-rings>
      <div class="window-bar"><i class="bg-[#ff5f57]" /><i class="bg-[#febc2e]" /><i class="bg-[#28c840]" /><span>MintKeep</span></div>
      <div ref="app" class="app">
        <!-- The app needs about 720 px, so a phone shows it smaller. -->
        <iframe
          v-for="i in [0, 1]"
          :key="i"
          :ref="(f) => (frames[i] = f as HTMLIFrameElement)"
          :src="i ? undefined : APP"
          :class="['copy', front === i && 'front']"
          :inert="front !== i"
          :aria-hidden="front !== i"
          title="MintKeep with demo data"
          loading="lazy"
        />
        <MousePointer2 class="pointer" :class="{ on: pointer.on, down: pointer.down }" :style="{ left: `${pointer.x}px`, top: `${pointer.y}px` }" aria-hidden="true" />

        <Transition name="fade">
          <button v-if="above" class="absolute inset-0 z-20 cursor-default bg-black/55" aria-label="Back to MintKeep" @click="toMintKeep" />
        </Transition>
        <Transition name="win">
          <div v-if="above" :key="above" class="above window">
            <div class="window-bar">
              <button class="size-3 rounded-full bg-[#ff5f57]" :aria-label="`Close ${above}`" @click="toMintKeep" /><i class="bg-[#febc2e]" /><i class="bg-[#28c840]" /><span class="pointer-events-none">{{ above }}</span>
            </div>

            <template v-if="above === 'Firefox'">
              <div class="flex gap-1 bg-[#1c1b22] px-2 pt-2" role="tablist">
                <button v-for="(t, n) in tabs" :key="n" class="tab" :class="{ on: n === tab }" :style="{ '--c': t.colour }" role="tab" :aria-selected="n === tab" :title="t.profile" @click="toTab(n)">{{ t.title }}</button>
              </div>
              <div v-for="t in [tabs[tab]!]" :key="tab" class="flex min-h-0 flex-1 flex-col">
                <div class="flex items-center gap-3 bg-[#2b2a33] px-3 py-2 text-[13px]">
                  <span class="min-w-0 flex-1 truncate rounded-md bg-[#1c1b22] px-3 py-1.5 text-white/70">{{ t.url }}</span>
                  <span class="shrink-0 font-medium" :style="{ color: t.colour }">{{ t.profile }}</span>
                </div>
                <div class="page">
                  <div class="picture">
                    <img :src="t.picture" alt="The AWS console" class="size-full" />
                    <p><span>{{ t.region }} ▾</span><span>{{ t.user }} ▾</span></p>
                  </div>
                  <div v-if="t.deep" class="deep">{{ t.title }}</div>
                </div>
              </div>
            </template>

            <div v-else class="screen" :class="{ claude: above === 'Claude Code' }">
              <p v-for="(l, n) in lines" :key="n" :class="l.kind">
                <template v-if="l.kind === 'tool'"><i :class="l.failed ? 'bg-[#ef4444]' : 'bg-[#4ade80]'" /><b>{{ l.text }}</b>({{ l.args }})</template>
                <template v-else>{{ l.text }}</template>
              </p>
            </div>
          </div>
        </Transition>
      </div>
    </div>
  </div>
</template>

<style scoped>
.app {
  position: relative;
  container-type: inline-size;
  height: clamp(26rem, 100svh - 23rem, 690px);
  overflow: hidden;
}
/* The fresh copy fades in over the old one, so you never see an app that loads. */
.copy {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  opacity: 0;
  visibility: hidden;
  transition:
    opacity 0s 0.3s,
    visibility 0s 0.3s;
}
.copy.front {
  z-index: 1;
  opacity: 1;
  visibility: visible;
  transition: opacity 0.25s;
}
@media (max-width: 767px) {
  .app {
    height: 104vw;
  }
  .copy {
    --scale: calc(100cqw / 720px);
    width: 720px;
    height: calc(104vw / var(--scale));
    transform: scale(var(--scale));
    transform-origin: 0 0;
  }
}

.pointer {
  position: absolute;
  z-index: 10;
  width: 24px;
  height: 24px;
  margin: -3px 0 0 -3px;
  pointer-events: none;
  fill: #000;
  stroke: #fff;
  opacity: 0;
  filter: drop-shadow(0 2px 4px rgb(0 0 0 / 0.5));
}
.pointer.on {
  opacity: 1;
  transition:
    left 0.6s cubic-bezier(0.5, 0, 0.15, 1),
    top 0.6s cubic-bezier(0.5, 0, 0.15, 1),
    scale 0.12s,
    opacity 0.2s;
}
.pointer.down {
  scale: 0.8;
}

.above {
  position: absolute;
  inset: 9% 9% 11%;
  z-index: 30;
  display: flex;
  flex-direction: column;
}
.win-enter-active,
.win-leave-active,
.fade-enter-active,
.fade-leave-active {
  transition:
    opacity 0.3s,
    transform 0.4s cubic-bezier(0.16, 1, 0.3, 1);
}
.fade-enter-from,
.fade-leave-to,
.win-enter-from,
.win-leave-to {
  opacity: 0;
}
.win-enter-from,
.win-leave-to {
  transform: translateY(1.5rem) scale(0.95);
}
@media (max-width: 767px) {
  .above {
    inset: 3%;
  }
}

.screen {
  display: flex;
  min-height: 0;
  flex: 1;
  flex-direction: column;
  gap: 0.9em;
  overflow-y: auto;
  padding: 1.5em;
  font: clamp(0.72rem, 1.15vw, 0.95rem)/1.55 var(--font-mono);
}
.screen i {
  display: inline-block;
  width: 0.55em;
  height: 0.55em;
  margin-right: 0.75em;
  border-radius: 50%;
}
.you::before {
  content: "$ ";
  color: var(--primary);
}
.you:last-child::after {
  content: "";
  display: inline-block;
  width: 0.55em;
  height: 1.1em;
  margin-left: 2px;
  background: #ddd;
  vertical-align: text-bottom;
  animation: blink 1.1s steps(1) infinite;
}
.claude .you {
  padding: 0.5em 0.8em;
  border-radius: 0.4em;
  background: rgb(255 255 255 / 0.07);
}
.claude .you::before {
  content: "> ";
  color: #9a9a9a;
}
.out {
  color: #b5b5b5;
  white-space: pre-line;
}
.claude .out,
.claude .wait {
  margin-top: -0.5em;
  padding-left: 1.3em;
}
.claude .out::before {
  content: "⎿ ";
  color: #7a7a7a;
}
.blocked {
  padding: 0.7em 0.9em;
  border: 1px solid #7f1d1d;
  border-radius: 0.5em;
  background: #2a0d0d;
  color: #fca5a5;
}
.wait {
  color: #e8a087;
}
.wait::before {
  content: "✻ ";
}
.wait::after {
  content: "…";
  animation: blink 1.1s steps(1) infinite;
}
@keyframes blink {
  50% {
    opacity: 0;
  }
}

.page {
  position: relative;
  min-height: 0;
  flex: 1;
  overflow: hidden;
  background: #161d26;
  container-type: size;
  /* The picture covers the page. Its right side, with the account, always shows. */
  --width: max(100cqw, 100cqh * 1473 / 829);
}
.picture {
  position: absolute;
  top: 0;
  right: 0;
  width: var(--width);
  aspect-ratio: 1473 / 829;
}
/* Over the region and the account in the picture. */
.picture p {
  position: absolute;
  top: calc(var(--width) * 0.003);
  right: 0;
  display: flex;
  width: 33%;
  height: calc(var(--width) * 0.022);
  align-items: center;
  justify-content: flex-end;
  gap: 1.5em;
  padding-right: 1em;
  background: #161d26;
  font-size: calc(var(--width) * 0.0098);
  font-weight: 600;
  white-space: nowrap;
}
/* Below the console's top bar. */
.deep {
  position: absolute;
  inset: calc(var(--width) * 0.029) 0 0;
  display: grid;
  place-content: center;
  padding: 1rem;
  background: rgb(22 29 38 / 0.6);
  backdrop-filter: blur(10px);
  font-size: clamp(1.1rem, 3cqw, 1.75rem);
  font-weight: 600;
  text-align: center;
}

.tab {
  flex: 0 1 11rem;
  min-width: 0;
  overflow: hidden;
  padding: 0.5rem 0.9rem;
  border-radius: 6px 6px 0 0;
  box-shadow: inset 0 2px var(--c);
  color: rgb(255 255 255 / 0.6);
  font-size: 13px;
  text-overflow: ellipsis;
  text-align: left;
  white-space: nowrap;
}
.tab:hover {
  color: #fff;
}
.tab.on {
  background: #2b2a33;
  color: #fff;
}
</style>
