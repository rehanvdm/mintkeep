const $ = <T extends Element>(selector: string) => document.querySelector<T>(selector)!;
const video = $<HTMLVideoElement>("#launch");
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
let paused = reduced;
let visible = true;
// The browser can refuse to play (low power mode). The play button is there for that.
const sync = () => (paused || !visible ? video.pause() : void video.play().catch(() => {}));

const bar = $<HTMLElement>("#bar");
const silent = () => video.muted || !video.volume;
function show(selector: string, on: boolean, label: string) {
  const button = $<HTMLElement>(selector);
  button.toggleAttribute("data-on", on);
  button.ariaLabel = button.title = label;
}
function showAll() {
  show("#pause", !video.paused, video.paused ? "Play the video" : "Pause the video");
  show("#sound", !silent(), silent() ? "Turn the sound on" : "Turn the sound off");
  $("#watch").toggleAttribute("data-on", !silent());
  wake();
}

// The bar shows when the mouse moves over the video or a finger taps it, and goes away after 5 seconds. It stays while
// the video is paused.
const stage = $<HTMLElement>("#stage");
let sleep = 0;
function wake() {
  bar.toggleAttribute("data-show", true);
  clearTimeout(sleep);
  sleep = window.setTimeout(() => bar.toggleAttribute("data-show", video.paused && visible), 5_000);
}
for (const type of ["pointermove", "pointerdown", "keydown"]) stage.addEventListener(type, wake);
stage.addEventListener("pointerleave", (e) => e.pointerType === "mouse" && !video.paused && bar.removeAttribute("data-show"));

// The sound icon jiggles now and then, until the sound was on once.
let hint = reduced ? 0 : window.setTimeout(jiggle, 3_000);
function jiggle() {
  $("[data-jiggle]").animate({ rotate: ["0deg", "-16deg", "14deg", "-12deg", "10deg", "-6deg", "0deg"], scale: [1, 1.3, 1.3, 1.3, 1.2, 1.1, 1] }, 900);
  hint = window.setTimeout(jiggle, 20_000);
}

new IntersectionObserver(([e]) => {
  visible = e!.isIntersecting;
  sync();
}).observe(video);
for (const type of ["play", "pause", "volumechange"]) {
  video.addEventListener(type, () => {
    // The player controls can pause it too. A pause because it is off screen or at the end does not count.
    if (type !== "volumechange" && visible && !document.hidden && !video.ended) paused = video.paused;
    if (!silent()) clearTimeout(hint);
    showAll();
  });
}
$("#pause").addEventListener("click", () => {
  paused = !video.paused;
  sync();
});
$("#restart").addEventListener("click", () => {
  paused = false;
  video.currentTime = 0;
  sync();
});
function toggleSound() {
  const on = silent();
  video.muted = !on;
  if (on) video.volume ||= 1;
  return on;
}
$("#sound").addEventListener("click", toggleSound);

const seek = $<HTMLInputElement>("#seek");
const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
function showTime() {
  if (!video.duration) return;
  seek.max = String(video.duration);
  if (!seek.matches(":active")) seek.value = String(video.currentTime);
  seek.style.setProperty("--done", `${(Number(seek.value) / video.duration) * 100}%`);
  seek.ariaValueText = clock(video.currentTime);
  $("#time").textContent = `${clock(video.currentTime)} / ${clock(video.duration)}`;
}
for (const type of ["loadedmetadata", "timeupdate", "seeking"]) video.addEventListener(type, showTime);
seek.addEventListener("input", () => (video.currentTime = Number(seek.value)));
let touch = false;
video.addEventListener("pointerdown", (e) => (touch = e.pointerType !== "mouse"));
// A tap only shows the bar.
video.addEventListener("click", () => touch || $<HTMLElement>("#pause").click());

/** Full screen has the browser's own player. */
function fullScreen() {
  video.controls = true;
  // iPhones have their own full screen.
  const iphone = video as HTMLVideoElement & { webkitEnterFullscreen?: () => void };
  if (video.requestFullscreen) void video.requestFullscreen().catch(restore);
  else iphone.webkitEnterFullscreen?.();
}
function restore() {
  if (document.fullscreenElement) return;
  video.controls = false;
  if (muteAfter) video.muted = true;
  muteAfter = false;
}
/** On a phone, "Watch with sound" goes full screen, and the sound is for full screen only. */
let muteAfter = false;
const phone = matchMedia("(pointer: coarse), (max-width: 639px)");
$("#watch").addEventListener("click", () => {
  if (!toggleSound()) return;
  paused = false;
  if (phone.matches) {
    muteAfter = true;
    video.currentTime = 0;
    fullScreen();
  }
  sync();
});
$("#full").addEventListener("click", fullScreen);
// It plays again without sound, so the music does not go on and on.
video.addEventListener("ended", () => {
  video.muted = true;
  sync();
});
document.addEventListener("fullscreenchange", restore);
video.addEventListener("webkitendfullscreen", restore);
showAll();
showTime();
